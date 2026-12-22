/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    hideProposalBlock,
    matrixLink,
    parseCardProposals,
    type CardOptions,
    type CardSummary,
} from "../../src/nivris/cardProposals.ts";

const OPTIONS: CardOptions = {
    statuses: ["Backlog", "Ready", "Doing", "Review/Test", "Done"],
    owners: ["An", "Bình"],
    envs: ["coding", "dev", "prod"],
    defaultOwner: "An",
};

const CARDS: CardSummary[] = [
    { file: "sua-loi-dang-nhap.md", title: "Sửa lỗi đăng nhập", status: "Doing", owner: "An", env: "coding", version: "0123456789abcdef" },
    { file: "kiem-tra-don-hang.md", title: "Kiểm tra đơn hàng", status: "Backlog", owner: "Bình", env: "dev", version: "fedcba9876543210" },
];

const resolveSource = (n: number): { label: string; url: string } | null => {
    if (n === 1) return { label: "An trong phòng Chung", url: "https://matrix.to/#/!room:example.org/$ev1?via=example.org" };
    if (n === 3) return { label: "Bình trong phòng Dev", url: "https://matrix.to/#/!dev:example.org/$ev3?via=example.org" };
    return null;
};

describe("parseCardProposals", () => {
    it("parses create and status proposals and strips the block from text", () => {
        const answer = [
            "Mình đề xuất hai cập nhật sau:",
            "```nivris-cards",
            JSON.stringify([
                {
                    action: "create",
                    title: "  Tối ưu   truy vấn\nđơn hàng  ",
                    summary: "Giảm thời gian tải danh sách đơn hàng.",
                    status: "Ready",
                    owner: "Bình",
                    env: "dev",
                    sources: [1, 3, 99],
                },
                {
                    action: "status",
                    file: "sua-loi-dang-nhap.md",
                    status: "Done",
                },
            ]),
            "```",
        ].join("\n");

        const result = parseCardProposals(answer, { cards: CARDS, options: OPTIONS, resolveSource });
        assert.equal(result.text, "Mình đề xuất hai cập nhật sau:");
        assert.deepEqual(result.proposals, [
            {
                action: "create",
                title: "Tối ưu truy vấn đơn hàng",
                summary: "Giảm thời gian tải danh sách đơn hàng.",
                status: "Ready",
                owner: "Bình",
                env: "dev",
                sources: [
                    { label: "An trong phòng Chung", url: "https://matrix.to/#/!room:example.org/$ev1?via=example.org" },
                    { label: "Bình trong phòng Dev", url: "https://matrix.to/#/!dev:example.org/$ev3?via=example.org" },
                ],
            },
            {
                action: "status",
                file: "sua-loi-dang-nhap.md",
                title: "Sửa lỗi đăng nhập",
                from: "Doing",
                status: "Done",
                version: "0123456789abcdef",
            },
        ]);
    });

    it("falls back to defaults for invalid status/owner/env and drops invalid items", () => {
        const answer = [
            "Đề xuất:",
            "```nivris-cards",
            JSON.stringify([
                { action: "create", title: "", summary: "missing title" },
                { action: "create", title: "Thẻ hợp lệ", status: "Weird", owner: "Người Lạ", env: "staging", sources: ["x", 2] },
                { action: "status", file: "khong-ton-tai.md", status: "Done" },
                { action: "status", file: "sua-loi-dang-nhap.md", status: "Doing" },
                { action: "status", file: "sua-loi-dang-nhap.md", status: "InvalidStatus" },
                { action: "delete", file: "sua-loi-dang-nhap.md" },
                null,
            ]),
            "```",
        ].join("\n");

        const result = parseCardProposals(answer, { cards: CARDS, options: OPTIONS, resolveSource });
        assert.equal(result.text, "Đề xuất:");
        assert.deepEqual(result.proposals, [
            {
                action: "create",
                title: "Thẻ hợp lệ",
                summary: "",
                status: "Backlog",
                owner: "An",
                env: "coding",
                sources: [],
            },
        ]);
    });

    it("strips malformed JSON blocks without crashing and caps proposals at 10 across multiple blocks", () => {
        const items1 = Array.from({ length: 7 }, (_, i) => ({ action: "create", title: `Việc ${i + 1}` }));
        const items2 = Array.from({ length: 6 }, (_, i) => ({ action: "create", title: `Việc ${i + 8}` }));
        const answer = [
            "Phần đầu.",
            "```nivris-cards\n{bad json\n```",
            "```nivris-cards\n" + JSON.stringify(items1) + "\n```",
            "Phần giữa.",
            "```nivris-cards\n" + JSON.stringify(items2) + "\n```",
        ].join("\n");

        const result = parseCardProposals(answer, { cards: CARDS, options: OPTIONS, resolveSource });
        assert.equal(result.proposals.length, 10);
        assert.ok(!result.text.includes("nivris-cards"));
        assert.ok(result.text.includes("Phần đầu."));
        assert.ok(result.text.includes("Phần giữa."));
    });
});

describe("hideProposalBlock", () => {
    it("cuts from the start of a nivris-cards block", () => {
        assert.equal(hideProposalBlock("Nội dung trả lời.\n\n```nivris-cards\n[{\"action\":\"create\""), "Nội dung trả lời.");
    });

    it("cuts a partial opening fence at the end of streamed text", () => {
        assert.equal(hideProposalBlock("Nội dung trả lời.\n```niv"), "Nội dung trả lời.");
        assert.equal(hideProposalBlock("Nội dung trả lời.\n```"), "Nội dung trả lời.");
        assert.equal(hideProposalBlock("Nội dung trả lời.\n`"), "Nội dung trả lời.");
    });

    it("preserves normal code blocks and inline backticks", () => {
        const code = "Ví dụ `code`:\n```ts\nconst a = 1;\n```";
        assert.equal(hideProposalBlock(code), code);
        assert.equal(hideProposalBlock("Dùng biến `x`"), "Dùng biến `x`");
    });
});

describe("matrixLink", () => {
    it("builds matrix.to link with via domain from roomId", () => {
        assert.equal(
            matrixLink("!abc123:example.org", "$ev456"),
            "https://matrix.to/#/!abc123:example.org/$ev456?via=example.org",
        );
    });

    it("omits ?via when roomId has no domain", () => {
        assert.equal(matrixLink("!abc123", "$ev456"), "https://matrix.to/#/!abc123/$ev456");
        assert.equal(matrixLink("!abc123:", "$ev456"), "https://matrix.to/#/!abc123:/$ev456");
    });
});
