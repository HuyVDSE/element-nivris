/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { askCli } from "./helperClient";
import { type NivrisSettings } from "./types";

const ANTHROPIC_VERSION = "2023-06-01";

export class NivrisApiError extends Error {}

interface AnthropicMessageResponse {
    content?: { type: string; text?: string }[];
    error?: { message?: string };
}

export interface NivrisMessage {
    role: "user" | "assistant";
    content: string;
}

export interface AskNivrisOptions {
    onDelta?: (textSoFar: string) => void;
    signal?: AbortSignal;
    folder?: string;
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
    if (signal?.aborted) return true;
    return err instanceof DOMException && err.name === "AbortError";
}

/**
 * Calls the configured AI provider — either a local AI CLI via the helper or an Anthropic-compatible
 * `/v1/messages` endpoint — and returns the assistant's text reply. Never falls back to another provider.
 */
export async function askNivris(
    settings: NivrisSettings,
    systemPrompt: string,
    messages: NivrisMessage[],
    opts?: AskNivrisOptions,
): Promise<string> {
    const provider = settings.provider ?? "api";

    if (provider !== "api") {
        const model = settings.cliModels?.[provider]?.trim() || undefined;
        try {
            return await askCli(
                { provider, model, system: systemPrompt, messages, folder: opts?.folder },
                { onDelta: opts?.onDelta, signal: opts?.signal },
            );
        } catch (e) {
            if (isAbortError(e, opts?.signal)) throw e;
            throw new NivrisApiError(e instanceof Error ? e.message : String(e));
        }
    }

    const baseUrl = settings.baseUrl.trim().replace(/\/+$/, "");
    const url = `${baseUrl}/v1/messages`;

    let res: Response;
    try {
        res = await fetch(url, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "x-api-key": settings.apiKey.trim(),
                "anthropic-version": ANTHROPIC_VERSION,
                // Required by Anthropic to allow calling the API directly from a browser/renderer context.
                "anthropic-dangerous-direct-browser-access": "true",
            },
            body: JSON.stringify({
                model: settings.model.trim(),
                max_tokens: 4096,
                system: systemPrompt,
                messages,
            }),
            signal: opts?.signal,
        });
    } catch (e) {
        if (isAbortError(e, opts?.signal)) throw e;
        throw new NivrisApiError(`Không thể kết nối tới API: ${e instanceof Error ? e.message : String(e)}`);
    }

    let data: AnthropicMessageResponse;
    try {
        data = await res.json();
    } catch {
        throw new NivrisApiError(`Phản hồi không hợp lệ từ API (HTTP ${res.status})`);
    }

    if (!res.ok) {
        throw new NivrisApiError(data.error?.message ?? `Lỗi API (HTTP ${res.status})`);
    }

    const text = data.content?.find((block) => block.type === "text")?.text;
    if (!text) {
        throw new NivrisApiError("API không trả về nội dung văn bản.");
    }
    return text;
}
