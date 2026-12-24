/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { parseInline, parseMarkdown } from "../../src/nivris/markdown.ts";

const t = (text: string) => ({ type: "text", text });

describe("parseMarkdown", () => {
    it("reads headings, paragraphs and rules", () => {
        assert.deepEqual(parseMarkdown("## Việc\n\nmột\nhai\n\n---"), [
            { type: "heading", level: 2, children: [t("Việc")] },
            { type: "paragraph", children: [t("một\nhai")] },
            { type: "rule" },
        ]);
    });

    it("reads nested lists, and keeps numbering across blank lines", () => {
        const [list, ...rest] = parseMarkdown("3. a\n   - a1\n   - a2\n\n4. b");
        assert.equal(rest.length, 0);
        assert.ok(list.type === "list" && list.ordered && list.start === 3);
        assert.equal(list.items.length, 2);
        const nested = list.items[0].blocks[0];
        assert.ok(nested.type === "list" && !nested.ordered && nested.items.length === 2);
    });

    it("reads tables with citations, escaped pipes and missing cells", () => {
        const [table] = parseMarkdown("| A | B |\n|---|:-:|\n| x [[2]] | a\\|b |\n| y |");
        assert.deepEqual(table, {
            type: "table",
            head: [[t("A")], [t("B")]],
            rows: [
                [[t("x "), { type: "cite", index: 2 }], [t("a|b")]],
                [[t("y")], []],
            ],
        });
    });

    it("renders an unfinished answer instead of failing", () => {
        assert.deepEqual(parseMarkdown("```sql\nselect 1"), [{ type: "code", text: "select 1" }]);
        assert.equal(parseMarkdown("| A | B |")[0].type, "paragraph");
        assert.deepEqual(parseInline("**dở"), [t("**dở")]);
        for (const s of ["", "-", "- ", "> ", "|", "[[", "[a](", "#", "1."]) parseMarkdown(s);
    });

    it("keeps HTML and remote images as text, and only links to the web", () => {
        assert.deepEqual(parseInline("<img src=x onerror=alert(1)>"), [t("<img src=x onerror=alert(1)>")]);
        assert.deepEqual(parseInline("[a](javascript:alert(1))"), [t("[a](javascript:alert(1))")]);
        const image = parseInline("![x](https://e.org/a.png)");
        assert.ok(image.every((n) => n.type === "text"));
        assert.deepEqual(parseInline("xem https://e.org/a."), [
            t("xem "),
            { type: "link", href: "https://e.org/a", children: [t("https://e.org/a")] },
            t("."),
        ]);
    });

    it("reads emphasis and leaves code and arithmetic alone", () => {
        assert.deepEqual(parseInline("**đậm** `a*b*c` 2 * 3 * 4 snake_case_x"), [
            { type: "strong", children: [t("đậm")] },
            t(" "),
            { type: "code", text: "a*b*c" },
            t(" 2 * 3 * 4 snake_case_x"),
        ]);
    });

    it("stays fast on hostile input", () => {
        const start = Date.now();
        for (const s of ["**a ".repeat(3000), "`".repeat(5000), "[".repeat(5000), "> ".repeat(3000), "* ".repeat(3000)]) {
            parseMarkdown(s);
        }
        assert.ok(Date.now() - start < 2000);
    });
});
