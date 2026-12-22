/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    THREAD_CHATS_KEY,
    loadThreadChat,
    saveThreadChat,
} from "../../src/nivris/threadChatStore.ts";
import type { StorageLike } from "../../src/nivris/threadChatStore.ts";
import type { AssistantChatMessage } from "../../src/nivris/NivrisAssistant.ts";

interface FakeStorage extends StorageLike {
    data: Map<string, string>;
    maxBytes?: number;
    throwOnGet?: boolean;
    throwOnSet?: boolean;
    setCalls: number;
}

function createFakeStorage(opts?: {
    maxBytes?: number;
    throwOnGet?: boolean;
    throwOnSet?: boolean;
}): FakeStorage {
    const data = new Map<string, string>();
    const storage: FakeStorage = {
        data,
        maxBytes: opts?.maxBytes,
        throwOnGet: opts?.throwOnGet,
        throwOnSet: opts?.throwOnSet,
        setCalls: 0,
        getItem(key: string): string | null {
            if (storage.throwOnGet) {
                throw new Error("storage read failed");
            }
            return data.has(key) ? data.get(key)! : null;
        },
        setItem(key: string, value: string): void {
            storage.setCalls += 1;
            if (storage.throwOnSet) {
                throw new Error("storage write failed");
            }
            if (storage.maxBytes !== undefined && value.length > storage.maxBytes) {
                throw new Error("QuotaExceededError");
            }
            data.set(key, value);
        },
    };
    return storage;
}

function makeMessage(index: number, overrides?: Partial<AssistantChatMessage>): AssistantChatMessage {
    return {
        role: index % 2 === 0 ? "user" : "assistant",
        content: `Tin nhắn ${index}`,
        ts: 1_700_000_000_000 + index * 1000,
        ...overrides,
    };
}

describe("threadChatStore", () => {
    it("saves and reloads a thread chat including proposalStates", () => {
        const storage = createFakeStorage();
        const chat: AssistantChatMessage[] = [
            makeMessage(0, { role: "user", content: "Tóm tắt giúp An" }),
            makeMessage(1, {
                role: "assistant",
                content: "Bình đã xác nhận ở phòng Chung.",
                usedCount: 2,
                proposalStates: { 0: "approved" },
            }),
        ];

        const saved = saveThreadChat(storage, "$root1", chat, 1000);
        assert.equal(saved, true);

        const loaded = loadThreadChat(storage, "$root1");
        assert.deepEqual(loaded, chat);
    });

    it("keeps only the last 30 messages when saving 35 messages", () => {
        const storage = createFakeStorage();
        const chat = Array.from({ length: 35 }, (_, i) => makeMessage(i));

        assert.equal(saveThreadChat(storage, "$root1", chat, 1000), true);

        const loaded = loadThreadChat(storage, "$root1");
        assert.equal(loaded.length, 30);
        assert.equal(loaded[0].content, "Tin nhắn 5");
        assert.equal(loaded[29].content, "Tin nhắn 34");
    });

    it("evicts the oldest thread by updatedAt when saving the 21st thread", () => {
        const storage = createFakeStorage();

        for (let i = 1; i <= 20; i++) {
            const ts = i === 7 ? 500 : 1000 + i * 10;
            assert.equal(saveThreadChat(storage, `$root${i}`, [makeMessage(i)], ts), true);
        }

        // Save 21st thread with an older `now` than others to verify the current thread is kept.
        assert.equal(saveThreadChat(storage, "$root21", [makeMessage(21)], 100), true);

        assert.deepEqual(loadThreadChat(storage, "$root7"), []);
        assert.equal(loadThreadChat(storage, "$root21").length, 1);

        for (let i = 1; i <= 20; i++) {
            if (i === 7) continue;
            assert.equal(loadThreadChat(storage, `$root${i}`).length, 1, `expected $root${i} to remain`);
        }
    });

    it("truncates cited[].body to 300 chars without mutating input and strips matches", () => {
        const storage = createFakeStorage();
        const longBody = "a".repeat(5000);
        const citedItem = {
            id: "$ev1",
            roomId: "!r:example.org",
            roomName: "Chung",
            sender: "@an:example.org",
            senderName: "An",
            ts: 1_700_000_001_000,
            body: longBody,
        };
        const matchItem = {
            id: "$ev2",
            roomId: "!r:example.org",
            roomName: "Chung",
            sender: "@binh:example.org",
            senderName: "Bình",
            ts: 1_700_000_002_000,
            body: "Nội dung match không cần lưu",
        };
        const chat: AssistantChatMessage[] = [
            makeMessage(1, {
                role: "assistant",
                content: "Trích dẫn [#1]",
                cited: [citedItem],
                matches: [matchItem],
            }),
        ];

        assert.equal(saveThreadChat(storage, "$root1", chat, 1000), true);

        // Original input must remain untouched.
        assert.equal(chat[0].cited?.[0].body.length, 5000);
        assert.equal(chat[0].matches?.length, 1);

        const loaded = loadThreadChat(storage, "$root1");
        assert.equal(loaded.length, 1);
        assert.equal(loaded[0].cited?.[0].body, "a".repeat(300));
        assert.equal(loaded[0].matches, undefined);
    });

    it("removes an existing thread entry when saving an empty array and ignores missing threads", () => {
        const storage = createFakeStorage();

        // Saving empty array for non-existent thread should not create an entry.
        assert.equal(saveThreadChat(storage, "$missing", [], 1000), true);
        assert.equal(storage.data.has(THREAD_CHATS_KEY), false);

        assert.equal(saveThreadChat(storage, "$root1", [makeMessage(0)], 1000), true);
        assert.equal(saveThreadChat(storage, "$root2", [makeMessage(1)], 2000), true);

        assert.equal(saveThreadChat(storage, "$root1", [], 3000), true);
        assert.deepEqual(loadThreadChat(storage, "$root1"), []);
        assert.equal(loadThreadChat(storage, "$root2").length, 1);
    });

    it("handles corrupted JSON or wrong root shape gracefully and allows saving new data", () => {
        for (const bad of ["{hỏng", "[]", "null", "123"]) {
            const storage = createFakeStorage();
            storage.data.set(THREAD_CHATS_KEY, bad);

            assert.deepEqual(loadThreadChat(storage, "$root1"), []);
            assert.equal(saveThreadChat(storage, "$root1", [makeMessage(0)], 1000), true);
            assert.equal(loadThreadChat(storage, "$root1").length, 1);
        }
    });

    it("drops partially corrupted thread entries while keeping valid ones and guards prototype keys", () => {
        const storage = createFakeStorage();
        storage.data.set(
            THREAD_CHATS_KEY,
            JSON.stringify({
                $valid: { updatedAt: 1000, chat: [makeMessage(0)] },
                $badUpdatedAt: { updatedAt: "oops", chat: [makeMessage(1)] },
                $badChat: { updatedAt: 2000, chat: "not-an-array" },
                $nullEntry: null,
                $mixed: { updatedAt: 1500, chat: [null, "x", { role: "user" }, makeMessage(4)] },
            }),
        );

        assert.equal(loadThreadChat(storage, "$valid").length, 1);
        assert.deepEqual(loadThreadChat(storage, "$badUpdatedAt"), []);
        assert.deepEqual(loadThreadChat(storage, "$badChat"), []);
        assert.deepEqual(loadThreadChat(storage, "$nullEntry"), []);
        assert.deepEqual(loadThreadChat(storage, "$mixed"), [makeMessage(4)]);
        assert.deepEqual(loadThreadChat(storage, "constructor"), []);
        assert.deepEqual(loadThreadChat(storage, "toString"), []);
        assert.deepEqual(loadThreadChat(storage, "__proto__"), []);

        assert.equal(saveThreadChat(storage, "$new", [makeMessage(2)], 3000), true);
        assert.equal(loadThreadChat(storage, "$valid").length, 1);
        assert.equal(loadThreadChat(storage, "$new").length, 1);
    });

    it("evicts older threads and retries when setItem throws quota error, and returns false if always failing", () => {
        const storage = createFakeStorage();
        const bigContent = "x".repeat(400);
        assert.equal(saveThreadChat(storage, "$old", [makeMessage(0, { content: bigContent })], 1000), true);
        assert.equal(saveThreadChat(storage, "$mid", [makeMessage(1, { content: bigContent })], 2000), true);

        const twoThreadsSize = storage.data.get(THREAD_CHATS_KEY)!.length;
        // Set quota just big enough for ~2 threads, so adding a 3rd requires evicting $old.
        storage.maxBytes = twoThreadsSize + 50;

        assert.equal(saveThreadChat(storage, "$new", [makeMessage(2, { content: bigContent })], 3000), true);
        assert.deepEqual(loadThreadChat(storage, "$old"), []);
        assert.equal(loadThreadChat(storage, "$new").length, 1);

        // When setItem always throws, return false without throwing or wiping existing data.
        const beforeFailure = storage.data.get(THREAD_CHATS_KEY);
        storage.throwOnSet = true;
        assert.equal(saveThreadChat(storage, "$fail", [makeMessage(3)], 4000), false);
        assert.equal(storage.data.get(THREAD_CHATS_KEY), beforeFailure);
    });

    it("never throws when getItem throws", () => {
        const storage = createFakeStorage({ throwOnGet: true });
        assert.deepEqual(loadThreadChat(storage, "$root1"), []);
        assert.equal(saveThreadChat(storage, "$root1", [makeMessage(0)], 1000), false);
    });

    it("keeps total stored JSON under 1,000,000 chars across large threads and trims current thread if needed", () => {
        const storage = createFakeStorage();
        const bigText = "z".repeat(120_000);

        for (let i = 1; i <= 12; i++) {
            const saved = saveThreadChat(storage, `$big${i}`, [makeMessage(i, { content: bigText })], i * 1000);
            assert.equal(saved, true);
            const raw = storage.data.get(THREAD_CHATS_KEY)!;
            assert.ok(raw.length <= 1_000_000, `JSON exceeded limit on thread ${i}: ${raw.length}`);
        }

        // Single thread exceeding 1,000,000 chars: oldest messages of current thread are dropped until it fits.
        const hugeChat = Array.from({ length: 4 }, (_, i) =>
            makeMessage(i, { content: `msg-${i}-` + "q".repeat(350_000) }),
        );
        assert.equal(saveThreadChat(storage, "$huge", hugeChat, 50_000), true);
        const rawAfterHuge = storage.data.get(THREAD_CHATS_KEY)!;
        assert.ok(rawAfterHuge.length <= 1_000_000);
        const loadedHuge = loadThreadChat(storage, "$huge");
        assert.ok(loadedHuge.length >= 1 && loadedHuge.length < 4);
        assert.ok(loadedHuge[loadedHuge.length - 1].content.startsWith("msg-3-"));

        // Single message alone exceeding 1,000,000 chars cannot fit: returns false and preserves existing data.
        const snapshot = storage.data.get(THREAD_CHATS_KEY);
        const impossible = [makeMessage(0, { content: "w".repeat(1_000_001) })];
        assert.equal(saveThreadChat(storage, "$impossible", impossible, 60_000), false);
        assert.equal(storage.data.get(THREAD_CHATS_KEY), snapshot);
    });
});
