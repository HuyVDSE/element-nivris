/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { stopRunningHelper, writeHelperConfig } from "../../scripts/lib/updater-service.mjs";

const HELPER = fileURLToPath(new URL("../../scripts/nivris-update-helper.mjs", import.meta.url));

let tmp;
let children;
beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nivris-stop-"));
    children = [];
});
afterEach(async () => {
    for (const c of children) {
        if (c.exitCode !== null || c.signalCode !== null) continue;
        const gone = new Promise((r) => c.once("exit", r));
        c.kill("SIGKILL");
        await gone;
    }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

function freePort() {
    return new Promise((resolve) => {
        const s = net.createServer().listen(0, "127.0.0.1", () => {
            const { port } = s.address();
            s.close(() => resolve(port));
        });
    });
}

/** Chạy helper thật với một bản Element giả đã vá, để nó không bao giờ đụng tới Element trên máy. */
function startHelper(helperDir) {
    const app = path.join(tmp, "element", "app-1.0.0");
    const resources = process.platform === "darwin" ? "Contents/Resources" : "resources";
    fs.mkdirSync(path.join(app, resources, "webapp", "modules"), { recursive: true });
    fs.writeFileSync(path.join(app, resources, "webapp", "modules", "nivris.js"), "");
    const child = spawn(process.execPath, [HELPER], {
        env: { ...process.env, NIVRIS_HELPER_DIR: helperDir, ELEMENT_APP_PATH: app },
        stdio: "ignore",
        windowsHide: true,
    });
    children.push(child);
    return child;
}

async function statusWith(port, token) {
    for (let i = 0; i < 100; i++) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/status`, { headers: { "X-Nivris-Token": token } });
            await res.text();
            return res.status;
        } catch {
            await new Promise((r) => setTimeout(r, 50));
        }
    }
    return null;
}

describe("stopRunningHelper", () => {
    it("frees the port so a reinstalled helper answers with the new token", async () => {
        const dir = path.join(tmp, "helper");
        const port = await freePort();
        writeHelperConfig(dir, { port, token: "cu", repo: "o/r" });
        startHelper(dir);
        assert.equal(await statusWith(port, "cu"), 200);

        // Trình cài đổi token trước, nên helper cũ không còn nhận token trong file cấu hình.
        writeHelperConfig(dir, { port, token: "moi", repo: "o/r" });
        assert.equal(await stopRunningHelper({ dir, port }), true);

        startHelper(dir);
        assert.equal(await statusWith(port, "moi"), 200);
    });

    it("does nothing when no helper is running, even with a stale pid file", async () => {
        const bystander = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
        children.push(bystander);
        fs.writeFileSync(path.join(tmp, "helper.pid"), String(bystander.pid));
        assert.equal(await stopRunningHelper({ dir: tmp, port: await freePort() }), true);
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(bystander.exitCode, null);
        assert.equal(bystander.signalCode, null);
    });

    it("leaves another program on the port alone", async () => {
        const bystander = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
        children.push(bystander);
        fs.writeFileSync(path.join(tmp, "helper.pid"), String(bystander.pid));
        const server = http.createServer((_req, res) => res.writeHead(404).end());
        await new Promise((r) => server.listen(0, "127.0.0.1", r));
        try {
            await stopRunningHelper({ dir: tmp, port: server.address().port });
            await new Promise((r) => setTimeout(r, 200));
            assert.equal(bystander.signalCode, null);
        } finally {
            server.closeAllConnections();
            await new Promise((r) => server.close(r));
        }
    });

    it("reports a helper it cannot stop", async () => {
        // Không có helper.pid nên không biết phải dừng tiến trình nào.
        const server = http.createServer((_req, res) => res.writeHead(401).end(JSON.stringify({ error: "unauthorized" })));
        await new Promise((r) => server.listen(0, "127.0.0.1", r));
        try {
            assert.equal(await stopRunningHelper({ dir: tmp, port: server.address().port, timeoutMs: 300 }), false);
        } finally {
            server.closeAllConnections();
            await new Promise((r) => server.close(r));
        }
    });
});
