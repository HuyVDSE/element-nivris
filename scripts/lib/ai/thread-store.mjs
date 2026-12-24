/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// Mỗi thread có một thư mục riêng, cố định: `claude --resume` chỉ tìm thấy phiên khi chạy lại đúng
// thư mục cũ, và Claude ở thread này không đọc được file của thread khác.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const KEY_RE = /^[0-9a-f]{64}$/;
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const THREAD_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function isThreadKey(key) {
    return typeof key === "string" && KEY_RE.test(key);
}

export function isSessionId(id) {
    return typeof id === "string" && UUID_RE.test(id);
}

export function defaultClaudeDir(env = process.env) {
    return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
}

export function createThreadStore({ workDir, claudeDir = defaultClaudeDir(), now = Date.now }) {
    const threadsDir = path.join(workDir, "threads");
    // Để ngoài thư mục thread: Claude đọc được thư mục đó nên không đặt cấu hình quyền ở trong.
    const metaDir = path.join(workDir, "threads-meta");

    // 32 ký tự đầu là đủ phân biệt, và giữ đường dẫn dưới giới hạn 260 ký tự của Windows.
    function name(key) {
        if (!isThreadKey(key)) throw new Error("Khóa thread không hợp lệ.");
        return key.slice(0, 32);
    }

    const dirOf = (n) => path.join(threadsDir, n);
    const metaOf = (n) => path.join(metaDir, `${n}.json`);
    const settingsOf = (n) => path.join(metaDir, `${n}.settings.json`);

    function readSessions(n) {
        try {
            const ids = JSON.parse(fs.readFileSync(metaOf(n), "utf-8")).sessions;
            return Array.isArray(ids) ? ids.filter(isSessionId) : [];
        } catch {
            return [];
        }
    }

    function touch(n, sessions) {
        fs.mkdirSync(metaDir, { recursive: true });
        fs.writeFileSync(metaOf(n), JSON.stringify({ usedAt: now(), sessions }));
    }

    /** Chỉ xóa nhật ký của những phiên do chính helper tạo, không đụng phiên khác của người dùng. */
    function removeTranscripts(n, sessions) {
        const projectsDir = path.join(claudeDir, "projects");
        let projects;
        try {
            projects = fs.readdirSync(projectsDir, { withFileTypes: true }).filter((e) => e.isDirectory());
        } catch {
            return;
        }
        for (const project of projects) {
            for (const id of sessions) {
                const base = path.join(projectsDir, project.name, id);
                fs.rmSync(`${base}.jsonl`, { force: true });
                fs.rmSync(base, { recursive: true, force: true });
            }
            // Thư mục nhật ký mang tên thư mục thread nên cũng là của helper; rmdir chỉ xóa khi đã rỗng.
            if (project.name.endsWith(`-${n}`)) {
                try {
                    fs.rmdirSync(path.join(projectsDir, project.name));
                } catch {
                    // còn file khác thì để nguyên
                }
            }
        }
    }

    function removeByName(n) {
        removeTranscripts(n, readSessions(n));
        // Windows giữ thư mục tới khi Claude vừa bị dừng thoát hẳn, nên thử lại một lúc.
        fs.rmSync(dirOf(n), { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
        fs.rmSync(settingsOf(n), { force: true });
        fs.rmSync(metaOf(n), { force: true });
    }

    return {
        dir(key) {
            const n = name(key);
            fs.mkdirSync(dirOf(n), { recursive: true });
            touch(n, readSessions(n));
            return dirOf(n);
        },

        filesDir(key) {
            const dir = path.join(this.dir(key), "files");
            fs.mkdirSync(dir, { recursive: true });
            return dir;
        },

        writeSettings(key, settings) {
            const n = name(key);
            fs.mkdirSync(metaDir, { recursive: true });
            fs.writeFileSync(settingsOf(n), JSON.stringify(settings));
            return settingsOf(n);
        },

        hasSession(key, id) {
            return readSessions(name(key)).includes(id);
        },

        addSession(key, id) {
            const n = name(key);
            const sessions = readSessions(n);
            touch(n, sessions.includes(id) ? sessions : [...sessions, id]);
        },

        clear(key) {
            removeByName(name(key));
        },

        sweep(maxAgeMs = THREAD_MAX_AGE_MS) {
            let names;
            try {
                names = fs.readdirSync(threadsDir);
            } catch {
                return;
            }
            for (const n of names) {
                if (!/^[0-9a-f]{32}$/.test(n)) continue;
                try {
                    let usedAt;
                    try {
                        usedAt = JSON.parse(fs.readFileSync(metaOf(n), "utf-8")).usedAt;
                    } catch {
                        usedAt = fs.statSync(dirOf(n)).mtimeMs;
                    }
                    if (now() - usedAt > maxAgeMs) removeByName(n);
                } catch {
                    // file đang bị khóa thì để lần dọn sau
                }
            }
        },
    };
}
