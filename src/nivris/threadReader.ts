/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// Same "inline the literal instead of importing the value from the barrel" reasoning as
// NivrisIngest.ts — importing enum values drags in a big slice of matrix-js-sdk's bundle.
import type { Direction as DirectionT, EventType as EventTypeT, MatrixEvent, Thread } from "matrix-js-sdk/src/matrix";

import { getMatrixClient } from "../matrixClient";
import { toRecord } from "./NivrisIngest";
import {
    buildThreadRead,
    describeContent,
    extractFile,
    htmlToText,
    isEditEvent,
    type ThreadItem,
    type ThreadRead,
} from "./threadContext";

const Direction = { Backward: "b" as DirectionT.Backward };
const EventType = { RoomMessageEncrypted: "m.room.encrypted" as EventTypeT.RoomMessageEncrypted };

const THREAD_MAX_PAGES = 10;
const THREAD_PAGE_LIMIT = 200;
const INITIAL_FETCH_TIMEOUT_MS = 5000;
const INITIAL_FETCH_POLL_MS = 100;

function isUndecrypted(event: MatrixEvent): boolean {
    return event.isDecryptionFailure() || event.getType() === EventType.RoomMessageEncrypted;
}

async function waitForInitialEvents(thread: Thread): Promise<boolean> {
    const deadline = Date.now() + INITIAL_FETCH_TIMEOUT_MS;
    while (!thread.initialEventsFetched) {
        if (Date.now() >= deadline) return false;
        await new Promise<void>((resolve) => window.setTimeout(resolve, INITIAL_FETCH_POLL_MS));
    }
    return true;
}

async function safeDecrypt(client: ReturnType<typeof getMatrixClient>, event: MatrixEvent): Promise<void> {
    try {
        await client.decryptEventIfNeeded(event, { emit: false });
    } catch {
        // One failing event must not abort the entire thread read.
    }
}

/**
 * Reads a thread's messages straight from the Matrix SDK's in-memory thread timeline — that's the
 * single source of truth for "what's in this thread" (it's literally what the open Thread panel
 * itself is rendering right now), so there's no reason to route through NivrisIngest's separate
 * IndexedDB cache, which exists for a different feature (the report-reminder scan) and only ever
 * covers the *current* day by design — it would silently under-summarize (or report "empty") any
 * thread without activity today.
 *
 * Waits briefly for the SDK's initial thread fetch, then paginates backward (re-reading
 * `thread.liveTimeline` each pass in case the SDK swaps it) so a long thread that hasn't been
 * fully scrolled into view is still read in full up to the page cap. Preserves long bodies and
 * HTML tables by passing `maxBody: Infinity` to `toRecord` and delegating truncation and warning
 * counters to `buildThreadRead`.
 */
export async function readThread(roomId: string, rootId: string): Promise<ThreadRead> {
    const client = getMatrixClient();
    const room = client.getRoom(roomId);
    const roomName = room?.name || roomId;
    const thread = room?.getThread(rootId);
    if (!room || !thread) {
        return buildThreadRead({ roomId, rootId, roomName, items: [], historyComplete: false });
    }

    const initialFetched = await waitForInitialEvents(thread);

    let paginateError = false;
    for (let page = 0; page < THREAD_MAX_PAGES; page++) {
        const timeline = thread.liveTimeline;
        if (!timeline.getPaginationToken(Direction.Backward)) break;
        try {
            if (!(await client.paginateEventTimeline(timeline, { backwards: true, limit: THREAD_PAGE_LIMIT }))) {
                break;
            }
        } catch {
            paginateError = true;
            break; // best-effort — read whatever's already loaded rather than fail the whole thing
        }
    }

    const historyComplete =
        initialFetched && !paginateError && !thread.liveTimeline.getPaginationToken(Direction.Backward);

    const events = thread.liveTimeline.getEvents().slice();
    const rootEvent = thread.rootEvent;
    const rootEventId = rootEvent?.getId();
    if (rootEvent && rootEventId && !events.some((e) => e.getId() === rootEventId)) {
        events.unshift(rootEvent);
    }

    // Filter redacted events BEFORE decryption checks: a redacted encrypted event still carries
    // type m.room.encrypted and must not be counted as undecryptable. Edit events are skipped
    // because the SDK merges their replacement into the original event's getContent().
    const candidateEvents = events.filter((e) => !e.isRedacted() && !isEditEvent(e.getWireContent()));

    await Promise.all(
        candidateEvents.map(async (e) => {
            await safeDecrypt(client, e);
            // Decrypt any pending replacement event too: if an edit stays undecrypted, the
            // original event's getContent() returns {} and the message silently disappears.
            const replacing = e.replacingEvent();
            if (replacing && !replacing.isRedacted()) {
                await safeDecrypt(client, replacing);
            }
        }),
    );

    const items: ThreadItem[] = [];
    for (const e of candidateEvents) {
        const replacing = e.replacingEvent();
        const replacingUndecrypted = !!replacing && !replacing.isRedacted() && isUndecrypted(replacing);
        if (isUndecrypted(e) || replacingUndecrypted) {
            items.push({ record: null, attachment: false, decryptionFailed: true });
            continue;
        }

        const content = e.getContent() as Record<string, unknown>;
        const formatted = content.formatted_body;
        const hasTable = typeof formatted === "string" && /<table/i.test(formatted);
        const htmlText = hasTable ? htmlToText(new DOMParser().parseFromString(formatted, "text/html").body) : null;
        const { body, attachment } = describeContent(content, htmlText);
        const record = toRecord(e, room, client, { body, maxBody: Infinity });
        items.push({
            record,
            attachment: record ? attachment : false,
            file: record && attachment ? extractFile(record.id, content) : null,
            decryptionFailed: false,
        });
    }

    return buildThreadRead({ roomId, rootId, roomName, items, historyComplete });
}
