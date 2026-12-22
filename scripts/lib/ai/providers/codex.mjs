/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import path from "node:path";

const DISABLED_FEATURES = [
    "shell_tool",
    "unified_exec",
    "code_mode_host",
    "apps",
    "browser_use",
    "computer_use",
    "image_generation",
    "plugins",
    "hooks",
];

function fallbackEndError(label, { code, stderr }) {
    const tail = typeof stderr === "string" ? stderr.trim().slice(-500) : "";
    if (tail) return { type: "error", message: tail };
    return { type: "error", message: `${label} kết thúc mà không trả lời (mã ${code}).` };
}

export default {
    id: "codex",
    label: "Codex",
    capabilities: {
        streaming: false,
        folderRead: false,
        ephemeral: true,
    },

    candidates(env = process.env) {
        const list = [];
        if (env.APPDATA) {
            const base = path.win32.join(env.APPDATA, "npm", "node_modules", "@openai", "codex", "node_modules", "@openai");
            list.push(
                path.win32.join(base, "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe"),
                path.win32.join(base, "codex-win32-arm64", "vendor", "aarch64-pc-windows-msvc", "bin", "codex.exe"),
            );
        }
        return list;
    },

    exeNames(platform = process.platform) {
        return platform === "win32" ? ["codex.exe"] : ["codex"];
    },

    buildRun({ prompt, model, folder }) {
        if (folder) {
            throw new Error("Codex không hỗ trợ đọc thư mục.");
        }
        const args = [
            "exec",
            "--json",
            "--ephemeral",
            "--ignore-user-config",
            "--ignore-rules",
            "--skip-git-repo-check",
            "-s",
            "read-only",
            "-c",
            'approval_policy="never"',
            "-c",
            'web_search="disabled"',
        ];
        for (const feature of DISABLED_FEATURES) {
            args.push("--disable", feature);
        }
        if (typeof model === "string" && model.trim()) {
            args.push("--model", model.trim());
        }
        args.push("-");
        return { args, stdin: prompt };
    },

    createParser() {
        let finished = false;
        let lastAgentMessage = "";
        let lastError = "";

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

                if (obj.type === "item.completed") {
                    if (obj.item?.type === "error") {
                        // Chỉ là cảnh báo nội bộ của Codex, không phải lỗi kết thúc.
                        return [];
                    }
                    if (obj.item?.type === "agent_message" && typeof obj.item.text === "string") {
                        lastAgentMessage = obj.item.text;
                        return [{ type: "delta", text: `${obj.item.text}\n\n` }];
                    }
                    return [];
                }

                if (obj.type === "error" && typeof obj.message === "string" && obj.message.trim()) {
                    lastError = obj.message;
                    return [];
                }

                if (obj.type === "turn.failed") {
                    finished = true;
                    const msg = typeof obj.error?.message === "string" && obj.error.message.trim()
                        ? obj.error.message
                        : lastError || "Codex báo lỗi.";
                    return [{ type: "error", message: msg }];
                }

                if (obj.type === "turn.completed") {
                    finished = true;
                    if (!lastAgentMessage.trim()) {
                        return [{ type: "error", message: "Codex không trả về nội dung." }];
                    }
                    return [{ type: "done", text: lastAgentMessage }];
                }

                return [];
            },

            end({ code, stderr }) {
                if (finished) return [];
                finished = true;
                if (lastError) {
                    return [{ type: "error", message: lastError }];
                }
                return [fallbackEndError("Codex", { code, stderr })];
            },
        };
    },
};
