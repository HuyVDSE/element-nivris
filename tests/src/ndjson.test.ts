/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createNdjsonDecoder } from "../../src/nivris/ndjson.ts";

describe("createNdjsonDecoder", () => {
    it("decodes multiple JSON lines in a single chunk", () => {
        const dec = createNdjsonDecoder<{ type: string; text?: string }>();
        const data = new TextEncoder().encode('{"type":"delta","text":"Xin"}\n{"type":"done","text":"Xin chào"}\n');
        assert.deepEqual(dec.push(data), [
            { type: "delta", text: "Xin" },
            { type: "done", text: "Xin chào" },
        ]);
        assert.deepEqual(dec.flush(), []);
    });

    it("handles CRLF, blank lines, and invalid JSON lines gracefully", () => {
        const dec = createNdjsonDecoder<{ n: number }>();
        const data = new TextEncoder().encode('\n{"n":1}\r\nnot-json\r\n   \n{"n":2}\r\n');
        assert.deepEqual(dec.push(data), [{ n: 1 }, { n: 2 }]);
        assert.deepEqual(dec.flush(), []);
    });

    it("reassembles lines and multi-byte Vietnamese UTF-8 split across chunks", () => {
        const dec = createNdjsonDecoder<{ text: string }>();
        const full = new TextEncoder().encode('{"text":"Tiếng Việt có dấu: đĐ ăâêôơư"}\n{"text":"Xong"}');
        const out: { text: string }[] = [];
        // Feed 1 byte at a time to stress-test multi-byte UTF-8 boundaries.
        for (let i = 0; i < full.length; i++) {
            out.push(...dec.push(full.subarray(i, i + 1)));
        }
        out.push(...dec.flush());
        assert.deepEqual(out, [{ text: "Tiếng Việt có dấu: đĐ ăâêôơư" }, { text: "Xong" }]);
    });

    it("flushes trailing line without newline and resets buffer", () => {
        const dec = createNdjsonDecoder<{ ok: boolean }>();
        assert.deepEqual(dec.push(new TextEncoder().encode('{"ok":true}')), []);
        assert.deepEqual(dec.flush(), [{ ok: true }]);
        assert.deepEqual(dec.flush(), []);
    });
});
