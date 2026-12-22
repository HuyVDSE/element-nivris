/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

export type CardProposal =
    | {
          action: "create";
          title: string;
          summary: string;
          status: string;
          owner: string;
          env: string;
          sources: { label: string; url: string }[];
      }
    | {
          action: "status";
          file: string;
          title: string;
          from: string;
          status: string;
          version: string;
      };

export interface CardOptions {
    statuses: string[];
    owners: string[];
    envs: string[];
    defaultOwner: string;
}

export interface CardSummary {
    file: string;
    title: string;
    status: string;
    owner: string;
    env: string;
    version: string;
}

const MAX_PROPOSALS = 10;
const FENCE_MARKER = "```nivris-cards";
const CLOSED_BLOCK_RE = /```nivris-cards[^\n]*\r?\n([\s\S]*?)```/g;
const UNCLOSED_BLOCK_RE = /```nivris-cards[\s\S]*$/;

function normalizeTitle(raw: string): string {
    return raw.replace(/\s+/g, " ").trim();
}

export function parseCardProposals(
    answer: string,
    ctx: {
        cards: CardSummary[];
        options: CardOptions;
        resolveSource: (n: number) => { label: string; url: string } | null;
    },
): { text: string; proposals: CardProposal[] } {
    const proposals: CardProposal[] = [];
    const cardByFile = new Map(ctx.cards.map((c) => [c.file, c]));
    const validStatuses = new Set(ctx.options.statuses);
    const validOwners = new Set(ctx.options.owners);
    const validEnvs = new Set(ctx.options.envs);

    const parseBlockBody = (body: string): void => {
        if (proposals.length >= MAX_PROPOSALS) return;
        let parsed: unknown;
        try {
            parsed = JSON.parse(body.trim());
        } catch {
            return;
        }
        if (!Array.isArray(parsed)) return;

        for (const item of parsed) {
            if (proposals.length >= MAX_PROPOSALS) break;
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;

            if (rec.action === "create") {
                if (typeof rec.title !== "string") continue;
                const title = normalizeTitle(rec.title);
                if (!title) continue;

                const summary = typeof rec.summary === "string" ? rec.summary.trim() : "";
                const status =
                    typeof rec.status === "string" && validStatuses.has(rec.status) ? rec.status : "Backlog";
                const owner =
                    typeof rec.owner === "string" && validOwners.has(rec.owner) ? rec.owner : ctx.options.defaultOwner;
                const env = typeof rec.env === "string" && validEnvs.has(rec.env) ? rec.env : "coding";

                const sources: { label: string; url: string }[] = [];
                const seenUrls = new Set<string>();
                if (Array.isArray(rec.sources)) {
                    for (const s of rec.sources) {
                        if (typeof s !== "number" || !Number.isInteger(s) || s < 1) continue;
                        const resolved = ctx.resolveSource(s);
                        if (!resolved || seenUrls.has(resolved.url)) continue;
                        seenUrls.add(resolved.url);
                        sources.push(resolved);
                    }
                }

                proposals.push({ action: "create", title, summary, status, owner, env, sources });
            } else if (rec.action === "status") {
                if (typeof rec.file !== "string" || typeof rec.status !== "string") continue;
                const card = cardByFile.get(rec.file);
                if (!card) continue;
                if (!validStatuses.has(rec.status)) continue;
                if (rec.status === card.status) continue;

                proposals.push({
                    action: "status",
                    file: card.file,
                    title: card.title,
                    from: card.status,
                    status: rec.status,
                    version: card.version,
                });
            }
        }
    };

    const withoutClosed = answer.replace(CLOSED_BLOCK_RE, (_full, body: string) => {
        parseBlockBody(body);
        return "";
    });
    const text = withoutClosed
        .replace(UNCLOSED_BLOCK_RE, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

    return { text, proposals };
}

/**
 * Hides a ```nivris-cards block while an answer is still streaming, including a partial
 * opening fence at the end of the buffer so raw JSON never flashes in the chat bubble.
 */
export function hideProposalBlock(partial: string): string {
    const markerIdx = partial.indexOf(FENCE_MARKER);
    if (markerIdx !== -1) {
        return partial.slice(0, markerIdx).trimEnd();
    }

    // Check whether the buffer ends with a line-start prefix of "```nivris-cards",
    // unless we are currently inside another open fenced code block (where trailing ``` closes it).
    const maxLen = Math.min(FENCE_MARKER.length - 1, partial.length);
    for (let len = maxLen; len >= 1; len--) {
        const start = partial.length - len;
        if (start > 0 && partial[start - 1] !== "\n") continue;
        if (partial.endsWith(FENCE_MARKER.slice(0, len))) {
            const before = partial.slice(0, start);
            const fenceCount = (before.match(/(?:^|\n)```/g) ?? []).length;
            if (fenceCount % 2 === 1) return partial;
            return before.trimEnd();
        }
    }

    return partial;
}

export function matrixLink(roomId: string, eventId: string): string {
    const colonIdx = roomId.indexOf(":");
    const domain = colonIdx !== -1 ? roomId.slice(colonIdx + 1) : "";
    const base = `https://matrix.to/#/${roomId}/${eventId}`;
    return domain ? `${base}?via=${encodeURIComponent(domain)}` : base;
}
