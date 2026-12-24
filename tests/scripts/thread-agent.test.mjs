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
import os from "node:os";
import path from "node:path";

import claude from "../../scripts/lib/ai/providers/claude.mjs";
import { createAiRoutes } from "../../scripts/lib/ai/routes.mjs";
import { buildThreadSettings, createDescriber, toRulePath } from "../../scripts/lib/ai/thread-agent.mjs";
import { createThreadStore } from "../../scripts/lib/ai/thread-store.mjs";
import { buildClaudeCodeUrl, openUrl } from "../../scripts/lib/ai/open-claude.mjs";

const KEY = "a".repeat(64);
const KEY2 = "b".repeat(64);
const SID = "11111111-2222-4333-8444-555555555555";

let tmp;
beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nivris-thread-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function mkdir(...parts) {
    const dir = path.join(tmp, ...parts);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

async function withServer(opts, fn) {
    const calls = [];
    const opened = [];
    const runner = {
        canAccept: () => true,
        async run(o) {
            calls.push(o);
            for (const line of opts.lines ?? [{ type: "result", is_error: false, result: "xong" }]) {
                for (const ev of o.parser.push(JSON.stringify(line))) o.onEvent(ev);
            }
        },
    };
    const handler = createAiRoutes({
        config: { ai: { folders: opts.folders ?? [] } },
        workDir: path.join(tmp, "work"),
        claudeDir: path.join(tmp, "claude"),
        runner,
        locateExe: () => process.execPath,
        openUrl: async (u) => {
            opened.push(u);
        },
    });
    const server = http.createServer((req, res) => void handler(req, res));
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = async (route, body) => {
        const res = await fetch(base + route, { method: "POST", body: JSON.stringify(body) });
        const text = await res.text();
        return { status: res.status, text, events: text.trim().split("\n").map((l) => JSON.parse(l)) };
    };
    try {
        await fn({ post, calls, opened, base });
    } finally {
        await new Promise((r) => server.close(r));
    }
}

const ask = (extra) => ({ provider: "claude", key: KEY, prompt: "câu hỏi", folders: [], ...extra });

describe("claude thread run", () => {
    const run = (extra) =>
        claude.buildThreadRun({ prompt: "p", sessionId: SID, resume: false, settingsPath: "s.json", dirs: [], ...extra });

    it("is locked to three read-only tools and ignores user configuration", () => {
        const { args, stdin } = run({ dirs: ["D:\\a", "D:\\b"], model: "opus" });
        const after = (flag) => args[args.indexOf(flag) + 1];
        assert.equal(after("--tools"), "Read,Grep,Glob");
        assert.equal(after("--permission-mode"), "dontAsk");
        assert.equal(after("--setting-sources"), "");
        assert.equal(after("--settings"), "s.json");
        assert.equal(after("--model"), "opus");
        assert.ok(args.includes("--strict-mcp-config"));
        assert.ok(!args.includes("--no-session-persistence"));
        assert.deepEqual(args.filter((_, i) => args[i - 1] === "--add-dir"), ["D:\\a", "D:\\b"]);
        assert.equal(stdin, "p");
    });

    it("starts with --session-id and continues with --resume", () => {
        const first = run().args;
        const next = run({ resume: true }).args;
        assert.equal(first[first.indexOf("--session-id") + 1], SID);
        assert.ok(!first.includes("--resume"));
        assert.equal(next[next.indexOf("--resume") + 1], SID);
        assert.ok(!next.includes("--session-id"));
    });

    it("reports tools and recognises a lost session", () => {
        const parser = claude.createThreadParser({ describe: () => ({ scope: "folder", label: "x/a.md" }) });
        const use = { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: {} }] } };
        const denied = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true }] } };
        assert.deepEqual(parser.push(JSON.stringify(use)), [
            { type: "tool", id: "t1", tool: "Read", scope: "folder", label: "x/a.md" },
        ]);
        assert.deepEqual(parser.push(JSON.stringify(denied)), [{ type: "tool_result", id: "t1", ok: false }]);
        // Thông báo quyền của hệ thống có message là chuỗi, không phải đối tượng.
        assert.deepEqual(parser.push(JSON.stringify({ type: "system", message: "denied" })), []);
        const lost = { type: "result", is_error: true, errors: ["No conversation found with session ID: x"] };
        assert.equal(parser.push(JSON.stringify(lost))[0].code, "session-lost");
    });
});

describe("thread permissions", () => {
    it("denies .env everywhere, including upper case and symlinks", (t) => {
        const proj = mkdir("proj", "sub");
        const root = path.dirname(proj);
        fs.writeFileSync(path.join(root, ".env"), "x");
        fs.writeFileSync(path.join(proj, ".ENV.local"), "x");
        let linked = true;
        try {
            fs.symlinkSync(path.join(root, ".env"), path.join(proj, "ghi-chu.txt"));
        } catch {
            linked = false;
            t.diagnostic("máy này không cho tạo symlink");
        }
        const { allow, deny } = buildThreadSettings({ threadDir: "C:\\w\\t1", folders: [{ name: "p", path: root }] })
            .permissions;
        assert.deepEqual(allow, ["Read(//c/w/t1/**)", `Read(${toRulePath(root)}/**)`]);
        assert.ok(deny.includes("Read(**/.env*)"));
        assert.ok(deny.includes(`Read(${toRulePath(root)}/**/.env*)`));
        assert.ok(deny.includes(`Read(${toRulePath(proj)}/.ENV.local)`));
        if (linked) assert.ok(deny.includes(`Read(${toRulePath(proj)}/ghi-chu.txt)`));
    });

    it("refuses a path whose characters would change the meaning of a rule", () => {
        assert.throws(() => buildThreadSettings({ threadDir: "C:\\w", folders: [{ name: "p", path: "D:\\a (b)" }] }));
    });

    it("names files the way the user knows them", () => {
        const folder = mkdir("proj");
        const threadDir = mkdir("t");
        const d = createDescriber({ threadDir, folders: [{ name: "du-an", path: folder }] });
        assert.deepEqual(d("Read", { file_path: path.join(folder, "a", "b.md") }), { scope: "folder", label: "du-an/a/b.md" });
        assert.deepEqual(d("Grep", { path: folder }), { scope: "folder", label: "du-an" });
        assert.deepEqual(d("Read", { file_path: path.join(threadDir, "files", "x.png") }), { scope: "thread", label: "x.png" });
        assert.equal(d("Read", { file_path: path.join(tmp, "ngoai.txt") }).scope, "other");
    });
});

describe("thread routes", () => {
    it("runs in the thread's own folder, then resumes the session it created", async () => {
        const proj = mkdir("proj");
        await withServer({ folders: [{ name: "du-an", path: proj }] }, async ({ post, calls }) => {
            const first = await post("/ai/thread/ask", ask({ folders: ["du-an"] }));
            assert.equal(first.events[0].type, "session");
            assert.equal(first.events.at(-1).text, "xong");
            const second = await post("/ai/thread/ask", ask({ sessionId: first.events[0].id }));
            assert.equal(second.events[0].id, first.events[0].id);
            assert.ok(calls[0].args.includes("--session-id"));
            assert.ok(calls[1].args.includes("--resume"));
            assert.equal(calls[0].cwd, calls[1].cwd);
            assert.equal(calls[0].timeoutMs, 600000);
            assert.equal(calls[0].args[calls[0].args.indexOf("--add-dir") + 1], proj);
            assert.ok(!calls[1].args.includes("--add-dir"));

            // Phiên của thread này không dùng được cho thread khác.
            const other = await post("/ai/thread/ask", ask({ key: KEY2, sessionId: first.events[0].id }));
            assert.equal(other.status, 410);
            assert.equal(other.events[0].error, "session-lost");
        });
    });

    it("blocks an .env created between two turns", async () => {
        const proj = mkdir("proj");
        await withServer({ folders: [{ name: "du-an", path: proj }] }, async ({ post, calls }) => {
            const denies = () => fs.readFileSync(calls.at(-1).args[calls.at(-1).args.indexOf("--settings") + 1], "utf-8");
            const first = await post("/ai/thread/ask", ask({ folders: ["du-an"] }));
            assert.ok(!denies().includes("/.env.moi"));
            fs.writeFileSync(path.join(proj, ".env.moi"), "x");
            await post("/ai/thread/ask", ask({ folders: ["du-an"], sessionId: first.events[0].id }));
            assert.ok(denies().includes("/.env.moi"));
        });
    });

    it("rejects bad input, and names the folder it cannot use", async () => {
        await withServer({ folders: [{ name: "mat-roi", path: path.join(tmp, "khong-co") }] }, async ({ post, calls }) => {
            assert.equal((await post("/ai/thread/ask", ask({ key: "../x" }))).status, 400);
            assert.equal((await post("/ai/thread/ask", ask({ provider: "codex" }))).status, 400);
            assert.equal((await post("/ai/thread/ask", ask({ sessionId: "--help" }))).status, 400);
            assert.equal((await post("/ai/thread/clear", { key: "../x" })).status, 400);
            for (const name of ["mat-roi", "la-hoac"]) {
                const res = await post("/ai/thread/ask", ask({ folders: [name] }));
                assert.equal(res.status, 400);
                assert.match(res.events[0].message, new RegExp(name));
            }
            assert.equal(calls.length, 0);
        });
    });

    it("clear removes only transcripts the helper created", async () => {
        await withServer({}, async ({ post, calls }) => {
            const { events } = await post("/ai/thread/ask", ask());
            const project = mkdir("claude", "projects", "p");
            const mine = path.join(project, `${events[0].id}.jsonl`);
            const theirs = path.join(project, `${SID}.jsonl`);
            fs.writeFileSync(mine, "x");
            fs.writeFileSync(theirs, "x");
            const own = mkdir("claude", "projects", `C--work-threads-${KEY.slice(0, 32)}`);
            fs.writeFileSync(path.join(own, `${events[0].id}.jsonl`), "x");
            assert.equal((await post("/ai/thread/clear", { key: KEY })).status, 200);
            assert.ok(!fs.existsSync(own));
            assert.ok(!fs.existsSync(mine));
            assert.ok(fs.existsSync(theirs));
            assert.ok(!fs.existsSync(calls[0].cwd));
        });
    });
});

describe("thread store sweep", () => {
    it("drops threads unused for 30 days and keeps the rest", () => {
        let now = 1_000;
        const store = createThreadStore({ workDir: tmp, claudeDir: path.join(tmp, "claude"), now: () => now });
        const old = store.dir(KEY);
        now += 20 * 86400_000;
        const recent = store.dir(KEY2);
        now += 11 * 86400_000;
        store.sweep();
        assert.ok(!fs.existsSync(old));
        assert.ok(fs.existsSync(recent));
    });

    it("runs when the helper starts, without waiting for a question", () => {
        const workDir = path.join(tmp, "work");
        const claudeDir = path.join(tmp, "claude");
        const before = Date.now() - 31 * 86400_000;
        const old = createThreadStore({ workDir, claudeDir, now: () => before }).dir(KEY);
        const recent = createThreadStore({ workDir, claudeDir }).dir(KEY2);
        createAiRoutes({ workDir, claudeDir });
        assert.ok(!fs.existsSync(old));
        assert.ok(fs.existsSync(recent));
    });
});

describe("thread store clear", () => {
    it("waits for a Claude that was just stopped to let go of the folder", async () => {
        const store = createThreadStore({ workDir: tmp, claudeDir: path.join(tmp, "claude") });
        const dir = store.dir(KEY);
        // Windows không cho xóa thư mục đang là thư mục làm việc của một tiến trình còn sống.
        const child = spawn(process.execPath, ["-e", "console.log(1); setTimeout(() => {}, 500)"], { cwd: dir });
        const exited = new Promise((r) => child.once("exit", r));
        await new Promise((r) => child.stdout.once("data", r));
        store.clear(KEY);
        assert.ok(!fs.existsSync(dir));
        await exited;
    });
});

describe("open in Claude Code", () => {
    const base = { roomId: "!abc:team.example.org", rootId: "$Ev_1-x" };

    it("prefills the thread link, the question and a Windows folder", () => {
        const url = buildClaudeCodeUrl({ ...base, question: "a & b?", folder: "D:\\du an" });
        assert.ok(url.startsWith("claude://code/new?"));
        const q = new URL(url).searchParams;
        assert.equal(q.get("q"), "https://matrix.to/#/!abc:team.example.org/$Ev_1-x?via=team.example.org\n\na & b?");
        assert.equal(q.get("folder"), "D:\\du an");
    });

    it("shortens a very long question, even one made of emoji", () => {
        const url = buildClaudeCodeUrl({ ...base, question: "😀ệ".repeat(9000) });
        assert.ok(url.length <= 8000);
        assert.ok(new URL(url).searchParams.get("q").length < 14000);
    });

    it("rejects ids that are not Matrix ids", async () => {
        assert.throws(() => buildClaudeCodeUrl({ ...base, roomId: "x&folder=C" }));
        await withServer({}, async ({ post, opened }) => {
            assert.equal((await post("/ai/open-claude", { roomId: "x", rootId: "y" })).status, 400);
            assert.equal((await post("/ai/open-claude", { ...base, question: "" })).status, 200);
            assert.equal(opened.length, 1);
        });
    });

    it("opens through rundll32 without a shell", async () => {
        let seen;
        const run = (cmd, args, o) => {
            seen = { cmd, args, shell: o.shell };
            return { on: (ev, cb) => ev === "close" && cb(0) };
        };
        await openUrl("claude://code/new?q=a&b", { platform: "win32", run });
        assert.deepEqual(seen, { cmd: "rundll32", args: ["url.dll,FileProtocolHandler", "claude://code/new?q=a&b"], shell: false });
    });
});
