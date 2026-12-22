/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_APPEARANCE, normalizeAppearance, themeClassName } from "../../src/nivris/appearance.ts";

describe("normalizeAppearance", () => {
    it("keeps valid values", () => {
        assert.deepEqual(normalizeAppearance({ theme: "dark", fontScale: 1.15 }), { theme: "dark", fontScale: 1.15 });
    });

    it("falls back per field when a stored value is missing or not an offered option", () => {
        assert.deepEqual(normalizeAppearance({ theme: "neon", fontScale: 1.3 }), { theme: "element", fontScale: 1.3 });
        assert.deepEqual(normalizeAppearance({ theme: "light", fontScale: 40 }), { theme: "light", fontScale: 1 });
        assert.deepEqual(normalizeAppearance({ theme: "light", fontScale: "1.3" }), { theme: "light", fontScale: 1 });
    });

    it("returns the defaults for anything that isn't an object", () => {
        for (const raw of [null, undefined, "dark", 3]) assert.deepEqual(normalizeAppearance(raw), DEFAULT_APPEARANCE);
    });
});

describe("themeClassName", () => {
    it("adds no class when following Element, so its own theme keeps cascading in", () => {
        assert.equal(themeClassName("element"), "");
    });

    it("pins the matching Compound theme class for an explicit choice", () => {
        assert.equal(themeClassName("light"), "mx_NivrisThemeScope cpd-theme-light");
        assert.equal(themeClassName("dark"), "mx_NivrisThemeScope cpd-theme-dark");
    });
});
