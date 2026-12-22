/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const STATUSES = ["Backlog", "Ready", "Doing", "Review/Test", "Done"];
const ENVS = ["coding", "dev", "prod"];
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const SAFE_FILENAME = /^[^\\/:*?"<>|]+\.md$/;

export class CardError extends Error {
    constructor(httpStatus, code, message) {
        super(message);
        this.name = "CardError";
        this.httpStatus = httpStatus;
        this.code = code;
    }
}

export function slugify(title) {
    const normalized = String(title ?? "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "d")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60)
        .replace(/-+$/g, "");

    if (!normalized) return "the";
    if (WINDOWS_RESERVED.test(normalized)) return `the-${normalized}`;
    return normalized;
}

function hashBuffer(buf) {
    return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
}

function parseYamlScalar(raw) {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
        try {
            const parsed = JSON.parse(trimmed);
            if (typeof parsed === "string") return parsed;
        } catch {
            // rơi xuống tách ngoặc đơn giản
        }
        return trimmed.slice(1, -1);
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
        return trimmed.slice(1, -1).replace(/''/g, "'");
    }
    return trimmed;
}

function extractFrontmatterBlock(text) {
    const startOffset = text.startsWith("\uFEFF") ? 1 : 0;
    const openMatch = /^---(\r?\n)/.exec(text.slice(startOffset));
    if (!openMatch) return null;

    const bodyStart = startOffset + openMatch[0].length;
    let pos = bodyStart;
    while (pos <= text.length) {
        const nlIdx = text.indexOf("\n", pos);
        const lineEnd = nlIdx === -1 ? text.length : nlIdx;
        const lineNoCr = text.slice(pos, lineEnd).replace(/\r$/, "");
        if (lineNoCr === "---") {
            return {
                contentStart: bodyStart,
                contentEnd: pos,
                content: text.slice(bodyStart, pos),
            };
        }
        if (nlIdx === -1) break;
        pos = nlIdx + 1;
    }
    return null;
}

function parseFrontmatterFields(content) {
    const fields = {};
    for (const rawLine of content.split(/\r?\n/)) {
        const idx = rawLine.indexOf(":");
        if (idx <= 0) continue;
        const key = rawLine.slice(0, idx).trim();
        const val = rawLine.slice(idx + 1);
        if (key) fields[key] = parseYamlScalar(val);
    }
    return fields;
}

export function createCardStore({ cardsDir, owners = [], defaultOwner = "" }) {
    const cleanOwners = Array.isArray(owners)
        ? owners.filter((o) => typeof o === "string" && o.trim()).map((o) => o.trim())
        : [];
    const resolvedDefaultOwner =
        typeof defaultOwner === "string" && cleanOwners.includes(defaultOwner)
            ? defaultOwner
            : cleanOwners[0] ?? "";

    const options = {
        statuses: [...STATUSES],
        owners: [...cleanOwners],
        envs: [...ENVS],
        defaultOwner: resolvedDefaultOwner,
    };

    function ensureVaultDir() {
        if (!cardsDir || !fs.existsSync(cardsDir)) {
            throw new CardError(404, "vault-not-found", `Không tìm thấy thư mục thẻ: ${cardsDir ?? ""}`);
        }
        let stat;
        try {
            stat = fs.statSync(cardsDir);
        } catch {
            throw new CardError(404, "vault-not-found", `Không tìm thấy thư mục thẻ: ${cardsDir}`);
        }
        if (!stat.isDirectory()) {
            throw new CardError(404, "vault-not-found", `Đường dẫn thẻ không phải thư mục: ${cardsDir}`);
        }
    }

    function list() {
        ensureVaultDir();
        const entries = fs.readdirSync(cardsDir, { withFileTypes: true });
        const cards = [];

        for (const entry of entries) {
            if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".md")) continue;
            const fullPath = path.join(cardsDir, entry.name);
            try {
                const buf = fs.readFileSync(fullPath);
                const text = buf.toString("utf-8");
                const fm = extractFrontmatterBlock(text);
                if (!fm) continue;
                const fields = parseFrontmatterFields(fm.content);
                if (fields.type !== "task") continue;
                cards.push({
                    file: entry.name,
                    title: fields.title || entry.name.replace(/\.md$/, ""),
                    status: fields.status || "",
                    owner: fields.owner || "",
                    env: fields.env || "",
                    version: hashBuffer(buf),
                });
            } catch {
                // bỏ qua file hỏng
            }
        }

        cards.sort((a, b) => a.file.localeCompare(b.file));
        return { cards, options };
    }

    function create(card) {
        ensureVaultDir();
        if (!card || typeof card !== "object") {
            throw new CardError(400, "invalid-card", "Dữ liệu thẻ không hợp lệ.");
        }

        const rawTitle = typeof card.title === "string" ? card.title : "";
        const title = rawTitle.replace(/\s+/g, " ").trim();
        if (title.length < 1 || title.length > 200) {
            throw new CardError(400, "invalid-card", "Tiêu đề thẻ phải từ 1 đến 200 ký tự.");
        }

        const summary = card.summary === undefined || card.summary === null ? "" : card.summary;
        if (typeof summary !== "string" || summary.length > 5000) {
            throw new CardError(400, "invalid-card", "Tóm tắt thẻ không hợp lệ hoặc vượt quá 5000 ký tự.");
        }

        if (typeof card.status !== "string" || !STATUSES.includes(card.status)) {
            throw new CardError(400, "invalid-card", "Trạng thái thẻ không hợp lệ.");
        }

        if (typeof card.owner !== "string" || !cleanOwners.includes(card.owner)) {
            throw new CardError(400, "invalid-card", "Người phụ trách không thuộc danh sách cho phép.");
        }

        if (typeof card.env !== "string" || !ENVS.includes(card.env)) {
            throw new CardError(400, "invalid-card", "Môi trường (env) không hợp lệ.");
        }

        const rawSources = card.sources === undefined ? [] : card.sources;
        if (!Array.isArray(rawSources) || rawSources.length > 20) {
            throw new CardError(400, "invalid-card", "Danh sách nguồn không hợp lệ (tối đa 20 nguồn).");
        }

        const cleanSources = [];
        for (const src of rawSources) {
            if (!src || typeof src !== "object" || typeof src.url !== "string") {
                throw new CardError(400, "invalid-card", "Nguồn đính kèm không hợp lệ.");
            }
            const url = src.url.trim();
            if (!url.startsWith("https://matrix.to/#/") || /[\s)]/.test(url)) {
                throw new CardError(400, "invalid-card", "Liên kết nguồn phải bắt đầu bằng https://matrix.to/#/ và không chứa khoảng trắng hay dấu ')'.");
            }
            const rawLabel = typeof src.label === "string" ? src.label : "";
            const label = rawLabel
                .replace(/[\r\n]+/g, " ")
                .replace(/[\[\]()]/g, "")
                .replace(/\s+/g, " ")
                .trim() || url;
            cleanSources.push({ label, url });
        }

        const lines = [
            "---",
            "type: task",
            `title: ${JSON.stringify(title)}`,
            `status: ${card.status}`,
            `owner: ${card.owner}`,
            `env: ${card.env}`,
            "tags: [work-list]",
            "---",
            `# ${title}`,
            "",
            summary.replace(/\r\n/g, "\n"),
        ];

        if (cleanSources.length > 0) {
            lines.push("", "Nguồn:");
            for (const src of cleanSources) {
                lines.push(`- [${src.label}](${src.url})`);
            }
        }

        const content = `${lines.join("\n")}\n`;
        const buf = Buffer.from(content, "utf-8");
        const baseSlug = slugify(title);

        for (let i = 1; i <= 1000; i++) {
            const filename = i === 1 ? `${baseSlug}.md` : `${baseSlug}-${i}.md`;
            const fullPath = path.join(cardsDir, filename);
            try {
                // Cờ wx đảm bảo không bao giờ ghi đè file đã tồn tại.
                fs.writeFileSync(fullPath, buf, { flag: "wx" });
                return { file: filename, version: hashBuffer(buf) };
            } catch (err) {
                if (err?.code === "EEXIST") continue;
                throw err;
            }
        }

        throw new CardError(500, "write-failed", "Không thể tạo tên file duy nhất cho thẻ.");
    }

    function setStatus(file, { status, version } = {}) {
        ensureVaultDir();

        if (typeof file !== "string" || !SAFE_FILENAME.test(file) || path.basename(file) !== file) {
            throw new CardError(400, "invalid-card", "Tên file thẻ không hợp lệ.");
        }
        if (typeof status !== "string" || !STATUSES.includes(status)) {
            throw new CardError(400, "invalid-card", "Trạng thái thẻ không hợp lệ.");
        }
        if (typeof version !== "string" || !version.trim()) {
            throw new CardError(400, "invalid-card", "Thiếu mã phiên bản thẻ.");
        }

        const fullPath = path.join(cardsDir, file);
        let stat;
        try {
            stat = fs.lstatSync(fullPath);
        } catch (err) {
            if (err?.code === "ENOENT") {
                throw new CardError(404, "card-not-found", "Không tìm thấy thẻ.");
            }
            throw err;
        }
        if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new CardError(400, "invalid-card", "Đường dẫn thẻ không hợp lệ.");
        }

        const buf = fs.readFileSync(fullPath);
        const currentVersion = hashBuffer(buf);
        if (currentVersion !== version) {
            throw new CardError(409, "changed", "Thẻ vừa được sửa ở nơi khác, hãy tải lại.");
        }

        const text = buf.toString("utf-8");
        const fm = extractFrontmatterBlock(text);
        if (!fm) {
            throw new CardError(422, "no-status", "Thẻ không có frontmatter hợp lệ.");
        }

        // Chỉ thay giá trị trên dòng status: đầu tiên trong frontmatter, giữ nguyên toàn bộ byte còn lại.
        let replaced = false;
        const updatedFm = fm.content.replace(/^(status:[ \t]*)([^\r\n]*)/m, (_m, prefix) => {
            replaced = true;
            return `${prefix}${status}`;
        });

        if (!replaced) {
            throw new CardError(422, "no-status", "Thẻ không có trường status trong frontmatter.");
        }

        const nextText = text.slice(0, fm.contentStart) + updatedFm + text.slice(fm.contentEnd);
        const nextBuf = Buffer.from(nextText, "utf-8");
        fs.writeFileSync(fullPath, nextBuf);
        return { version: hashBuffer(nextBuf) };
    }

    return { list, create, setStatus };
}
