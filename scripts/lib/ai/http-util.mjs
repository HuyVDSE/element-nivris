/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

const MAX_BODY_BYTES = 4 * 1024 * 1024;

export function sendJson(res, status, data) {
    if (res.writableEnded) return;
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(data));
}

export function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        let tooLarge = false;

        req.on("data", (chunk) => {
            if (tooLarge) return;
            total += chunk.length;
            if (total > MAX_BODY_BYTES) {
                tooLarge = true;
                reject({ status: 413, code: "too-large", message: "Nội dung yêu cầu vượt quá 4 MB." });
                req.resume();
                return;
            }
            chunks.push(chunk);
        });

        req.on("error", () => {
            if (!tooLarge) {
                reject({ status: 400, code: "bad-request", message: "Không đọc được nội dung yêu cầu." });
            }
        });

        req.on("end", () => {
            if (tooLarge) return;
            const raw = Buffer.concat(chunks).toString("utf-8");
            try {
                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                    reject({ status: 400, code: "bad-request", message: "Nội dung yêu cầu phải là đối tượng JSON." });
                    return;
                }
                resolve(parsed);
            } catch {
                reject({ status: 400, code: "bad-request", message: "Dữ liệu yêu cầu không phải JSON hợp lệ." });
            }
        });
    });
}

/** Đọc thân nhị phân. Vượt giới hạn thì trả null nhưng vẫn đọc hết để trình duyệt nhận được phản hồi. */
export function readBinaryBody(req, maxBytes) {
    return new Promise((resolve, reject) => {
        let chunks = [];
        let total = 0;
        req.on("data", (chunk) => {
            total += chunk.length;
            if (total > maxBytes) chunks = [];
            else chunks.push(chunk);
        });
        req.on("error", reject);
        req.on("end", () => resolve(total > maxBytes ? null : Buffer.concat(chunks)));
    });
}
