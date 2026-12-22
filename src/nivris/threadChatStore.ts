/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import type { AssistantChatMessage } from "./NivrisAssistant.ts";

export const THREAD_CHATS_KEY = "mx_nivris_thread_chats";

const MAX_THREADS = 20;
const MAX_MESSAGES_PER_THREAD = 30;
const MAX_CITED_BODY_LENGTH = 300;
const MAX_TOTAL_STORAGE_CHARS = 1_000_000;

export type StorageLike = Pick<Storage, "getItem" | "setItem">;

interface ThreadChatEntry {
    updatedAt: number;
    chat: AssistantChatMessage[];
}

/** A damaged entry must cost one message, not crash the dialog that renders the chat. */
function isStoredMessage(value: unknown): value is AssistantChatMessage {
    if (!value || typeof value !== "object") return false;
    const m = value as Partial<AssistantChatMessage>;
    return (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && typeof m.ts === "number";
}

function readStore(storage: StorageLike): Map<string, ThreadChatEntry> | null {
    let raw: string | null;
    try {
        raw = storage.getItem(THREAD_CHATS_KEY);
    } catch {
        return null;
    }
    if (!raw) return new Map();

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return new Map();
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return new Map();
    }

    const map = new Map<string, ThreadChatEntry>();
    for (const [key, value] of Object.entries(parsed)) {
        if (!value || typeof value !== "object" || Array.isArray(value)) continue;
        const record = value as Record<string, unknown>;
        if (typeof record.updatedAt !== "number" || !Number.isFinite(record.updatedAt)) continue;
        if (!Array.isArray(record.chat)) continue;
        map.set(key, {
            updatedAt: record.updatedAt,
            chat: record.chat.filter(isStoredMessage),
        });
    }
    return map;
}

function serializeStore(map: Map<string, ThreadChatEntry>): string | null {
    const out: Record<string, ThreadChatEntry> = Object.create(null);
    for (const [key, entry] of map) {
        out[key] = entry;
    }
    try {
        return JSON.stringify(out);
    } catch {
        return null;
    }
}

function prepareChat(chat: AssistantChatMessage[]): AssistantChatMessage[] {
    return chat.slice(-MAX_MESSAGES_PER_THREAD).map((msg) => {
        const { matches: _droppedMatches, cited, ...rest } = msg;
        const copy: AssistantChatMessage = { ...rest };
        if (Array.isArray(cited)) {
            copy.cited = cited.map((item) => ({
                ...item,
                body:
                    typeof item.body === "string" && item.body.length > MAX_CITED_BODY_LENGTH
                        ? item.body.slice(0, MAX_CITED_BODY_LENGTH)
                        : item.body,
            }));
        }
        return copy;
    });
}

function findOldestOtherThread(map: Map<string, ThreadChatEntry>, keepRootId: string): string | null {
    let oldestKey: string | null = null;
    let oldestUpdatedAt = Infinity;
    for (const [key, entry] of map) {
        if (key === keepRootId) continue;
        if (oldestKey === null || entry.updatedAt < oldestUpdatedAt) {
            oldestKey = key;
            oldestUpdatedAt = entry.updatedAt;
        }
    }
    return oldestKey;
}

export function loadThreadChat(storage: StorageLike, rootId: string): AssistantChatMessage[] {
    const map = readStore(storage);
    if (!map) return [];
    const entry = map.get(rootId);
    return entry ? entry.chat : [];
}

export function saveThreadChat(
    storage: StorageLike,
    rootId: string,
    chat: AssistantChatMessage[],
    now: number,
): boolean {
    const map = readStore(storage);
    if (!map) return false;

    if (chat.length === 0) {
        if (!map.has(rootId)) return true;
        map.delete(rootId);
        const json = serializeStore(map);
        if (json === null) return false;
        try {
            storage.setItem(THREAD_CHATS_KEY, json);
            return true;
        } catch {
            return false;
        }
    }

    map.set(rootId, {
        updatedAt: now,
        chat: prepareChat(chat),
    });

    while (map.size > MAX_THREADS) {
        const oldestKey = findOldestOtherThread(map, rootId);
        if (oldestKey === null) break;
        map.delete(oldestKey);
    }

    while (true) {
        const json = serializeStore(map);
        if (json === null) return false;

        if (json.length <= MAX_TOTAL_STORAGE_CHARS) {
            try {
                storage.setItem(THREAD_CHATS_KEY, json);
                return true;
            } catch {
                // Quota or write failure: evict older data and retry.
            }
        }

        const oldestOther = findOldestOtherThread(map, rootId);
        if (oldestOther !== null) {
            map.delete(oldestOther);
            continue;
        }

        const current = map.get(rootId);
        if (!current || current.chat.length <= 1) {
            return false;
        }
        current.chat = current.chat.slice(1);
    }
}
