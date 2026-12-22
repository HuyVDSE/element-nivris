/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React from "react";
import { AI_PROVIDER_LABEL, type AiProviderId } from "../nivris/types";
import type { AiProviderInfo } from "../nivris/helperClient";

const PROVIDER_ORDER: AiProviderId[] = ["claude", "codex", "antigravity", "api"];

export interface AiProviderPickerProps {
    value: AiProviderId;
    onChange: (provider: AiProviderId) => void;
    providers: AiProviderInfo[] | null;
    loading?: boolean;
    error?: string | null;
    compact?: boolean;
    disabled?: boolean;
}

const AiProviderPicker: React.FC<AiProviderPickerProps> = ({
    value,
    onChange,
    providers,
    loading = false,
    error = null,
    compact = false,
    disabled = false,
}) => {
    const infoById = new Map((providers ?? []).map((p) => [p.id, p]));

    if (compact) {
        return (
            <select
                className="mx_NivrisProviderSelect"
                value={value}
                disabled={disabled}
                onChange={(e) => onChange(e.target.value as AiProviderId)}
                title="Chọn nguồn AI cho cuộc trò chuyện"
            >
                {PROVIDER_ORDER.map((id) => {
                    if (id === "api") {
                        return (
                            <option key={id} value={id}>
                                {AI_PROVIDER_LABEL[id]}
                            </option>
                        );
                    }
                    const info = infoById.get(id);
                    const uninstalled = providers !== null && (!info || !info.installed);
                    const suffix = uninstalled ? " (chưa cài)" : "";
                    return (
                        <option key={id} value={id} disabled={uninstalled && value !== id}>
                            {AI_PROVIDER_LABEL[id]}
                            {suffix}
                        </option>
                    );
                })}
            </select>
        );
    }

    return (
        <div className="mx_NivrisProviderPicker">
            <div className="mx_NivrisProviderGrid">
                {PROVIDER_ORDER.map((id) => {
                    const isApi = id === "api";
                    const info = isApi ? undefined : infoById.get(id);
                    const uninstalled = !isApi && providers !== null && (!info || !info.installed);
                    const active = value === id;

                    let meta = "";
                    if (isApi) {
                        meta = "Anthropic API";
                    } else if (loading && providers === null) {
                        meta = "đang kiểm tra…";
                    } else if (info?.installed) {
                        meta = info.version ? `v${info.version}` : "đã cài";
                    } else if (providers !== null) {
                        meta = "chưa cài";
                    } else {
                        meta = "CLI cục bộ";
                    }

                    return (
                        <button
                            key={id}
                            type="button"
                            className={[
                                "mx_NivrisProviderCard",
                                active ? "mx_NivrisProviderCard_active" : "",
                                uninstalled ? "mx_NivrisProviderCard_uninstalled" : "",
                            ]
                                .filter(Boolean)
                                .join(" ")}
                            disabled={disabled || (uninstalled && !active)}
                            onClick={() => onChange(id)}
                        >
                            <span className="mx_NivrisProviderCard_label">{AI_PROVIDER_LABEL[id]}</span>
                            <span className="mx_NivrisProviderCard_meta">{meta}</span>
                        </button>
                    );
                })}
            </div>
            {error && <div className="mx_NivrisProviderError">{error}</div>}
        </div>
    );
};

export default AiProviderPicker;
