/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import ComposerIcon from "@vector-im/compound-design-tokens/assets/web/icons/compose";
import type { DialogProps } from "@element-hq/element-web-module-api";

import { getMatrixClient } from "../matrixClient";
import { useLocalStorageState } from "../useLocalStorageState";
import { askNivris } from "../nivris/NivrisApi";
import { getAiProviders, getCards, type AiProviderInfo } from "../nivris/helperClient";
import { askThread } from "../nivris/threadAsk";
import { ThreadChatSession } from "../nivris/threadChatSession";
import { THREAD_COMMANDS, type ThreadCommand } from "../nivris/threadCommands";
import { threadCoverage, threadWarning, type ThreadRead } from "../nivris/threadContext";
import { readThread } from "../nivris/threadReader";
import {
    AI_PROVIDER_LABEL,
    DEFAULT_NIVRIS_SETTINGS,
    isNivrisConfigured,
    type AiProviderId,
    type NivrisSettings,
} from "../nivris/types";
import { AssistantComposer, AssistantToolbar, AssistantTurns } from "./AssistantConversation";

export interface NivrisThreadChatDialogProps {
    roomId: string;
    rootId: string;
}

function readSettings(): NivrisSettings {
    try {
        const raw = window.localStorage.getItem("mx_nivris_assistant_settings");
        return raw ? { ...DEFAULT_NIVRIS_SETTINGS, ...JSON.parse(raw) } : DEFAULT_NIVRIS_SETTINGS;
    } catch {
        return DEFAULT_NIVRIS_SETTINGS;
    }
}

const NivrisThreadChatDialog: React.FC<NivrisThreadChatDialogProps & DialogProps<void>> = ({
    roomId,
    rootId,
    onCancel,
}) => {
    const [chatProvider, setChatProvider] = useLocalStorageState<AiProviderId | null>("assistant_chat_provider", null);
    const [input, setInput] = useState("");
    const [brainstorm, setBrainstorm] = useState(false);
    const [folder, setFolder] = useState("");
    const [providersInfo, setProvidersInfo] = useState<AiProviderInfo[] | null>(null);
    const [providersFolders, setProvidersFolders] = useState<string[]>([]);
    const [providersError, setProvidersError] = useState<string | null>(null);
    const [cardsFailed, setCardsFailed] = useState(false);

    const [initialRead, setInitialRead] = useState<ThreadRead | null>(null);
    const [reading, setReading] = useState(true);
    const [readError, setReadError] = useState<string | null>(null);

    const readGenRef = useRef(0);
    const roomIdRef = useRef(roomId);
    const rootIdRef = useRef(rootId);
    roomIdRef.current = roomId;
    rootIdRef.current = rootId;

    const [session] = useState(
        () =>
            new ThreadChatSession({
                rootId,
                storage: window.localStorage,
                now: () => Date.now(),
                ask: (question, prior, opts) => {
                    const latestSettings = readSettings();
                    const effectiveSettings: NivrisSettings = { ...latestSettings, provider: opts.provider };
                    const client = getMatrixClient();
                    const myName = client.getUser(client.getUserId() ?? "")?.displayName ?? "người dùng";
                    return askThread(
                        question,
                        prior,
                        {
                            read: () => readThread(roomIdRef.current, rootIdRef.current),
                            cards: () => getCards().catch(() => null),
                            ask: (system, messages, askOpts) => askNivris(effectiveSettings, system, messages, askOpts),
                            myName,
                        },
                        {
                            onDelta: opts.onDelta,
                            signal: opts.signal,
                            folder: opts.folder,
                            brainstorm: opts.brainstorm,
                        },
                    );
                },
            }),
    );

    const sessionState = useSyncExternalStore(session.subscribe, session.getState);

    useEffect(() => {
        return () => {
            session.stop();
        };
    }, [session]);

    const loadThread = useCallback((): void => {
        const gen = ++readGenRef.current;
        setReading(true);
        setReadError(null);
        void readThread(roomId, rootId)
            .then((result) => {
                if (gen !== readGenRef.current) return;
                setInitialRead(result);
                setReading(false);
            })
            .catch((err) => {
                if (gen !== readGenRef.current) return;
                setReadError(err instanceof Error ? err.message : String(err));
                setReading(false);
            });
    }, [roomId, rootId]);

    useEffect(() => {
        loadThread();
        return () => {
            readGenRef.current += 1;
        };
    }, [loadThread]);

    useEffect(() => {
        let cancelled = false;
        setProvidersError(null);
        void getAiProviders()
            .then((res) => {
                if (cancelled) return;
                setProvidersInfo(res.providers);
                setProvidersFolders(res.folders);
            })
            .catch((err) => {
                if (cancelled) return;
                setProvidersError(err instanceof Error ? err.message : String(err));
            });

        void getCards()
            .then(() => {
                if (!cancelled) setCardsFailed(false);
            })
            .catch(() => {
                if (!cancelled) setCardsFailed(true);
            });

        return () => {
            cancelled = true;
        };
    }, []);

    const settings = readSettings();
    const effectiveChatProvider: AiProviderId = chatProvider ?? settings.provider ?? "api";
    const configured = isNivrisConfigured({ ...settings, provider: effectiveChatProvider });
    const activeChatProviderInfo =
        effectiveChatProvider === "api" ? null : providersInfo?.find((p) => p.id === effectiveChatProvider) ?? null;
    const chatCanReadFolder = !!activeChatProviderInfo?.capabilities.folderRead && providersFolders.length > 0;

    const handleChatProviderChange = (next: AiProviderId): void => {
        setChatProvider(next);
        const nextInfo = next === "api" ? null : providersInfo?.find((p) => p.id === next) ?? null;
        if (!nextInfo?.capabilities.folderRead) {
            setFolder("");
        }
    };

    const currentRead = sessionState.read ?? initialRead;
    const warning = currentRead ? threadWarning(currentRead) : null;
    const threadEmpty = !reading && !readError && currentRead !== null && currentRead.messages.length === 0;
    const threadBlocked = reading || readError !== null || threadEmpty || currentRead === null;
    const canSend = configured && !threadBlocked && !sessionState.sending;
    const hasChat = sessionState.chat.length > 0 || sessionState.sending;

    const buildSendOptions = (overrideBrainstorm?: boolean) => {
        const folderToUse = chatCanReadFolder && folder && providersFolders.includes(folder) ? folder : undefined;
        return {
            provider: effectiveChatProvider,
            providerLabel: AI_PROVIDER_LABEL[effectiveChatProvider],
            folder: folderToUse,
            brainstorm: overrideBrainstorm ?? brainstorm,
        };
    };

    const isCommandDisabled = (cmd: ThreadCommand): boolean => {
        if (!canSend) return true;
        if (cmd.id === "card" && cardsFailed) return true;
        return false;
    };

    const handleSendText = (text: string): void => {
        if (!canSend) return;
        const trimmed = text.trim();
        if (!trimmed) return;
        setInput("");
        void session.send({ label: trimmed }, buildSendOptions());
    };

    const handleCommand = (cmd: ThreadCommand): void => {
        if (isCommandDisabled(cmd)) return;
        const useBrainstorm = cmd.id === "brainstorm" ? true : brainstorm;
        if (cmd.id === "brainstorm") {
            setBrainstorm(true);
        }
        void session.send({ label: cmd.label, prompt: cmd.prompt, command: cmd.id }, buildSendOptions(useBrainstorm));
    };

    const handleRetry = (): void => {
        if (!canSend) return;
        void session.retry(buildSendOptions());
    };

    const handleProposalStateChange = (messageTs: number, index: number, state: "approved" | "dismissed"): void => {
        session.setProposalState(messageTs, index, state);
    };

    return (
        <div className="mx_NivrisThreadChat">
            <div className="mx_NivrisThreadChat_head">
                <div className="mx_NivrisThreadChat_headInfo">
                    <div className="mx_NivrisThreadChat_title">
                        {currentRead ? `${currentRead.roomName}: ${currentRead.title}` : "Thread"}
                    </div>
                    {currentRead && <div className="mx_NivrisThreadChat_coverage">{threadCoverage(currentRead)}</div>}
                </div>
                {sessionState.chat.length > 0 && (
                    <button
                        type="button"
                        className="mx_NivrisWorkspace_assistantNewBtn"
                        onClick={() => session.clear()}
                        disabled={sessionState.sending}
                    >
                        <ComposerIcon width="12px" height="12px" /> Hội thoại mới
                    </button>
                )}
            </div>

            {warning && <div className="mx_NivrisThreadChat_warn">{warning}</div>}
            {!sessionState.saved && (
                <div className="mx_NivrisThreadChat_warn">Chưa lưu được hội thoại này trên máy.</div>
            )}
            {!configured && (
                <div className="mx_NivrisThreadChat_notice">
                    Chưa cấu hình AI. Chọn một CLI bên dưới, hoặc mở N.I.V.R.I.S. ở thanh bên và nhập API key trong Cài
                    đặt.
                </div>
            )}

            <div className="mx_NivrisWorkspace_assistantBody">
                {reading && (
                    <div className="mx_NivrisThreadChat_status">
                        <span className="mx_NivrisWorkspace_spinner" />
                        <span>Đang đọc thread…</span>
                    </div>
                )}
                {!reading && readError && (
                    <div className="mx_NivrisThreadChat_status mx_NivrisThreadChat_status_error">
                        <span>Lỗi khi đọc thread: {readError}</span>
                        <button type="button" className="mx_NivrisRetryBtn" onClick={loadThread}>
                            Thử lại
                        </button>
                    </div>
                )}
                {threadEmpty && (
                    <div className="mx_NivrisThreadChat_status">
                        <span>Không đọc được tin nào trong thread này.</span>
                        <button type="button" className="mx_NivrisRetryBtn" onClick={loadThread}>
                            Thử lại
                        </button>
                    </div>
                )}

                {!hasChat && (
                    <div className="mx_NivrisThreadChat_empty">
                        <div className="mx_NivrisThreadChat_emptyTitle">Bạn cần gì từ thread này?</div>
                        <div className="mx_NivrisThreadChat_grid">
                            {THREAD_COMMANDS.map((cmd) => (
                                <button
                                    key={cmd.id}
                                    type="button"
                                    className="mx_NivrisThreadChat_cmdCard"
                                    disabled={isCommandDisabled(cmd)}
                                    title={cmd.id === "card" && cardsFailed ? "Chưa cấu hình vault Obsidian" : cmd.hint}
                                    onClick={() => handleCommand(cmd)}
                                >
                                    <span className="mx_NivrisThreadChat_cmdLabel">{cmd.label}</span>
                                    <span className="mx_NivrisThreadChat_cmdHint">{cmd.hint}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                {hasChat && (
                    <AssistantTurns
                        chat={sessionState.chat}
                        sending={sessionState.sending}
                        streamText={sessionState.streamText}
                        onProposalStateChange={handleProposalStateChange}
                        showSources={false}
                        showCopy
                        onRetry={canSend ? handleRetry : undefined}
                        onNavigate={() => onCancel()}
                    />
                )}
            </div>

            {hasChat && (
                <div className="mx_NivrisThreadChat_quick">
                    {THREAD_COMMANDS.map((cmd) => (
                        <button
                            key={cmd.id}
                            type="button"
                            className="mx_NivrisThreadChat_pill"
                            disabled={isCommandDisabled(cmd)}
                            title={cmd.id === "card" && cardsFailed ? "Chưa cấu hình vault Obsidian" : cmd.hint}
                            onClick={() => handleCommand(cmd)}
                        >
                            {cmd.label}
                        </button>
                    ))}
                </div>
            )}

            <AssistantComposer
                value={input}
                onChange={setInput}
                onSend={handleSendText}
                onStop={() => session.stop()}
                sending={sessionState.sending}
                placeholder="Hỏi về thread này…"
                disabled={!canSend}
            />

            <div className="mx_NivrisThreadChat_foot">
                <AssistantToolbar
                    provider={effectiveChatProvider}
                    onProviderChange={handleChatProviderChange}
                    providers={providersInfo}
                    brainstorm={brainstorm}
                    onBrainstormChange={setBrainstorm}
                    folders={providersFolders}
                    folder={folder}
                    onFolderChange={setFolder}
                    canReadFolder={chatCanReadFolder}
                    disabled={sessionState.sending}
                />
                <span className="mx_NivrisThreadChat_privacy">Tin nhắn chỉ gửi đi khi bạn hỏi</span>
            </div>
            {/* The API-key provider works without the helper, so its absence is not an error there. */}
            {providersError && effectiveChatProvider !== "api" && (
                <div className="mx_NivrisProviderError mx_NivrisThreadChat_err">{providersError}</div>
            )}
        </div>
    );
};

export default NivrisThreadChatDialog;
