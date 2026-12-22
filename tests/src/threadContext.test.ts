/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { StoredNivrisMessage } from "../../src/nivris/NivrisMessageDb.ts";
import {
    buildThreadRead,
    describeContent,
    htmlToText,
    isEditEvent,
    THREAD_MAX_BODY,
    THREAD_MAX_TOTAL,
    threadCoverage,
    threadWarning,
    type HtmlNodeLike,
    type ThreadItem,
    type ThreadRead,
} from "../../src/nivris/threadContext.ts";

function msg(id: string, ts: number, body: string, senderName = "An"): StoredNivrisMessage {
    return {
        id,
        roomId: "!r:example.org",
        roomName: "Chung",
        sender: senderName === "Bình" ? "@binh:example.org" : "@an:example.org",
        senderName,
        ts,
        body,
        threadRootId: "$r",
    };
}

function item(
    record: StoredNivrisMessage | null,
    extra: Partial<Pick<ThreadItem, "attachment" | "decryptionFailed">> = {},
): ThreadItem {
    return {
        record,
        attachment: extra.attachment ?? false,
        decryptionFailed: extra.decryptionFailed ?? false,
    };
}

function read(items: ThreadItem[], historyComplete = true): ThreadRead {
    return buildThreadRead({
        roomId: "!r:example.org",
        rootId: "$r",
        roomName: "Chung",
        items,
        historyComplete,
    });
}

function txt(text: string): HtmlNodeLike {
    return { nodeType: 3, nodeName: "#text", textContent: text, childNodes: [] };
}

function el(tag: string, children: (HtmlNodeLike | string)[] = []): HtmlNodeLike {
    const childNodes = children.map((c) => (typeof c === "string" ? txt(c) : c));
    return {
        nodeType: 1,
        nodeName: tag.toUpperCase(),
        textContent: null,
        childNodes,
    };
}

describe("buildThreadRead", () => {
    it("exports expected length limits", () => {
        assert.equal(THREAD_MAX_BODY, 20_000);
        assert.equal(THREAD_MAX_TOTAL, 120_000);
    });

    it("keeps the end of a 5,000-character message", () => {
        const body = "x".repeat(4990) + "CUOI-TIN-10";
        assert.ok(read([item(msg("$r", 1, body))]).messages[0].body.endsWith("CUOI-TIN-10"));
    });

    it("cuts a message past 20,000 characters and counts it", () => {
        const original = msg("$r", 1, "x".repeat(20_001));
        const r = read([item(original)]);
        assert.equal(r.messages[0].body, "x".repeat(20_000) + "…");
        assert.equal(r.truncated, 1);
        // Does not mutate the input record.
        assert.equal(original.body.length, 20_001);
    });

    it("over budget keeps the root and the newest replies, and counts the rest", () => {
        // root + 9 replies, each 19,000 chars: root + 5 newest = 114,000
        const r = read(
            Array.from({ length: 10 }, (_, i) => item(msg(i ? `$${i}` : "$r", i, "x".repeat(19_000)))),
        );
        assert.deepEqual(
            r.messages.map((m) => m.id),
            ["$r", "$5", "$6", "$7", "$8", "$9"],
        );
        assert.equal(r.omitted, 4);
        assert.equal(r.total, 10);
    });

    it("stops at the first reply that does not fit so there are no gaps", () => {
        // root 15,000 + $6..$2 (5 * 20,000 = 100,000) = 115,000 (5,000 left).
        // $1b (10,000) does not fit -> stop, so $1a (1,000) is also omitted.
        const r = read([
            item(msg("$r", 1, "r".repeat(15_000))),
            item(msg("$1a", 2, "a".repeat(1_000))),
            item(msg("$1b", 3, "b".repeat(10_000))),
            item(msg("$2", 4, "c".repeat(20_000))),
            item(msg("$3", 5, "d".repeat(20_000))),
            item(msg("$4", 6, "e".repeat(20_000))),
            item(msg("$5", 7, "f".repeat(20_000))),
            item(msg("$6", 8, "g".repeat(20_000))),
        ]);
        assert.deepEqual(
            r.messages.map((m) => m.id),
            ["$r", "$2", "$3", "$4", "$5", "$6"],
        );
        assert.equal(r.omitted, 2);
    });

    it("identifies the root by id === rootId regardless of position", () => {
        const r = read([
            item(msg("$2", 2, "x".repeat(20_000))),
            item(msg("$3", 3, "x".repeat(20_000))),
            item(msg("$4", 4, "x".repeat(20_000))),
            item(msg("$5", 5, "x".repeat(20_000))),
            item(msg("$6", 6, "x".repeat(20_000))),
            item(msg("$7", 7, "x".repeat(20_000))),
            item(msg("$r", 1, "Tiêu đề gốc")),
        ]);
        assert.equal(r.title, "Tiêu đề gốc");
        assert.equal(r.messages[0].id, "$r");
        assert.deepEqual(
            r.messages.map((m) => m.id),
            ["$r", "$3", "$4", "$5", "$6", "$7"],
        );
    });

    it("uses the full budget for newest replies when the root is missing", () => {
        // 7 replies of 20,000 chars each, no root -> 6 newest fit (120,000)
        const r = read(
            Array.from({ length: 7 }, (_, i) => item(msg(`$${i + 1}`, i + 1, "x".repeat(20_000)))),
        );
        assert.equal(r.title, "Thread");
        assert.deepEqual(
            r.messages.map((m) => m.id),
            ["$2", "$3", "$4", "$5", "$6", "$7"],
        );
        assert.equal(r.omitted, 1);
        assert.equal(r.total, 7);
    });

    it("sorts by time and drops duplicate ids", () => {
        const r = read([item(msg("$2", 2, "hai")), item(msg("$r", 1, "gốc")), item(msg("$2", 2, "hai"))]);
        assert.deepEqual(
            r.messages.map((m) => m.id),
            ["$r", "$2"],
        );
        assert.equal(r.total, 2);
    });

    it("works when the root was deleted", () => {
        const r = read([item(null), item(msg("$1", 2, "trả lời"))]);
        assert.equal(r.title, "Thread");
        assert.equal(r.total, 1);
    });

    it("handles an empty items array without throwing", () => {
        const r = read([]);
        assert.deepEqual(r.messages, []);
        assert.equal(r.total, 0);
        assert.equal(r.undecryptable, 0);
        assert.equal(r.omitted, 0);
        assert.equal(r.truncated, 0);
        assert.equal(r.attachments, 0);
        assert.equal(r.title, "Thread");
    });

    it("counts attachments and truncated only on kept messages", () => {
        // $1 is old, truncated, and an attachment, but omitted due to budget.
        // $r..$6 are kept; $6 is truncated and an attachment.
        const items: ThreadItem[] = [
            item(msg("$r", 1, "r".repeat(19_000))),
            item(msg("$1", 2, "a".repeat(25_000)), { attachment: true }),
            item(msg("$2", 3, "b".repeat(19_000))),
            item(msg("$3", 4, "c".repeat(19_000))),
            item(msg("$4", 5, "d".repeat(19_000))),
            item(msg("$5", 6, "e".repeat(19_000))),
            item(msg("$6", 7, "f".repeat(20_500)), { attachment: true }),
        ];
        const r = read(items);
        assert.deepEqual(
            r.messages.map((m) => m.id),
            ["$r", "$2", "$3", "$4", "$5", "$6"],
        );
        assert.equal(r.omitted, 1);
        assert.equal(r.truncated, 1);
        assert.equal(r.attachments, 1);
    });

    it("counts undecryptable messages without showing them to the AI", () => {
        const r = read([item(msg("$r", 1, "gốc")), { record: null, attachment: false, decryptionFailed: true }]);
        assert.equal(r.messages.length, 1);
        assert.equal(r.total, 2);
        assert.equal(r.undecryptable, 1);
        assert.equal(threadCoverage(r), "AI đọc được 1 trên 2 tin");
        assert.equal(threadWarning(r), "1 tin chưa giải mã được. Câu trả lời có thể sót ý.");
    });

    it("reports a fully read thread with no warning", () => {
        const r = read([item(msg("$r", 1, "Tiêu đề\ndòng hai")), item(msg("$1", 2, "ok", "Bình"))]);
        assert.equal(r.title, "Tiêu đề");
        assert.equal(threadCoverage(r), "AI sẽ đọc cả 2 tin trong thread");
        assert.equal(threadWarning(r), null);
    });

    it("caps title at 80 characters", () => {
        const longFirstLine = "T".repeat(100) + "\ndòng hai";
        const r = read([item(msg("$r", 1, longFirstLine))]);
        assert.equal(r.title.length, 80);
        assert.equal(r.title, "T".repeat(80));
    });
});

describe("threadWarning", () => {
    it("warns when history is incomplete", () => {
        const r = read([item(msg("$r", 1, "gốc"))], false);
        assert.equal(threadWarning(r), "Chưa tải được hết lịch sử thread. Câu trả lời có thể sót ý.");
    });

    it("warns about attachments without adding the missing-context suffix", () => {
        const r = read([
            item(msg("$r", 1, "[ảnh: a.png, AI chưa xem nội dung]"), { attachment: true }),
            item(msg("$1", 2, "[file: b.pdf, AI chưa xem nội dung]"), { attachment: true }),
        ]);
        assert.equal(threadWarning(r), "AI chưa xem được 2 ảnh/file.");
    });

    it("combines multiple warnings in order with one suffix at the end", () => {
        const r: ThreadRead = {
            roomId: "!r:example.org",
            rootId: "$r",
            roomName: "Chung",
            title: "Thread",
            messages: [msg("$r", 1, "gốc")],
            total: 5,
            undecryptable: 2,
            omitted: 3,
            truncated: 1,
            attachments: 4,
            historyComplete: false,
        };
        assert.equal(
            threadWarning(r),
            "2 tin chưa giải mã được. Đã bỏ 3 tin cũ vì thread quá dài. 1 tin quá dài nên bị cắt bớt. Chưa tải được hết lịch sử thread. AI chưa xem được 4 ảnh/file. Câu trả lời có thể sót ý.",
        );
    });
});

describe("isEditEvent", () => {
    it("recognises edit events by their relation", () => {
        assert.equal(isEditEvent({ "m.relates_to": { rel_type: "m.replace", event_id: "$x" } }), true);
        assert.equal(isEditEvent({ "m.relates_to": { rel_type: "m.thread", event_id: "$x" } }), false);
        assert.equal(isEditEvent({}), false);
    });
});

describe("describeContent", () => {
    it("labels attachments and keeps their caption", () => {
        assert.deepEqual(describeContent({ msgtype: "m.image", body: "a.png" }, null), {
            body: "[ảnh: a.png, AI chưa xem nội dung]",
            attachment: true,
        });
        assert.deepEqual(describeContent({ msgtype: "m.file", filename: "b.pdf", body: "bản mới" }, null), {
            body: "[file: b.pdf, AI chưa xem nội dung] bản mới",
            attachment: true,
        });
        assert.equal(describeContent({ msgtype: "m.image" }, null).body, "[ảnh: không tên, AI chưa xem nội dung]");
        assert.deepEqual(describeContent({ msgtype: "m.video", filename: "c.mp4", body: "c.mp4" }, null), {
            body: "[video: c.mp4, AI chưa xem nội dung]",
            attachment: true,
        });
        assert.deepEqual(describeContent({ msgtype: "m.audio", body: "d.ogg" }, null), {
            body: "[âm thanh: d.ogg, AI chưa xem nội dung]",
            attachment: true,
        });
    });

    it("prefers table text over the plain body", () => {
        assert.equal(describeContent({ msgtype: "m.text", body: "phẳng" }, "A | B").body, "A | B");
    });

    it("falls back to plain body when htmlText is empty and returns empty string for non-string body", () => {
        assert.deepEqual(describeContent({ msgtype: "m.text", body: "chữ thường" }, ""), {
            body: "chữ thường",
            attachment: false,
        });
        assert.deepEqual(describeContent({ msgtype: "m.text", body: "chữ thường" }, "   "), {
            body: "chữ thường",
            attachment: false,
        });
        assert.deepEqual(describeContent({ msgtype: "m.text", body: 123 }, null), {
            body: "",
            attachment: false,
        });
        assert.deepEqual(describeContent({ msgtype: "m.text" }, null), {
            body: "",
            attachment: false,
        });
    });
});

describe("htmlToText", () => {
    it("turns an HTML table into one line per row, between its paragraphs", () => {
        const tree = el("div", [
            el("p", ["Trước"]),
            el("table", [
                el("tr", [el("th", ["Thuộc tính"]), el("th", ["Giá trị"])]),
                el("tr", [el("td", ["loại"]), el("td", ["mua ngoài"])]),
            ]),
            el("p", ["Sau"]),
        ]);
        assert.equal(htmlToText(tree), "Trước\nThuộc tính | Giá trị\nloại | mua ngoài\nSau");
    });

    it("ignores indentation whitespace between tags", () => {
        const tree = el("div", [
            "\n  ",
            el("p", ["  Trước  "]),
            "\n  ",
            el("table", [
                "\n    ",
                el("tbody", [
                    "\n      ",
                    el("tr", ["\n        ", el("th", ["Cột 1"]), "\n        ", el("th", ["Cột 2"]), "\n      "]),
                    "\n      ",
                    el("tr", ["\n        ", el("td", ["A"]), "\n        ", el("td", ["B"]), "\n      "]),
                    "\n    ",
                ]),
                "\n  ",
            ]),
            "\n  ",
            el("p", ["Sau"]),
            "\n",
        ]);
        assert.equal(htmlToText(tree), "Trước\nCột 1 | Cột 2\nA | B\nSau");
    });

    it("skips MX-REPLY blocks", () => {
        const tree = el("div", [
            el("mx-reply", [el("blockquote", ["Trích dẫn cũ"])]),
            el("p", ["Nội dung chính"]),
        ]);
        assert.equal(htmlToText(tree), "Nội dung chính");
    });

    it("keeps cell breaks as spaces on one line and preserves empty cells", () => {
        const tree = el("table", [
            el("tr", [
                el("td", ["dòng 1", el("br"), "dòng 2"]),
                el("td", []),
                el("td", [el("p", ["đoạn 1"]), el("p", ["đoạn 2"])]),
            ]),
        ]);
        assert.equal(htmlToText(tree), "dòng 1 dòng 2 |  | đoạn 1 đoạn 2");
    });

    it("preserves newlines and indentation inside PRE while collapsing outside", () => {
        const tree = el("div", [
            el("p", ["  nhiều   khoảng\ntrắng  "]),
            el("pre", ["  dòng 1\n    dòng 2"]),
            el("p", ["kết thúc"]),
        ]);
        assert.equal(htmlToText(tree), "nhiều khoảng trắng\n  dòng 1\n    dòng 2\nkết thúc");
    });
});
