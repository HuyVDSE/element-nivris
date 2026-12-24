/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * A deliberately small Markdown reader for AI answers. It yields plain data for React to render, so
 * raw HTML can only ever show up as text, remote images are never fetched, and an unfinished answer
 * (streaming) still parses.
 */

export type Inline =
    | { type: "text"; text: string }
    | { type: "code"; text: string }
    | { type: "cite"; index: number }
    | { type: "link"; href: string; children: Inline[] }
    | { type: "strong" | "em" | "del"; children: Inline[] };

export interface ListItem {
    children: Inline[];
    blocks: Block[];
}

export type Block =
    | { type: "heading"; level: number; children: Inline[] }
    | { type: "paragraph"; children: Inline[] }
    | { type: "code"; text: string }
    | { type: "quote"; blocks: Block[] }
    | { type: "list"; ordered: boolean; start: number; items: ListItem[] }
    | { type: "table"; head: Inline[][]; rows: Inline[][][] }
    | { type: "rule" };

const MAX_DEPTH = 8;

const INLINE =
    /(`+)([\s\S]*?[^`])\1(?!`)|\[\[(\d+)\]\]|!?\[([^[\]\n]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)|\*\*(?=\S)([\s\S]*?\S)\*\*|~~(?=\S)([\s\S]*?\S)~~|\*(?=[^\s*])([^*\n]*[^\s*])\*(?!\*)|(https?:\/\/[^\s<>"'`|]+)/g;

function safeHref(raw: string): string | null {
    try {
        const url = new URL(raw);
        return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch {
        return null;
    }
}

export function parseInline(text: string, depth = 0): Inline[] {
    if (depth > MAX_DEPTH) return [{ type: "text", text }];
    const out: Inline[] = [];
    const push = (s: string): void => {
        if (!s) return;
        const last = out[out.length - 1];
        if (last?.type === "text") last.text += s;
        else out.push({ type: "text", text: s });
    };
    let pos = 0;
    for (const m of text.matchAll(INLINE)) {
        push(text.slice(pos, m.index));
        pos = m.index + m[0].length;
        if (m[2] !== undefined) out.push({ type: "code", text: m[2].replace(/^ (.*) $/, "$1") });
        else if (m[3] !== undefined) out.push({ type: "cite", index: Number(m[3]) });
        else if (m[4] !== undefined) {
            const href = m[0].startsWith("!") ? null : safeHref(m[5]);
            if (href) out.push({ type: "link", href, children: parseInline(m[4] || href, depth + 1) });
            else push(m[0]);
        } else if (m[6] !== undefined) out.push({ type: "strong", children: parseInline(m[6], depth + 1) });
        else if (m[7] !== undefined) out.push({ type: "del", children: parseInline(m[7], depth + 1) });
        else if (m[8] !== undefined) out.push({ type: "em", children: parseInline(m[8], depth + 1) });
        else {
            const shown = m[9].replace(/[.,;:!?)\]*]+$/, "");
            const href = safeHref(shown);
            if (href) out.push({ type: "link", href, children: [{ type: "text", text: shown }] });
            else push(shown);
            push(m[9].slice(shown.length));
        }
    }
    push(text.slice(pos));
    return out;
}

const FENCE = /^\s*(```+|~~~+)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
    const cells: string[] = [];
    let cell = "";
    let inCode = false;
    const body = line.trim().replace(/^\|/, "");
    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (ch === "\\" && body[i + 1] === "|") {
            cell += "|";
            i++;
        } else if (ch === "|" && !inCode) {
            cells.push(cell.trim());
            cell = "";
        } else {
            if (ch === "`") inCode = !inCode;
            cell += ch;
        }
    }
    if (cell.trim()) cells.push(cell.trim());
    return cells;
}

const indentOf = (line: string): number => line.length - line.trimStart().length;
const isTable = (lines: string[], i: number): boolean =>
    lines[i].includes("|") && !!lines[i + 1]?.includes("|") && TABLE_SEP.test(lines[i + 1]);

function parseBlocks(lines: string[], depth: number): Block[] {
    if (depth > MAX_DEPTH) return [{ type: "paragraph", children: [{ type: "text", text: lines.join("\n") }] }];
    const out: Block[] = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
            i++;
            continue;
        }

        const fence = line.match(FENCE)?.[1];
        if (fence) {
            const body: string[] = [];
            const indent = indentOf(line);
            for (i++; i < lines.length && !lines[i].trim().startsWith(fence); i++) {
                body.push(lines[i].slice(Math.min(indent, indentOf(lines[i]))));
            }
            i++;
            out.push({ type: "code", text: body.join("\n") });
            continue;
        }

        const heading = line.match(HEADING);
        if (heading) {
            out.push({ type: "heading", level: heading[1].length, children: parseInline(heading[2]) });
            i++;
            continue;
        }

        if (RULE.test(line)) {
            out.push({ type: "rule" });
            i++;
            continue;
        }

        if (QUOTE.test(line)) {
            const body: string[] = [];
            for (; i < lines.length && QUOTE.test(lines[i]); i++) body.push(lines[i].replace(QUOTE, ""));
            out.push({ type: "quote", blocks: parseBlocks(body, depth + 1) });
            continue;
        }

        if (isTable(lines, i)) {
            const head = splitRow(line);
            const rows: Inline[][][] = [];
            for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) {
                const cells = splitRow(lines[i]);
                rows.push(head.map((_, c) => parseInline(cells[c] ?? "")));
            }
            out.push({ type: "table", head: head.map((c) => parseInline(c)), rows });
            continue;
        }

        const first = line.match(ITEM);
        if (first) {
            const base = first[1].length;
            const ordered = /\d/.test(first[2]);
            const items: ListItem[] = [];
            while (i < lines.length) {
                const m = lines[i].match(ITEM);
                if (!m || m[1].length > base + 1 || m[1].length < base || /\d/.test(m[2]) !== ordered) break;
                const nested: string[] = [];
                for (i++; i < lines.length; i++) {
                    const blank = !lines[i].trim();
                    if (blank && !(lines[i + 1]?.trim() && indentOf(lines[i + 1]) > base + 1)) break;
                    if (!blank && indentOf(lines[i]) <= base + 1) break;
                    nested.push(lines[i]);
                }
                const pad = Math.min(...nested.filter((l) => l.trim()).map(indentOf));
                items.push({
                    children: parseInline(m[3]),
                    blocks: nested.length ? parseBlocks(nested.map((l) => l.slice(pad)), depth + 1) : [],
                });
                // A blank line between items does not end the list.
                let next = i;
                while (next < lines.length && !lines[next].trim()) next++;
                const follow = lines[next]?.match(ITEM);
                if (next > i && follow && follow[1].length === base && /\d/.test(follow[2]) === ordered) i = next;
            }
            out.push({ type: "list", ordered, start: ordered ? parseInt(first[2], 10) : 1, items });
            continue;
        }

        const para = [line.trim()];
        for (i++; i < lines.length && lines[i].trim(); i++) {
            const l = lines[i];
            if (FENCE.test(l) || HEADING.test(l) || RULE.test(l) || QUOTE.test(l) || ITEM.test(l)) break;
            if (isTable(lines, i)) break;
            para.push(l.trim());
        }
        out.push({ type: "paragraph", children: parseInline(para.join("\n")) });
    }
    return out;
}

export function parseMarkdown(text: string): Block[] {
    return parseBlocks(text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"), 0);
}
