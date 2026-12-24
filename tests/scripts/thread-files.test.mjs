/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import { docxToText, xlsxToText } from "../../scripts/lib/ai/office-text.mjs";
import { createThreadRoutes } from "../../scripts/lib/ai/thread-routes.mjs";
import { readZip } from "../../scripts/lib/ai/zip.mjs";

const KEY = "a".repeat(64);
const ID = "c".repeat(64);

function makeZip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, text] of Object.entries(files)) {
        const n = Buffer.from(name);
        const data = zlib.deflateRawSync(Buffer.from(text));
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(8, 8);
        local.writeUInt16LE(n.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt16LE(n.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, n, data);
        centrals.push(central, n);
        offset += 30 + n.length + data.length;
    }
    const cd = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]);
}

const DOCX = makeZip({
    "word/document.xml":
        '<w:document><w:body><w:p><w:pPr><w:tabs/></w:pPr><w:r><w:t xml:space="preserve">Đơn &amp; </w:t></w:r><w:r><w:t>kho</w:t></w:r></w:p>' +
        "<w:tbl><w:tblPr/><w:tr><w:trPr/><w:tc><w:tcPr/><w:p><w:r><w:t>Mã</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Tên</w:t></w:r></w:p></w:tc></w:tr>" +
        "<w:tr><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl></w:body></w:document>",
});

const XLSX = makeZip({
    "xl/workbook.xml": '<workbook><sheets><sheet name="Tồn kho" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>Mã</t></si><si/><si><r><t>Ng</t></r><r><t>ày</t></r></si></sst>",
    "xl/styles.xml": '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    "xl/worksheets/sheet1.xml":
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>2</v></c></row>' +
        '<row r="2"><c r="A2"><v>12</v></c><c r="B2" s="1"/><c r="C2" s="1"><v>46380</v></c><c r="D2" t="b"><v>1</v></c></row></sheetData></worksheet>',
});

describe("office text", () => {
    it("reads Word paragraphs and tables", () => {
        assert.equal(docxToText(DOCX), "Đơn & kho\nMã | Tên\n1 |");
    });

    it("reads Excel sheets, shared strings, gaps and dates", () => {
        assert.equal(xlsxToText(XLSX), "## Sheet: Tồn kho\nMã |  | Ngày\n12 |  | 2026-12-24 | TRUE");
    });

    it("refuses a zip that unpacks past the limit", () => {
        const bomb = makeZip({ a: "0".repeat(100_000) });
        assert.throws(() => readZip(bomb, { maxTotal: 10_000 }).read("a"));
        assert.throws(() => docxToText(Buffer.from("không phải zip")));
    });
});

describe("thread file upload", () => {
    async function withServer(fn) {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nivris-files-"));
        const handler = createThreadRoutes({ workDir: tmp, claudeDir: tmp, folders: () => [], exeFor: () => null, runner: {} });
        const server = http.createServer((req, res) => void handler(req, res));
        await new Promise((r) => server.listen(0, "127.0.0.1", r));
        const base = `http://127.0.0.1:${server.address().port}`;
        const upload = (name, body, id = ID, key = KEY) =>
            fetch(`${base}/ai/thread/file?${new URLSearchParams({ key, id, name })}`, { method: "POST", body });
        try {
            await fn({ tmp, base, upload });
        } finally {
            await new Promise((r) => server.close(r));
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    }

    it("never uses the sender's file name as a path", async () => {
        await withServer(async ({ tmp, base, upload }) => {
            const res = await upload("..\\..\\x.png", Buffer.from([1, 2, 3]));
            const { path: saved } = await res.json();
            assert.ok(saved.startsWith(path.join(tmp, "threads")));
            assert.equal(path.basename(saved), `${ID.slice(0, 32)}.png`);
            assert.deepEqual([...fs.readFileSync(saved)], [1, 2, 3]);

            const list = await fetch(`${base}/ai/thread/files`, {
                method: "POST",
                body: JSON.stringify({ key: KEY, ids: [ID, "d".repeat(64)] }),
            });
            assert.deepEqual((await list.json()).paths, { [ID]: saved });
        });
    });

    it("converts Office files to text", async () => {
        await withServer(async ({ upload }) => {
            const { path: saved } = await (await upload("Bảng giá.XLSX", XLSX)).json();
            assert.ok(saved.endsWith(".xlsx.txt"));
            assert.match(fs.readFileSync(saved, "utf-8"), /Tồn kho/);
        });
    });

    it("explains what it cannot take", async () => {
        await withServer(async ({ upload }) => {
            assert.equal((await upload("a.exe", "x")).status, 415);
            assert.equal((await upload("a.env", "x")).status, 415);
            assert.equal((await upload("a.docx", "hỏng")).status, 422);
            assert.equal((await upload("a.png", Buffer.alloc(20 * 1024 * 1024 + 1))).status, 413);
            assert.equal((await upload("a.png", "x", "../x")).status, 400);
        });
    });
});
