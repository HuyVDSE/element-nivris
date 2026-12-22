/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { useCallback, useEffect, useState } from "react";
import PlusIcon from "@vector-im/compound-design-tokens/assets/web/icons/plus";
import RotateRightIcon from "@vector-im/compound-design-tokens/assets/web/icons/rotate-right";

import type { CardOptions, CardSummary } from "../nivris/cardProposals";
import { getCards, HelperError, setCardStatus } from "../nivris/helperClient";
import CardDialog from "./CardDialog";

const CardsPanel: React.FC = () => {
    const [cards, setCards] = useState<CardSummary[]>([]);
    const [options, setOptions] = useState<CardOptions | null>(null);
    const [loading, setLoading] = useState(true);
    const [errorCode, setErrorCode] = useState<string | null>(null);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [search, setSearch] = useState("");
    const [ownerFilter, setOwnerFilter] = useState("");
    const [updatingFiles, setUpdatingFiles] = useState<Record<string, boolean>>({});
    const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
    const [createOpen, setCreateOpen] = useState(false);

    const load = useCallback(async (): Promise<void> => {
        setLoading(true);
        setErrorCode(null);
        setErrorMsg(null);
        setRowErrors({});
        try {
            const res = await getCards();
            setCards(res.cards);
            setOptions(res.options);
        } catch (err) {
            if (err instanceof HelperError) {
                setErrorCode(err.code);
                setErrorMsg(err.message);
            } else {
                setErrorCode("unknown");
                setErrorMsg(err instanceof Error ? err.message : String(err));
            }
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const handleStatusChange = async (card: CardSummary, nextStatus: string): Promise<void> => {
        if (nextStatus === card.status || updatingFiles[card.file]) return;
        setUpdatingFiles((prev) => ({ ...prev, [card.file]: true }));
        setRowErrors((prev) => {
            const next = { ...prev };
            delete next[card.file];
            return next;
        });

        try {
            const res = await setCardStatus(card.file, { status: nextStatus, version: card.version });
            setCards((prev) =>
                prev.map((c) => (c.file === card.file ? { ...c, status: nextStatus, version: res.version } : c)),
            );
        } catch (err) {
            const msg =
                err instanceof HelperError && err.status === 409
                    ? "Thẻ vừa được sửa ở nơi khác, hãy tải lại."
                    : err instanceof Error
                      ? err.message
                      : String(err);
            setRowErrors((prev) => ({ ...prev, [card.file]: msg }));
        } finally {
            setUpdatingFiles((prev) => ({ ...prev, [card.file]: false }));
        }
    };

    const query = search.trim().toLowerCase();
    const filtered = cards.filter((c) => {
        if (ownerFilter && c.owner !== ownerFilter) return false;
        if (query && !c.title.toLowerCase().includes(query) && !c.file.toLowerCase().includes(query)) return false;
        return true;
    });

    const statusOrder = options?.statuses ?? ["Backlog", "Ready", "Doing", "Review/Test", "Done"];
    const extraStatuses = Array.from(new Set(filtered.map((c) => c.status))).filter((s) => !statusOrder.includes(s));
    const allStatuses = [...statusOrder, ...extraStatuses];

    return (
        <div className="mx_NivrisCardsPanel">
            <div className="mx_NivrisCardsPanel_head">
                <div className="mx_NivrisCardsPanel_filters">
                    <input
                        className="mx_NivrisWorkspace_settingsInput mx_NivrisCardsPanel_search"
                        placeholder="Lọc theo tên thẻ…"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                    />
                    <select
                        className="mx_NivrisWorkspace_settingsInput mx_NivrisCardsPanel_owner"
                        value={ownerFilter}
                        onChange={(e) => setOwnerFilter(e.target.value)}
                    >
                        <option value="">Tất cả người phụ trách</option>
                        {(options?.owners ?? []).map((o) => (
                            <option key={o} value={o}>
                                {o}
                            </option>
                        ))}
                    </select>
                </div>
                <div className="mx_NivrisCardsPanel_actions">
                    <button
                        type="button"
                        className="mx_NivrisWorkspace_storageSecondaryBtn mx_NivrisCardsPanel_btn"
                        onClick={() => void load()}
                        disabled={loading}
                    >
                        <RotateRightIcon width="12px" height="12px" /> TẢI LẠI
                    </button>
                    {options && !errorMsg && (
                        <button
                            type="button"
                            className="mx_NivrisWorkspace_settingsSave mx_NivrisCardsPanel_btn"
                            onClick={() => setCreateOpen(true)}
                        >
                            <PlusIcon width="12px" height="12px" /> THẺ MỚI
                        </button>
                    )}
                </div>
            </div>

            {loading ? (
                <div className="mx_NivrisCardsPanel_state">
                    <span className="mx_NivrisWorkspace_spinner" /> Đang tải danh sách thẻ…
                </div>
            ) : errorCode === "vault-not-configured" ? (
                <div className="mx_NivrisCardsPanel_guide">
                    <div className="mx_NivrisCardsPanel_guideTitle">Chưa cấu hình thư mục thẻ Obsidian</div>
                    <div className="mx_NivrisWorkspace_settingsNote">
                        Thêm mục <code>vault</code> vào file <code>helper-config.json</code> trong thư mục helper của
                        Nivris rồi khởi động lại helper:
                    </div>
                    <pre className="mx_NivrisCardsPanel_code">
                        {JSON.stringify(
                            {
                                vault: {
                                    cardsDir: "/duong-dan/toi/vault/the",
                                    owners: ["An", "Bình"],
                                    defaultOwner: "An",
                                },
                            },
                            null,
                            2,
                        )}
                    </pre>
                </div>
            ) : errorMsg ? (
                <div className="mx_NivrisCardsPanel_errorBox">{errorMsg}</div>
            ) : filtered.length === 0 ? (
                <div className="mx_NivrisWorkspace_feedEmpty">
                    {cards.length === 0 ? "Chưa có thẻ việc nào trong vault." : "Không có thẻ nào khớp bộ lọc."}
                </div>
            ) : (
                <div className="mx_NivrisCardsPanel_groups">
                    {allStatuses.map((st) => {
                        const groupCards = filtered.filter((c) => c.status === st);
                        if (!groupCards.length) return null;
                        return (
                            <section key={st} className="mx_NivrisCardsPanel_group">
                                <div className="mx_NivrisCardsPanel_groupHead">
                                    <span className="mx_NivrisWorkspace_sectionLabel">{st.toUpperCase()}</span>
                                    <span className="mx_NivrisCardsPanel_count">{groupCards.length}</span>
                                </div>
                                <div className="mx_NivrisCardsPanel_list">
                                    {groupCards.map((card) => (
                                        <div key={card.file} className="mx_NivrisCardsPanel_row">
                                            <div className="mx_NivrisCardsPanel_rowMain">
                                                <div className="mx_NivrisCardsPanel_rowTitle">{card.title}</div>
                                                <div className="mx_NivrisCardsPanel_rowMeta">
                                                    <span>{card.owner}</span>
                                                    <span>·</span>
                                                    <span>{card.env}</span>
                                                </div>
                                                {rowErrors[card.file] && (
                                                    <div className="mx_NivrisCardProposal_error">
                                                        {rowErrors[card.file]}
                                                    </div>
                                                )}
                                            </div>
                                            <select
                                                className="mx_NivrisCardsPanel_statusSelect"
                                                value={card.status}
                                                disabled={!!updatingFiles[card.file]}
                                                onChange={(e) => void handleStatusChange(card, e.target.value)}
                                            >
                                                {!statusOrder.includes(card.status) && (
                                                    <option value={card.status}>{card.status || "(trống)"}</option>
                                                )}
                                                {statusOrder.map((opt) => (
                                                    <option key={opt} value={opt}>
                                                        {opt}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    ))}
                                </div>
                            </section>
                        );
                    })}
                </div>
            )}

            {createOpen && (
                <CardDialog
                    options={options}
                    onClose={() => setCreateOpen(false)}
                    onSaved={() => {
                        setCreateOpen(false);
                        void load();
                    }}
                />
            )}
        </div>
    );
};

export default CardsPanel;
