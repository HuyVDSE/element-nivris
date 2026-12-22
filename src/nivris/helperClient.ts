/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { createNdjsonDecoder } from "./ndjson";
import type { CardOptions, CardSummary } from "./cardProposals";
import type { AiProviderId } from "./types";

const HELPER_BASE = `http://127.0.0.1:${__NIVRIS_UPDATE_PORT__}`;
const HELPER_UPGRADE_MSG = "Helper chưa hỗ trợ AI CLI. Cần chạy lại trình cài Nivris một lần.";
const SHORT_TIMEOUT_MS = 15_000;

function authHeaders(extra?: Record<string, string>): Record<string, string> {
    return { "X-Nivris-Token": __NIVRIS_UPDATE_TOKEN__, ...extra };
}

export class HelperError extends Error {
    readonly status: number;
    readonly code: string;

    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = "HelperError";
        this.status = status;
        this.code = code;
    }
}

export type CliProviderId = Exclude<AiProviderId, "api">;

export interface AiProviderInfo {
    id: CliProviderId;
    label: string;
    installed: boolean;
    version: string | null;
    capabilities: {
        streaming: boolean;
        folderRead: boolean;
        ephemeral: boolean;
    };
}

export interface AiProvidersResponse {
    providers: AiProviderInfo[];
    folders: string[];
}

export interface CardsListResponse {
    cards: CardSummary[];
    options: CardOptions;
}

export interface CreateCardInput {
    title: string;
    summary: string;
    status: string;
    owner: string;
    env: string;
    sources: { label: string; url: string }[];
}

type AskStreamEvent =
    | { type: "delta"; text: string }
    | { type: "done"; text: string }
    | { type: "error"; message: string };

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
    if (signal?.aborted) return true;
    return err instanceof DOMException && err.name === "AbortError";
}

async function parseErrorResponse(res: Response): Promise<HelperError> {
    let data: { error?: unknown; message?: unknown } | null = null;
    try {
        data = (await res.json()) as { error?: unknown; message?: unknown };
    } catch {
        data = null;
    }

    const code = typeof data?.error === "string" ? data.error : "";
    const message = typeof data?.message === "string" ? data.message : "";

    if (res.status === 404 && !code) {
        return new HelperError(404, "not-supported", HELPER_UPGRADE_MSG);
    }
    return new HelperError(res.status, code || "http-error", message || `Lỗi helper (HTTP ${res.status})`);
}

async function helperFetchJson<T>(path: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), SHORT_TIMEOUT_MS);
    let res: Response;
    try {
        res = await fetch(`${HELPER_BASE}${path}`, {
            ...init,
            headers: authHeaders(init?.headers as Record<string, string> | undefined),
            signal: controller.signal,
        });
    } catch {
        throw new HelperError(0, "helper-unreachable", HELPER_UPGRADE_MSG);
    } finally {
        window.clearTimeout(timer);
    }

    if (!res.ok) {
        throw await parseErrorResponse(res);
    }
    return (await res.json()) as T;
}

export async function getAiProviders(): Promise<AiProvidersResponse> {
    return helperFetchJson<AiProvidersResponse>("/ai/providers");
}

/**
 * Streams an AI CLI reply over NDJSON from the local helper.
 * Deliberately has no short client-side timeout; the helper enforces its own 5-minute ceiling.
 */
export async function askCli(
    req: {
        provider: CliProviderId;
        model?: string;
        system: string;
        messages: { role: "user" | "assistant"; content: string }[];
        folder?: string;
    },
    opts?: { onDelta?: (textSoFar: string) => void; signal?: AbortSignal },
): Promise<string> {
    let res: Response;
    try {
        res = await fetch(`${HELPER_BASE}/ai/ask`, {
            method: "POST",
            headers: authHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify(req),
            signal: opts?.signal,
        });
    } catch (e) {
        if (isAbortError(e, opts?.signal)) throw e;
        throw new HelperError(0, "helper-unreachable", HELPER_UPGRADE_MSG);
    }

    if (!res.ok) {
        throw await parseErrorResponse(res);
    }

    if (!res.body) {
        throw new HelperError(500, "no-body", "Helper không trả về luồng dữ liệu.");
    }

    const reader = res.body.getReader();
    const decoder = createNdjsonDecoder<AskStreamEvent>();
    let streamed = "";
    let finalText: string | null = null;

    const handleEvents = (events: AskStreamEvent[]): void => {
        for (const ev of events) {
            if (ev.type === "delta" && typeof ev.text === "string") {
                streamed += ev.text;
                opts?.onDelta?.(streamed);
            } else if (ev.type === "done" && typeof ev.text === "string") {
                finalText = ev.text;
            } else if (ev.type === "error") {
                throw new HelperError(500, "cli-error", typeof ev.message === "string" ? ev.message : "CLI báo lỗi.");
            }
        }
    };

    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) handleEvents(decoder.push(value));
        }
        handleEvents(decoder.flush());
    } catch (e) {
        if (isAbortError(e, opts?.signal)) throw e;
        if (e instanceof HelperError) throw e;
        throw new HelperError(0, "stream-error", e instanceof Error ? e.message : String(e));
    } finally {
        reader.releaseLock();
    }

    if (finalText !== null) return finalText;
    throw new HelperError(500, "incomplete-stream", "Kết nối tới helper bị ngắt trước khi nhận câu trả lời.");
}

export async function getCards(): Promise<CardsListResponse> {
    return helperFetchJson<CardsListResponse>("/cards");
}

export async function createCard(card: CreateCardInput): Promise<{ file: string; version: string }> {
    return helperFetchJson<{ file: string; version: string }>("/cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(card),
    });
}

export async function setCardStatus(file: string, body: { status: string; version: string }): Promise<{ version: string }> {
    return helperFetchJson<{ version: string }>(`/cards/${encodeURIComponent(file)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
}
