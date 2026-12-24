/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

const MAX_STDERR_BYTES = 4096;

export function defaultKillTree(pid, { platform = process.platform, spawn: spawnKiller } = {}) {
    if (!pid) return;
    const killDirect = () => {
        try {
            process.kill(pid, "SIGKILL");
        } catch {
            // tiến trình có thể đã thoát
        }
    };
    if (platform === "win32") {
        try {
            const killer = spawnKiller
                ? spawnKiller()
                : spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
            // taskkill hỏng trên máy lỗi WMI ("The requested object does not exist"), khi đó tự tắt tiến trình.
            killer.on("error", killDirect);
            killer.on("close", (code) => {
                if (code !== 0) killDirect();
            });
        } catch {
            killDirect();
        }
        return;
    }
    killDirect();
}

export function createRunner({
    maxConcurrent = 2,
    maxQueued = 30,
    timeoutMs = 300000,
    lingerMs = 3000,
    killTree = defaultKillTree,
} = {}) {
    let activeCount = 0;
    const queue = [];
    const activeEntries = new Set();

    function canAccept() {
        return activeCount < maxConcurrent || queue.length < maxQueued;
    }

    function drain() {
        while (activeCount < maxConcurrent && queue.length > 0) {
            const entry = queue.shift();
            if (entry.cancelled) continue;
            startEntry(entry);
        }
    }

    function startEntry(entry) {
        const { exe, args, stdin, cwd, parser, signal, onEvent, resolve } = entry;
        const limitMs = entry.timeoutMs ?? timeoutMs;
        if (signal?.aborted) {
            resolve();
            return;
        }

        activeCount++;
        let settled = false;
        let aborted = false;
        let timedOut = false;
        let child = null;
        let timer = null;
        let stderrBuf = "";
        let stdinErr = null;
        let terminalSent = false;
        let lineBuf = "";
        const stdoutDecoder = new StringDecoder("utf8");
        const stderrDecoder = new StringDecoder("utf8");

        const activeHandle = {
            stop() {
                aborted = true;
                if (child?.pid) killTree(child.pid);
                finish();
            },
        };
        activeEntries.add(activeHandle);

        function emit(ev) {
            // Mỗi lượt chỉ có đúng một sự kiện kết thúc, kể cả khi CLI trả lời xong mà chưa chịu thoát.
            if (settled || aborted || timedOut || terminalSent) return;
            if (ev.type === "done" || ev.type === "error") {
                terminalSent = true;
                // Đã có câu trả lời thì không để giao diện chờ một tiến trình chưa chịu thoát.
                if (timer) clearTimeout(timer);
                timer = setTimeout(() => {
                    if (child?.pid) killTree(child.pid);
                    finish();
                }, lingerMs);
            }
            try {
                onEvent?.(ev);
            } catch {
                // không để lỗi callback làm sập helper
            }
        }

        function onAbort() {
            aborted = true;
            if (child?.pid) killTree(child.pid);
            finish();
        }

        function finish() {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            activeEntries.delete(activeHandle);
            activeCount--;
            resolve();
            drain();
        }

        signal?.addEventListener("abort", onAbort, { once: true });

        try {
            child = spawn(exe, args, {
                cwd,
                shell: false,
                windowsHide: true,
                stdio: "pipe",
            });
        } catch (err) {
            emit({ type: "error", message: err instanceof Error ? err.message : String(err) });
            finish();
            return;
        }

        // Đồng hồ timeout chỉ bắt đầu khi tiến trình thực sự chạy.
        timer = setTimeout(() => {
            if (settled || aborted) return;
            timedOut = true;
            if (child?.pid) killTree(child.pid);
            try {
                if (!terminalSent) onEvent?.({ type: "error", message: `Quá ${entry.timeoutMs ? Math.round(limitMs / 60000) : 5} phút chưa xong, đã dừng.` });
            } catch {
                // bỏ qua
            }
            finish();
        }, limitMs);

        child.on("error", (err) => {
            emit({ type: "error", message: err instanceof Error ? err.message : String(err) });
            finish();
        });

        child.stdout.on("data", (chunk) => {
            if (settled || aborted || timedOut) return;
            lineBuf += stdoutDecoder.write(chunk);
            let nlIdx;
            while ((nlIdx = lineBuf.indexOf("\n")) !== -1) {
                const line = lineBuf.slice(0, nlIdx).replace(/\r$/, "");
                lineBuf = lineBuf.slice(nlIdx + 1);
                if (!line) continue;
                for (const ev of parser.push(line)) {
                    emit(ev);
                }
            }
        });

        child.stderr.on("data", (chunk) => {
            stderrBuf += stderrDecoder.write(chunk);
            if (stderrBuf.length > MAX_STDERR_BYTES) {
                stderrBuf = stderrBuf.slice(-MAX_STDERR_BYTES);
            }
        });

        child.stdin.on("error", (err) => {
            stdinErr = err;
        });

        try {
            child.stdin.end(stdin ?? "", "utf8");
        } catch (err) {
            stdinErr = err;
        }

        child.on("close", (code) => {
            if (settled || aborted || timedOut) return;
            lineBuf += stdoutDecoder.end();
            if (lineBuf.trim()) {
                for (const ev of parser.push(lineBuf.replace(/\r$/, ""))) {
                    emit(ev);
                }
            }
            stderrBuf += stderrDecoder.end();
            if (stderrBuf.length > MAX_STDERR_BYTES) {
                stderrBuf = stderrBuf.slice(-MAX_STDERR_BYTES);
            }
            const errText = stderrBuf.trim()
                ? stderrBuf
                : stdinErr instanceof Error
                    ? stdinErr.message
                    : "";
            for (const ev of parser.end({ code: code ?? 1, stderr: errText })) {
                emit(ev);
            }
            finish();
        });
    }

    function run({ exe, args, stdin, cwd, parser, signal, onEvent, timeoutMs: runTimeoutMs }) {
        if (signal?.aborted) {
            return Promise.resolve();
        }
        if (!canAccept()) {
            onEvent?.({ type: "error", message: "Hệ thống đang bận, thử lại sau." });
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            const entry = {
                exe,
                args,
                stdin,
                cwd,
                parser,
                signal,
                onEvent,
                timeoutMs: runTimeoutMs,
                resolve,
                cancelled: false,
            };

            if (activeCount < maxConcurrent) {
                startEntry(entry);
                return;
            }

            const onQueuedAbort = () => {
                entry.cancelled = true;
                const idx = queue.indexOf(entry);
                if (idx !== -1) queue.splice(idx, 1);
                resolve();
            };

            signal?.addEventListener("abort", onQueuedAbort, { once: true });
            const origResolve = entry.resolve;
            entry.resolve = () => {
                signal?.removeEventListener("abort", onQueuedAbort);
                origResolve();
            };
            queue.push(entry);
        });
    }

    function stopAll() {
        while (queue.length > 0) {
            const entry = queue.shift();
            entry.cancelled = true;
            entry.resolve();
        }
        for (const handle of Array.from(activeEntries)) {
            handle.stop();
        }
    }

    return { run, canAccept, stopAll };
}
