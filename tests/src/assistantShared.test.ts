/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    MAX_CHAT_HISTORY_TURNS,
    buildBrainstormBlock,
    buildCardsPromptBlock,
    cleanStreamText,
    finishAnswer,
    stripCitations,
} from "../../src/nivris/assistantShared.ts";
import type { StoredNivrisMessage } from "../../src/nivris/NivrisMessageDb.ts";
import type { CardsListResponse } from "../../src/nivris/helperClient.ts";

function makeMsg(id: string, senderName: string, body: string, ts: number): StoredNivrisMessage {
    return {
        id,
        roomId: "!r:example.org",
        roomName: "Chung",
        sender: `@${senderName.toLowerCase()}:example.org`,
        senderName,
        ts,
        body,
    };
}

const CARDS_DATA: CardsListResponse = {
    cards: [
        {
            file: "sua-loi.md",
            title: "Sửa lỗi",
            status: "Doing",
            owner: "An",
            env: "coding",
            version: "v1",
        },
        {
            file: "da-xong.md",
            title: "Đã xong",
            status: "Done",
            owner: "Bình",
            env: "dev",
            version: "v2",
        },
    ],
    options: {
        statuses: ["Backlog", "Ready", "Doing", "Review/Test", "Done"],
        owners: ["An", "Bình"],
        envs: ["coding", "dev", "prod"],
        defaultOwner: "An",
    },
};

describe("assistantShared", () => {
    it("exports MAX_CHAT_HISTORY_TURNS as 12", () => {
        assert.equal(MAX_CHAT_HISTORY_TURNS, 12);
    });

    it("finishAnswer deduplicates citations and drops out-of-range markers", () => {
        const m1 = makeMsg("$1", "An", "tin 1", 1000);
        const m2 = makeMsg("$2", "Bình", "tin 2", 2000);
        const res = finishAnswer("a [#2] b [#2] c [#9]", [m1, m2], null);
        assert.equal(res.text, "a [[1]] b [[1]] c ");
        assert.deepEqual(res.cited, [m2]);
        assert.deepEqual(res.proposals, []);
    });

    it("finishAnswer parses card proposals before rewriting citations", () => {
        const m1 = makeMsg("$1", "An", "cần làm việc này", 1000);
        const answer = [
            "Đã rõ [#1].",
            "```nivris-cards",
            JSON.stringify([
                {
                    action: "create",
                    title: "Làm việc này",
                    summary: "Tóm tắt ngắn",
                    status: "Backlog",
                    owner: "An",
                    env: "coding",
                    sources: [1],
                },
            ]),
            "```",
        ].join("\n");

        const res = finishAnswer(answer, [m1], CARDS_DATA);
        assert.equal(res.text, "Đã rõ [[1]].");
        assert.deepEqual(res.cited, [m1]);
        assert.equal(res.proposals.length, 1);
        assert.equal(res.proposals[0].action, "create");
        if (res.proposals[0].action === "create") {
            assert.deepEqual(res.proposals[0].sources, [
                {
                    label: "An (Chung)",
                    url: "https://matrix.to/#/!r:example.org/$1?via=example.org",
                },
            ]);
        }
    });

    it("stripCitations removes [[k]] and the space immediately before it", () => {
        assert.equal(stripCitations("Ý một [[1]]."), "Ý một.");
        assert.equal(stripCitations("Có việc [[1]]"), "Có việc");
        assert.equal(stripCitations("[[1]]"), "");
    });

    it("cleanStreamText strips partial citation markers and nivris-cards blocks", () => {
        assert.equal(cleanStreamText("Xong [#1"), "Xong");
        assert.equal(cleanStreamText("Xong [#1] rồi"), "Xong rồi");
        assert.equal(cleanStreamText("Xong.\n```nivris-cards\n[{\"action\""), "Xong.");
    });

    it("buildBrainstormBlock mentions nivris-cards only when hasCards is true", () => {
        assert.ok(buildBrainstormBlock(true).includes("nivris-cards"));
        assert.ok(!buildBrainstormBlock(false).includes("nivris-cards"));
    });

    it("buildCardsPromptBlock excludes Done cards", () => {
        const block = buildCardsPromptBlock(CARDS_DATA);
        assert.ok(block.includes("sua-loi.md"));
        assert.ok(!block.includes("da-xong.md"));
    });
});
