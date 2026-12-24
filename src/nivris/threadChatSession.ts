/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { loadThreadChat, saveThreadChat } from "./threadChatStore.ts";
import type { StorageLike } from "./threadChatStore.ts";
import { ThreadReadError } from "./threadAsk.ts";
import type { AskThreadResult } from "./threadAsk.ts";
import type { ThreadCommandId } from "./threadCommands.ts";
import type { ThreadRead } from "./threadContext.ts";
import type { AssistantChatMessage } from "./NivrisAssistant.ts";
import type { AiProviderId } from "./types.ts";

const MAX_MESSAGES = 30;
const STOPPED_LABEL = "(đã dừng)";

type ProposalState = "approved" | "dismissed";

export interface ThreadChatState {
    chat: AssistantChatMessage[];
    sending: boolean;
    streamText: string;
    /** What the AI is doing right now, e.g. which file it is opening. */
    activity?: string;
    saved: boolean;
    read: ThreadRead | null;
}

export interface SendInput {
    label: string;
    prompt?: string;
    command?: ThreadCommandId;
}

export interface SendOptions {
    provider: AiProviderId;
    providerLabel: string;
    folder?: string;
    /** Folders the thread agent may read; undefined runs the plain, tool-less ask. */
    agentFolders?: string[];
    brainstorm?: boolean;
}

export interface ThreadChatSessionDeps {
    rootId: string;
    storage: StorageLike;
    now: () => number;
    ask: (
        question: string,
        prior: AssistantChatMessage[],
        opts: SendOptions & { signal: AbortSignal; onDelta: (t: string) => void; onActivity: (t: string) => void },
    ) => Promise<AskThreadResult>;
}

/** Merges missing proposalStates entries from storage into in-memory messages matched by ts. */
function mergeProposalStates(
    chat: AssistantChatMessage[],
    storedChat: AssistantChatMessage[],
): { chat: AssistantChatMessage[]; changed: boolean } {
    if (storedChat.length === 0) return { chat, changed: false };

    const storedByTs = new Map<number, Record<number, ProposalState>>();
    for (const msg of storedChat) {
        if (msg.proposalStates && typeof msg.proposalStates === "object" && !Array.isArray(msg.proposalStates)) {
            storedByTs.set(msg.ts, msg.proposalStates);
        }
    }
    if (storedByTs.size === 0) return { chat, changed: false };

    let changed = false;
    const merged = chat.map((msg) => {
        const storedStates = storedByTs.get(msg.ts);
        if (!storedStates) return msg;

        let nextStates = msg.proposalStates;
        for (const [key, value] of Object.entries(storedStates)) {
            if (value !== "approved" && value !== "dismissed") continue;
            const index = Number(key);
            if (!nextStates || nextStates[index] === undefined) {
                if (!nextStates || nextStates === msg.proposalStates) {
                    nextStates = { ...msg.proposalStates };
                }
                nextStates[index] = value;
                changed = true;
            }
        }
        return nextStates && nextStates !== msg.proposalStates ? { ...msg, proposalStates: nextStates } : msg;
    });

    return { chat: changed ? merged : chat, changed };
}

function applyProposalState(
    chat: AssistantChatMessage[],
    messageTs: number,
    index: number,
    state: ProposalState,
): { chat: AssistantChatMessage[]; found: boolean; changed: boolean } {
    let found = false;
    let changed = false;
    const nextChat = chat.map((msg) => {
        if (msg.ts !== messageTs) return msg;
        found = true;
        if (msg.proposalStates?.[index] === state) return msg;
        changed = true;
        return {
            ...msg,
            proposalStates: {
                ...msg.proposalStates,
                [index]: state,
            },
        };
    });
    return { chat: changed ? nextChat : chat, found, changed };
}

export class ThreadChatSession {
    private readonly deps: ThreadChatSessionDeps;
    private readonly listeners: Set<() => void> = new Set();
    private state: ThreadChatState;
    private turn = 0;
    private abortController: AbortController | null = null;
    private activeMeta: { provider: AiProviderId; command?: ThreadCommandId } | null = null;
    private lastTs = -Infinity;

    constructor(deps: ThreadChatSessionDeps) {
        this.deps = deps;

        const loaded = loadThreadChat(deps.storage, deps.rootId);
        for (const msg of loaded) {
            if (msg.ts > this.lastTs) {
                this.lastTs = msg.ts;
            }
        }

        this.state = {
            chat: loaded.slice(-MAX_MESSAGES),
            sending: false,
            streamText: "",
            saved: true,
            read: null,
        };

        this.getState = this.getState.bind(this);
        this.subscribe = this.subscribe.bind(this);
    }

    getState(): ThreadChatState {
        return this.state;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    async send(input: SendInput, opts: SendOptions): Promise<void> {
        if (this.state.sending) return;
        const label = input.label.trim();
        if (!label) return;

        const question = input.prompt ?? label;
        const turn = ++this.turn;
        const controller = new AbortController();
        this.abortController = controller;
        this.activeMeta = { provider: opts.provider, command: input.command };

        const prior = this.state.chat;
        const userMsg: AssistantChatMessage = {
            role: "user",
            content: label,
            ts: this.nextTs(),
            ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
            ...(input.command !== undefined ? { command: input.command } : {}),
        };

        const persistedStart = this.persistChat([...prior, userMsg], true);
        this.setState({
            chat: persistedStart.chat,
            sending: true,
            streamText: "",
            activity: undefined,
            saved: persistedStart.saved,
        });

        // A subscriber notified above may have stopped or cleared this turn synchronously.
        if (turn !== this.turn) return;

        const onDelta = (text: string): void => {
            if (turn !== this.turn || !this.state.sending) return;
            if (text === this.state.streamText) return;
            this.setState({ streamText: text });
        };

        const onActivity = (text: string): void => {
            if (turn !== this.turn || !this.state.sending) return;
            this.setState({ activity: text });
        };

        try {
            const result = await this.deps.ask(question, prior, {
                ...opts,
                signal: controller.signal,
                onDelta,
                onActivity,
            });
            if (turn !== this.turn) return;

            this.abortController = null;
            this.activeMeta = null;

            const assistantMsg: AssistantChatMessage = {
                role: "assistant",
                content: result.answer,
                ts: this.nextTs(),
                cited: result.cited,
                usedCount: result.usedCount,
                provider: opts.provider,
                ...(result.proposals.length > 0 ? { proposals: result.proposals } : {}),
                ...(result.agentSession ? { agentSession: result.agentSession } : {}),
                ...(result.opened?.length ? { opened: result.opened } : {}),
                ...(result.notice ? { notice: result.notice } : {}),
                ...(input.command !== undefined ? { command: input.command } : {}),
            };

            const persistedDone = this.persistChat([...this.state.chat, assistantMsg], true);
            this.setState({
                chat: persistedDone.chat,
                sending: false,
                streamText: "",
                saved: persistedDone.saved,
                read: result.read,
            });
        } catch (err) {
            if (turn !== this.turn) return;

            this.abortController = null;
            this.activeMeta = null;

            const partial = this.state.streamText;
            const errText =
                err instanceof ThreadReadError
                    ? err.message
                    : `${opts.providerLabel} báo lỗi: ${err instanceof Error ? err.message : String(err)}`;
            const content = partial ? `${partial}\n\n${errText}` : errText;

            const errorMsg: AssistantChatMessage = {
                role: "assistant",
                content,
                ts: this.nextTs(),
                error: true,
                provider: opts.provider,
                ...(input.command !== undefined ? { command: input.command } : {}),
            };

            const persistedErr = this.persistChat([...this.state.chat, errorMsg], true);
            this.setState({
                chat: persistedErr.chat,
                sending: false,
                streamText: "",
                saved: persistedErr.saved,
            });
        }
    }

    async retry(opts: SendOptions): Promise<void> {
        if (this.state.sending) return;
        const chat = this.state.chat;
        const last = chat[chat.length - 1];
        if (!last?.error) return;

        const prevUser = chat[chat.length - 2];
        if (!prevUser || prevUser.role !== "user" || !prevUser.content.trim()) return;

        this.state = { ...this.state, chat: chat.slice(0, -2) };
        return this.send(
            {
                label: prevUser.content,
                prompt: prevUser.prompt,
                command: prevUser.command,
            },
            opts,
        );
    }

    stop(): void {
        if (!this.state.sending) return;

        this.turn += 1;
        const controller = this.abortController;
        this.abortController = null;
        const meta = this.activeMeta;
        this.activeMeta = null;
        const partial = this.state.streamText;

        const stoppedMsg: AssistantChatMessage = {
            role: "assistant",
            content: partial ? `${partial}\n\n${STOPPED_LABEL}` : STOPPED_LABEL,
            ts: this.nextTs(),
            ...(meta?.provider !== undefined ? { provider: meta.provider } : {}),
            ...(meta?.command !== undefined ? { command: meta.command } : {}),
        };

        const persisted = this.persistChat([...this.state.chat, stoppedMsg], true);
        this.state = {
            ...this.state,
            chat: persisted.chat,
            sending: false,
            streamText: "",
            saved: persisted.saved,
        };
        controller?.abort();
        this.notify();
    }

    clear(): void {
        this.turn += 1;
        const controller = this.abortController;
        this.abortController = null;
        this.activeMeta = null;

        const saved = saveThreadChat(this.deps.storage, this.deps.rootId, [], this.deps.now());
        const changed =
            this.state.chat.length > 0 ||
            this.state.sending ||
            this.state.streamText !== "" ||
            this.state.saved !== saved;

        if (changed) {
            this.state = {
                chat: [],
                sending: false,
                streamText: "",
                saved,
                read: this.state.read,
            };
        }
        controller?.abort();
        if (changed) {
            this.notify();
        }
    }

    setProposalState(messageTs: number, index: number, state: ProposalState): void {
        // Patch the latest stored conversation by ts so a late approval from a closed session
        // never overwrites newer messages written by another session.
        const latest = loadThreadChat(this.deps.storage, this.deps.rootId);
        const latestUpdate = applyProposalState(latest, messageTs, index, state);

        let nextSaved = this.state.saved;
        let savedChanged = false;
        if (latestUpdate.changed) {
            const didSave = saveThreadChat(this.deps.storage, this.deps.rootId, latestUpdate.chat, this.deps.now());
            if (didSave !== this.state.saved) {
                nextSaved = didSave;
                savedChanged = true;
            }
        }

        const memoryUpdate = applyProposalState(this.state.chat, messageTs, index, state);
        if (!latestUpdate.found && !memoryUpdate.changed) return;

        if (memoryUpdate.changed || savedChanged) {
            this.state = {
                ...this.state,
                chat: memoryUpdate.changed ? memoryUpdate.chat : this.state.chat,
                saved: nextSaved,
            };
            this.notify();
        }
    }

    private nextTs(): number {
        const current = this.deps.now();
        const ts = this.lastTs === -Infinity ? current : Math.max(current, this.lastTs + 1);
        this.lastTs = ts;
        return ts;
    }

    private persistChat(
        chat: AssistantChatMessage[],
        mergeFromStorage: boolean,
    ): { chat: AssistantChatMessage[]; saved: boolean } {
        let nextChat = chat.slice(-MAX_MESSAGES);
        if (mergeFromStorage) {
            const stored = loadThreadChat(this.deps.storage, this.deps.rootId);
            nextChat = mergeProposalStates(nextChat, stored).chat;
        }
        const saved = saveThreadChat(this.deps.storage, this.deps.rootId, nextChat, this.deps.now());
        return { chat: nextChat, saved };
    }

    private setState(patch: Partial<ThreadChatState>): void {
        this.state = { ...this.state, ...patch };
        this.notify();
    }

    private notify(): void {
        const snapshot = Array.from(this.listeners);
        for (const listener of snapshot) {
            if (this.listeners.has(listener)) {
                listener();
            }
        }
    }
}
