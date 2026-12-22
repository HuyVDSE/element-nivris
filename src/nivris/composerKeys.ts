/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/** Returns true when a keydown event should submit the composer (Enter without Shift or active IME composition). */
export function isSendKey(e: { key: string; shiftKey: boolean; isComposing: boolean }): boolean {
    return e.key === "Enter" && !e.shiftKey && !e.isComposing;
}
