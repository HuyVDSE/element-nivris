/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import fs from "node:fs";
import path from "node:path";

import { findSecretFiles } from "./folders.mjs";

// Ký tự có nghĩa trong luật quyền của Claude Code. Thư mục chứa chúng có thể khiến luật cấm không
// khớp, nên từ chối luôn thay vì chạy với luật sai.
const PATTERN_CHARS = /[()[\]{}*?!\\]/;

/** `D:\a\b` -> `//d/a/b`, dạng đường dẫn tuyệt đối trong luật quyền của Claude Code. */
export function toRulePath(p) {
    const posix = p.replace(/\\/g, "/").replace(/\/+$/, "");
    const drive = posix.match(/^([A-Za-z]):(.*)$/);
    return drive ? `//${drive[1].toLowerCase()}${drive[2]}` : `/${posix}`;
}

export function buildThreadSettings({ threadDir, folders }) {
    const allow = [];
    const deny = ["Read(**/.env*)"];
    for (const dir of [threadDir, ...folders.map((f) => f.path)]) {
        const rule = toRulePath(dir);
        if (PATTERN_CHARS.test(rule)) {
            throw new Error(`Đường dẫn có ký tự đặc biệt nên không đặt được luật bảo vệ: ${dir}`);
        }
        allow.push(`Read(${rule}/**)`);
        deny.push(`Read(${rule}/**/.env*)`);
    }
    for (const folder of folders) {
        for (const file of findSecretFiles(folder.path)) {
            const rule = toRulePath(file);
            if (PATTERN_CHARS.test(rule)) {
                throw new Error(`Không đặt được luật bảo vệ cho file ${file}`);
            }
            deny.push(`Read(${rule})`);
        }
    }
    return { permissions: { allow, deny } };
}

function relativeInside(root, target) {
    const rel = path.relative(root, target);
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.replace(/\\/g, "/") : null;
}

/** Đổi đường dẫn tuyệt đối trong nhật ký công cụ thành tên người dùng hiểu được. */
export function createDescriber({ threadDir, folders }) {
    return (tool, input) => {
        const raw = tool === "Read" ? input?.file_path : input?.path;
        const target = typeof raw === "string" && raw ? path.resolve(threadDir, raw) : threadDir;
        const inThread = relativeInside(threadDir, target);
        if (inThread) return { scope: "thread", label: path.basename(inThread) };
        for (const folder of folders) {
            const rel = relativeInside(folder.path, target);
            if (rel) return { scope: "folder", label: `${folder.name}/${rel}` };
            if (path.relative(folder.path, target) === "") return { scope: "folder", label: folder.name };
        }
        return { scope: "other", label: path.basename(target) };
    };
}

/** Đổi tên thư mục người dùng chọn thành đường dẫn đã khai. Ném lỗi kèm tên nếu không dùng được. */
export function resolveFolders(names, configured) {
    return names.map((n) => {
        const entry = configured.find((f) => f.name === n);
        let ok = false;
        try {
            ok = Boolean(entry) && fs.statSync(entry.path).isDirectory();
        } catch {
            ok = false;
        }
        if (!ok) throw new Error(`Thư mục không tồn tại hoặc chưa được cấu hình: ${n}`);
        return { name: entry.name, path: path.resolve(entry.path) };
    });
}
