/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isSendKey } from "../../src/nivris/composerKeys.ts";

describe("isSendKey", () => {
    it("returns true for plain Enter", () => {
        assert.equal(isSendKey({ key: "Enter", shiftKey: false, isComposing: false }), true);
    });

    it("returns false for Shift+Enter", () => {
        assert.equal(isSendKey({ key: "Enter", shiftKey: true, isComposing: false }), false);
    });

    it("returns false for Enter while composing with an IME", () => {
        assert.equal(isSendKey({ key: "Enter", shiftKey: false, isComposing: true }), false);
    });

    it("returns false for other keys", () => {
        assert.equal(isSendKey({ key: "a", shiftKey: false, isComposing: false }), false);
        assert.equal(isSendKey({ key: "Escape", shiftKey: false, isComposing: false }), false);
        assert.equal(isSendKey({ key: " ", shiftKey: false, isComposing: false }), false);
    });
});
