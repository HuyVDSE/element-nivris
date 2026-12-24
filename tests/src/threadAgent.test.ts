/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import type { AiProviderInfo, ThreadAgentEvent } from "../../src/nivris/helperClient.ts";
import type { AssistantChatMessage } from "../../src/nivris/NivrisAssistant.ts";
import type { StoredNivrisMessage } from "../../src/nivris/NivrisMessageDb.ts";
import {
    agentUndecided,
    askThreadAgent,
    mayHaveAgentData,
    type AgentTurnRequest,
    type AskThreadAgentDeps,
} from "../../src/nivris/threadAgent.ts";
import { loadAgentState } from "../../src/nivris/threadAgentStore.ts";
import {
    buildThreadRead,
    describeContent,
    extractFile,
    type ThreadFile,
    type ThreadRead,
} from "../../src/nivris/threadContext.ts";

const msg = (id: string, body: string, ts: number): StoredNivrisMessage => ({
    id,
    roomId: "!r:example.org",
    roomName: "Chung",
    sender: "@an:example.org",
    senderName: "An",
    ts,
    body,
    threadRootId: "$0",
});

const IMAGE: ThreadFile = { eventId: "$1", name: "man-hinh.png", size: 10, mime: "image/png", url: "mxc://x/1", encrypted: null };

function makeRead(messages: StoredNivrisMessage[], over: Partial<ThreadRead> = {}): ThreadRead {
    return {
        roomId: "!r:example.org",
        rootId: "$0",
        roomName: "Chung",
        title: "gốc",
        messages,
        total: messages.length,
        undecryptable: 0,
        omitted: 0,
        truncated: 0,
        attachments: 0,
        historyComplete: true,
        ...over,
    };
}

/** A thread, a chat and a fake Claude that together behave like the dialog does. */
class Rig {
    read = makeRead([msg("$0", "gốc", 1), msg("$1", "ý một", 2)]);
    calls: AgentTurnRequest[] = [];
    chat: AssistantChatMessage[] = [];
    reply: (req: AgentTurnRequest) => Promise<string> = async () => "trả lời";
    events: ThreadAgentEvent[] = [];
    data = new Map<string, string>();
    storage = {
        getItem: (k: string) => this.data.get(k) ?? null,
        setItem: (k: string, v: string) => void this.data.set(k, v),
    };
    files: AskThreadAgentDeps["prepareFiles"] = async () => ({ paths: new Map(), failed: [] });
    private sessions = 0;

    async ask(question: string, signal?: AbortSignal) {
        const result = await askThreadAgent(
            question,
            this.chat,
            {
                read: async () => this.read,
                cards: async () => null,
                prepareFiles: (f, s) => this.files(f, s),
                run: async (req) => {
                    this.calls.push(req);
                    req.onEvent({ type: "session", id: req.sessionId ?? `s${++this.sessions}` });
                    this.events.forEach((e) => req.onEvent(e));
                    return this.reply(req);
                },
                storage: this.storage,
                now: () => 1000,
                myName: "Bình",
            },
            { folders: ["du-an"], signal },
        );
        this.chat.push(
            { role: "user", content: question, ts: this.chat.length },
            { role: "assistant", content: result.answer, ts: this.chat.length + 1, agentSession: result.agentSession },
        );
        return result;
    }

    get last(): AgentTurnRequest {
        return this.calls.at(-1)!;
    }
}

let rig: Rig;
beforeEach(() => {
    rig = new Rig();
});

describe("askThreadAgent", () => {
    it("sends the whole thread once, then only the new question", async () => {
        await rig.ask("câu một");
        assert.equal(rig.last.sessionId, undefined);
        assert.match(rig.last.prompt, /QUY TẮC/);
        assert.match(rig.last.prompt, /\[#1\].*gốc[\s\S]*\[#2\].*ý một/);
        await rig.ask("câu hai");
        assert.equal(rig.last.sessionId, "s1");
        assert.doesNotMatch(rig.last.prompt, /ý một|QUY TẮC|câu một/);
        assert.match(rig.last.prompt, /câu hai/);
    });

    it("sends new, edited and deleted messages, and keeps every number stable", async () => {
        rig.read = makeRead([msg("$0", "gốc", 1), msg("$1", "ý một", 2), msg("$2", "ý hai", 3)]);
        await rig.ask("a");
        rig.read = makeRead([msg("$0", "gốc", 1), msg("$2", "ý hai sửa", 3), msg("$3", "ý ba", 4)]);
        rig.reply = async () => "Theo [#3] và [#4], không còn [#2].";
        const res = await rig.ask("b");
        assert.match(rig.last.prompt, /TIN MỚI[^\n]*\n\[#4\].*ý ba/);
        assert.match(rig.last.prompt, /TIN ĐÃ THAY ĐỔI[^\n]*\n\[#3\].*ý hai sửa/);
        assert.match(rig.last.prompt, /TIN ĐÃ BỊ XÓA: \[#2\]/);
        assert.deepEqual(res.cited.map((c) => c.id), ["$2", "$3"]);
        assert.equal(res.answer, "Theo [[1]] và [[2]], không còn .");
    });

    it("does not call a message deleted when the thread was only partly read", async () => {
        await rig.ask("a");
        rig.read = makeRead([msg("$0", "gốc", 1)], { omitted: 1, total: 2 });
        await rig.ask("b");
        assert.doesNotMatch(rig.last.prompt, /BỊ XÓA/);
    });

    it("rebuilds once when the session is gone, and says so", async () => {
        await rig.ask("câu một");
        rig.reply = async (req) => {
            if (req.sessionId) throw Object.assign(new Error("mất"), { code: "session-lost" });
            return "ổn";
        };
        const res = await rig.ask("câu hai");
        assert.equal(rig.calls.length, 3);
        assert.match(rig.last.prompt, /ý một/);
        assert.match(rig.last.prompt, /Người dùng: câu một/);
        assert.match(res.notice ?? "", /nối lại/);
        assert.equal(res.agentSession, "s2");
    });

    it("starts over after a stopped or failed turn", async () => {
        await rig.ask("a");
        rig.reply = async () => {
            throw new Error("hỏng");
        };
        await assert.rejects(rig.ask("b"), /hỏng/);
        assert.equal(loadAgentState(rig.storage, "$0"), null);

        const ac = new AbortController();
        rig.reply = async () => {
            ac.abort();
            return "muộn";
        };
        await rig.ask("c", ac.signal);
        assert.equal(loadAgentState(rig.storage, "$0"), null);
        rig.reply = async () => "ổn";
        await rig.ask("d");
        assert.equal(rig.last.sessionId, undefined);
    });

    it("starts over when another CLI answered in between, or the chat was cleared", async () => {
        await rig.ask("a");
        rig.chat.push({ role: "user", content: "x", ts: 9 }, { role: "assistant", content: "từ Codex", ts: 10 });
        await rig.ask("b");
        assert.equal(rig.last.sessionId, undefined);
        assert.match(rig.last.prompt, /từ Codex/);
        rig.chat = [];
        await rig.ask("c");
        assert.equal(rig.last.sessionId, undefined);
    });

    it("points Claude at downloaded files and lists only what it really opened", async () => {
        const { body } = describeContent({ msgtype: "m.image", body: "man-hinh.png" }, null);
        rig.read = makeRead([msg("$0", "gốc", 1), msg("$1", body, 2)], {
            attachments: 2,
            files: [IMAGE, { ...IMAGE, eventId: "$9", name: "phim.mp4" }],
        });
        rig.files = async (files) => ({
            paths: new Map([["$1", "C:\\w\\files\\ab12.png"]]),
            failed: [{ file: files[1], reason: "loại file chưa hỗ trợ" }],
        });
        rig.events = [
            { type: "tool", id: "1", tool: "Read", scope: "thread", label: "ab12.png" },
            { type: "tool_result", id: "1", ok: true },
            { type: "tool", id: "2", tool: "Read", scope: "folder", label: "du-an/.env" },
            { type: "tool_result", id: "2", ok: false },
            { type: "tool", id: "3", tool: "Grep", scope: "folder", label: "du-an" },
            { type: "tool_result", id: "3", ok: true },
        ];
        const res = await rig.ask("a");
        assert.match(rig.last.prompt, /\[ảnh: man-hinh\.png, mở bằng Read: C:\\w\\files\\ab12\.png\]/);
        assert.match(rig.last.prompt, /chưa xem được 1 ảnh/);
        assert.deepEqual(res.opened, ["man-hinh.png"]);
        assert.match(res.notice ?? "", /phim\.mp4/);
    });

    it("survives damaged saved state", async () => {
        rig.data.set("mx_nivris_thread_agents", '{"$0":{"sessionId":1},"x":null}');
        await rig.ask("a");
        assert.equal(rig.last.sessionId, undefined);
    });
});

describe("attachment details", () => {
    it("reads plain and encrypted attachments, and ignores malformed ones", () => {
        const plain = extractFile("$a", { msgtype: "m.file", body: "a.pdf", url: "mxc://x/a", info: { size: 5 } });
        assert.deepEqual(plain, { eventId: "$a", name: "a.pdf", size: 5, mime: "", url: "mxc://x/a", encrypted: null });
        const enc = { url: "mxc://x/b", iv: "iv", key: { k: "k" }, hashes: { sha256: "h" } };
        assert.deepEqual(extractFile("$b", { msgtype: "m.image", body: "b.png", file: enc })?.encrypted, {
            key: "k",
            iv: "iv",
            sha256: "h",
        });
        assert.equal(extractFile("$c", { msgtype: "m.image", body: "c", file: { url: "mxc://x/c" } }), null);
        assert.equal(extractFile("$d", { msgtype: "m.text", body: "d" }), null);
    });

    it("lists files of the messages that were kept", () => {
        const read = buildThreadRead({
            roomId: "!r:example.org",
            rootId: "$1",
            roomName: "Chung",
            historyComplete: true,
            items: [{ record: msg("$1", "x", 1), attachment: true, file: IMAGE, decryptionFailed: false }],
        });
        assert.deepEqual(read.files, [IMAGE]);
    });
});

describe("dialog decisions", () => {
    const provider = (id: AiProviderInfo["id"], threadAgent?: boolean): AiProviderInfo => ({
        id,
        label: id,
        installed: true,
        version: null,
        capabilities: { streaming: true, folderRead: false, ephemeral: true, threadAgent },
    });

    it("holds a Claude question until the helper has said what Claude can do", () => {
        assert.equal(agentUndecided("claude", null, null), true);
        assert.equal(agentUndecided("claude", [provider("claude", true)], null), false);
        // Helper không trả lời thì vẫn cho gửi, để người dùng thấy lỗi thật.
        assert.equal(agentUndecided("claude", null, "lỗi"), false);
        assert.equal(agentUndecided("codex", null, null), false);
        assert.equal(agentUndecided("api", null, null), false);
    });

    it("clears data on disk whichever provider is picked now", () => {
        const reply: AssistantChatMessage = { role: "assistant", content: "x", ts: 1 };
        assert.equal(mayHaveAgentData([provider("codex"), provider("claude", true)], [reply]), true);
        assert.equal(mayHaveAgentData(null, [{ ...reply, agentSession: "s" }]), true);
        assert.equal(mayHaveAgentData(null, [reply]), false);
        assert.equal(mayHaveAgentData([provider("claude")], [reply]), false);
    });
});
