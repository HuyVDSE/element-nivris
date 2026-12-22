/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { locate } from "../../scripts/lib/ai/locate.mjs";
import { getProvider } from "../../scripts/lib/ai/registry.mjs";

describe("locate", () => {
    it("skips codex.cmd in PATH and finds codex.exe in Windows npm vendor candidates", () => {
        const codex = getProvider("codex");
        const appData = "C:\\Users\\An\\AppData\\Roaming";
        const vendorExe =
            `${appData}\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe`;
        const existing = new Set([
            `${appData}\\npm\\codex.cmd`,
            vendorExe,
        ]);

        const found = locate(codex, {
            env: {
                PATH: `${appData}\\npm`,
                APPDATA: appData,
            },
            platform: "win32",
            exists: (p) => existing.has(p),
        });

        assert.equal(found, vendorExe);
    });

    it("never returns .cmd, .bat, or .ps1 even when given as override", () => {
        const claude = getProvider("claude");
        const found = locate(claude, {
            env: { PATH: "" },
            platform: "win32",
            override: "C:\\bin\\claude.cmd",
            exists: () => true,
        });
        assert.notEqual(found, "C:\\bin\\claude.cmd");
    });

    it("prefers override over PATH and candidates", () => {
        const claude = getProvider("claude");
        const found = locate(claude, {
            env: { PATH: "/usr/bin", HOME: "/home/an" },
            platform: "linux",
            override: "/custom/claude",
            exists: (p) => p === "/custom/claude" || p === "/usr/bin/claude",
        });
        assert.equal(found, "/custom/claude");
    });

    it("finds claude and antigravity in candidates when not in PATH", () => {
        const claude = getProvider("claude");
        const claudePath = locate(claude, {
            env: { PATH: "", HOME: "/home/an" },
            platform: "linux",
            exists: (p) => p === "/home/an/.local/bin/claude",
        });
        assert.equal(claudePath, "/home/an/.local/bin/claude");

        const agy = getProvider("antigravity");
        const agyExe = "C:\\Users\\An\\AppData\\Local\\agy\\bin\\agy.exe";
        const agyPath = locate(agy, {
            env: { PATH: "", LOCALAPPDATA: "C:\\Users\\An\\AppData\\Local", USERPROFILE: "C:\\Users\\An" },
            platform: "win32",
            exists: (p) => p === agyExe,
        });
        assert.equal(agyPath, agyExe);
    });

    it("returns null when executable is not found anywhere", () => {
        const codex = getProvider("codex");
        const found = locate(codex, {
            env: { PATH: "/usr/bin", HOME: "/home/an" },
            platform: "linux",
            exists: () => false,
        });
        assert.equal(found, null);
    });
});
