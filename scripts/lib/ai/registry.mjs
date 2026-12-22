/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import claude from "./providers/claude.mjs";
import codex from "./providers/codex.mjs";
import antigravity from "./providers/antigravity.mjs";

export const PROVIDERS = [claude, codex, antigravity];

export function getProvider(id) {
    return PROVIDERS.find((p) => p.id === id);
}
