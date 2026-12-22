/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

export function composePrompt({ system, messages }) {
    const lines = (messages ?? []).map((m) => {
        const prefix = m.role === "assistant" ? "Trợ lý" : "Người dùng";
        return `${prefix}: ${m.content}`;
    });
    return [
        "# HƯỚNG DẪN",
        system ?? "",
        "",
        "# HỘI THOẠI",
        ...lines,
        "",
        'Hãy trả lời lượt "Người dùng" cuối cùng.',
    ].join("\n");
}
