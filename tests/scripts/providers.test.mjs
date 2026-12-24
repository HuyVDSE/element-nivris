/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PROVIDERS, getProvider } from "../../scripts/lib/ai/registry.mjs";
import { composePrompt } from "../../scripts/lib/ai/prompt.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, "../fixtures");
const EXPECTED = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, "expected.json"), "utf-8"));

function runParserOnFixture(provider, fixtureName) {
    const raw = fs.readFileSync(path.join(FIXTURES_DIR, `${fixtureName}.jsonl`), "utf-8");
    const parser = provider.createParser();
    const events = [];
    for (const line of raw.split(/\r?\n/)) {
        if (!line) continue;
        events.push(...parser.push(line));
    }
    events.push(...parser.end({ code: 0, stderr: "" }));
    return events;
}

describe("registry", () => {
    it("exports claude, codex, antigravity in exact order", () => {
        assert.deepEqual(
            PROVIDERS.map((p) => p.id),
            ["claude", "codex", "antigravity"],
        );
        assert.equal(getProvider("claude")?.label, "Claude");
        assert.equal(getProvider("codex")?.label, "Codex");
        assert.equal(getProvider("antigravity")?.label, "Antigravity");
        assert.equal(getProvider("unknown"), undefined);
    });

    it("declares expected capabilities", () => {
        assert.deepEqual(getProvider("claude").capabilities, {
            streaming: true,
            folderRead: false,
            ephemeral: true,
            threadAgent: true,
        });
        assert.deepEqual(getProvider("codex").capabilities, {
            streaming: false,
            folderRead: false,
            ephemeral: true,
        });
        assert.deepEqual(getProvider("antigravity").capabilities, {
            streaming: true,
            folderRead: true,
            ephemeral: false,
        });
    });
});

describe("prompt composition", () => {
    it("formats system and messages in Vietnamese template", () => {
        const out = composePrompt({
            system: "Bạn là trợ lý.",
            messages: [
                { role: "user", content: "Chào bạn" },
                { role: "assistant", content: "Xin chào!" },
                { role: "user", content: "Tóm tắt giúp mình" },
            ],
        });
        assert.equal(
            out,
            [
                "# HƯỚNG DẪN",
                "Bạn là trợ lý.",
                "",
                "# HỘI THOẠI",
                "Người dùng: Chào bạn",
                "Trợ lý: Xin chào!",
                "Người dùng: Tóm tắt giúp mình",
                "",
                'Hãy trả lời lượt "Người dùng" cuối cùng.',
            ].join("\n"),
        );
    });
});

describe("fixture parsing", () => {
    for (const [fixtureName, expectedEvents] of Object.entries(EXPECTED)) {
        const providerId = fixtureName.split("-")[0];
        it(`parses ${fixtureName}.jsonl`, () => {
            const provider = getProvider(providerId);
            assert.ok(provider, `missing provider ${providerId}`);
            const events = runParserOnFixture(provider, fixtureName);
            assert.deepEqual(events, expectedEvents);
        });
    }

    it("ignores non-JSON lines and unknown events", () => {
        for (const provider of PROVIDERS) {
            const parser = provider.createParser();
            assert.deepEqual(parser.push("not json at all"), []);
            assert.deepEqual(parser.push("{broken"), []);
            assert.deepEqual(parser.push(JSON.stringify({ type: "something_unknown" })), []);
        }
    });

    it("emits error with last 500 chars of stderr when ending without terminal event", () => {
        const longStderr = "x".repeat(600) + "TAIL_ERR";
        for (const provider of PROVIDERS) {
            const parser = provider.createParser();
            const endEvents = parser.end({ code: 1, stderr: longStderr });
            assert.equal(endEvents.length, 1);
            assert.equal(endEvents[0].type, "error");
            assert.equal(endEvents[0].message.length, 500);
            assert.ok(endEvents[0].message.endsWith("TAIL_ERR"));
            // Second end() returns empty
            assert.deepEqual(parser.end({ code: 1, stderr: "again" }), []);
        }
    });

    it("emits fallback error message when stderr is empty and process exited without result", () => {
        const claude = getProvider("claude");
        const parser = claude.createParser();
        assert.deepEqual(parser.end({ code: 2, stderr: "   " }), [
            { type: "error", message: "Claude kết thúc mà không trả lời (mã 2)." },
        ]);
    });

    it("turns empty done text into error", () => {
        const claude = getProvider("claude").createParser();
        assert.deepEqual(
            claude.push(JSON.stringify({ type: "result", is_error: false, result: "" })),
            [{ type: "error", message: "Claude không trả về nội dung." }],
        );

        const codex = getProvider("codex").createParser();
        assert.deepEqual(
            codex.push(JSON.stringify({ type: "turn.completed" })),
            [{ type: "error", message: "Codex không trả về nội dung." }],
        );

        const agy = getProvider("antigravity").createParser();
        assert.deepEqual(
            agy.push(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "   \n" } })),
            [{ type: "error", message: "Antigravity không trả về nội dung." }],
        );
    });

    it("codex uses remembered top-level error on end if turn.failed never arrived", () => {
        const parser = getProvider("codex").createParser();
        assert.deepEqual(parser.push(JSON.stringify({ type: "error", message: "rate limited" })), []);
        assert.deepEqual(parser.end({ code: 1, stderr: "some stderr" }), [
            { type: "error", message: "rate limited" },
        ]);
    });

    it("antigravity handles non-SUCCESS status without string error", () => {
        const parser = getProvider("antigravity").createParser();
        assert.deepEqual(
            parser.push(JSON.stringify({ event: "result", result: { status: "CANCELLED" } })),
            [{ type: "error", message: "Antigravity báo lỗi: CANCELLED" }],
        );
    });
});

describe("buildRun arguments and stdin", () => {
    const samplePrompt = "UNIQUE_PROMPT_MARKER_12345";

    it("never puts prompt in args for any adapter", () => {
        for (const provider of PROVIDERS) {
            const { args, stdin } = provider.buildRun({ prompt: samplePrompt, model: "", folder: null });
            assert.ok(!args.some((a) => a.includes(samplePrompt)), `${provider.id} leaked prompt into args`);
            assert.ok(stdin.includes(samplePrompt), `${provider.id} missing prompt in stdin`);
        }
    });

    it("claude without folder has --tools immediately before empty string", () => {
        const { args, stdin } = getProvider("claude").buildRun({
            prompt: samplePrompt,
            model: "sonnet",
            folder: null,
        });
        const idx = args.indexOf("--tools");
        assert.ok(idx >= 0);
        assert.equal(args[idx + 1], "");
        assert.equal(args[args.length - 2], "--model");
        assert.equal(args[args.length - 1], "sonnet");
        assert.equal(stdin, samplePrompt);
    });

    it("claude with folder enables Read,Grep,Glob and disallows .env*", () => {
        const { args } = getProvider("claude").buildRun({
            prompt: samplePrompt,
            model: "",
            folder: { path: "/repo", secretFiles: [] },
        });
        const idx = args.indexOf("--tools");
        assert.equal(args[idx + 1], "Read,Grep,Glob");
        assert.equal(args[args.indexOf("--allowedTools") + 1], "Read,Grep,Glob");
        assert.equal(args[args.indexOf("--disallowedTools") + 1], "Read(**/.env*)");
        assert.ok(!args.includes("--model"));
    });

    it("codex puts --model before trailing dash and throws with folder", () => {
        const codex = getProvider("codex");
        const { args, stdin } = codex.buildRun({ prompt: samplePrompt, model: "o3", folder: null });
        assert.equal(args[args.length - 1], "-");
        assert.equal(args[args.length - 3], "--model");
        assert.equal(args[args.length - 2], "o3");
        assert.equal(stdin, samplePrompt);

        assert.throws(() => {
            codex.buildRun({ prompt: samplePrompt, model: "", folder: { path: "/repo", secretFiles: [] } });
        });
    });

    it("antigravity settings deny read_file(*) without folder and specific secretFiles with folder", () => {
        const agy = getProvider("antigravity");

        const noFolder = agy.buildRun({ prompt: samplePrompt, model: "", folder: null });
        const settings1 = JSON.parse(noFolder.args[noFolder.args.indexOf("--settings") + 1]);
        assert.ok(settings1.permissions.deny.includes("read_file(*)"));
        assert.ok(settings1.permissions.deny.includes("write_file(*)"));
        assert.ok(settings1.permissions.deny.includes("command(*)"));
        assert.equal(noFolder.stdin, JSON.stringify({ event: "user", message: { content: samplePrompt } }) + "\n");

        const withFolder = agy.buildRun({
            prompt: samplePrompt,
            model: "gemini-pro",
            folder: { path: "D:\\repo", secretFiles: ["D:\\repo\\.env", "D:\\repo\\sub\\.env.local"] },
        });
        const settings2 = JSON.parse(withFolder.args[withFolder.args.indexOf("--settings") + 1]);
        assert.ok(!settings2.permissions.deny.includes("read_file(*)"));
        assert.ok(settings2.permissions.deny.includes("read_file(D:/repo/.env)"));
        assert.ok(settings2.permissions.deny.includes("read_file(D:/repo/sub/.env.local)"));
        assert.equal(withFolder.args[withFolder.args.length - 2], "--model");
        assert.equal(withFolder.args[withFolder.args.length - 1], "gemini-pro");
    });
});
