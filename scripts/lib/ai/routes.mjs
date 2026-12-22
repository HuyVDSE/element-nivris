/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { PROVIDERS, getProvider } from "./registry.mjs";
import { composePrompt } from "./prompt.mjs";
import { locate } from "./locate.mjs";
import { createRunner } from "./runner.mjs";
import { findSecretFiles } from "./folders.mjs";
import { createCardStore, CardError } from "../cards.mjs";

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const VERSION_TIMEOUT_MS = 5000;

function sendJson(res, status, data) {
    if (res.writableEnded) return;
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(data));
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        let tooLarge = false;

        req.on("data", (chunk) => {
            if (tooLarge) return;
            total += chunk.length;
            if (total > MAX_BODY_BYTES) {
                tooLarge = true;
                reject({ status: 413, code: "too-large", message: "Nội dung yêu cầu vượt quá 4 MB." });
                req.resume();
                return;
            }
            chunks.push(chunk);
        });

        req.on("error", () => {
            if (!tooLarge) {
                reject({ status: 400, code: "bad-request", message: "Không đọc được nội dung yêu cầu." });
            }
        });

        req.on("end", () => {
            if (tooLarge) return;
            const raw = Buffer.concat(chunks).toString("utf-8");
            try {
                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                    reject({ status: 400, code: "bad-request", message: "Nội dung yêu cầu phải là đối tượng JSON." });
                    return;
                }
                resolve(parsed);
            } catch {
                reject({ status: 400, code: "bad-request", message: "Dữ liệu yêu cầu không phải JSON hợp lệ." });
            }
        });
    });
}

function queryVersion(exe, versionCache) {
    let cacheKey = exe;
    try {
        const stat = fs.statSync(exe);
        cacheKey = `${exe}\0${stat.mtimeMs}`;
    } catch {
        // dùng đường dẫn làm khóa nếu không stat được
    }

    if (versionCache.has(cacheKey)) {
        return Promise.resolve(versionCache.get(cacheKey));
    }

    return new Promise((resolve) => {
        execFile(exe, ["--version"], { timeout: VERSION_TIMEOUT_MS, windowsHide: true }, (err, stdout, stderr) => {
            if (err) {
                // Không nhớ lần hỏng: CLI có thể chỉ đang tự cập nhật.
                resolve(null);
                return;
            }
            const out = `${stdout ?? ""}\n${stderr ?? ""}`
                .split(/\r?\n/)
                .map((l) => l.trim())
                .find(Boolean);
            const ver = out?.match(/\d+\.\d+[\w.-]*/)?.[0] ?? out ?? null;
            versionCache.set(cacheKey, ver);
            resolve(ver);
        });
    });
}

function getConfiguredFolders(config) {
    const raw = config?.ai?.folders;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
        (f) => f && typeof f.name === "string" && f.name.trim() && typeof f.path === "string" && f.path.trim(),
    );
}

function getCardStoreOrError(config) {
    const vault = config?.vault;
    if (!vault || typeof vault.cardsDir !== "string" || !vault.cardsDir.trim()) {
        throw new CardError(404, "vault-not-configured", "Chưa cấu hình vault trong helper-config.json.");
    }
    return createCardStore({
        cardsDir: vault.cardsDir,
        owners: vault.owners,
        defaultOwner: vault.defaultOwner,
    });
}

export function createAiRoutes({
    config = {},
    workDir,
    runner = createRunner(),
    locateExe = (provider, override) => locate(provider, { override }),
} = {}) {
    const versionCache = new Map();

    return async function handleAiRoute(req, res) {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

        if (req.method === "GET" && pathname === "/ai/providers") {
            const providers = await Promise.all(
                PROVIDERS.map(async (provider) => {
                    const override = config?.ai?.paths?.[provider.id];
                    const exe = locateExe(provider, override);
                    const installed = Boolean(exe);
                    const version = exe ? await queryVersion(exe, versionCache) : null;
                    return {
                        id: provider.id,
                        label: provider.label,
                        installed,
                        version,
                        capabilities: { ...provider.capabilities },
                    };
                }),
            );
            const folders = getConfiguredFolders(config).map((f) => f.name);
            sendJson(res, 200, { providers, folders });
            return true;
        }

        if (req.method === "POST" && pathname === "/ai/ask") {
            let body;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, err.status ?? 400, { error: err.code ?? "bad-request", message: err.message });
                return true;
            }

            if (typeof body.provider !== "string") {
                sendJson(res, 400, { error: "bad-request", message: "Thiếu trường provider." });
                return true;
            }
            const provider = getProvider(body.provider);
            if (!provider) {
                sendJson(res, 400, { error: "unknown-provider", message: `Nhà cung cấp AI không hợp lệ: ${body.provider}` });
                return true;
            }

            if (body.system !== undefined && typeof body.system !== "string") {
                sendJson(res, 400, { error: "bad-request", message: "Trường system phải là chuỗi." });
                return true;
            }
            if (body.model !== undefined && typeof body.model !== "string") {
                sendJson(res, 400, { error: "bad-request", message: "Trường model phải là chuỗi." });
                return true;
            }
            if (!Array.isArray(body.messages) || body.messages.length === 0) {
                sendJson(res, 400, { error: "bad-request", message: "Danh sách tin nhắn không được để trống." });
                return true;
            }
            for (const msg of body.messages) {
                if (
                    !msg ||
                    typeof msg !== "object" ||
                    (msg.role !== "user" && msg.role !== "assistant") ||
                    typeof msg.content !== "string"
                ) {
                    sendJson(res, 400, { error: "bad-request", message: "Định dạng tin nhắn không hợp lệ." });
                    return true;
                }
            }

            let folderObj = null;
            let cwd = workDir;
            if (body.folder !== undefined && body.folder !== null && body.folder !== "") {
                if (typeof body.folder !== "string") {
                    sendJson(res, 400, { error: "bad-request", message: "Trường folder phải là chuỗi." });
                    return true;
                }
                if (!provider.capabilities.folderRead) {
                    sendJson(res, 400, {
                        error: "folder-not-supported",
                        message: `${provider.label} không hỗ trợ đọc thư mục.`,
                    });
                    return true;
                }
                const entry = getConfiguredFolders(config).find((f) => f.name === body.folder);
                if (!entry || !fs.existsSync(entry.path) || !fs.statSync(entry.path).isDirectory()) {
                    sendJson(res, 400, {
                        error: "unknown-folder",
                        message: `Thư mục không tồn tại hoặc chưa được cấu hình: ${body.folder}`,
                    });
                    return true;
                }
                cwd = entry.path;
                folderObj = { path: entry.path, secretFiles: findSecretFiles(entry.path) };
            } else if (cwd) {
                fs.mkdirSync(cwd, { recursive: true });
            }

            const exe = locateExe(provider, config?.ai?.paths?.[provider.id]);
            if (!exe) {
                sendJson(res, 409, {
                    error: "not-installed",
                    message: `Chưa cài đặt ${provider.label} CLI trên máy.`,
                });
                return true;
            }

            if (!runner.canAccept()) {
                sendJson(res, 429, {
                    error: "busy",
                    message: "Hệ thống đang bận xử lý nhiều yêu cầu, vui lòng thử lại sau.",
                });
                return true;
            }

            const prompt = composePrompt({ system: body.system ?? "", messages: body.messages });
            let runSpec;
            try {
                runSpec = provider.buildRun({ prompt, model: body.model ?? "", folder: folderObj });
            } catch (err) {
                sendJson(res, 400, {
                    error: "bad-request",
                    message: err instanceof Error ? err.message : String(err),
                });
                return true;
            }

            res.writeHead(200, {
                "content-type": "application/x-ndjson; charset=utf-8",
                "cache-control": "no-cache",
            });

            const ac = new AbortController();
            res.on("close", () => {
                if (!res.writableEnded) ac.abort();
            });

            let terminalSent = false;
            await runner.run({
                exe,
                args: runSpec.args,
                stdin: runSpec.stdin,
                cwd: cwd || path.resolve("."),
                parser: provider.createParser(),
                signal: ac.signal,
                onEvent: (ev) => {
                    if (res.writableEnded || ac.signal.aborted) return;
                    if (ev.type === "done" || ev.type === "error") terminalSent = true;
                    res.write(`${JSON.stringify(ev)}\n`);
                },
            });

            if (!res.writableEnded && !ac.signal.aborted) {
                if (!terminalSent) {
                    res.write(
                        `${JSON.stringify({ type: "error", message: `${provider.label} kết thúc mà không trả lời.` })}\n`,
                    );
                }
                res.end();
            }
            return true;
        }

        if (req.method === "GET" && pathname === "/cards") {
            try {
                const store = getCardStoreOrError(config);
                sendJson(res, 200, store.list());
            } catch (err) {
                if (err instanceof CardError) {
                    sendJson(res, err.httpStatus, { error: err.code, message: err.message });
                } else {
                    sendJson(res, 500, { error: "internal", message: err instanceof Error ? err.message : String(err) });
                }
            }
            return true;
        }

        if (req.method === "POST" && pathname === "/cards") {
            let store;
            try {
                store = getCardStoreOrError(config);
            } catch (err) {
                sendJson(res, err.httpStatus ?? 500, { error: err.code ?? "internal", message: err.message });
                return true;
            }

            let body;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, err.status ?? 400, { error: err.code ?? "bad-request", message: err.message });
                return true;
            }

            try {
                const created = store.create(body);
                sendJson(res, 201, created);
            } catch (err) {
                if (err instanceof CardError) {
                    sendJson(res, err.httpStatus, { error: err.code, message: err.message });
                } else {
                    sendJson(res, 500, { error: "internal", message: err instanceof Error ? err.message : String(err) });
                }
            }
            return true;
        }

        if (req.method === "PATCH" && pathname.startsWith("/cards/")) {
            let store;
            try {
                store = getCardStoreOrError(config);
            } catch (err) {
                sendJson(res, err.httpStatus ?? 500, { error: err.code ?? "internal", message: err.message });
                return true;
            }

            let file;
            try {
                file = decodeURIComponent(pathname.slice("/cards/".length));
            } catch {
                sendJson(res, 400, { error: "invalid-card", message: "Tên file thẻ không hợp lệ." });
                return true;
            }

            let body;
            try {
                body = await readJsonBody(req);
            } catch (err) {
                sendJson(res, err.status ?? 400, { error: err.code ?? "bad-request", message: err.message });
                return true;
            }

            try {
                const updated = store.setStatus(file, body);
                sendJson(res, 200, updated);
            } catch (err) {
                if (err instanceof CardError) {
                    sendJson(res, err.httpStatus, { error: err.code, message: err.message });
                } else {
                    sendJson(res, 500, { error: "internal", message: err instanceof Error ? err.message : String(err) });
                }
            }
            return true;
        }

        return false;
    };
}
