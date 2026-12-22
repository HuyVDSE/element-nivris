/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createRunner, defaultKillTree } from "../../scripts/lib/ai/runner.mjs";
import { findSecretFiles } from "../../scripts/lib/ai/folders.mjs";
import { getProvider } from "../../scripts/lib/ai/registry.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_CLI = path.join(__dirname, "fake-cli.mjs");
const claude = getProvider("claude");

describe("runner", () => {
    it("ends with a single done when the CLI answers but never exits", async () => {
        const runner = createRunner({ timeoutMs: 5000, lingerMs: 50 });
        const events = [];
        const started = Date.now();
        await runner.run({
            exe: process.execPath,
            args: [FAKE_CLI, "linger"],
            stdin: "x",
            cwd: os.tmpdir(),
            parser: claude.createParser(),
            onEvent: (ev) => events.push(ev),
        });
        assert.deepEqual(events.filter((ev) => ev.type !== "delta"), [{ type: "done", text: "xong" }]);
        assert.ok(Date.now() - started < 4000);
    });

    it("decodes Vietnamese UTF-8 split across chunks", async () => {
        const runner = createRunner({ timeoutMs: 5000 });
        const events = [];
        await runner.run({
            exe: process.execPath,
            args: [FAKE_CLI, "split-utf8"],
            stdin: "chào",
            cwd: os.tmpdir(),
            parser: claude.createParser(),
            onEvent: (ev) => events.push(ev),
        });
        assert.deepEqual(events, [
            { type: "delta", text: "Xin chào tiếng Việt có dấu: đĐ ăâêôơư" },
            { type: "done", text: "Xin chào tiếng Việt có dấu: đĐ ăâêôơư" },
        ]);
    });

    it("reports stderr when process exits with code 1", async () => {
        const runner = createRunner({ timeoutMs: 5000 });
        const events = [];
        await runner.run({
            exe: process.execPath,
            args: [FAKE_CLI, "exit1"],
            stdin: "test",
            cwd: os.tmpdir(),
            parser: claude.createParser(),
            onEvent: (ev) => events.push(ev),
        });
        assert.equal(events.length, 1);
        assert.equal(events[0].type, "error");
        assert.ok(events[0].message.includes("Lỗi đăng nhập giả lập"));
    });

    it("kills hanging process on timeout and emits timeout error", async () => {
        let killedPid = null;
        const runner = createRunner({
            timeoutMs: 150,
            killTree: (pid) => {
                killedPid = pid;
                try {
                    process.kill(pid, "SIGKILL");
                } catch {
                    // đã thoát
                }
            },
        });
        const events = [];
        await runner.run({
            exe: process.execPath,
            args: [FAKE_CLI, "hang"],
            stdin: "test",
            cwd: os.tmpdir(),
            parser: claude.createParser(),
            onEvent: (ev) => events.push(ev),
        });
        assert.ok(killedPid !== null);
        assert.deepEqual(events, [{ type: "error", message: "Quá 5 phút chưa xong, đã dừng." }]);
    });

    it("aborts both running and queued tasks without emitting events", async () => {
        const killed = [];
        const runner = createRunner({
            maxConcurrent: 1,
            timeoutMs: 5000,
            killTree: (pid) => {
                killed.push(pid);
                try {
                    process.kill(pid, "SIGKILL");
                } catch {
                    // đã thoát
                }
            },
        });

        const acRunning = new AbortController();
        const acQueued = new AbortController();
        const runningEvents = [];
        const queuedEvents = [];

        const p1 = runner.run({
            exe: process.execPath,
            args: [FAKE_CLI, "hang"],
            stdin: "",
            cwd: os.tmpdir(),
            parser: claude.createParser(),
            signal: acRunning.signal,
            onEvent: (ev) => runningEvents.push(ev),
        });

        const p2 = runner.run({
            exe: process.execPath,
            args: [FAKE_CLI, "ok"],
            stdin: "",
            cwd: os.tmpdir(),
            parser: claude.createParser(),
            signal: acQueued.signal,
            onEvent: (ev) => queuedEvents.push(ev),
        });

        // Hủy lượt đang chờ trước, sau đó hủy lượt đang chạy.
        acQueued.abort();
        await p2;
        assert.deepEqual(queuedEvents, []);

        await new Promise((r) => setTimeout(r, 80));
        acRunning.abort();
        await p1;
        assert.ok(killed.length >= 1);
        assert.deepEqual(runningEvents, []);
    });

    it("limits 5 concurrent requests to at most 2 live processes", async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nivris-runner-"));
        const logFile = path.join(tmpDir, "events.log");
        try {
            const runner = createRunner({ maxConcurrent: 2, maxQueued: 30, timeoutMs: 10000 });
            const results = await Promise.all(
                Array.from({ length: 5 }, () => {
                    const evs = [];
                    return runner
                        .run({
                            exe: process.execPath,
                            args: [FAKE_CLI, "concurrency", logFile, "120"],
                            stdin: "hi",
                            cwd: tmpDir,
                            parser: claude.createParser(),
                            onEvent: (ev) => evs.push(ev),
                        })
                        .then(() => evs);
                }),
            );

            for (const evs of results) {
                assert.deepEqual(evs, [{ type: "done", text: "ok" }]);
            }

            const lines = fs.readFileSync(logFile, "utf-8").trim().split(/\r?\n/);
            let active = 0;
            let maxActive = 0;
            for (const line of lines) {
                if (line.startsWith("start:")) active++;
                if (line.startsWith("end:")) active--;
                if (active > maxActive) maxActive = active;
            }
            assert.ok(maxActive <= 2, `expected <= 2 concurrent processes, got ${maxActive}`);
            assert.equal(active, 0);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it("emits error without crashing when executable does not exist", async () => {
        const runner = createRunner({ timeoutMs: 5000 });
        const events = [];
        await runner.run({
            exe: path.join(os.tmpdir(), "non-existent-cli-binary-xyz-99999.exe"),
            args: [],
            stdin: "hello",
            cwd: os.tmpdir(),
            parser: claude.createParser(),
            onEvent: (ev) => events.push(ev),
        });
        assert.equal(events.length, 1);
        assert.equal(events[0].type, "error");
        assert.ok(events[0].message.length > 0);
    });
});

describe("defaultKillTree", () => {
    const failures = {
        "exits with an error": () => spawn(process.execPath, ["-e", "process.exit(1)"], { stdio: "ignore" }),
        "cannot be started": () => spawn(path.join(os.tmpdir(), "no-such-taskkill-xyz.exe"), [], { stdio: "ignore" }),
    };

    for (const [name, spawnKiller] of Object.entries(failures)) {
        it(`still stops the process when taskkill ${name}`, async () => {
            const child = spawn(process.execPath, [FAKE_CLI, "hang"], { stdio: "ignore" });
            const exited = new Promise((r) => child.once("exit", () => r("exited")));
            let timer;
            const stillAlive = new Promise((r) => {
                timer = setTimeout(() => r("alive"), 3000);
            });
            try {
                defaultKillTree(child.pid, { platform: "win32", spawn: spawnKiller });
                assert.equal(await Promise.race([exited, stillAlive]), "exited");
            } finally {
                clearTimeout(timer);
                child.kill("SIGKILL");
            }
        });
    }
});

describe("findSecretFiles", () => {
    it("finds .env* recursively and skips node_modules, .git, .venv, and symlinks", () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nivris-folders-"));
        try {
            fs.writeFileSync(path.join(tmpDir, ".env"), "A=1");
            fs.writeFileSync(path.join(tmpDir, ".env.local"), "B=2");
            fs.writeFileSync(path.join(tmpDir, "normal.txt"), "ok");

            fs.mkdirSync(path.join(tmpDir, "sub"));
            fs.writeFileSync(path.join(tmpDir, "sub", ".env.prod"), "C=3");

            for (const skip of ["node_modules", ".git", ".venv"]) {
                fs.mkdirSync(path.join(tmpDir, skip));
                fs.writeFileSync(path.join(tmpDir, skip, ".env"), "SKIP=1");
            }

            const found = findSecretFiles(tmpDir).map((p) => path.relative(tmpDir, p).replace(/\\/g, "/")).sort();
            assert.deepEqual(found, [".env", ".env.local", "sub/.env.prod"]);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
