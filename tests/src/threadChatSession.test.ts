/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ThreadChatSession } from "../../src/nivris/threadChatSession.ts";
import type { SendOptions } from "../../src/nivris/threadChatSession.ts";
import { THREAD_CHATS_KEY, loadThreadChat, saveThreadChat } from "../../src/nivris/threadChatStore.ts";
import type { StorageLike } from "../../src/nivris/threadChatStore.ts";
import { ThreadReadError } from "../../src/nivris/threadAsk.ts";
import type { AskThreadResult } from "../../src/nivris/threadAsk.ts";
import type { AssistantChatMessage } from "../../src/nivris/NivrisAssistant.ts";
import type { ThreadRead } from "../../src/nivris/threadContext.ts";
import type { CardProposal } from "../../src/nivris/cardProposals.ts";

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

interface FakeStorage extends StorageLike {
    data: Map<string, string>;
    throwOnSet: boolean;
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

function createFakeStorage(opts?: { throwOnSet?: boolean }): FakeStorage {
    const data = new Map<string, string>();
    const storage: FakeStorage = {
        data,
        throwOnSet: opts?.throwOnSet ?? false,
        getItem(key: string): string | null {
            return data.has(key) ? data.get(key)! : null;
        },
        setItem(key: string, value: string): void {
            if (storage.throwOnSet) {
                throw new Error("QuotaExceededError");
            }
            data.set(key, value);
        },
    };
    return storage;
}

const ROOT_ID = "$root1";
const BASE_OPTS: SendOptions = { provider: "claude", providerLabel: "Claude" };

function makeRead(overrides?: Partial<ThreadRead>): ThreadRead {
    return {
        roomId: "!r:example.org",
        rootId: ROOT_ID,
        roomName: "Chung",
        title: "Chốt kế hoạch",
        messages: [
            {
                id: "$m1",
                roomId: "!r:example.org",
                roomName: "Chung",
                sender: "@an:example.org",
                senderName: "An",
                body: "Bình kiểm tra giúp nhé.",
                ts: 1_700_000_000_000,
                mentionsMe: true,
            },
        ],
        total: 1,
        undecryptable: 0,
        omitted: 0,
        truncated: 0,
        attachments: 0,
        historyComplete: true,
        ...overrides,
    };
}

function makeResult(overrides?: Partial<AskThreadResult>): AskThreadResult {
    return {
        answer: "An nhờ Bình kiểm tra.",
        cited: [],
        proposals: [],
        usedCount: 1,
        read: makeRead(),
        ...overrides,
    };
}

function makeProposal(title = "Kiểm tra kế hoạch"): CardProposal {
    return {
        action: "create",
        title,
        summary: "Theo yêu cầu của An ở phòng Chung.",
        status: "Ready",
        owner: "Bình",
        env: "coding",
        sources: [],
    };
}

describe("ThreadChatSession", () => {
    it("sends a prompt, streams updates, saves user immediately, and persists final assistant reply", async () => {
        const storage = createFakeStorage();
        let clock = 1_000;
        const deferred = createDeferred<AskThreadResult>();
        let receivedQuestion = "";
        let receivedPrior: AssistantChatMessage[] | null = null;
        let onDeltaRef: ((t: string) => void) | null = null;

        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => clock,
            ask: (question, prior, opts) => {
                receivedQuestion = question;
                receivedPrior = prior;
                onDeltaRef = opts.onDelta;
                return deferred.promise;
            },
        });

        assert.equal(session.getState().read, null);
        assert.equal(session.getState().saved, true);

        const sendPromise = session.send(
            { label: "Việc của tôi", prompt: "Liệt kê việc của Bình", command: "mine" },
            BASE_OPTS,
        );

        assert.equal(receivedQuestion, "Liệt kê việc của Bình");
        assert.deepEqual(receivedPrior, []);
        assert.equal(session.getState().sending, true);
        assert.equal(session.getState().chat.length, 1);

        // User message is saved immediately before ask resolves.
        const midStored = loadThreadChat(storage, ROOT_ID);
        assert.equal(midStored.length, 1);
        assert.equal(midStored[0].role, "user");
        assert.equal(midStored[0].content, "Việc của tôi");
        assert.equal(midStored[0].prompt, "Liệt kê việc của Bình");
        assert.equal(midStored[0].command, "mine");

        onDeltaRef!("Đang trả lời...");
        assert.equal(session.getState().streamText, "Đang trả lời...");

        const read = makeRead({ title: "Thread của An" });
        deferred.resolve(makeResult({ answer: "Bình cần kiểm tra.", usedCount: 4, read }));
        await sendPromise;

        const state = session.getState();
        assert.equal(state.sending, false);
        assert.equal(state.streamText, "");
        assert.equal(state.saved, true);
        assert.deepEqual(state.read, read);
        assert.equal(state.chat.length, 2);

        assert.equal(state.chat[0].role, "user");
        assert.equal(state.chat[0].content, "Việc của tôi");
        assert.equal(state.chat[0].prompt, "Liệt kê việc của Bình");
        assert.equal(state.chat[0].command, "mine");

        assert.equal(state.chat[1].role, "assistant");
        assert.equal(state.chat[1].content, "Bình cần kiểm tra.");
        assert.equal(state.chat[1].provider, "claude");
        assert.equal(state.chat[1].usedCount, 4);
        assert.equal(state.chat[1].command, "mine");

        const stored = loadThreadChat(storage, ROOT_ID);
        assert.equal(stored.length, 2);
        assert.equal(stored[1].content, "Bình cần kiểm tra.");
        assert.equal(stored[1].command, "mine");
    });

    it("ignores send when already sending or when label is blank", async () => {
        const storage = createFakeStorage();
        const deferred = createDeferred<AskThreadResult>();
        let askCalls = 0;

        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 1_000,
            ask: () => {
                askCalls += 1;
                return deferred.promise;
            },
        });

        let notifications = 0;
        session.subscribe(() => {
            notifications += 1;
        });

        const initialRef = session.getState();
        await session.send({ label: "   \n\t " }, BASE_OPTS);
        assert.equal(askCalls, 0);
        assert.equal(notifications, 0);
        assert.equal(session.getState(), initialRef);

        const firstSend = session.send({ label: "Câu hỏi đầu" }, BASE_OPTS);
        const sendingRef = session.getState();
        const notifAfterFirst = notifications;

        await session.send({ label: "Câu hỏi trùng" }, BASE_OPTS);
        assert.equal(askCalls, 1);
        assert.equal(notifications, notifAfterFirst);
        assert.equal(session.getState(), sendingRef);

        deferred.resolve(makeResult({ answer: "Xong" }));
        await firstSend;
        assert.equal(session.getState().chat.length, 2);
    });

    it("uses label as question when prompt is omitted and passes prior without current question", async () => {
        const storage = createFakeStorage();
        const calls: Array<{ question: string; prior: AssistantChatMessage[] }> = [];

        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 2_000,
            ask: async (question, prior) => {
                calls.push({ question, prior });
                return makeResult({ answer: `Trả lời ${calls.length}` });
            },
        });

        await session.send({ label: "Câu 1" }, BASE_OPTS);
        await session.send({ label: "Câu 2" }, BASE_OPTS);

        assert.equal(calls[0].question, "Câu 1");
        assert.equal(calls[0].prior.length, 0);
        assert.equal(calls[1].question, "Câu 2");
        assert.equal(calls[1].prior.length, 2);
        assert.equal(calls[1].prior[0].content, "Câu 1");
        assert.equal(calls[1].prior[1].content, "Trả lời 1");
    });

    it("stops immediately with partial text, ignores late output, and allows immediate next send", async () => {
        const storage = createFakeStorage();
        const d1 = createDeferred<AskThreadResult>();
        const d2 = createDeferred<AskThreadResult>();
        let callIndex = 0;
        let firstSignal: AbortSignal | null = null;
        let firstDelta: ((t: string) => void) | null = null;

        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 3_000,
            ask: (_q, _p, opts) => {
                callIndex += 1;
                if (callIndex === 1) {
                    firstSignal = opts.signal;
                    firstDelta = opts.onDelta;
                    return d1.promise;
                }
                return d2.promise;
            },
        });

        const p1 = session.send({ label: "Hỏi dài" }, BASE_OPTS);
        firstDelta!("Một phần");
        assert.equal(session.getState().streamText, "Một phần");

        session.stop();

        assert.equal(firstSignal!.aborted, true);
        assert.equal(session.getState().sending, false);
        assert.equal(session.getState().streamText, "");
        assert.equal(session.getState().chat.length, 2);
        assert.equal(session.getState().chat[1].content, "Một phần\n\n(đã dừng)");

        const storedAfterStop = loadThreadChat(storage, ROOT_ID);
        assert.equal(storedAfterStop.length, 2);
        assert.equal(storedAfterStop[1].content, "Một phần\n\n(đã dừng)");

        // Calling stop again while idle does nothing.
        const idleRef = session.getState();
        session.stop();
        assert.equal(session.getState(), idleRef);

        // Late delta and resolution from stopped turn are ignored.
        firstDelta!("Chữ muộn");
        d1.resolve(makeResult({ answer: "Kết quả muộn" }));
        await p1;
        assert.equal(session.getState().chat.length, 2);
        assert.equal(session.getState().chat[1].content, "Một phần\n\n(đã dừng)");
        assert.equal(loadThreadChat(storage, ROOT_ID).length, 2);

        // Can send immediately after stop.
        const p2 = session.send({ label: "Câu mới" }, BASE_OPTS);
        assert.equal(session.getState().sending, true);
        d2.resolve(makeResult({ answer: "Trả lời mới" }));
        await p2;
        assert.equal(session.getState().chat.length, 4);
        assert.equal(session.getState().chat[3].content, "Trả lời mới");
    });

    it("records only '(đã dừng)' when stopped before any streamed text", async () => {
        const storage = createFakeStorage();
        const deferred = createDeferred<AskThreadResult>();

        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 4_000,
            ask: () => deferred.promise,
        });

        const p = session.send({ label: "Hỏi" }, BASE_OPTS);
        session.stop();
        assert.equal(session.getState().chat[1].content, "(đã dừng)");
        assert.equal(loadThreadChat(storage, ROOT_ID)[1].content, "(đã dừng)");

        deferred.reject(new Error("aborted"));
        await p;
        assert.equal(session.getState().chat.length, 2);
        assert.equal(session.getState().chat[1].content, "(đã dừng)");
    });

    it("does not let late completion from closed session A overwrite session B in storage", async () => {
        const storage = createFakeStorage();
        const dA = createDeferred<AskThreadResult>();
        const dB = createDeferred<AskThreadResult>();

        const sessionA = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 5_000,
            ask: () => dA.promise,
        });
        const pA = sessionA.send({ label: "Câu của A" }, BASE_OPTS);
        sessionA.stop();

        const sessionB = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 6_000,
            ask: () => dB.promise,
        });
        const pB = sessionB.send({ label: "Câu của B" }, BASE_OPTS);
        dB.resolve(makeResult({ answer: "Trả lời của B" }));
        await pB;

        const storedBeforeLateA = loadThreadChat(storage, ROOT_ID);
        assert.equal(storedBeforeLateA.length, 4);
        assert.equal(storedBeforeLateA[3].content, "Trả lời của B");

        dA.resolve(makeResult({ answer: "Trả lời muộn của A" }));
        await pA;

        const storedAfterLateA = loadThreadChat(storage, ROOT_ID);
        assert.deepEqual(storedAfterLateA, storedBeforeLateA);
    });

    it("formats regular errors with provider label, preserves ThreadReadError, keeps partial text, and handles sync throws", async () => {
        const storage = createFakeStorage();
        let mode: "success" | "http" | "read" | "partial" | "sync" = "success";
        const initialRead = makeRead({ title: "Đọc cũ" });

        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 7_000,
            ask: (_q, _p, opts) => {
                if (mode === "success") return Promise.resolve(makeResult({ answer: "OK", read: initialRead }));
                if (mode === "http") return Promise.reject(new Error("403 bị từ chối"));
                if (mode === "read") return Promise.reject(new ThreadReadError("Không đọc được tin nào trong thread này."));
                if (mode === "partial") {
                    opts.onDelta("Phần đầu");
                    return Promise.reject(new Error("mất mạng"));
                }
                throw new Error("lỗi đồng bộ");
            },
        });

        await session.send({ label: "Lượt 1" }, BASE_OPTS);
        assert.deepEqual(session.getState().read, initialRead);

        mode = "http";
        await session.send({ label: "Lượt 2" }, { provider: "claude", providerLabel: "Claude" });
        const httpMsg = session.getState().chat.at(-1)!;
        assert.equal(httpMsg.error, true);
        assert.equal(httpMsg.content, "Claude báo lỗi: 403 bị từ chối");
        assert.deepEqual(session.getState().read, initialRead);

        mode = "read";
        await session.send({ label: "Lượt 3" }, { provider: "claude", providerLabel: "Claude" });
        const readErrMsg = session.getState().chat.at(-1)!;
        assert.equal(readErrMsg.error, true);
        assert.equal(readErrMsg.content, "Không đọc được tin nào trong thread này.");

        mode = "partial";
        await session.send({ label: "Lượt 4" }, { provider: "claude", providerLabel: "Claude" });
        const partialErrMsg = session.getState().chat.at(-1)!;
        assert.equal(partialErrMsg.error, true);
        assert.equal(partialErrMsg.content, "Phần đầu\n\nClaude báo lỗi: mất mạng");
        assert.equal(session.getState().streamText, "");

        mode = "sync";
        await session.send({ label: "Lượt 5" }, { provider: "codex", providerLabel: "Codex" });
        const syncErrMsg = session.getState().chat.at(-1)!;
        assert.equal(syncErrMsg.error, true);
        assert.equal(syncErrMsg.content, "Codex báo lỗi: lỗi đồng bộ");
        assert.equal(session.getState().sending, false);
    });

    it("retries the last failed turn preserving label, prompt, and command even after reopening", async () => {
        const storage = createFakeStorage();
        const receivedPrompts: string[] = [];

        const sessionA = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 8_000,
            ask: async (question) => {
                receivedPrompts.push(question);
                throw new Error("500");
            },
        });

        await sessionA.send(
            { label: "Phân tích sâu", prompt: "Prompt phân tích chi tiết", command: "analyze" },
            BASE_OPTS,
        );
        assert.equal(sessionA.getState().chat.length, 2);
        assert.equal(sessionA.getState().chat[1].error, true);

        // Retry on a fresh session loaded from storage.
        const sessionB = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 9_000,
            ask: async (question) => {
                receivedPrompts.push(question);
                return makeResult({ answer: "Phân tích hoàn tất", usedCount: 3 });
            },
        });

        await sessionB.retry(BASE_OPTS);

        assert.deepEqual(receivedPrompts, ["Prompt phân tích chi tiết", "Prompt phân tích chi tiết"]);
        const chat = sessionB.getState().chat;
        assert.equal(chat.length, 2);
        assert.equal(chat[0].role, "user");
        assert.equal(chat[0].content, "Phân tích sâu");
        assert.equal(chat[0].prompt, "Prompt phân tích chi tiết");
        assert.equal(chat[0].command, "analyze");
        assert.equal(chat[1].role, "assistant");
        assert.equal(chat[1].content, "Phân tích hoàn tất");
        assert.equal(chat[1].command, "analyze");
        assert.equal(chat[1].error, undefined);

        // Retry does nothing when last message is not an error.
        const refBeforeNoop = sessionB.getState();
        await sessionB.retry(BASE_OPTS);
        assert.equal(sessionB.getState(), refBeforeNoop);
        assert.equal(receivedPrompts.length, 2);
    });

    it("assigns strictly increasing ts including messages loaded from storage and updates only target message in setProposalState", async () => {
        const storage = createFakeStorage();
        const seeded: AssistantChatMessage[] = [
            { role: "user", content: "Hỏi cũ", ts: 50_000 },
            {
                role: "assistant",
                content: "Đề xuất cũ",
                ts: 50_001,
                proposals: [makeProposal("Thẻ 1"), makeProposal("Thẻ 2")],
            },
        ];
        saveThreadChat(storage, ROOT_ID, seeded, 50_001);

        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 1_000, // Behind stored ts!
            ask: async () =>
                makeResult({
                    answer: "Đề xuất mới",
                    proposals: [makeProposal("Thẻ 3")],
                }),
        });

        await session.send({ label: "Hỏi mới" }, BASE_OPTS);
        const chat = session.getState().chat;
        assert.equal(chat[2].ts, 50_002);
        assert.equal(chat[3].ts, 50_003);

        session.setProposalState(50_001, 0, "approved");
        const afterApprove = session.getState().chat;
        assert.deepEqual(afterApprove[1].proposalStates, { 0: "approved" });
        assert.equal(afterApprove[3].proposalStates, undefined);

        const stored = loadThreadChat(storage, ROOT_ID);
        assert.deepEqual(stored[1].proposalStates, { 0: "approved" });
        assert.equal(stored[3].proposalStates, undefined);
    });

    it("keeps proposal approval made while another question is in flight", async () => {
        const storage = createFakeStorage();
        let count = 0;
        const secondDeferred = createDeferred<AskThreadResult>();

        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 10_000,
            ask: () => {
                count += 1;
                if (count === 1) {
                    return Promise.resolve(
                        makeResult({
                            answer: "Đề xuất thẻ",
                            proposals: [makeProposal("Việc của Bình")],
                        }),
                    );
                }
                return secondDeferred.promise;
            },
        });

        await session.send({ label: "Tạo thẻ việc", command: "card" }, BASE_OPTS);
        const proposalMsgTs = session.getState().chat[1].ts;

        const secondSend = session.send({ label: "Hỏi tiếp" }, BASE_OPTS);
        session.setProposalState(proposalMsgTs, 0, "approved");

        secondDeferred.resolve(makeResult({ answer: "Xong câu 2" }));
        await secondSend;

        assert.deepEqual(session.getState().chat[1].proposalStates, { 0: "approved" });
        assert.deepEqual(loadThreadChat(storage, ROOT_ID)[1].proposalStates, { 0: "approved" });
    });

    it("merges late setProposalState from session A into session B's newer chat and preserves it when B saves again", async () => {
        const storage = createFakeStorage();
        let step = 0;

        const sessionA = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 20_000,
            ask: async () =>
                makeResult({
                    answer: "Đề xuất 1",
                    proposals: [makeProposal("Thẻ từ A")],
                }),
        });

        await sessionA.send({ label: "Tạo thẻ", command: "card" }, BASE_OPTS);
        const proposalMsgTs = sessionA.getState().chat[1].ts;

        const sessionB = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 21_000,
            ask: async () => {
                step += 1;
                return makeResult({ answer: `Trả lời B${step}` });
            },
        });

        await sessionB.send({ label: "Câu B1" }, BASE_OPTS);

        // Late approval finishes on closed session A.
        sessionA.setProposalState(proposalMsgTs, 0, "approved");

        const storedAfterLateApprove = loadThreadChat(storage, ROOT_ID);
        assert.equal(storedAfterLateApprove.length, 4);
        assert.equal(storedAfterLateApprove[3].content, "Trả lời B1");
        assert.deepEqual(storedAfterLateApprove[1].proposalStates, { 0: "approved" });

        // B sends another message; merged proposalStates must survive in both storage and B.getState().
        await sessionB.send({ label: "Câu B2" }, BASE_OPTS);

        const storedAfterB2 = loadThreadChat(storage, ROOT_ID);
        assert.equal(storedAfterB2.length, 6);
        assert.deepEqual(storedAfterB2[1].proposalStates, { 0: "approved" });
        assert.deepEqual(sessionB.getState().chat[1].proposalStates, { 0: "approved" });
    });

    it("clear cancels in-flight turn, ignores late response, empties storage without merging", async () => {
        const storage = createFakeStorage();
        const deferred = createDeferred<AskThreadResult>();
        let signalRef: AbortSignal | null = null;
        let deltaRef: ((t: string) => void) | null = null;

        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 30_000,
            ask: (_q, _p, opts) => {
                signalRef = opts.signal;
                deltaRef = opts.onDelta;
                return deferred.promise;
            },
        });

        const p = session.send({ label: "Câu sẽ xóa" }, BASE_OPTS);
        deltaRef!("Đang gõ...");
        session.clear();

        assert.equal(signalRef!.aborted, true);
        assert.deepEqual(session.getState().chat, []);
        assert.equal(session.getState().sending, false);
        assert.equal(session.getState().streamText, "");
        assert.equal(session.getState().read, null);
        assert.deepEqual(loadThreadChat(storage, ROOT_ID), []);
        const rawStore = JSON.parse(storage.data.get(THREAD_CHATS_KEY) ?? "{}") as Record<string, unknown>;
        assert.equal(ROOT_ID in rawStore, false);

        deltaRef!("Chữ muộn");
        deferred.resolve(makeResult({ answer: "Muộn" }));
        await p;

        assert.deepEqual(session.getState().chat, []);
        assert.deepEqual(loadThreadChat(storage, ROOT_ID), []);
    });

    it("clear keeps the latest thread read, so the header does not fall back to an older count", async () => {
        const read = makeRead({ total: 7 });
        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage: createFakeStorage(),
            now: () => 35_000,
            ask: async () => makeResult({ read }),
        });
        await session.send({ label: "Hỏi" }, BASE_OPTS);
        session.clear();
        assert.deepEqual(session.getState().chat, []);
        assert.equal(session.getState().read, read);
    });

    it("sets saved to false when storage write fails while keeping chat usable", async () => {
        const storage = createFakeStorage({ throwOnSet: true });

        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 40_000,
            ask: async () => makeResult({ answer: "Vẫn trả lời được" }),
        });

        await session.send({ label: "Hỏi khi storage lỗi" }, BASE_OPTS);

        const state = session.getState();
        assert.equal(state.saved, false);
        assert.equal(state.sending, false);
        assert.equal(state.chat.length, 2);
        assert.equal(state.chat[1].content, "Vẫn trả lời được");
    });

    it("supports detached getState/subscribe and handles listener unsubscribe during notification", async () => {
        const storage = createFakeStorage();
        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 60_000,
            ask: async () => makeResult({ answer: "Xong" }),
        });

        const getState = session.getState;
        const subscribe = session.subscribe;
        const initial = getState();

        let countA = 0;
        let countB = 0;
        let unsubA: () => void = () => {};
        unsubA = subscribe(() => {
            countA += 1;
            unsubA();
        });
        subscribe(() => {
            countB += 1;
        });

        await session.send({ label: "Ping" }, BASE_OPTS);

        assert.notEqual(getState(), initial);
        assert.equal(countA, 1);
        assert.ok(countB >= 1);
    });

    it("caps in-memory chat at 30 messages", async () => {
        const storage = createFakeStorage();
        const session = new ThreadChatSession({
            rootId: ROOT_ID,
            storage,
            now: () => 70_000,
            ask: async (q) => makeResult({ answer: `Đáp ${q}` }),
        });

        for (let i = 1; i <= 18; i++) {
            await session.send({ label: `Hỏi ${i}` }, BASE_OPTS);
        }

        const chat = session.getState().chat;
        assert.equal(chat.length, 30);
        assert.equal(chat[0].content, "Hỏi 4");
        assert.equal(chat[29].content, "Đáp Hỏi 18");
    });
});
