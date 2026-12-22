/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// CLI giả dùng cho test runner và routes (chạy bằng process.execPath).

import fs from "node:fs";

const args = process.argv.slice(2);
const mode = args[0] ?? "ok";

async function readStdin() {
    let data = "";
    for await (const chunk of process.stdin) {
        data += chunk.toString("utf-8");
    }
    return data;
}

if (mode === "--version") {
    process.stdout.write("fake-cli 1.2.3\n");
    process.exit(0);
}

if (mode === "split-utf8") {
    await readStdin();
    const line1 = JSON.stringify({
        type: "stream_event",
        event: { delta: { type: "text_delta", text: "Xin chào tiếng Việt có dấu: đĐ ăâêôơư" } },
    }) + "\n";
    const line2 = JSON.stringify({
        type: "result",
        is_error: false,
        result: "Xin chào tiếng Việt có dấu: đĐ ăâêôơư",
    }) + "\n";
    const buf = Buffer.from(line1 + line2, "utf-8");
    // Cắt giữa ký tự UTF-8 nhiều byte để kiểm tra StringDecoder.
    for (let i = 0; i < buf.length; i += 3) {
        process.stdout.write(buf.subarray(i, i + 3));
        await new Promise((r) => setTimeout(r, 2));
    }
    process.exit(0);
}

if (mode === "exit1") {
    await readStdin();
    process.stderr.write("Lỗi đăng nhập giả lập\n");
    process.exit(1);
}

if (mode === "linger") {
    await readStdin();
    process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: "xong" }) + "\n");
    setInterval(() => {}, 10000);
} else if (mode === "hang") {
    const pidFile = args[1];
    if (pidFile) {
        fs.writeFileSync(pidFile, String(process.pid));
    }
    // Chờ vô hạn cho đến khi bị kill.
    setInterval(() => {}, 10000);
} else if (mode === "concurrency") {
    const logFile = args[1];
    const delayMs = Number(args[2] ?? 120);
    await readStdin();
    fs.appendFileSync(logFile, `start:${process.pid}\n`);
    await new Promise((r) => setTimeout(r, delayMs));
    fs.appendFileSync(logFile, `end:${process.pid}\n`);
    process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: "ok" }) + "\n");
    process.exit(0);
} else if (mode === "echo-claude") {
    const stdin = await readStdin();
    process.stdout.write(
        JSON.stringify({ type: "stream_event", event: { delta: { type: "text_delta", text: "Trả lời: " } } }) + "\n",
    );
    process.stdout.write(
        JSON.stringify({ type: "result", is_error: false, result: `Trả lời: ${stdin.trim()}` }) + "\n",
    );
    process.exit(0);
} else if (mode === "echo-agy") {
    const stdin = await readStdin();
    let content = stdin.trim();
    try {
        content = JSON.parse(stdin).message?.content ?? content;
    } catch {
        // giữ nguyên
    }
    process.stdout.write(
        JSON.stringify({
            event: "step_update",
            step_update: { step_type: "agent_response", text_delta: "OK " },
        }) + "\n",
    );
    process.stdout.write(
        JSON.stringify({
            event: "result",
            result: { status: "SUCCESS", response: `OK ${content}` },
        }) + "\n",
    );
    process.exit(0);
} else {
    await readStdin();
    process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: "xong" }) + "\n");
    process.exit(0);
}
