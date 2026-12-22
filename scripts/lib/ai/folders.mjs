/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import fs from "node:fs";
import path from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", ".venv"]);

export function findSecretFiles(dir) {
    const results = [];
    if (!dir || !fs.existsSync(dir)) return results;

    function walk(current) {
        let entries;
        try {
            entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = path.join(current, entry.name);
            // Không đi theo symlink để tránh thoát ra ngoài thư mục cho phép hoặc vòng lặp, nhưng
            // bản thân một symlink tên .env* vẫn đọc ra bí mật nên vẫn phải chặn.
            if (entry.isSymbolicLink()) {
                if (entry.name.startsWith(".env")) results.push(full);
                continue;
            }
            if (entry.isDirectory()) {
                if (SKIP_DIRS.has(entry.name)) continue;
                walk(full);
            } else if (entry.isFile() && entry.name.startsWith(".env")) {
                results.push(full);
            }
        }
    }

    walk(dir);
    return results;
}
