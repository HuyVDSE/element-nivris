/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { writeHelperConfig } from "../../scripts/lib/updater-service.mjs";

describe("writeHelperConfig", () => {
    it("preserves existing ai and vault config while rotating token", () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nivris-hcfg-"));
        try {
            const cfgPath = path.join(tmpDir, "helper-config.json");
            fs.writeFileSync(
                cfgPath,
                JSON.stringify(
                    {
                        port: 47291,
                        token: "old-token",
                        repo: "owner/old",
                        ai: {
                            paths: { codex: "C:\\bin\\codex.exe" },
                            folders: [{ name: "du-an", path: "D:\\work\\du-an" }],
                        },
                        vault: {
                            cardsDir: "D:\\vault\\cards",
                            owners: ["An", "Bình"],
                            defaultOwner: "An",
                        },
                    },
                    null,
                    4,
                ),
            );

            writeHelperConfig(tmpDir, { port: 47291, token: "new-token", repo: "owner/new" });

            const saved = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
            assert.equal(saved.token, "new-token");
            assert.equal(saved.repo, "owner/new");
            assert.equal(saved.port, 47291);
            assert.deepEqual(saved.ai, {
                paths: { codex: "C:\\bin\\codex.exe" },
                folders: [{ name: "du-an", path: "D:\\work\\du-an" }],
            });
            assert.deepEqual(saved.vault, {
                cardsDir: "D:\\vault\\cards",
                owners: ["An", "Bình"],
                defaultOwner: "An",
            });
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it("recovers cleanly when existing helper-config.json is corrupt", () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nivris-hcfg-"));
        try {
            const cfgPath = path.join(tmpDir, "helper-config.json");
            fs.writeFileSync(cfgPath, "{not valid json", "utf-8");

            writeHelperConfig(tmpDir, { port: 47291, token: "fresh-token", repo: "owner/repo" });

            const saved = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
            assert.deepEqual(saved, { port: 47291, token: "fresh-token", repo: "owner/repo" });
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
