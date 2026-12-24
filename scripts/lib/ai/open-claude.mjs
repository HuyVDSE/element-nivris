/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { spawn } from "node:child_process";

const ROOM_RE = /^![A-Za-z0-9_-]+(:[A-Za-z0-9.-]+(:\d+)?)?$/;
const EVENT_RE = /^\$[A-Za-z0-9_/+-]+(:[A-Za-z0-9.-]+(:\d+)?)?$/;
// Claude Desktop cắt `q` ở khoảng 14.000 ký tự; giữ URL ngắn hơn nhiều vì Windows cũng có giới hạn.
const MAX_URL = 8000;
const DEFAULT_QUESTION = "Đọc thread này rồi cùng tôi phân tích.";

export function buildClaudeCodeUrl({ roomId, rootId, question, folder }) {
    if (typeof roomId !== "string" || !ROOM_RE.test(roomId)) throw new Error("ID phòng không hợp lệ.");
    if (typeof rootId !== "string" || !EVENT_RE.test(rootId)) throw new Error("ID thread không hợp lệ.");
    const server = roomId.includes(":") ? roomId.slice(roomId.indexOf(":") + 1) : "";
    const link = `https://matrix.to/#/${roomId}/${rootId}${server ? `?via=${server}` : ""}`;
    // Tách theo ký tự để không cắt đôi emoji, vì encodeURIComponent sẽ ném lỗi.
    let chars = [...(typeof question === "string" ? question.toWellFormed().trim() : "").slice(0, MAX_URL)];
    if (!chars.length) chars = [...DEFAULT_QUESTION];
    const tail = folder ? `&folder=${encodeURIComponent(folder)}` : "";
    for (;;) {
        const q = encodeURIComponent(`${link}\n\n${chars.join("").toWellFormed()}`);
        const url = `claude://code/new?q=${q}${tail}`;
        if (url.length <= MAX_URL || chars.length === 0) return url;
        chars = chars.slice(0, Math.floor(chars.length * 0.9));
    }
}

/** Mở URL bằng ứng dụng đã đăng ký, không qua shell nên ký tự trong URL không thành lệnh. */
export function openUrl(url, { platform = process.platform, run = spawn } = {}) {
    const [cmd, args] =
        platform === "win32"
            ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
            : [platform === "darwin" ? "open" : "xdg-open", [url]];
    return new Promise((resolve, reject) => {
        const child = run(cmd, args, { stdio: "ignore", windowsHide: true, shell: false });
        child.on("error", reject);
        child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`Không mở được (mã ${code}).`))));
    });
}
