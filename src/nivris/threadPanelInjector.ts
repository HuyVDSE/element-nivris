/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { useEffect, useRef, useState } from "react";

import type { Api, DialogHandle } from "@element-hq/element-web-module-api";
import NivrisThreadChatDialog from "../components/NivrisThreadChatDialog";
import NivrisThreadSummaryDialog from "../components/NivrisThreadSummaryDialog";
import { DEFAULT_NIVRIS_SETTINGS, isNivrisConfigured, type NivrisSettings } from "./types";
import { summarizeThread } from "./computeTrackerInsights";
import { threadWarning } from "./threadContext";
import { readThread } from "./threadReader";

const HEADER_TITLE_SELECTOR = ".mx_ThreadView .mx_BaseCard_header_title";
const MARKER_CLASS = "mx_Nivris_threadHeaderBtnHost";

function readSettings(): NivrisSettings {
    try {
        const raw = window.localStorage.getItem("mx_nivris_assistant_settings");
        return raw ? { ...DEFAULT_NIVRIS_SETTINGS, ...JSON.parse(raw) } : DEFAULT_NIVRIS_SETTINGS;
    } catch {
        return DEFAULT_NIVRIS_SETTINGS;
    }
}

interface MatrixEventLike {
    getId(): string | undefined;
    getRoomId(): string | undefined;
}

function isMatrixEventLike(v: unknown): v is MatrixEventLike {
    return !!v && typeof (v as MatrixEventLike).getId === "function" && typeof (v as MatrixEventLike).getRoomId === "function";
}

/**
 * Element doesn't expose "which thread is currently open" to modules, and the header DOM alone
 * only has the word "Thread" — no event/room id. ThreadView (the React component whose className
 * includes `mx_ThreadView`) does have the root event as `this.props.mxEvent` though, so this walks
 * up the React fiber tree to find it. Unofficial (reaches past the public module API into React
 * internals) but the only way to identify the open thread from here.
 *
 * Must be called on a DOM node that Element's own React tree rendered (e.g. `titleEl`) — NOT on a
 * node inside our own `api.createRoot()` tree, since `fiber.return` never crosses between two
 * separate React roots.
 */
function findThreadRootEventId(domNode: Element): { id: string; roomId: string } | undefined {
    const fiberKey = Object.keys(domNode).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let fiber: any = fiberKey ? (domNode as any)[fiberKey] : undefined;
    for (let i = 0; fiber && i < 200; i++) {
        const mxEvent = fiber.memoizedProps?.mxEvent;
        if (isMatrixEventLike(mxEvent)) {
            const id = mxEvent.getId();
            const roomId = mxEvent.getRoomId();
            if (id && roomId) return { id, roomId };
        }
        fiber = fiber.return;
    }
    return undefined;
}

const NivrisThreadHeaderButton: React.FC<{ api: Api; titleEl: Element }> = ({ api, titleEl }) => {
    const [state, setState] = useState<"idle" | "loading" | "error">("idle");
    const [chatState, setChatState] = useState<"idle" | "error">("idle");
    const chatDialogRef = useRef<DialogHandle<void> | null>(null);
    const chatErrorTimerRef = useRef<number | null>(null);

    useEffect(() => {
        return () => {
            if (chatErrorTimerRef.current !== null) {
                window.clearTimeout(chatErrorTimerRef.current);
            }
        };
    }, []);

    const onClick = (e: React.MouseEvent<HTMLButtonElement>): void => {
        e.stopPropagation();
        if (state === "loading") return;

        const threadRoot = findThreadRootEventId(titleEl);
        if (!threadRoot) {
            setState("error");
            window.setTimeout(() => setState("idle"), 2000);
            return;
        }

        const settings = readSettings();
        setState("loading");
        void (async () => {
            let bullets: string[];
            if (!isNivrisConfigured(settings)) {
                bullets = [
                    "Chưa cấu hình AI — mở N.I.V.R.I.S. (icon ở thanh space) → biểu tượng cài đặt để chọn AI CLI trên máy hoặc nhập model, base URL và API key.",
                ];
            } else {
                let read;
                try {
                    read = await readThread(threadRoot.roomId, threadRoot.id);
                } catch (err) {
                    const message = err instanceof Error ? err.message : String(err);
                    setState("idle");
                    api.openDialog({ title: "Tóm tắt thread — N.I.V.R.I.S." }, NivrisThreadSummaryDialog, {
                        bullets: [`Lỗi khi đọc thread: ${message}`],
                    });
                    return;
                }
                bullets = await summarizeThread(settings, read.messages);
                const warning = threadWarning(read);
                if (warning) {
                    bullets = [...bullets, `Lưu ý: ${warning}`];
                }
            }
            setState("idle");
            api.openDialog({ title: "Tóm tắt thread — N.I.V.R.I.S." }, NivrisThreadSummaryDialog, { bullets });
        })();
    };

    const onAskClick = (e: React.MouseEvent<HTMLButtonElement>): void => {
        e.stopPropagation();
        if (chatDialogRef.current) return;

        const threadRoot = findThreadRootEventId(titleEl);
        if (!threadRoot) {
            setChatState("error");
            if (chatErrorTimerRef.current !== null) {
                window.clearTimeout(chatErrorTimerRef.current);
            }
            chatErrorTimerRef.current = window.setTimeout(() => {
                chatErrorTimerRef.current = null;
                setChatState("idle");
            }, 2000);
            return;
        }

        const handle = api.openDialog({ title: "Hỏi AI về thread" }, NivrisThreadChatDialog, {
            roomId: threadRoot.roomId,
            rootId: threadRoot.id,
        });
        chatDialogRef.current = handle;
        void handle.finished.finally(() => {
            if (chatDialogRef.current === handle) {
                chatDialogRef.current = null;
            }
        });
    };

    return React.createElement(
        React.Fragment,
        null,
        React.createElement(
            "button",
            {
                type: "button",
                className: "mx_Nivris_threadHeaderBtn",
                title:
                    state === "error"
                        ? "Không xác định được thread đang mở — thử lại"
                        : "Tóm tắt thread bằng AI — N.I.V.R.I.S.",
                "data-state": state,
                onClick,
            },
            state === "loading" ? React.createElement("span", { className: "mx_NivrisWorkspace_spinner" }) : state === "error" ? "!" : "Tóm tắt",
        ),
        React.createElement(
            "button",
            {
                type: "button",
                className: "mx_Nivris_threadHeaderBtn mx_Nivris_threadHeaderBtn_primary",
                title:
                    chatState === "error"
                        ? "Không xác định được thread đang mở — thử lại"
                        : "Hỏi AI về thread này — N.I.V.R.I.S.",
                "data-state": chatState,
                onClick: onAskClick,
            },
            chatState === "error" ? "!" : "Hỏi AI",
        ),
    );
};

/**
 * Unofficial DOM injection — the module API has no hook for the Thread side panel's own header
 * (it's a generic `BaseCard` shared by every right-panel view, with no extension point), so this
 * watches for it in the live DOM instead and mounts a button inside it directly.
 *
 * `.mx_ThreadView` / `.mx_BaseCard_header_title` are literal class names baked into Element's own
 * source (not build-hashed), so this is reasonably stable, but it's still reaching outside the
 * sanctioned module API and can break on an Element UI rework.
 */
export function startThreadPanelIconInjector(api: Api): () => void {
    const mounted = new WeakSet<Element>();

    const mountInto = (titleEl: Element): void => {
        if (mounted.has(titleEl)) return;
        mounted.add(titleEl);

        const host = document.createElement("span");
        host.className = MARKER_CLASS;
        titleEl.appendChild(host);

        api.createRoot(host).render(React.createElement(NivrisThreadHeaderButton, { api, titleEl }));
    };

    const scan = (): void => {
        document.querySelectorAll(HEADER_TITLE_SELECTOR).forEach(mountInto);
    };

    // Element's chat DOM churns constantly (new messages, read receipts, typing indicators —
    // this observer is watching the whole document.body, for the entire session, not just while
    // the Thread panel is open). Coalescing bursts into at most one scan per animation frame
    // keeps that from turning into hundreds of querySelectorAll passes per minute.
    let scanScheduled = false;
    const scheduleScan = (): void => {
        if (scanScheduled) return;
        scanScheduled = true;
        requestAnimationFrame(() => {
            scanScheduled = false;
            scan();
        });
    };

    scan();
    const observer = new MutationObserver(scheduleScan);
    observer.observe(document.body, { childList: true, subtree: true });

    return () => observer.disconnect();
}
