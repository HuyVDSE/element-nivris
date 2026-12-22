/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createAiRoutes } from "../../scripts/lib/ai/routes.mjs";
import { createRunner } from "../../scripts/lib/ai/runner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_CLI = path.join(__dirname, "fake-cli.mjs");

function startServer(handler) {
    return new Promise((resolve) => {
        const server = http.createServer(async (req, res) => {
            try {
                const handled = await handler(req, res);
                if (!handled && !res.writableEnded) {
                    res.writeHead(404).end();
                }
            } catch (err) {
                if (!res.writableEnded) {
                    res.writeHead(500, { "content-type": "application/json" }).end(
                        JSON.stringify({ error: "internal", message: String(err) }),
                    );
                }
            }
        });
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            resolve({
                server,
                baseUrl: `http://127.0.0.1:${addr.port}`,
                close: () => new Promise((r) => server.close(() => r())),
            });
        });
    });
}

function makeFakeRunner({ mode = "echo-claude", hangPidFile = null, onKill = null } = {}) {
    const inner = createRunner({
        timeoutMs: 10000,
        killTree: (pid) => {
            onKill?.(pid);
            try {
                process.kill(pid, "SIGKILL");
            } catch {
                // đã thoát
            }
        },
    });
    return {
        canAccept: () => inner.canAccept(),
        stopAll: () => inner.stopAll(),
        run(opts) {
            const args = hangPidFile ? [FAKE_CLI, mode, hangPidFile] : [FAKE_CLI, mode];
            return inner.run({
                ...opts,
                exe: process.execPath,
                args,
            });
        },
    };
}

describe("AI & Cards HTTP routes", () => {
    it("GET /ai/providers returns all 3 providers in order and configured folders", async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nivris-routes-"));
        const handler = createAiRoutes({
            config: {
                ai: {
                    folders: [{ name: "du-an-a", path: tmpDir }],
                },
            },
            workDir: path.join(tmpDir, "work"),
            runner: makeFakeRunner(),
            locateExe: (provider) => (provider.id === "claude" ? process.execPath : null),
        });
        const srv = await startServer(handler);
        try {
            const res = await fetch(`${srv.baseUrl}/ai/providers`);
            assert.equal(res.status, 200);
            const data = await res.json();
            assert.deepEqual(
                data.providers.map((p) => p.id),
                ["claude", "codex", "antigravity"],
            );
            assert.equal(data.providers[0].installed, true);
            assert.ok(typeof data.providers[0].version === "string" && data.providers[0].version.length > 0);
            assert.equal(data.providers[1].installed, false);
            assert.equal(data.providers[1].version, null);
            assert.deepEqual(data.folders, ["du-an-a"]);
        } finally {
            await srv.close();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it("POST /ai/ask streams NDJSON events on success and validates errors", async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nivris-routes-"));
        const handler = createAiRoutes({
            config: {
                ai: {
                    folders: [{ name: "du-an-a", path: tmpDir }],
                },
            },
            workDir: path.join(tmpDir, "work"),
            runner: makeFakeRunner({ mode: "echo-claude" }),
            locateExe: (provider) => (provider.id === "claude" ? process.execPath : null),
        });
        const srv = await startServer(handler);
        try {
            // Thành công
            const okRes = await fetch(`${srv.baseUrl}/ai/ask`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    provider: "claude",
                    system: "Trả lời ngắn.",
                    messages: [{ role: "user", content: "Xin chào" }],
                }),
            });
            assert.equal(okRes.status, 200);
            const lines = (await okRes.text()).trim().split("\n").map((l) => JSON.parse(l));
            assert.equal(lines[0].type, "delta");
            assert.equal(lines[lines.length - 1].type, "done");
            assert.ok(lines[lines.length - 1].text.includes("Xin chào"));

            // Provider lạ
            const unknownRes = await fetch(`${srv.baseUrl}/ai/ask`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    provider: "unknown",
                    system: "",
                    messages: [{ role: "user", content: "hi" }],
                }),
            });
            assert.equal(unknownRes.status, 400);
            assert.equal((await unknownRes.json()).error, "unknown-provider");

            // Folder không hỗ trợ (claude có folderRead: false)
            const folderRes = await fetch(`${srv.baseUrl}/ai/ask`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    provider: "claude",
                    system: "",
                    messages: [{ role: "user", content: "hi" }],
                    folder: "du-an-a",
                }),
            });
            assert.equal(folderRes.status, 400);
            assert.equal((await folderRes.json()).error, "folder-not-supported");

            // Body JSON hỏng
            const badJson = await fetch(`${srv.baseUrl}/ai/ask`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: "{broken",
            });
            assert.equal(badJson.status, 400);
            assert.equal((await badJson.json()).error, "bad-request");

            // Messages rỗng
            const emptyMsgs = await fetch(`${srv.baseUrl}/ai/ask`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ provider: "claude", system: "", messages: [] }),
            });
            assert.equal(emptyMsgs.status, 400);
            assert.equal((await emptyMsgs.json()).error, "bad-request");
        } finally {
            await srv.close();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it("kills child process when client disconnects mid-request", async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nivris-routes-"));
        const pidFile = path.join(tmpDir, "child.pid");
        let killedPid = null;
        const handler = createAiRoutes({
            config: {},
            workDir: path.join(tmpDir, "work"),
            runner: makeFakeRunner({
                mode: "hang",
                hangPidFile: pidFile,
                onKill: (pid) => {
                    killedPid = pid;
                },
            }),
            locateExe: () => process.execPath,
        });
        const srv = await startServer(handler);
        try {
            const addr = srv.server.address();
            await new Promise((resolve, reject) => {
                const req = http.request(
                    {
                        hostname: "127.0.0.1",
                        port: addr.port,
                        path: "/ai/ask",
                        method: "POST",
                        headers: { "content-type": "application/json" },
                    },
                    () => {},
                );
                req.on("error", () => {
                    // mong đợi khi tự hủy socket
                });
                req.end(
                    JSON.stringify({
                        provider: "claude",
                        system: "",
                        messages: [{ role: "user", content: "wait" }],
                    }),
                );

                // Đợi tiến trình con ghi PID rồi ngắt kết nối client.
                const poll = setInterval(() => {
                    if (fs.existsSync(pidFile)) {
                        clearInterval(poll);
                        req.destroy();
                        resolve();
                    }
                }, 20);
                setTimeout(() => {
                    clearInterval(poll);
                    reject(new Error("child process did not start in time"));
                }, 3000);
            });

            // Đợi handler nhận sự kiện close và kill tiến trình con.
            const deadline = Date.now() + 2000;
            while (killedPid === null && Date.now() < deadline) {
                await new Promise((r) => setTimeout(r, 20));
            }
            assert.ok(killedPid !== null, "expected child process to be killed on disconnect");
        } finally {
            await srv.close();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it("handles GET/POST/PATCH /cards and 404 when vault is not configured", async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nivris-routes-cards-"));
        const noVaultSrv = await startServer(
            createAiRoutes({ config: {}, workDir: path.join(tmpDir, "work") }),
        );
        const vaultSrv = await startServer(
            createAiRoutes({
                config: {
                    vault: {
                        cardsDir: tmpDir,
                        owners: ["An", "Bình"],
                        defaultOwner: "An",
                    },
                },
                workDir: path.join(tmpDir, "work"),
            }),
        );

        try {
            // Chưa cấu hình vault
            const r0 = await fetch(`${noVaultSrv.baseUrl}/cards`);
            assert.equal(r0.status, 404);
            assert.equal((await r0.json()).error, "vault-not-configured");

            // Tạo thẻ
            const createdRes = await fetch(`${vaultSrv.baseUrl}/cards`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    title: "Tích hợp AI CLI",
                    summary: "Kiểm tra route thẻ",
                    status: "Backlog",
                    owner: "An",
                    env: "coding",
                    sources: [],
                }),
            });
            assert.equal(createdRes.status, 201);
            const created = await createdRes.json();
            assert.equal(created.file, "tich-hop-ai-cli.md");

            // Lấy danh sách
            const listRes = await fetch(`${vaultSrv.baseUrl}/cards`);
            assert.equal(listRes.status, 200);
            const listData = await listRes.json();
            assert.equal(listData.cards.length, 1);
            assert.equal(listData.cards[0].status, "Backlog");

            // Đổi trạng thái
            const patchRes = await fetch(`${vaultSrv.baseUrl}/cards/${encodeURIComponent(created.file)}`, {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ status: "Doing", version: created.version }),
            });
            assert.equal(patchRes.status, 200);
            const patched = await patchRes.json();
            assert.notEqual(patched.version, created.version);

            // Version cũ -> 409
            const conflictRes = await fetch(`${vaultSrv.baseUrl}/cards/${encodeURIComponent(created.file)}`, {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ status: "Done", version: created.version }),
            });
            assert.equal(conflictRes.status, 409);
            assert.equal((await conflictRes.json()).error, "changed");
        } finally {
            await noVaultSrv.close();
            await vaultSrv.close();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
