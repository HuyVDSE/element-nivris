/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import type { ThreadFile } from "./threadContext.ts";

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 60 * 1024 * 1024;
export const MAX_FILES = 20;

// Same list as DIRECT and CONVERTERS in scripts/lib/ai/thread-files.mjs.
const READABLE_EXTENSIONS = new Set(
    (
        "png jpg jpeg gif webp pdf docx xlsx txt md csv tsv json xml html yml yaml log sql " +
        "ts tsx js jsx mjs java kt py cs go rb php sh ps1 css scss xhtml properties"
    ).split(" "),
);
const EXTENSION_BY_MIME: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "application/pdf": "pdf",
};

/** The name to upload under, with an extension the helper accepts; null when the type is not readable. */
export function uploadName(file: ThreadFile): string | null {
    const ext = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
    if (READABLE_EXTENSIONS.has(ext)) return file.name;
    const fromMime = EXTENSION_BY_MIME[file.mime];
    return fromMime ? `${file.name}.${fromMime}` : null;
}

export function isReadable(file: ThreadFile): boolean {
    return uploadName(file) !== null && file.size <= MAX_FILE_BYTES;
}

/** Keeps the newest readable files within the limits. `files` is in thread order, oldest first. */
export function selectFiles(files: ThreadFile[]): { picked: ThreadFile[]; skipped: ThreadFile[] } {
    const picked: ThreadFile[] = [];
    const skipped: ThreadFile[] = [];
    let total = 0;
    for (const file of [...files].reverse()) {
        if (isReadable(file) && picked.length < MAX_FILES && total + file.size <= MAX_TOTAL_BYTES) {
            picked.push(file);
            total += file.size;
        } else {
            skipped.push(file);
        }
    }
    return { picked, skipped };
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function toHex(buf: ArrayBuffer): string {
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(text: string): Promise<string> {
    return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/** Matrix encrypted attachment (v2): check the ciphertext's SHA-256, then AES-CTR. */
export async function decryptAttachment(
    data: ArrayBuffer,
    info: NonNullable<ThreadFile["encrypted"]>,
): Promise<ArrayBuffer> {
    const digest = toHex(await crypto.subtle.digest("SHA-256", data));
    if (digest !== toHex(fromBase64(info.sha256).buffer)) throw new Error("File tải về không khớp mã kiểm tra.");
    const key = await crypto.subtle.importKey("raw", fromBase64(info.key), "AES-CTR", false, ["decrypt"]);
    return crypto.subtle.decrypt({ name: "AES-CTR", counter: fromBase64(info.iv), length: 64 }, key, data);
}

export interface PrepareFilesDeps {
    /** Ids the helper already holds, mapped to their path on disk. */
    saved: (ids: string[]) => Promise<Record<string, string>>;
    download: (file: ThreadFile) => Promise<ArrayBuffer>;
    upload: (id: string, name: string, data: ArrayBuffer) => Promise<string>;
}

export interface PreparedFiles {
    paths: Map<string, string>;
    /** Files Claude cannot open this turn, with the reason, for the user and the prompt. */
    failed: { file: ThreadFile; reason: string }[];
}

/** Puts the thread's files where Claude can read them. One bad file never fails the question. */
export async function prepareThreadFiles(
    files: ThreadFile[],
    deps: PrepareFilesDeps,
    signal?: AbortSignal,
): Promise<PreparedFiles> {
    const { picked, skipped } = selectFiles(files);
    const paths = new Map<string, string>();
    const failed: PreparedFiles["failed"] = skipped.map((file) => ({
        file,
        reason: isReadable(file) ? "vượt giới hạn 20 file hoặc 60 MB" : "loại file hoặc dung lượng chưa hỗ trợ",
    }));
    if (picked.length === 0) return { paths, failed };

    // The url changes whenever the content does, so an edited attachment gets a new id.
    const ids = await Promise.all(picked.map((f) => sha256Hex(`${f.eventId}\n${f.url}`)));
    const saved = await deps.saved(ids);

    const queue = picked.map((file, i) => ({ file, id: ids[i] }));
    const worker = async (): Promise<void> => {
        for (let job = queue.shift(); job; job = queue.shift()) {
            if (signal?.aborted) return;
            const { file, id } = job;
            if (saved[id]) {
                paths.set(file.eventId, saved[id]);
                continue;
            }
            try {
                let data = await deps.download(file);
                // `size` comes from the sender, so check what actually arrived too.
                if (data.byteLength > MAX_FILE_BYTES) throw new Error("vượt quá 20 MB");
                if (file.encrypted) data = await decryptAttachment(data, file.encrypted);
                paths.set(file.eventId, await deps.upload(id, uploadName(file)!, data));
            } catch (err) {
                failed.push({ file, reason: err instanceof Error ? err.message : String(err) });
            }
        }
    };
    await Promise.all([worker(), worker(), worker()]);
    return { paths, failed };
}
