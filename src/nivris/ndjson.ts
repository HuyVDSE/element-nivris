/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * Incremental NDJSON decoder for fetch() ReadableStream chunks.
 * Uses TextDecoder({ stream: true }) so multi-byte UTF-8 characters split across chunks decode cleanly.
 */
export function createNdjsonDecoder<T>(): { push(chunk: Uint8Array): T[]; flush(): T[] } {
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    const parseLine = (raw: string): T | null => {
        const line = raw.trim();
        if (!line) return null;
        try {
            return JSON.parse(line) as T;
        } catch {
            return null;
        }
    };

    return {
        push(chunk: Uint8Array): T[] {
            buffer += decoder.decode(chunk, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            const out: T[] = [];
            for (const line of lines) {
                const parsed = parseLine(line);
                if (parsed !== null) out.push(parsed);
            }
            return out;
        },
        flush(): T[] {
            buffer += decoder.decode();
            const rest = buffer;
            buffer = "";
            if (!rest) return [];
            const out: T[] = [];
            for (const line of rest.split("\n")) {
                const parsed = parseLine(line);
                if (parsed !== null) out.push(parsed);
            }
            return out;
        },
    };
}
