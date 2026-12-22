/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { useState } from "react";
import PopOutIcon from "@vector-im/compound-design-tokens/assets/web/icons/pop-out";

import type { CardProposal } from "../nivris/cardProposals";
import { createCard, HelperError, setCardStatus } from "../nivris/helperClient";
import { getModuleApi } from "../nivris/moduleApi";
import CardDialog from "./CardDialog";

export interface CardProposalsProps {
    proposals: CardProposal[];
    states: Record<number, "approved" | "dismissed">;
    onStateChange: (index: number, state: "approved" | "dismissed") => void;
    onNavigate?: () => void;
}

function isSafeMatrixLink(url: string): boolean {
    return url.startsWith("https://matrix.to/#/");
}

const CardProposals: React.FC<CardProposalsProps> = ({ proposals, states, onStateChange, onNavigate }) => {
    const [busyIdx, setBusyIdx] = useState<Record<number, boolean>>({});
    const [errors, setErrors] = useState<Record<number, string>>({});
    const [editingIdx, setEditingIdx] = useState<number | null>(null);

    if (!proposals.length) return null;

    const handleApprove = async (idx: number, proposal: CardProposal): Promise<void> => {
        if (busyIdx[idx] || states[idx]) return;
        setBusyIdx((prev) => ({ ...prev, [idx]: true }));
        setErrors((prev) => {
            const next = { ...prev };
            delete next[idx];
            return next;
        });

        try {
            if (proposal.action === "create") {
                await createCard({
                    title: proposal.title,
                    summary: proposal.summary,
                    status: proposal.status,
                    owner: proposal.owner,
                    env: proposal.env,
                    sources: proposal.sources.filter((s) => isSafeMatrixLink(s.url)),
                });
            } else {
                await setCardStatus(proposal.file, {
                    status: proposal.status,
                    version: proposal.version,
                });
            }
            onStateChange(idx, "approved");
        } catch (err) {
            const message =
                err instanceof HelperError && err.status === 409
                    ? "Thẻ vừa được sửa ở nơi khác. Hãy hỏi lại để có đề xuất mới."
                    : err instanceof Error
                      ? err.message
                      : String(err);
            setErrors((prev) => ({ ...prev, [idx]: message }));
        } finally {
            setBusyIdx((prev) => ({ ...prev, [idx]: false }));
        }
    };

    const editingProposal = editingIdx !== null ? proposals[editingIdx] : null;

    return (
        <div className="mx_NivrisCardProposals">
            <div className="mx_NivrisCardProposals_label">ĐỀ XUẤT THẺ VIỆC</div>
            {proposals.map((p, idx) => {
                const state = states[idx];
                const busy = !!busyIdx[idx];
                const errMsg = errors[idx];

                return (
                    <div
                        key={idx}
                        className={`mx_NivrisCardProposal ${state ? `mx_NivrisCardProposal_${state}` : ""}`}
                    >
                        <div className="mx_NivrisCardProposal_head">
                            <span className="mx_NivrisCardProposal_kind">
                                {p.action === "create" ? "TẠO THẺ" : "ĐỔI TRẠNG THÁI"}
                            </span>
                            <span className="mx_NivrisCardProposal_title">{p.title}</span>
                        </div>

                        <div className="mx_NivrisCardProposal_meta">
                            {p.action === "create" ? (
                                <>
                                    <span className="mx_NivrisCardProposal_tag">{p.status}</span>
                                    <span className="mx_NivrisCardProposal_tag">{p.owner}</span>
                                    <span className="mx_NivrisCardProposal_tag">{p.env}</span>
                                </>
                            ) : (
                                <span className="mx_NivrisCardProposal_tag">
                                    {p.from} → {p.status}
                                </span>
                            )}
                        </div>

                        {p.action === "create" && p.summary && (
                            <div className="mx_NivrisCardProposal_summary">{p.summary}</div>
                        )}

                        {p.action === "create" && p.sources.length > 0 && (
                            <div className="mx_NivrisCardProposal_sources">
                                {p.sources.map((src, sIdx) =>
                                    isSafeMatrixLink(src.url) ? (
                                        <button
                                            key={sIdx}
                                            type="button"
                                            className="mx_NivrisCardProposal_sourceLink"
                                            onClick={() => {
                                                onNavigate?.();
                                                void getModuleApi().navigation.toMatrixToLink(src.url);
                                            }}
                                        >
                                            <PopOutIcon width="10px" height="10px" />
                                            <span>{src.label}</span>
                                        </button>
                                    ) : null,
                                )}
                            </div>
                        )}

                        {errMsg && <div className="mx_NivrisCardProposal_error">{errMsg}</div>}

                        <div className="mx_NivrisCardProposal_actions">
                            {state === "approved" ? (
                                <span className="mx_NivrisCardProposal_done">Đã duyệt</span>
                            ) : state === "dismissed" ? (
                                <span className="mx_NivrisCardProposal_dismissedLabel">Đã bỏ</span>
                            ) : (
                                <>
                                    <button
                                        type="button"
                                        className="mx_NivrisCardProposal_approveBtn"
                                        disabled={busy}
                                        onClick={() => void handleApprove(idx, p)}
                                    >
                                        {busy ? "Đang lưu…" : "Duyệt"}
                                    </button>
                                    {p.action === "create" && (
                                        <button
                                            type="button"
                                            className="mx_NivrisCardProposal_btn"
                                            disabled={busy}
                                            onClick={() => setEditingIdx(idx)}
                                        >
                                            Sửa
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="mx_NivrisCardProposal_btn"
                                        disabled={busy}
                                        onClick={() => onStateChange(idx, "dismissed")}
                                    >
                                        Bỏ
                                    </button>
                                </>
                            )}
                        </div>
                    </div>
                );
            })}

            {editingIdx !== null && editingProposal?.action === "create" && (
                <CardDialog
                    initial={{
                        title: editingProposal.title,
                        summary: editingProposal.summary,
                        status: editingProposal.status,
                        owner: editingProposal.owner,
                        env: editingProposal.env,
                        sources: editingProposal.sources,
                    }}
                    onClose={() => setEditingIdx(null)}
                    onNavigate={onNavigate}
                    onSaved={() => {
                        onStateChange(editingIdx, "approved");
                        setEditingIdx(null);
                    }}
                />
            )}
        </div>
    );
};

export default CardProposals;
