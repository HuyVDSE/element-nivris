/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// Lấy chữ từ .docx và .xlsx cho AI đọc. Không giữ định dạng, ảnh nhúng hay biểu đồ.

import { readZip } from "./zip.mjs";

const MAX_TEXT = 400_000;
const CUT_NOTE = "\n[đã cắt bớt vì file quá dài]";

function decodeXml(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (full, e) => {
        const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e.toLowerCase()];
        if (named) return named;
        const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    });
}

function attr(tag, name) {
    const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
    return m ? decodeXml(m[1]) : null;
}

function cap(text) {
    return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + CUT_NOTE : text;
}

export function docxToText(buf) {
    const xml = readZip(buf).read("word/document.xml");
    if (xml === null) throw new Error("Không phải file Word hợp lệ.");

    let out = "";
    const cells = []; // chồng các ô đang mở, để bảng lồng bảng không lẫn chữ
    const rows = [];
    const add = (s) => {
        if (cells.length) cells[cells.length - 1] += s;
        else out += s;
    };
    const tokens = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<(\/?)w:(p|tab|br|cr|tr|tc)(?:\s[^>]*)?(\/?)>/g;
    for (const m of xml.matchAll(tokens)) {
        if (m[1] !== undefined) {
            add(decodeXml(m[1]));
            continue;
        }
        const closing = m[2] === "/";
        const selfClosing = m[4] === "/";
        const tag = m[3];
        if (tag === "tab") add("\t");
        else if (tag === "br" || tag === "cr") add("\n");
        else if (tag === "p" && (closing || selfClosing)) add("\n");
        else if (tag === "tr" && !closing) rows.push([]);
        else if (tag === "tr") add(`${(rows.pop() ?? []).join(" | ")}\n`);
        else if (tag === "tc" && !closing) cells.push("");
        else if (tag === "tc") {
            const text = (cells.pop() ?? "").replace(/\s+/g, " ").trim();
            rows[rows.length - 1]?.push(text);
        }
    }
    return cap(out.replace(/\n{3,}/g, "\n\n").trim());
}

function textRuns(xml) {
    // Bỏ phiên âm (rPh), nếu không chữ sẽ bị lặp.
    const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
    return [...clean.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => decodeXml(m[1])).join("");
}

function dateStyles(xml) {
    if (!xml) return new Set();
    const custom = new Map();
    for (const m of xml.matchAll(/<numFmt\s[^>]*>/g)) {
        const code = (attr(m[0], "formatCode") ?? "").replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
        custom.set(Number(attr(m[0], "numFmtId")), /[ymdhs]/i.test(code));
    }
    const isDate = (id) => custom.get(id) ?? ((id >= 14 && id <= 22) || (id >= 45 && id <= 47));
    const xfs = xml.match(/<cellXfs[\s\S]*?<\/cellXfs>/)?.[0] ?? "";
    const result = new Set();
    [...xfs.matchAll(/<xf\s[^>]*>/g)].forEach((m, i) => {
        if (isDate(Number(attr(m[0], "numFmtId")))) result.add(i);
    });
    return result;
}

function serialToDate(value, date1904) {
    const days = value + (date1904 ? 1462 : 0);
    const iso = new Date(Math.round((days - 25569) * 86400) * 1000).toISOString();
    if (value < 1) return iso.slice(11, 16);
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.slice(0, 16).replace("T", " ");
}

function columnIndex(ref) {
    let n = 0;
    for (const ch of ref.match(/^[A-Z]+/)?.[0] ?? "") n = n * 26 + ch.charCodeAt(0) - 64;
    return n - 1;
}

export function xlsxToText(buf) {
    const zip = readZip(buf);
    const workbook = zip.read("xl/workbook.xml");
    if (workbook === null) throw new Error("Không phải file Excel hợp lệ.");

    const targets = new Map();
    for (const m of (zip.read("xl/_rels/workbook.xml.rels") ?? "").matchAll(/<Relationship\s[^>]*>/g)) {
        const target = attr(m[0], "Target") ?? "";
        targets.set(attr(m[0], "Id"), target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    }
    const shared = [...(zip.read("xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) =>
        textRuns(m[1] ?? ""),
    );
    const dates = dateStyles(zip.read("xl/styles.xml"));
    const date1904 = /<workbookPr[^>]*\sdate1904="(1|true)"/.test(workbook);

    const out = [];
    let size = 0;
    for (const s of workbook.matchAll(/<sheet\s[^>]*>/g)) {
        if (size > MAX_TEXT) break;
        const hidden = /^(hidden|veryHidden)$/.test(attr(s[0], "state") ?? "");
        out.push(`${out.length ? "\n" : ""}## Sheet: ${attr(s[0], "name")}${hidden ? " (đang ẩn)" : ""}`);
        const xml = zip.read(targets.get(attr(s[0], "r:id")) ?? "") ?? "";
        for (const row of xml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
            const cells = [];
            for (const c of row[1].matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
                const head = c[1] ?? "";
                const inner = c[2] ?? "";
                const type = attr(head, "t");
                const raw = decodeXml(inner.match(/<v(?:\s[^>]*)?>([^<]*)<\/v>/)?.[1] ?? "");
                let value = raw;
                if (type === "s") value = shared[Number(raw)] ?? "";
                else if (type === "inlineStr") value = textRuns(inner);
                else if (type === "b") value = raw === "1" ? "TRUE" : "FALSE";
                else if (!type || type === "n") {
                    if (raw !== "" && dates.has(Number(attr(head, "s"))) && Number(raw) >= 0 && Number(raw) < 2958466) {
                        value = serialToDate(Number(raw), date1904);
                    }
                }
                const ref = attr(head, "r");
                const col = ref ? columnIndex(ref) : cells.length;
                if (col >= 0 && col < 16384) cells[col] = value.replace(/\s+/g, " ").trim();
            }
            const line = Array.from(cells, (v) => v ?? "").join(" | ");
            if (!line.replace(/[\s|]/g, "")) continue;
            out.push(line);
            size += line.length;
            if (size > MAX_TEXT) break;
        }
    }
    return cap(out.join("\n"));
}
