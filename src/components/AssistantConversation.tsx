/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { useEffect, useRef, useState } from "react";
import AiIcon from "@vector-im/compound-design-tokens/assets/web/icons/ai";
import PopOutIcon from "@vector-im/compound-design-tokens/assets/web/icons/pop-out";
import StopSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/stop-solid";

import { AI_PROVIDER_LABEL, type AiProviderId } from "../nivris/types";
import { type StoredNivrisMessage } from "../nivris/NivrisMessageDb";
import { type AssistantChatMessage } from "../nivris/NivrisAssistant";
import { type AiProviderInfo } from "../nivris/helperClient";
import { stripCitations } from "../nivris/assistantShared";
import { isSendKey } from "../nivris/composerKeys";
import { getModuleApi } from "../nivris/moduleApi";
import AiProviderPicker from "./AiProviderPicker";
import CardProposals from "./CardProposals";
import MarkdownText from "./MarkdownText";

/**
 * Jumps to a specific message in Element's own room view. Not a raw `window.location.hash` write
 * (what this used to do) — the Nivris workspace panel is mounted through Element's own space/
 * location router (registerLocationRenderer, see index.tsx), which has no visibility into a plain
 * hash change; leaving the "nivris" space active in Element's internal state while the hash points
 * at a room desyncs the two, and reported live as needing to switch spaces away and back twice to
 * recover. `toMatrixToLink` goes through the module API's own navigation, which keeps that state
 * in sync as part of leaving the module's space, same as clicking a real permalink would.
 */
export function openMessageInElement(roomId: string, eventId: string): void {
    void getModuleApi().navigation.toMatrixToLink(`https://matrix.to/#/${roomId}/${eventId}`);
}

export function relTime(ts: number): string {
    const mins = Math.round((Date.now() - ts) / 60000);
    if (mins < 1) return "vừa xong";
    if (mins < 60) return `${mins}p trước`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours}h trước`;
    return `${Math.round(hours / 24)} ngày trước`;
}

const CiteChip: React.FC<{ message?: StoredNivrisMessage; onNavigate?: () => void }> = ({ message, onNavigate }) => {
    if (!message) return null;
    return (
        <button
            className="mx_NivrisWorkspace_citeChip"
            title={`${message.senderName} · ${message.roomName} — mở trong Element`}
            onClick={() => {
                onNavigate?.();
                openMessageInElement(message.roomId, message.id);
            }}
        >
            <PopOutIcon width="10px" height="10px" />
            {message.senderName}
        </button>
    );
};

/**
 * Renders an assistant answer, turning its [[k]] citation markers into chips that open the real
 * message in Element. The marker survives in the stored chat text (rather than the answer being
 * pre-rendered) so a reloaded conversation stays just as clickable as a fresh one.
 */
const AssistantAnswer: React.FC<{
    content: string;
    cited: StoredNivrisMessage[];
    markdown?: boolean;
    onNavigate?: () => void;
}> = ({ content, cited, markdown, onNavigate }) => {
    const cite = (index: number): React.ReactNode => (
        <CiteChip message={cited[index - 1]} onNavigate={onNavigate} />
    );
    if (markdown) return <MarkdownText text={content} cite={cite} />;
    return (
        <>
            {content.split(/(\[\[\d+\]\])/g).map((part, i) => {
                const marker = part.match(/^\[\[(\d+)\]\]$/);
                return <span key={i}>{marker ? cite(Number(marker[1])) : part}</span>;
            })}
        </>
    );
};

/** A cited message, rendered as a card that opens it in Element. */
const AssistantSourceRow: React.FC<{
    message: StoredNivrisMessage;
    onNavigate?: () => void;
}> = ({ message, onNavigate }) => (
    <button
        className="mx_NivrisWorkspace_sourceCard"
        onClick={() => {
            onNavigate?.();
            openMessageInElement(message.roomId, message.id);
        }}
        title="Mở trong Element"
    >
        <div className="mx_NivrisWorkspace_sourceCardHead">
            <span className="mx_NivrisWorkspace_sourceCardWho">{message.senderName}</span>
            <span className="mx_NivrisWorkspace_sourceCardRoom">{message.roomName}</span>
            <span className="mx_NivrisWorkspace_sourceCardTime">{relTime(message.ts)}</span>
            <PopOutIcon width="11px" height="11px" />
        </div>
        <div className="mx_NivrisWorkspace_sourceCardText">
            {message.body.length > 180 ? `${message.body.slice(0, 180)}…` : message.body}
        </div>
    </button>
);

const RANGE_TEXT: Record<string, string> = {
    today: "hôm nay",
    "3d": "3 ngày gần đây",
    "7d": "7 ngày gần đây",
    all: "toàn bộ bộ nhớ đệm",
};

const MATCH_PAGE = 25;

/** One assistant turn: the answer, the messages it cited, and — on demand — every message the
 * search matched, not just the handful the answer had room to mention. */
const AssistantReply: React.FC<{
    message: AssistantChatMessage;
    onProposalStateChange: (proposalIdx: number, state: "approved" | "dismissed") => void;
    showSources: boolean;
    showCopy: boolean;
    onNavigate?: () => void;
    onRetry?: () => void;
}> = ({ message: m, onProposalStateChange, showSources, showCopy, onNavigate, onRetry }) => {
    const [shown, setShown] = useState(0);
    const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
    const copyTimerRef = useRef<number | null>(null);

    useEffect(() => {
        return () => {
            if (copyTimerRef.current !== null) {
                window.clearTimeout(copyTimerRef.current);
            }
        };
    }, []);

    const citedIds = new Set((m.cited ?? []).map((c) => c.id));
    const rest = (m.matches ?? []).filter((msg) => !citedIds.has(msg.id));
    // matchTotal counts every hit; `matches` is capped on the way out of askAssistant, so a very
    // broad search can have more hits than rows available to list here — say so rather than
    // silently showing fewer than the number on the button.
    const missing = (m.matchTotal ?? 0) - (m.cited?.length ?? 0) - rest.length;
    const footnoteParts: string[] = [];
    if (m.provider) footnoteParts.push(AI_PROVIDER_LABEL[m.provider]);
    if (m.usedCount) {
        footnoteParts.push(`đã đọc ${m.usedCount} tin`);
        if (m.range && RANGE_TEXT[m.range]) footnoteParts.push(RANGE_TEXT[m.range]);
        if (m.matchTotal) footnoteParts.push(`${m.matchTotal} tin khớp`);
    }

    const strippedContent = stripCitations(m.content);
    const canCopy = showCopy && !m.error && strippedContent.trim().length > 0;
    const isDraft = m.command === "draft" && !m.error;

    const handleCopy = async (): Promise<void> => {
        try {
            if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
                throw new Error("Clipboard API unavailable");
            }
            await navigator.clipboard.writeText(strippedContent);
            setCopyState("copied");
        } catch {
            setCopyState("failed");
        }
        // Cleared here, after the await: two quick clicks both reach this line.
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
            copyTimerRef.current = null;
            setCopyState("idle");
        }, 1500);
    };

    return (
        <div className="mx_NivrisWorkspace_assistantTurn">
            <div className="mx_NivrisWorkspace_assistantAvatar">
                <AiIcon width="13px" height="13px" />
            </div>
            <div className="mx_NivrisWorkspace_assistantReply">
                {isDraft ? (
                    <div className="mx_NivrisDraft">{strippedContent}</div>
                ) : (
                    <div
                        className={`mx_NivrisWorkspace_assistantText${m.error ? " mx_NivrisWorkspace_assistantText_error" : ""}`}
                    >
                        <AssistantAnswer
                            content={m.content}
                            cited={m.cited ?? []}
                            markdown={!!m.agentSession}
                            onNavigate={onNavigate}
                        />
                    </div>
                )}
                {!!m.proposals?.length && (
                    <CardProposals
                        proposals={m.proposals}
                        states={m.proposalStates ?? {}}
                        onStateChange={onProposalStateChange}
                        onNavigate={onNavigate}
                    />
                )}
                {showSources && !!m.cited?.length && (
                    <div className="mx_NivrisWorkspace_sourceList">
                        {m.cited.map((msg) => (
                            <AssistantSourceRow key={msg.id} message={msg} onNavigate={onNavigate} />
                        ))}
                    </div>
                )}

                {showSources && rest.length > 0 && (
                    <>
                        {shown > 0 && (
                            <div className="mx_NivrisWorkspace_sourceList">
                                {rest.slice(0, shown).map((msg) => (
                                    <AssistantSourceRow key={msg.id} message={msg} onNavigate={onNavigate} />
                                ))}
                            </div>
                        )}
                        <div className="mx_NivrisWorkspace_assistantMoreRow">
                            <button
                                className="mx_NivrisWorkspace_assistantMoreBtn"
                                onClick={() => setShown(shown > 0 ? 0 : MATCH_PAGE)}
                            >
                                {shown > 0 ? "ẨN DANH SÁCH" : `XEM TẤT CẢ ${rest.length} TIN KHỚP`}
                            </button>
                            {shown > 0 && shown < rest.length && (
                                <button
                                    className="mx_NivrisWorkspace_assistantMoreBtn"
                                    onClick={() => setShown(Math.min(rest.length, shown + MATCH_PAGE))}
                                >
                                    TẢI THÊM {Math.min(MATCH_PAGE, rest.length - shown)}
                                </button>
                            )}
                            {shown > 0 && missing > 0 && (
                                <span className="mx_NivrisWorkspace_assistantFootnote">
                                    (còn {missing} tin nữa — thu hẹp từ khoá để xem)
                                </span>
                            )}
                        </div>
                    </>
                )}

                {(canCopy || onRetry) && (
                    <div className="mx_NivrisWorkspace_assistantActions">
                        {canCopy && (
                            <button type="button" className="mx_NivrisCopyBtn" onClick={() => void handleCopy()}>
                                {copyState === "copied"
                                    ? "Đã chép"
                                    : copyState === "failed"
                                      ? "Không chép được"
                                      : "Chép"}
                            </button>
                        )}
                        {onRetry && (
                            <button type="button" className="mx_NivrisRetryBtn" onClick={onRetry}>
                                Thử lại
                            </button>
                        )}
                    </div>
                )}

                {footnoteParts.length > 0 && (
                    <div className="mx_NivrisWorkspace_assistantFootnote">{footnoteParts.join(" · ")}</div>
                )}
                {!!m.opened?.length && (
                    <details className="mx_NivrisWorkspace_assistantFootnote mx_NivrisOpened">
                        <summary>Đã mở {m.opened.length} ảnh/tài liệu</summary>
                        <ul>
                            {m.opened.map((name) => (
                                <li key={name}>{name}</li>
                            ))}
                        </ul>
                    </details>
                )}
                {m.notice && <div className="mx_NivrisWorkspace_assistantFootnote">{m.notice}</div>}
            </div>
        </div>
    );
};

export const AssistantTurns: React.FC<{
    chat: AssistantChatMessage[];
    sending: boolean;
    streamText: string;
    /** What the AI is doing now; shown under the text while it works. */
    activity?: string;
    /** Render the text being streamed as Markdown. */
    markdownStream?: boolean;
    onProposalStateChange: (messageTs: number, index: number, state: "approved" | "dismissed") => void;
    showSources?: boolean;
    showCopy?: boolean;
    onNavigate?: () => void;
    onRetry?: () => void;
}> = ({
    chat,
    sending,
    streamText,
    activity,
    markdownStream = false,
    onProposalStateChange,
    showSources = true,
    showCopy = false,
    onNavigate,
    onRetry,
}) => {
    const endRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
    }, [chat, sending, streamText, activity]);

    return (
        <>
            {chat.map((m, i) =>
                m.role === "user" ? (
                    <div className="mx_NivrisWorkspace_assistantTurn mx_NivrisWorkspace_assistantTurn_user" key={i}>
                        <div className="mx_NivrisWorkspace_chatBubble mx_NivrisWorkspace_chatBubble_user">{m.content}</div>
                    </div>
                ) : (
                    <AssistantReply
                        key={m.ts}
                        message={m}
                        onProposalStateChange={(pIdx, st) => onProposalStateChange(m.ts, pIdx, st)}
                        showSources={showSources}
                        showCopy={showCopy}
                        onNavigate={onNavigate}
                        onRetry={!sending && i === chat.length - 1 && m.error ? onRetry : undefined}
                    />
                ),
            )}

            {sending && (
                <div className="mx_NivrisWorkspace_assistantTurn">
                    <div className="mx_NivrisWorkspace_assistantAvatar">
                        <AiIcon width="13px" height="13px" />
                    </div>
                    <div className="mx_NivrisWorkspace_assistantReply">
                        {streamText && (
                            <div className="mx_NivrisWorkspace_assistantText">
                                {markdownStream ? <MarkdownText text={streamText} cite={() => null} /> : streamText}
                            </div>
                        )}
                        {(!streamText || activity) && (
                            <div className="mx_NivrisWorkspace_assistantTyping">
                                <span className="mx_NivrisWorkspace_spinner" /> {activity ?? "đang đọc tin nhắn"}…
                            </div>
                        )}
                    </div>
                </div>
            )}
            <div ref={endRef} />
        </>
    );
};

export const AssistantToolbar: React.FC<{
    provider: AiProviderId;
    onProviderChange: (p: AiProviderId) => void;
    providers: AiProviderInfo[] | null;
    brainstorm: boolean;
    onBrainstormChange: (v: boolean) => void;
    folders: string[];
    folder: string;
    onFolderChange: (v: string) => void;
    canReadFolder: boolean;
    disabled: boolean;
}> = ({
    provider,
    onProviderChange,
    providers,
    brainstorm,
    onBrainstormChange,
    folders,
    folder,
    onFolderChange,
    canReadFolder,
    disabled,
}) => (
    <div className="mx_NivrisWorkspace_assistantBar">
        <AiProviderPicker
            compact
            value={provider}
            onChange={onProviderChange}
            providers={providers}
            disabled={disabled}
        />
        <button
            type="button"
            className={`mx_NivrisWorkspace_assistantToggle ${brainstorm ? "mx_NivrisWorkspace_assistantToggle_active" : ""}`}
            onClick={() => onBrainstormChange(!brainstorm)}
            disabled={disabled}
            title="Chế độ brainstorm: hỏi từng câu, nêu phương án và đánh đổi"
        >
            Brainstorm
        </button>
        {canReadFolder && (
            <select
                className="mx_NivrisProviderSelect"
                value={folder}
                onChange={(e) => onFolderChange(e.target.value)}
                disabled={disabled}
                title="Cho phép AI đọc thư mục dự án"
            >
                <option value="">Không gắn thư mục</option>
                {folders.map((f) => (
                    <option key={f} value={f}>
                        {f}
                    </option>
                ))}
            </select>
        )}
    </div>
);

export const AssistantComposer: React.FC<{
    value: string;
    onChange: (v: string) => void;
    onSend: (text: string) => void;
    onStop: () => void;
    sending: boolean;
    placeholder: string;
    disabled?: boolean;
}> = ({ value, onChange, onSend, onStop, sending, placeholder, disabled }) => {
    const boxRef = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
        if (!value && boxRef.current) boxRef.current.style.height = "auto";
    }, [value]);

    return (
        <div className="mx_NivrisWorkspace_assistantComposer">
            <textarea
                ref={boxRef}
                placeholder={placeholder}
                value={value}
                onChange={(e) => {
                    onChange(e.target.value);
                    // Grow with the text up to the CSS max-height, like any chat composer —
                    // rows={1} alone would keep a multi-line draft scrolling inside one line.
                    e.target.style.height = "auto";
                    e.target.style.height = `${e.target.scrollHeight}px`;
                }}
                onKeyDown={(e) => {
                    if (disabled || sending) return;
                    if (
                        isSendKey({
                            key: e.key,
                            shiftKey: e.shiftKey,
                            isComposing: e.nativeEvent.isComposing,
                        })
                    ) {
                        e.preventDefault();
                        onSend(value);
                    }
                }}
                disabled={sending || disabled}
                rows={1}
            />
            {sending ? (
                <button type="button" className="mx_NivrisWorkspace_assistantStop" onClick={onStop} title="Dừng">
                    <StopSolidIcon width="14px" height="14px" />
                </button>
            ) : (
                <button
                    type="button"
                    className="mx_NivrisWorkspace_assistantSend"
                    onClick={() => onSend(value)}
                    disabled={disabled || !value.trim()}
                    title="Gửi (Enter)"
                >
                    <AiIcon width="14px" height="14px" />
                </button>
            )}
        </div>
    );
};
