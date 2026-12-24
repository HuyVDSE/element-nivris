/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import type { StorageLike } from "./threadChatStore.ts";

export const THREAD_AGENTS_KEY = "mx_nivris_thread_agents";

const MAX_THREADS = 20;

/** What the thread's Claude session has already been told, so later turns only send what changed. */
export interface AgentState {
    sessionId: string;
    /** Next free [#n]. Numbers are never reused within a session. */
    next: number;
    seen: Record<string, { n: number; hash: string }>;
}

type Store = Record<string, AgentState & { usedAt: number }>;

function isState(value: unknown): value is AgentState & { usedAt: number } {
    if (!value || typeof value !== "object") return false;
    const s = value as Partial<AgentState & { usedAt: number }>;
    return (
        typeof s.sessionId === "string" &&
        typeof s.next === "number" &&
        typeof s.usedAt === "number" &&
        !!s.seen &&
        typeof s.seen === "object" &&
        Object.values(s.seen).every((v) => typeof v?.n === "number" && typeof v?.hash === "string")
    );
}

function readStore(storage: StorageLike): Store {
    try {
        const parsed: unknown = JSON.parse(storage.getItem(THREAD_AGENTS_KEY) ?? "{}");
        if (!parsed || typeof parsed !== "object") return {};
        return Object.fromEntries(Object.entries(parsed).filter(([, v]) => isState(v))) as Store;
    } catch {
        return {};
    }
}

/** Losing this state only costs a fresh session, so a full or broken storage is not an error. */
function writeStore(storage: StorageLike, store: Store): void {
    try {
        storage.setItem(THREAD_AGENTS_KEY, JSON.stringify(store));
    } catch {
        // see above
    }
}

export function loadAgentState(storage: StorageLike, rootId: string): AgentState | null {
    const entry = readStore(storage)[rootId];
    return entry ? { sessionId: entry.sessionId, next: entry.next, seen: entry.seen } : null;
}

export function saveAgentState(storage: StorageLike, rootId: string, state: AgentState, now: number): void {
    const entries = Object.entries({ ...readStore(storage), [rootId]: { ...state, usedAt: now } });
    entries.sort((a, b) => b[1].usedAt - a[1].usedAt);
    writeStore(storage, Object.fromEntries(entries.slice(0, MAX_THREADS)));
}

export function dropAgentState(storage: StorageLike, rootId: string): void {
    const store = readStore(storage);
    if (!store[rootId]) return;
    delete store[rootId];
    writeStore(storage, store);
}
