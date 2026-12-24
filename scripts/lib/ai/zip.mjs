/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// Bộ đọc zip tối thiểu cho .docx và .xlsx: chỉ stored và deflate, không zip64, không mật khẩu.

import zlib from "node:zlib";

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

export function readZip(buf, { maxTotal = 50 * 1024 * 1024 } = {}) {
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
        if (buf.readUInt32LE(i) === EOCD_SIG) {
            eocd = i;
            break;
        }
    }
    if (eocd === -1) throw new Error("Không phải file zip hợp lệ.");

    const entries = new Map();
    const count = buf.readUInt16LE(eocd + 10);
    let pos = buf.readUInt32LE(eocd + 16);
    for (let i = 0; i < count; i++) {
        if (buf.readUInt32LE(pos) !== CENTRAL_SIG) throw new Error("Mục lục zip bị hỏng.");
        const nameLen = buf.readUInt16LE(pos + 28);
        entries.set(buf.toString("utf-8", pos + 46, pos + 46 + nameLen), {
            encrypted: (buf.readUInt16LE(pos + 8) & 1) === 1,
            method: buf.readUInt16LE(pos + 10),
            size: buf.readUInt32LE(pos + 20),
            offset: buf.readUInt32LE(pos + 42),
        });
        pos += 46 + nameLen + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
    }

    let left = maxTotal;
    return {
        names: [...entries.keys()],
        /** Trả null khi không có mục này. */
        read(name) {
            const e = entries.get(name);
            if (!e) return null;
            if (e.encrypted) throw new Error("File có mật khẩu.");
            if (buf.readUInt32LE(e.offset) !== LOCAL_SIG) throw new Error("File zip bị hỏng.");
            const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
            const raw = buf.subarray(start, start + e.size);
            let data;
            if (e.method === 0) data = raw;
            // maxOutputLength chặn zip bom ngay khi bung, không tin kích thước ghi trong mục lục.
            else if (e.method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, left) });
            else throw new Error("Kiểu nén không hỗ trợ.");
            left -= data.length;
            if (left < 0) throw new Error("File bung ra quá lớn.");
            return data.toString("utf-8");
        },
    };
}
