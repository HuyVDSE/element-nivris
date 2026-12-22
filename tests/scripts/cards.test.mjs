/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createCardStore, CardError, slugify } from "../../scripts/lib/cards.mjs";

function makeTempStore(extra = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nivris-cards-"));
    const store = createCardStore({
        cardsDir: dir,
        owners: ["An", "Bình"],
        defaultOwner: "An",
        ...extra,
    });
    return { dir, store, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

describe("slugify", () => {
    it("removes Vietnamese diacritics including đ/Đ and normalizes punctuation", () => {
        assert.equal(slugify("Đẩy đơn hàng: đợt 1 & 2!"), "day-don-hang-dot-1-2");
        assert.equal(slugify("   "), "the");
        assert.equal(slugify("CON"), "the-con");
        assert.equal(slugify("nul"), "the-nul");
        assert.equal(slugify("com1"), "the-com1");
        assert.ok(slugify("a".repeat(100)).length <= 60);
        assert.ok(!slugify("---abc---").startsWith("-") && !slugify("---abc---").endsWith("-"));
    });
});

describe("createCardStore", () => {
    it("creates card with quotes/diacritics in title and reads it back verbatim", () => {
        const { dir, store, cleanup } = makeTempStore();
        try {
            const title = 'Sửa "giá" & đơn hàng: đợt 1';
            const created = store.create({
                title,
                summary: "Kiểm tra lại công thức tính giá.",
                status: "Backlog",
                owner: "An",
                env: "coding",
                sources: [
                    { label: "Tin [phòng] (kho)\nmới", url: "https://matrix.to/#/!room:example.org/$evt1" },
                ],
            });
            assert.equal(created.file, "sua-gia-don-hang-dot-1.md");
            assert.match(created.version, /^[0-9a-f]{16}$/);

            const raw = fs.readFileSync(path.join(dir, created.file), "utf-8");
            assert.ok(!raw.includes("\r\n"), "created file should use LF");
            assert.ok(raw.includes("Nguồn:\n- [Tin phòng kho mới](https://matrix.to/#/!room:example.org/$evt1)"));

            const { cards, options } = store.list();
            assert.equal(cards.length, 1);
            assert.equal(cards[0].title, title);
            assert.equal(cards[0].status, "Backlog");
            assert.equal(cards[0].owner, "An");
            assert.equal(cards[0].env, "coding");
            assert.equal(cards[0].version, created.version);
            assert.deepEqual(options.owners, ["An", "Bình"]);
            assert.equal(options.defaultOwner, "An");
        } finally {
            cleanup();
        }
    });

    it("omits Nguồn section when sources is empty and deduplicates colliding filenames", () => {
        const { dir, store, cleanup } = makeTempStore();
        try {
            const first = store.create({
                title: "Kiểm tra tồn kho",
                summary: "Lần 1",
                status: "Ready",
                owner: "Bình",
                env: "dev",
                sources: [],
            });
            const second = store.create({
                title: "Kiểm tra tồn kho",
                summary: "Lần 2",
                status: "Doing",
                owner: "An",
                env: "prod",
                sources: [],
            });
            assert.equal(first.file, "kiem-tra-ton-kho.md");
            assert.equal(second.file, "kiem-tra-ton-kho-2.md");

            const raw1 = fs.readFileSync(path.join(dir, first.file), "utf-8");
            assert.ok(!raw1.includes("Nguồn:"));
        } finally {
            cleanup();
        }
    });

    it("validates card fields and rejects invalid values with 400 invalid-card", () => {
        const { store, cleanup } = makeTempStore();
        try {
            assert.throws(
                () => store.create({ title: "   ", summary: "", status: "Backlog", owner: "An", env: "coding", sources: [] }),
                (err) => err instanceof CardError && err.httpStatus === 400 && err.code === "invalid-card",
            );
            assert.throws(
                () => store.create({ title: "Ok", summary: "", status: "Unknown", owner: "An", env: "coding", sources: [] }),
                (err) => err instanceof CardError && err.httpStatus === 400 && err.code === "invalid-card",
            );
            assert.throws(
                () => store.create({ title: "Ok", summary: "", status: "Backlog", owner: "Khác", env: "coding", sources: [] }),
                (err) => err instanceof CardError && err.httpStatus === 400 && err.code === "invalid-card",
            );
            assert.throws(
                () =>
                    store.create({
                        title: "Ok",
                        summary: "",
                        status: "Backlog",
                        owner: "An",
                        env: "coding",
                        sources: [{ label: "x", url: "https://evil.example.com/a" }],
                    }),
                (err) => err instanceof CardError && err.httpStatus === 400 && err.code === "invalid-card",
            );
        } finally {
            cleanup();
        }
    });

    it("preserves exact bytes (BOM, CRLF, body status line) when changing status", () => {
        const { dir, store, cleanup } = makeTempStore();
        try {
            const original =
                "\uFEFF---\r\n" +
                "type: task\r\n" +
                'title: "Việc CRLF"\r\n' +
                "status: Backlog\r\n" +
                "owner: An\r\n" +
                "env: coding\r\n" +
                "---\r\n" +
                "# Việc CRLF\r\n" +
                "\r\n" +
                "status: không được sửa dòng này\r\n";
            const filePath = path.join(dir, "viec-crlf.md");
            fs.writeFileSync(filePath, original, "utf-8");

            const { cards } = store.list();
            assert.equal(cards.length, 1);
            assert.equal(cards[0].status, "Backlog");

            const updated = store.setStatus("viec-crlf.md", {
                status: "Done",
                version: cards[0].version,
            });
            assert.notEqual(updated.version, cards[0].version);

            const after = fs.readFileSync(filePath, "utf-8");
            const expected = original.replace("status: Backlog\r\n", "status: Done\r\n");
            assert.equal(after, expected);
        } finally {
            cleanup();
        }
    });

    it("rejects stale version with 409 without modifying file", () => {
        const { dir, store, cleanup } = makeTempStore();
        try {
            const created = store.create({
                title: "Thẻ test",
                summary: "Nội dung",
                status: "Backlog",
                owner: "An",
                env: "coding",
                sources: [],
            });
            const before = fs.readFileSync(path.join(dir, created.file));

            assert.throws(
                () => store.setStatus(created.file, { status: "Doing", version: "0000000000000000" }),
                (err) => err instanceof CardError && err.httpStatus === 409 && err.code === "changed",
            );

            const after = fs.readFileSync(path.join(dir, created.file));
            assert.deepEqual(after, before);
        } finally {
            cleanup();
        }
    });

    it("rejects path traversal and missing status line", () => {
        const { dir, store, cleanup } = makeTempStore();
        try {
            assert.throws(
                () => store.setStatus("../x.md", { status: "Done", version: "0000000000000000" }),
                (err) => err instanceof CardError && err.httpStatus === 400 && err.code === "invalid-card",
            );

            const noStatusPath = path.join(dir, "no-status.md");
            fs.writeFileSync(noStatusPath, "---\ntype: task\ntitle: \"Không status\"\n---\n# Body\n", "utf-8");
            const { cards } = store.list();
            const card = cards.find((c) => c.file === "no-status.md");
            assert.ok(card);

            assert.throws(
                () => store.setStatus("no-status.md", { status: "Done", version: card.version }),
                (err) => err instanceof CardError && err.httpStatus === 422 && err.code === "no-status",
            );
        } finally {
            cleanup();
        }
    });

    it("list ignores non-task notes and broken files", () => {
        const { dir, store, cleanup } = makeTempStore();
        try {
            fs.writeFileSync(path.join(dir, "note.md"), "# Không có frontmatter\n", "utf-8");
            fs.writeFileSync(path.join(dir, "other.md"), "---\ntype: meeting\ntitle: \"Họp\"\n---\n", "utf-8");
            fs.mkdirSync(path.join(dir, "sub.md"));
            const { cards } = store.list();
            assert.deepEqual(cards, []);
        } finally {
            cleanup();
        }
    });
});
