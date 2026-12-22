/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { useEffect, useState } from "react";
import CloseIcon from "@vector-im/compound-design-tokens/assets/web/icons/close";
import PopOutIcon from "@vector-im/compound-design-tokens/assets/web/icons/pop-out";

import type { CardOptions } from "../nivris/cardProposals";
import { createCard, getCards, HelperError } from "../nivris/helperClient";
import { getModuleApi } from "../nivris/moduleApi";

const FALLBACK_OPTIONS: CardOptions = {
    statuses: ["Backlog", "Ready", "Doing", "Review/Test", "Done"],
    owners: [],
    envs: ["coding", "dev", "prod"],
    defaultOwner: "",
};

export interface CardDialogInitial {
    title?: string;
    summary?: string;
    status?: string;
    owner?: string;
    env?: string;
    sources?: { label: string; url: string }[];
}

export interface CardDialogProps {
    initial?: CardDialogInitial;
    options?: CardOptions | null;
    onClose: () => void;
    onSaved: (result: { file: string; version: string }) => void;
    /** Called right before jumping to a source message, so a dialog hosting this one can close. */
    onNavigate?: () => void;
}

function isSafeMatrixLink(url: string): boolean {
    return url.startsWith("https://matrix.to/#/");
}

const CardDialog: React.FC<CardDialogProps> = ({ initial, options: providedOptions, onClose, onSaved, onNavigate }) => {
    const [options, setOptions] = useState<CardOptions | null>(providedOptions ?? null);
    const [loadingOptions, setLoadingOptions] = useState(!providedOptions);
    const [loadError, setLoadError] = useState<string | null>(null);

    const [title, setTitle] = useState(initial?.title ?? "");
    const [summary, setSummary] = useState(initial?.summary ?? "");
    const [status, setStatus] = useState(initial?.status ?? "Backlog");
    const [owner, setOwner] = useState(initial?.owner ?? providedOptions?.defaultOwner ?? "");
    const [env, setEnv] = useState(initial?.env ?? "coding");
    const [sources, setSources] = useState<{ label: string; url: string }[]>(initial?.sources ?? []);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key !== "Escape") return;
            // Capture + stop: otherwise the modal underneath closes on the same key press.
            e.stopPropagation();
            onClose();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [onClose]);

    useEffect(() => {
        if (providedOptions) return;
        let cancelled = false;
        setLoadingOptions(true);
        setLoadError(null);
        void getCards()
            .then((res) => {
                if (cancelled) return;
                setOptions(res.options);
                setOwner((prev) => (prev && res.options.owners.includes(prev) ? prev : res.options.defaultOwner));
                setStatus((prev) => (res.options.statuses.includes(prev) ? prev : res.options.statuses[0] ?? "Backlog"));
                setEnv((prev) => (res.options.envs.includes(prev) ? prev : res.options.envs[0] ?? "coding"));
            })
            .catch((e) => {
                if (cancelled) return;
                setLoadError(e instanceof Error ? e.message : String(e));
            })
            .finally(() => {
                if (!cancelled) setLoadingOptions(false);
            });
        return () => {
            cancelled = true;
        };
    }, [providedOptions]);

    const effectiveOptions = options ?? FALLBACK_OPTIONS;

    const handleSubmit = async (e: React.FormEvent): Promise<void> => {
        e.preventDefault();
        if (saving) return;
        const cleanTitle = title.replace(/\s+/g, " ").trim();
        if (!cleanTitle) {
            setError("Vui lòng nhập tiêu đề thẻ.");
            return;
        }
        setSaving(true);
        setError(null);
        try {
            const result = await createCard({
                title: cleanTitle,
                summary: summary.trim(),
                status,
                owner: owner || effectiveOptions.defaultOwner,
                env,
                sources: sources.filter((s) => isSafeMatrixLink(s.url)),
            });
            onSaved(result);
        } catch (err) {
            if (err instanceof HelperError) {
                setError(err.message);
            } else {
                setError(err instanceof Error ? err.message : String(err));
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="mx_NivrisModalOverlay mx_NivrisModalOverlay_top" onClick={onClose}>
            <div className="mx_NivrisCardDialog" onClick={(e) => e.stopPropagation()}>
                <div className="mx_NivrisModalHead">
                    <span className="mx_NivrisModalTitle">TẠO THẺ VIỆC</span>
                    <button type="button" className="mx_NivrisModalClose" title="Đóng" onClick={onClose}>
                        <CloseIcon width="16px" height="16px" />
                    </button>
                </div>
                <form className="mx_NivrisCardDialog_body" onSubmit={(e) => void handleSubmit(e)}>
                    {loadingOptions && (
                        <div className="mx_NivrisCardDialog_loading">
                            <span className="mx_NivrisWorkspace_spinner" /> Đang tải cấu hình thẻ…
                        </div>
                    )}
                    {loadError && <div className="mx_NivrisCardDialog_error">{loadError}</div>}

                    <div className="mx_NivrisWorkspace_settingsField">
                        <label className="mx_NivrisWorkspace_settingsLabel">TIÊU ĐỀ</label>
                        <input
                            className="mx_NivrisWorkspace_settingsInput"
                            value={title}
                            onChange={(e) => setTitle(e.target.value)}
                            placeholder="Nhập tiêu đề công việc…"
                            maxLength={200}
                            autoFocus
                        />
                    </div>

                    <div className="mx_NivrisCardDialog_row">
                        <div className="mx_NivrisWorkspace_settingsField">
                            <label className="mx_NivrisWorkspace_settingsLabel">TRẠNG THÁI</label>
                            <select
                                className="mx_NivrisWorkspace_settingsInput"
                                value={status}
                                onChange={(e) => setStatus(e.target.value)}
                            >
                                {effectiveOptions.statuses.map((s) => (
                                    <option key={s} value={s}>
                                        {s}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="mx_NivrisWorkspace_settingsField">
                            <label className="mx_NivrisWorkspace_settingsLabel">NGƯỜI PHỤ TRÁCH</label>
                            <select
                                className="mx_NivrisWorkspace_settingsInput"
                                value={owner}
                                onChange={(e) => setOwner(e.target.value)}
                            >
                                {effectiveOptions.owners.map((o) => (
                                    <option key={o} value={o}>
                                        {o}
                                    </option>
                                ))}
                                {!effectiveOptions.owners.includes(owner) && owner && (
                                    <option value={owner}>{owner}</option>
                                )}
                            </select>
                        </div>

                        <div className="mx_NivrisWorkspace_settingsField">
                            <label className="mx_NivrisWorkspace_settingsLabel">MÔI TRƯỜNG</label>
                            <select
                                className="mx_NivrisWorkspace_settingsInput"
                                value={env}
                                onChange={(e) => setEnv(e.target.value)}
                            >
                                {effectiveOptions.envs.map((v) => (
                                    <option key={v} value={v}>
                                        {v}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div className="mx_NivrisWorkspace_settingsField">
                        <label className="mx_NivrisWorkspace_settingsLabel">TÓM TẮT</label>
                        <textarea
                            className="mx_NivrisWorkspace_settingsTextarea"
                            value={summary}
                            onChange={(e) => setSummary(e.target.value)}
                            placeholder="Mô tả ngắn gọn nội dung cần làm…"
                            maxLength={5000}
                        />
                    </div>

                    {sources.length > 0 && (
                        <div className="mx_NivrisWorkspace_settingsField">
                            <label className="mx_NivrisWorkspace_settingsLabel">NGUỒN ({sources.length})</label>
                            <div className="mx_NivrisCardDialog_sources">
                                {sources.map((src, idx) => (
                                    <div key={`${src.url}-${idx}`} className="mx_NivrisCardDialog_sourceRow">
                                        {isSafeMatrixLink(src.url) ? (
                                            <button
                                                type="button"
                                                className="mx_NivrisCardProposal_sourceLink"
                                                onClick={() => {
                                                    onNavigate?.();
                                                    void getModuleApi().navigation.toMatrixToLink(src.url);
                                                }}
                                            >
                                                <PopOutIcon width="11px" height="11px" />
                                                <span>{src.label || src.url}</span>
                                            </button>
                                        ) : (
                                            <span className="mx_NivrisCardDialog_sourceText">{src.label || src.url}</span>
                                        )}
                                        <button
                                            type="button"
                                            className="mx_NivrisCardDialog_sourceRemove"
                                            title="Bỏ nguồn này"
                                            onClick={() => setSources((prev) => prev.filter((_, i) => i !== idx))}
                                        >
                                            ×
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {error && <div className="mx_NivrisCardDialog_error">{error}</div>}

                    <div className="mx_NivrisCardDialog_actions">
                        <button type="button" className="mx_NivrisWorkspace_storageSecondaryBtn" onClick={onClose} disabled={saving}>
                            HUỶ
                        </button>
                        <button
                            type="submit"
                            className="mx_NivrisWorkspace_settingsSave"
                            disabled={saving || !!loadError || loadingOptions}
                        >
                            {saving ? "ĐANG LƯU…" : "LƯU"}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default CardDialog;
