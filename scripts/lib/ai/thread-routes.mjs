/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { randomUUID } from "node:crypto";

import { readBinaryBody, readJsonBody, sendJson } from "./http-util.mjs";
import { buildClaudeCodeUrl, openUrl as defaultOpenUrl } from "./open-claude.mjs";
import { getProvider } from "./registry.mjs";
import { buildThreadSettings, createDescriber, resolveFolders } from "./thread-agent.mjs";
import { MAX_FILE_BYTES, ThreadFileError, findSaved, isFileId, saveThreadFile } from "./thread-files.mjs";
import { createThreadStore, isSessionId, isThreadKey } from "./thread-store.mjs";

const TURN_TIMEOUT_MS = 10 * 60 * 1000;
const SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;
const SWEEP_CHECK_MS = 60 * 60 * 1000;

function bad(message, code = "bad-request", status = 400) {
    return Object.assign(new Error(message), { status, code });
}

const errorText = (err) => (err instanceof Error ? err.message : String(err));

export function createThreadRoutes({ workDir, folders, exeFor, runner, claudeDir, openUrl = defaultOpenUrl }) {
    const store = createThreadStore({ workDir, claudeDir });
    let lastSweep = 0;

    function sweepDaily() {
        if (Date.now() - lastSweep < SWEEP_EVERY_MS) return;
        lastSweep = Date.now();
        store.sweep();
    }

    // Người đã thôi dùng Hỏi AI cũng phải được dọn, nên không đợi tới câu hỏi tiếp theo.
    sweepDaily();
    setInterval(sweepDaily, SWEEP_CHECK_MS).unref();

    async function ask(req, res) {
        const body = await readJsonBody(req);
        const provider = getProvider(body.provider);
        if (!provider?.capabilities.threadAgent) throw bad("CLI này chưa hỗ trợ phiên theo thread.", "not-supported");
        if (!isThreadKey(body.key)) throw bad("Khóa thread không hợp lệ.");
        if (typeof body.prompt !== "string" || !body.prompt.trim()) throw bad("Thiếu nội dung câu hỏi.");
        if (body.model !== undefined && typeof body.model !== "string") throw bad("Trường model phải là chuỗi.");
        const names = body.folders ?? [];
        if (!Array.isArray(names) || names.some((n) => typeof n !== "string")) {
            throw bad("Trường folders phải là danh sách tên.");
        }
        const resume = body.sessionId !== undefined && body.sessionId !== null;
        if (resume && !isSessionId(body.sessionId)) throw bad("Mã phiên không hợp lệ.");

        const exe = exeFor(provider);
        if (!exe) throw bad(`Chưa cài đặt ${provider.label} CLI trên máy.`, "not-installed", 409);
        if (!runner.canAccept()) {
            throw bad("Hệ thống đang bận xử lý nhiều yêu cầu, vui lòng thử lại sau.", "busy", 429);
        }

        // Chỉ nối lại phiên do helper tạo cho đúng thread này.
        if (resume && !store.hasSession(body.key, body.sessionId)) {
            throw bad("Phiên trước không còn.", "session-lost", 410);
        }

        const threadDir = store.dir(body.key);
        let picked;
        let settingsPath;
        try {
            picked = resolveFolders([...new Set(names)], folders());
            // Dò file bí mật lại mỗi lượt, để file mới tạo giữa phiên cũng bị chặn.
            settingsPath = store.writeSettings(body.key, buildThreadSettings({ threadDir, folders: picked }));
        } catch (err) {
            throw bad(errorText(err), "folder-unusable");
        }

        const sessionId = resume ? body.sessionId : randomUUID();
        store.addSession(body.key, sessionId);
        const { args, stdin } = provider.buildThreadRun({
            // Phía Nivris chỉ biết tên thư mục, không biết đường dẫn.
            prompt: picked.length
                ? `Đường dẫn thư mục tài liệu:\n${picked.map((f) => `- ${f.name}: ${f.path}`).join("\n")}\n\n${body.prompt}`
                : body.prompt,
            model: body.model ?? "",
            sessionId,
            resume,
            settingsPath,
            dirs: picked.map((f) => f.path),
        });

        res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-cache" });
        const ac = new AbortController();
        res.on("close", () => {
            if (!res.writableEnded) ac.abort();
        });
        const send = (ev) => {
            if (!res.writableEnded && !ac.signal.aborted) res.write(`${JSON.stringify(ev)}\n`);
        };
        send({ type: "session", id: sessionId });

        let ended = false;
        await runner.run({
            exe,
            args,
            stdin,
            cwd: threadDir,
            timeoutMs: TURN_TIMEOUT_MS,
            parser: provider.createThreadParser({ describe: createDescriber({ threadDir, folders: picked }) }),
            signal: ac.signal,
            onEvent: (ev) => {
                if (ev.type === "done" || ev.type === "error") ended = true;
                send(ev);
            },
        });
        if (!ended) send({ type: "error", message: `${provider.label} kết thúc mà không trả lời.` });
        if (!res.writableEnded) res.end();
    }

    async function upload(req, res, params) {
        const key = params.get("key");
        const id = params.get("id");
        // Đọc hết thân trước khi báo lỗi, nếu không trình duyệt chỉ thấy kết nối bị ngắt.
        const data = await readBinaryBody(req, MAX_FILE_BYTES);
        if (!isThreadKey(key) || !isFileId(id)) throw bad("Mã file không hợp lệ.");
        if (data === null) throw new ThreadFileError(413, "too-large", "File vượt quá 20 MB.");
        const name = params.get("name") ?? "";
        sendJson(res, 200, { path: saveThreadFile(store.filesDir(key), { id, name, data }) });
    }

    const routes = {
        "/ai/thread/ask": ask,
        "/ai/thread/file": upload,
        "/ai/thread/files": async (req, res) => {
            const body = await readJsonBody(req);
            if (!isThreadKey(body.key) || !Array.isArray(body.ids) || !body.ids.every(isFileId)) {
                throw bad("Mã file không hợp lệ.");
            }
            sendJson(res, 200, { paths: findSaved(store.filesDir(body.key), body.ids) });
        },
        "/ai/thread/clear": async (req, res) => {
            const body = await readJsonBody(req);
            if (!isThreadKey(body.key)) throw bad("Khóa thread không hợp lệ.");
            store.clear(body.key);
            sendJson(res, 200, { ok: true });
        },
        "/ai/open-claude": async (req, res) => {
            const body = await readJsonBody(req);
            let url;
            try {
                url = buildClaudeCodeUrl({ ...body, folder: folders()[0]?.path });
            } catch (err) {
                throw bad(errorText(err));
            }
            try {
                await openUrl(url);
            } catch (err) {
                throw bad(`Không mở được Claude Desktop: ${errorText(err)}`, "open-failed", 500);
            }
            sendJson(res, 200, { ok: true });
        },
    };

    return async function handleThreadRoute(req, res) {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const route = req.method === "POST" && Object.hasOwn(routes, url.pathname) ? routes[url.pathname] : null;
        if (!route) return false;
        try {
            await route(req, res, url.searchParams);
        } catch (err) {
            if (res.headersSent) throw err;
            sendJson(res, err?.status ?? 500, { error: err?.code ?? "internal", message: err?.message ?? String(err) });
        }
        return true;
    };
}
