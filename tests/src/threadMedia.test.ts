/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";

import type { ThreadFile } from "../../src/nivris/threadContext.ts";
import { decryptAttachment, prepareThreadFiles, selectFiles, uploadName } from "../../src/nivris/threadMedia.ts";

const MB = 1024 * 1024;
const file = (n: number, over: Partial<ThreadFile> = {}): ThreadFile => ({
    eventId: `$${n}`,
    name: `${n}.png`,
    size: 100,
    mime: "image/png",
    url: `mxc://x/${n}`,
    encrypted: null,
    ...over,
});
const buffer = (b: Buffer): ArrayBuffer => new Uint8Array(b).buffer;

describe("decryptAttachment", () => {
    const plain = Buffer.from("nội dung ảnh ".repeat(50));
    const key = randomBytes(32);
    const iv = Buffer.concat([randomBytes(8), Buffer.alloc(8)]);
    const cipher = createCipheriv("aes-256-ctr", key, iv);
    const data = Buffer.concat([cipher.update(plain), cipher.final()]);
    const info = {
        key: key.toString("base64url"),
        iv: iv.toString("base64").replace(/=+$/, ""),
        sha256: createHash("sha256").update(data).digest("base64").replace(/=+$/, ""),
    };

    it("restores the original bytes", async () => {
        assert.deepEqual(Buffer.from(await decryptAttachment(buffer(data), info)), plain);
    });

    it("refuses data that does not match its hash", async () => {
        const bad = Buffer.from(data);
        bad[0] ^= 1;
        await assert.rejects(decryptAttachment(buffer(bad), info), /không khớp/);
    });
});

describe("selectFiles", () => {
    it("prefers the newest files within the count and size limits", () => {
        const many = selectFiles(Array.from({ length: 25 }, (_, i) => file(i)));
        assert.equal(many.picked.length, 20);
        assert.equal(many.picked[0].eventId, "$24");
        const big = selectFiles([1, 2, 3, 4].map((n) => file(n, { size: 19 * MB })));
        assert.deepEqual(big.picked.map((f) => f.eventId), ["$4", "$3", "$2"]);
        assert.equal(selectFiles([file(1, { size: 21 * MB })]).picked.length, 0);
        assert.equal(selectFiles([file(1, { name: "phim.mp4", mime: "video/mp4" })]).picked.length, 0);
    });

    it("gives a pasted image without extension a usable name", () => {
        assert.equal(uploadName(file(1, { name: "image" })), "image.png");
    });
});

describe("prepareThreadFiles", () => {
    it("reuses saved files and carries on when one fails", async () => {
        const downloaded: string[] = [];
        const { paths, failed } = await prepareThreadFiles([file(1), file(2), file(3)], {
            saved: async (ids) => ({ [ids[0]]: "/da-co.png" }), // ids[0] là file mới nhất
            download: async (f) => {
                downloaded.push(f.eventId);
                if (f.eventId === "$2") throw new Error("HTTP 404");
                return new ArrayBuffer(3);
            },
            upload: async (_id, name) => `/${name}`,
        });
        assert.deepEqual(downloaded.sort(), ["$1", "$2"]);
        assert.deepEqual(Object.fromEntries(paths), { $3: "/da-co.png", $1: "/1.png" });
        assert.deepEqual(failed.map((f) => [f.file.eventId, f.reason]), [["$2", "HTTP 404"]]);
    });

    it("does not trust the size the sender declared", async () => {
        const { failed } = await prepareThreadFiles([file(1, { size: 1 })], {
            saved: async () => ({}),
            download: async () => new ArrayBuffer(21 * MB),
            upload: async () => assert.fail("không được tải lên"),
        });
        assert.match(failed[0].reason, /20 MB/);
    });
});
