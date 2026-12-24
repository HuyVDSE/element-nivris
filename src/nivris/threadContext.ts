/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import type { StoredNivrisMessage } from "./NivrisMessageDb.ts";

export const THREAD_MAX_BODY = 20_000;
export const THREAD_MAX_TOTAL = 120_000;

const TITLE_MAX_LEN = 80;

/** An attachment that could be fetched for the AI. */
export interface ThreadFile {
    eventId: string;
    name: string;
    size: number;
    mime: string;
    url: string;
    encrypted: { key: string; iv: string; sha256: string } | null;
}

/** Marks an attachment the AI has not seen; the agent swaps it for a path once the file is ready. */
export const UNSEEN_MARK = ", AI chưa xem nội dung]";

export interface ThreadItem {
    record: StoredNivrisMessage | null;
    attachment: boolean;
    file?: ThreadFile | null;
    decryptionFailed: boolean;
}

export interface ThreadRead {
    roomId: string;
    rootId: string;
    roomName: string;
    title: string;
    messages: StoredNivrisMessage[];
    total: number;
    undecryptable: number;
    omitted: number;
    truncated: number;
    attachments: number;
    /** Attachments in `messages` that can be downloaded, oldest first. */
    files?: ThreadFile[];
    historyComplete: boolean;
}

export interface HtmlNodeLike {
    nodeType: number;
    nodeName: string;
    textContent: string | null;
    childNodes: ArrayLike<HtmlNodeLike>;
}

const NODE_ELEMENT = 1;
const NODE_TEXT = 3;
const NODE_DOCUMENT = 9;
const NODE_FRAGMENT = 11;

const BLOCK_TAGS = new Set([
    "P",
    "DIV",
    "LI",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "PRE",
    "BLOCKQUOTE",
    "TABLE",
]);

const CELL_BREAK_TAGS = new Set([
    "BR",
    "P",
    "DIV",
    "LI",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "PRE",
    "BLOCKQUOTE",
    "TABLE",
    "TR",
]);

const ATTACHMENT_LABELS: Record<string, string> = {
    "m.image": "ảnh",
    "m.file": "file",
    "m.video": "video",
    "m.audio": "âm thanh",
};

function collectCellText(cell: HtmlNodeLike): string {
    const parts: string[] = [];

    const walkCell = (node: HtmlNodeLike): void => {
        if (node.nodeType === NODE_TEXT) {
            if (node.textContent) parts.push(node.textContent);
            return;
        }
        if (node.nodeType === NODE_ELEMENT) {
            const tag = node.nodeName.toUpperCase();
            if (tag === "MX-REPLY") return;
            if (tag === "BR") {
                parts.push(" ");
                return;
            }
            const isBreak = CELL_BREAK_TAGS.has(tag);
            if (isBreak) parts.push(" ");
            for (let i = 0; i < node.childNodes.length; i++) {
                walkCell(node.childNodes[i]);
            }
            if (isBreak) parts.push(" ");
            return;
        }
        if (node.nodeType === NODE_DOCUMENT || node.nodeType === NODE_FRAGMENT) {
            for (let i = 0; i < node.childNodes.length; i++) {
                walkCell(node.childNodes[i]);
            }
        }
    };

    for (let i = 0; i < cell.childNodes.length; i++) {
        walkCell(cell.childNodes[i]);
    }
    return parts.join("").replace(/\s+/g, " ").trim();
}

export function htmlToText(node: HtmlNodeLike): string {
    const lines: { text: string; pre: boolean; raw?: boolean }[] = [];
    let current = "";
    let currentPre = false;

    const flushLine = (forceEmpty: boolean): void => {
        if (currentPre) {
            lines.push({ text: current, pre: true });
            current = "";
            return;
        }
        const trimmed = current.trim();
        if (trimmed !== "" || forceEmpty) {
            lines.push({ text: trimmed, pre: false });
        }
        current = "";
    };

    const appendInline = (raw: string): void => {
        const collapsed = raw.replace(/\s+/g, " ");
        if (!collapsed) return;
        if (current === "" || current.endsWith(" ")) {
            const stripped = collapsed.replace(/^ /, "");
            if (stripped) current += stripped;
        } else {
            current += collapsed;
        }
    };

    const appendPre = (raw: string): void => {
        const segments = raw.split(/\r?\n/);
        for (let i = 0; i < segments.length; i++) {
            current += segments[i];
            if (i < segments.length - 1) {
                lines.push({ text: current, pre: true });
                current = "";
            }
        }
    };

    const walkChildren = (parent: HtmlNodeLike, inPre: boolean): void => {
        for (let i = 0; i < parent.childNodes.length; i++) {
            walk(parent.childNodes[i], inPre);
        }
    };

    const walk = (n: HtmlNodeLike, inPre: boolean): void => {
        if (n.nodeType === NODE_TEXT) {
            const text = n.textContent ?? "";
            if (inPre) {
                appendPre(text);
            } else {
                appendInline(text);
            }
            return;
        }

        if (n.nodeType === NODE_ELEMENT) {
            const tag = n.nodeName.toUpperCase();
            if (tag === "MX-REPLY") return;

            if (tag === "BR") {
                if (inPre) {
                    lines.push({ text: current, pre: true });
                    current = "";
                } else {
                    flushLine(true);
                }
                return;
            }

            if (tag === "TR") {
                flushLine(false);
                const cells: string[] = [];
                for (let i = 0; i < n.childNodes.length; i++) {
                    const child = n.childNodes[i];
                    if (child.nodeType !== NODE_ELEMENT) continue;
                    const childTag = child.nodeName.toUpperCase();
                    if (childTag === "TH" || childTag === "TD") {
                        cells.push(collectCellText(child));
                    }
                }
                if (cells.length > 0) {
                    lines.push({ text: cells.join(" | "), pre: false, raw: true });
                }
                return;
            }

            if (tag === "PRE") {
                flushLine(false);
                const prevPre = currentPre;
                currentPre = true;
                walkChildren(n, true);
                if (current !== "") {
                    lines.push({ text: current, pre: true });
                    current = "";
                }
                currentPre = prevPre;
                return;
            }

            if (BLOCK_TAGS.has(tag)) {
                flushLine(false);
                walkChildren(n, inPre);
                flushLine(false);
                return;
            }

            walkChildren(n, inPre);
            return;
        }

        if (n.nodeType === NODE_DOCUMENT || n.nodeType === NODE_FRAGMENT) {
            walkChildren(n, inPre);
        }
    };

    walk(node, false);
    flushLine(false);

    const out: string[] = [];
    let prevBlank = false;
    for (const line of lines) {
        const text = line.pre || line.raw ? line.text : line.text.trim();
        const isBlank = text.trim() === "";
        if (isBlank) {
            if (out.length === 0 || prevBlank) continue;
            out.push("");
            prevBlank = true;
        } else {
            out.push(text);
            prevBlank = false;
        }
    }
    while (out.length > 0 && out[out.length - 1] === "") {
        out.pop();
    }
    return out.join("\n");
}

export function isEditEvent(wireContent: Record<string, unknown>): boolean {
    const relatesTo = wireContent["m.relates_to"];
    if (!relatesTo || typeof relatesTo !== "object") return false;
    return (relatesTo as Record<string, unknown>).rel_type === "m.replace";
}

export function describeContent(
    content: Record<string, unknown>,
    htmlText: string | null,
): { body: string; attachment: boolean } {
    const msgtype = typeof content.msgtype === "string" ? content.msgtype : "";
    const label = ATTACHMENT_LABELS[msgtype];
    const plainBody = typeof content.body === "string" ? content.body : "";

    if (label) {
        const filename = typeof content.filename === "string" ? content.filename.trim() : "";
        const bodyTrimmed = plainBody.trim();
        const name = filename || bodyTrimmed || "không tên";
        const caption = filename && bodyTrimmed && filename !== bodyTrimmed ? ` ${bodyTrimmed}` : "";
        return {
            body: `[${label}: ${name}${UNSEEN_MARK}${caption}`,
            attachment: true,
        };
    }

    if (htmlText && htmlText.trim()) {
        return { body: htmlText, attachment: false };
    }

    return { body: plainBody, attachment: false };
}

/** Reads the download details of an attachment event; null when it is not one or is malformed. */
export function extractFile(eventId: string, content: Record<string, unknown>): ThreadFile | null {
    if (typeof content.msgtype !== "string" || !ATTACHMENT_LABELS[content.msgtype]) return null;
    const info = (content.info ?? {}) as { size?: unknown; mimetype?: unknown };
    const base = {
        eventId,
        name: String(content.filename || content.body || "file"),
        size: typeof info.size === "number" ? info.size : 0,
        mime: typeof info.mimetype === "string" ? info.mimetype : "",
    };
    const enc = content.file as
        | { url?: unknown; iv?: unknown; key?: { k?: unknown }; hashes?: { sha256?: unknown } }
        | undefined;
    if (enc) {
        const { url, iv } = enc;
        const key = enc.key?.k;
        const sha256 = enc.hashes?.sha256;
        if (
            typeof url !== "string" ||
            typeof iv !== "string" ||
            typeof key !== "string" ||
            typeof sha256 !== "string"
        ) {
            return null;
        }
        return { ...base, url, encrypted: { key, iv, sha256 } };
    }
    return typeof content.url === "string" ? { ...base, url: content.url, encrypted: null } : null;
}

function extractTitle(root: StoredNivrisMessage | null): string {
    if (!root) return "Thread";
    const firstLine = root.body.split(/\r?\n/, 1)[0].trim();
    if (!firstLine) return "Thread";
    return firstLine.length > TITLE_MAX_LEN ? firstLine.slice(0, TITLE_MAX_LEN) : firstLine;
}

export function buildThreadRead(input: {
    roomId: string;
    rootId: string;
    roomName: string;
    items: ThreadItem[];
    historyComplete: boolean;
}): ThreadRead {
    let undecryptable = 0;
    const byId = new Map<string, { record: StoredNivrisMessage; attachment: boolean; file: ThreadFile | null }>();

    for (const item of input.items) {
        if (item.decryptionFailed) {
            undecryptable++;
            continue;
        }
        if (!item.record) continue;
        if (!byId.has(item.record.id)) {
            byId.set(item.record.id, {
                record: item.record,
                attachment: item.attachment,
                file: item.file ?? null,
            });
        }
    }

    const sorted = Array.from(byId.values()).sort((a, b) => a.record.ts - b.record.ts);
    const total = sorted.length + undecryptable;

    const prepared = sorted.map((entry) => {
        if (entry.record.body.length > THREAD_MAX_BODY) {
            return {
                record: {
                    ...entry.record,
                    body: entry.record.body.slice(0, THREAD_MAX_BODY) + "…",
                },
                attachment: entry.attachment,
                file: entry.file,
                wasTruncated: true,
            };
        }
        return {
            record: { ...entry.record },
            attachment: entry.attachment,
            file: entry.file,
            wasTruncated: false,
        };
    });

    const rootIdx = prepared.findIndex((entry) => entry.record.id === input.rootId);
    const rootEntry = rootIdx !== -1 ? prepared[rootIdx] : null;

    const keptIndices = new Set<number>();
    let usedChars = 0;

    if (rootEntry) {
        keptIndices.add(rootIdx);
        usedChars += rootEntry.record.body.length;
    }

    for (let i = prepared.length - 1; i >= 0; i--) {
        if (i === rootIdx) continue;
        const len = prepared[i].record.body.length;
        if (usedChars + len > THREAD_MAX_TOTAL) break;
        keptIndices.add(i);
        usedChars += len;
    }

    const kept = prepared.filter((_, i) => keptIndices.has(i));
    const messages = kept.map((entry) => entry.record);
    const omitted = prepared.length - kept.length;
    const truncated = kept.filter((entry) => entry.wasTruncated).length;
    const attachments = kept.filter((entry) => entry.attachment).length;

    return {
        roomId: input.roomId,
        rootId: input.rootId,
        roomName: input.roomName,
        title: extractTitle(rootEntry ? rootEntry.record : null),
        messages,
        total,
        undecryptable,
        omitted,
        truncated,
        attachments,
        files: kept.flatMap((entry) => (entry.file ? [entry.file] : [])),
        historyComplete: input.historyComplete,
    };
}

export function threadCoverage(read: ThreadRead): string {
    if (read.messages.length === read.total) {
        return `AI sẽ đọc cả ${read.total} tin trong thread`;
    }
    return `AI đọc được ${read.messages.length} trên ${read.total} tin`;
}

/** `unseen` is how many attachments the AI cannot open; by default all of them. */
export function threadWarning(read: ThreadRead, unseen = read.attachments): string | null {
    const parts: string[] = [];
    let mayMissContext = false;

    if (read.undecryptable > 0) {
        parts.push(`${read.undecryptable} tin chưa giải mã được.`);
        mayMissContext = true;
    }
    if (read.omitted > 0) {
        parts.push(`Đã bỏ ${read.omitted} tin cũ vì thread quá dài.`);
        mayMissContext = true;
    }
    if (read.truncated > 0) {
        parts.push(`${read.truncated} tin quá dài nên bị cắt bớt.`);
        mayMissContext = true;
    }
    if (!read.historyComplete) {
        parts.push("Chưa tải được hết lịch sử thread.");
        mayMissContext = true;
    }
    if (unseen > 0) {
        parts.push(`AI chưa xem được ${unseen} ảnh/file.`);
    }

    if (parts.length === 0) return null;
    if (mayMissContext) {
        parts.push("Câu trả lời có thể sót ý.");
    }
    return parts.join(" ");
}
