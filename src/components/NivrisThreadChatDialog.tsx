/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import PopOutIcon from "@vector-im/compound-design-tokens/assets/web/icons/pop-out";
import ComposerIcon from "@vector-im/compound-design-tokens/assets/web/icons/compose";
import type { DialogProps } from "@element-hq/element-web-module-api";

import { getMatrixClient } from "../matrixClient";
import { useLocalStorageState } from "../useLocalStorageState";
import { askNivris } from "../nivris/NivrisApi";
import {
    askThreadCli,
    clearThreadAgent,
    getAiProviders,
    getCards,
    getThreadFiles,
    openInClaudeCode,
    uploadThreadFile,
    type AiProviderInfo,
} from "../nivris/helperClient";
import { matrixLink } from "../nivris/cardProposals";
import { agentUndecided, askThreadAgent, mayHaveAgentData } from "../nivris/threadAgent";
import { dropAgentState } from "../nivris/threadAgentStore";
import { downloadThreadFile } from "../nivris/threadDownload";
import { prepareThreadFiles, selectFiles, sha256Hex } from "../nivris/threadMedia";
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
    /** null means every configured folder, so a folder added later is included too. */
    const [agentFolders, setAgentFolders] = useLocalStorageState<string[] | null>("thread_folders", null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [openFailed, setOpenFailed] = useState(false);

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
                    const cliProvider = opts.provider;
                    const myName = client.getUser(client.getUserId() ?? "")?.displayName ?? "người dùng";
                    if (opts.agentFolders && cliProvider !== "api") {
                        return askThreadAgent(
                            question,
                            prior,
                            {
                                read: () => readThread(roomIdRef.current, rootIdRef.current),
                                cards: () => getCards().catch(() => null),
                                prepareFiles: async (files, signal) => {
                                    const key = await sha256Hex(rootIdRef.current);
                                    return prepareThreadFiles(
                                        files,
                                        {
                                            saved: (ids) => getThreadFiles(key, ids),
                                            download: (file) => downloadThreadFile(file, signal),
                                            upload: (id, name, data) => uploadThreadFile(key, id, name, data),
                                        },
                                        signal,
                                    );
                                },
                                run: async ({ sessionId, prompt, folders, ...stream }) =>
                                    askThreadCli(
                                        {
                                            provider: cliProvider,
                                            model: latestSettings.cliModels?.[cliProvider]?.trim() || undefined,
                                            key: await sha256Hex(rootIdRef.current),
                                            sessionId,
                                            prompt,
                                            folders,
                                        },
                                        stream,
                                    ),
                                storage: window.localStorage,
                                now: () => Date.now(),
                                myName,
                            },
                            {
                                folders: opts.agentFolders,
                                brainstorm: opts.brainstorm,
                                signal: opts.signal,
                                onDelta: opts.onDelta,
                                onActivity: opts.onActivity,
                            },
                        );
                    }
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
    const isAgent = !!activeChatProviderInfo?.capabilities.threadAgent;
    const helperOutdated =
        effectiveChatProvider === "claude" && !!activeChatProviderInfo?.installed && !isAgent;
    const chosenFolders = providersFolders.filter((f) => agentFolders === null || agentFolders.includes(f));
    const readableFiles = isAgent ? selectFiles(currentRead?.files ?? []).picked.length : 0;
    const warning = currentRead ? threadWarning(currentRead, currentRead.attachments - readableFiles) : null;
    const threadEmpty = !reading && !readError && currentRead !== null && currentRead.messages.length === 0;
    const threadBlocked = reading || readError !== null || threadEmpty || currentRead === null;
    const undecided = agentUndecided(effectiveChatProvider, providersInfo, providersError);
    const canSend = configured && !threadBlocked && !undecided && !sessionState.sending;
    const hasChat = sessionState.chat.length > 0 || sessionState.sending;

    const buildSendOptions = (overrideBrainstorm?: boolean) => {
        const folderToUse = chatCanReadFolder && folder && providersFolders.includes(folder) ? folder : undefined;
        return {
            provider: effectiveChatProvider,
            providerLabel: AI_PROVIDER_LABEL[effectiveChatProvider],
            folder: folderToUse,
            agentFolders: isAgent ? chosenFolders : undefined,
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

    const handleClear = (): void => {
        const onDisk = mayHaveAgentData(providersInfo, sessionState.chat);
        session.clear();
        dropAgentState(window.localStorage, rootId);
        setActionError(null);
        if (!onDisk) return;
        void sha256Hex(rootId)
            .then(clearThreadAgent)
            .catch((err) => {
                const reason = err instanceof Error ? err.message : String(err);
                setActionError(`Chưa xóa được ảnh/file và phiên Claude trên máy: ${reason}`);
            });
    };

    const questionForClaude = (): string => {
        const lastUser = sessionState.chat.findLast((m) => m.role === "user");
        return input.trim() || lastUser?.prompt || lastUser?.content || "";
    };

    const handleOpenClaude = (): void => {
        setActionError(null);
        setOpenFailed(false);
        void openInClaudeCode(roomId, rootId, questionForClaude()).catch((err) => {
            setActionError(err instanceof Error ? err.message : String(err));
            setOpenFailed(true);
        });
    };

    const handleCopyForClaude = (): void => {
        const text = `${matrixLink(roomId, rootId)}\n\n${questionForClaude()}`.trim();
        void navigator.clipboard.writeText(text).then(
            () => {
                setActionError("Đã chép link và câu hỏi.");
                setOpenFailed(false);
            },
            () => setActionError("Không chép được."),
        );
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
                    {currentRead && (
                        <div className="mx_NivrisThreadChat_coverage">
                            {threadCoverage(currentRead)}
                            {readableFiles > 0 && `, xem được ${readableFiles} ảnh/file`}
                        </div>
                    )}
                </div>
                {isAgent && (
                    <button
                        type="button"
                        className="mx_NivrisWorkspace_assistantNewBtn"
                        onClick={handleOpenClaude}
                        title="Mở phiên mới trong Claude Code với link thread và câu hỏi điền sẵn"
                    >
                        <PopOutIcon width="12px" height="12px" /> Mở trong Claude Code
                    </button>
                )}
                {sessionState.chat.length > 0 && (
                    <button
                        type="button"
                        className="mx_NivrisWorkspace_assistantNewBtn"
                        onClick={handleClear}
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
            {helperOutdated && (
                <div className="mx_NivrisThreadChat_notice">
                    Helper trên máy là bản cũ nên Claude chưa đọc được ảnh, tài liệu và chưa nhớ hội thoại. Hãy chạy lại
                    trình cài Nivris.
                </div>
            )}
            {actionError && (
                <div className="mx_NivrisThreadChat_warn">
                    {actionError}{" "}
                    {openFailed && (
                        <button type="button" className="mx_NivrisRetryBtn" onClick={handleCopyForClaude}>
                            Chép link và câu hỏi
                        </button>
                    )}
                </div>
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
                        activity={sessionState.activity}
                        markdownStream={isAgent}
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
                {isAgent && providersFolders.length > 0 && (
                    <div className="mx_NivrisThreadChat_folders">
                        <span>Tài liệu:</span>
                        {providersFolders.map((f) => {
                            const on = chosenFolders.includes(f);
                            return (
                                <button
                                    key={f}
                                    type="button"
                                    aria-pressed={on}
                                    className={`mx_NivrisWorkspace_assistantToggle ${on ? "mx_NivrisWorkspace_assistantToggle_active" : ""}`}
                                    disabled={sessionState.sending}
                                    title={on ? "Claude được đọc thư mục này" : "Claude không đọc thư mục này"}
                                    onClick={() =>
                                        setAgentFolders(providersFolders.filter((x) => (x === f ? !on : chosenFolders.includes(x))))
                                    }
                                >
                                    {f}
                                </button>
                            );
                        })}
                    </div>
                )}
                <span className="mx_NivrisThreadChat_privacy">
                    {isAgent ? "Tin nhắn, ảnh và tài liệu chỉ gửi đi khi bạn hỏi" : "Tin nhắn chỉ gửi đi khi bạn hỏi"}
                </span>
            </div>
            {/* The API-key provider works without the helper, so its absence is not an error there. */}
            {providersError && effectiveChatProvider !== "api" && (
                <div className="mx_NivrisProviderError mx_NivrisThreadChat_err">{providersError}</div>
            )}
        </div>
    );
};

export default NivrisThreadChatDialog;
