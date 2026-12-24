/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import fs from "node:fs";
import path from "node:path";

import { docxToText, xlsxToText } from "./office-text.mjs";

export const MAX_FILE_BYTES = 20 * 1024 * 1024;

const ID_RE = /^[0-9a-f]{64}$/;
const CONVERTERS = { docx: docxToText, xlsx: xlsxToText };
// Trùng với READABLE_EXTENSIONS trong src/nivris/threadMedia.ts.
const DIRECT = new Set(
    (
        "png jpg jpeg gif webp pdf txt md csv tsv json xml html yml yaml log sql " +
        "ts tsx js jsx mjs java kt py cs go rb php sh ps1 css scss xhtml properties"
    ).split(" "),
);

export class ThreadFileError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

export function isFileId(id) {
    return typeof id === "string" && ID_RE.test(id);
}

export function findSaved(dir, ids) {
    const names = fs.readdirSync(dir);
    const paths = {};
    for (const id of ids) {
        const hit = names.find((n) => n.startsWith(`${id.slice(0, 32)}.`) && !n.endsWith(".tmp"));
        if (hit) paths[id] = path.join(dir, hit);
    }
    return paths;
}

/** Tên trên đĩa lấy từ mã file; từ tên gốc chỉ dùng phần đuôi nằm trong danh sách cho phép. */
export function saveThreadFile(dir, { id, name, data }) {
    if (data.length > MAX_FILE_BYTES) throw new ThreadFileError(413, "too-large", "File vượt quá 20 MB.");
    const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
    let outName = `${id.slice(0, 32)}.${ext}`;
    let content = data;
    if (Object.hasOwn(CONVERTERS, ext)) {
        try {
            content = CONVERTERS[ext](data);
        } catch (err) {
            throw new ThreadFileError(422, "unreadable", `Không đọc được file .${ext}: ${err.message}`);
        }
        outName += ".txt";
    } else if (!DIRECT.has(ext)) {
        throw new ThreadFileError(415, "unsupported", "Chưa đọc được loại file này.");
    }
    const target = path.join(dir, outName);
    fs.writeFileSync(`${target}.tmp`, content);
    fs.renameSync(`${target}.tmp`, target);
    return target;
}
