/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import os from "node:os";
import path from "node:path";

const BASE_DENY = [
    "write_file(*)",
    "command(*)",
    "mcp(*)",
    "read_url(*)",
    "execute_url(*)",
    "download_url(*)",
];

function fallbackEndError(label, { code, stderr }) {
    const tail = typeof stderr === "string" ? stderr.trim().slice(-500) : "";
    if (tail) return { type: "error", message: tail };
    return { type: "error", message: `${label} kết thúc mà không trả lời (mã ${code}).` };
}

export default {
    id: "antigravity",
    label: "Antigravity",
    capabilities: {
        streaming: true,
        folderRead: true,
        ephemeral: false,
    },

    candidates(env = process.env) {
        const list = [];
        if (env.LOCALAPPDATA) {
            list.push(path.win32.join(env.LOCALAPPDATA, "agy", "bin", "agy.exe"));
        }
        if (env.USERPROFILE) {
            list.push(path.win32.join(env.USERPROFILE, ".local", "bin", "agy.exe"));
        }
        if (env.HOME) {
            list.push(path.posix.join(env.HOME, ".local", "bin", "agy"));
        }
        if (list.length === 0) {
            const home = os.homedir();
            list.push(path.join(home, ".local", "bin", process.platform === "win32" ? "agy.exe" : "agy"));
        }
        return list;
    },

    exeNames(platform = process.platform) {
        return platform === "win32" ? ["agy.exe"] : ["agy"];
    },

    buildRun({ prompt, model, folder }) {
        const deny = [...BASE_DENY];
        if (!folder) {
            deny.push("read_file(*)");
        } else {
            for (const file of folder.secretFiles ?? []) {
                const normalized = String(file).replace(/\\/g, "/");
                deny.push(`read_file(${normalized})`);
            }
        }
        const settings = JSON.stringify({ permissions: { deny } });
        const args = [
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--sandbox",
            "--disable-slash-commands",
            "--settings",
            settings,
        ];
        if (typeof model === "string" && model.trim()) {
            args.push("--model", model.trim());
        }
        const stdin = `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`;
        return { args, stdin };
    },

    createParser() {
        let finished = false;
        return {
            push(line) {
                if (finished) return [];
                let obj;
                try {
                    obj = JSON.parse(line);
                } catch {
                    return [];
                }
                if (!obj || typeof obj !== "object") return [];

                if (
                    obj.event === "step_update" &&
                    obj.step_update?.step_type === "agent_response" &&
                    typeof obj.step_update?.text_delta === "string" &&
                    obj.step_update.text_delta.length > 0
                ) {
                    return [{ type: "delta", text: obj.step_update.text_delta }];
                }

                if (obj.event === "result") {
                    finished = true;
                    const res = obj.result ?? {};
                    if (res.status === "SUCCESS") {
                        const text = typeof res.response === "string" ? res.response.trim() : "";
                        if (!text) {
                            return [{ type: "error", message: "Antigravity không trả về nội dung." }];
                        }
                        return [{ type: "done", text }];
                    }
                    const msg = typeof res.error === "string" && res.error.trim()
                        ? res.error
                        : `Antigravity báo lỗi: ${res.status ?? "UNKNOWN"}`;
                    return [{ type: "error", message: msg }];
                }

                return [];
            },

            end({ code, stderr }) {
                if (finished) return [];
                finished = true;
                return [fallbackEndError("Antigravity", { code, stderr })];
            },
        };
    },
};
