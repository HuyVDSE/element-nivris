/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/** "element" follows whatever theme Element itself is showing. */
export type NivrisTheme = "element" | "light" | "dark";

export interface NivrisAppearance {
    theme: NivrisTheme;
    /** Multiplies every font size in the workspace (--jv-font-scale in style.css). */
    fontScale: number;
}

export const THEME_OPTIONS: { value: NivrisTheme; label: string; meta: string }[] = [
    { value: "element", label: "Theo Element", meta: "mặc định" },
    { value: "light", label: "Sáng", meta: "luôn nền sáng" },
    { value: "dark", label: "Tối", meta: "luôn nền tối" },
];

export const FONT_SCALE_OPTIONS: { value: number; label: string; meta: string }[] = [
    { value: 0.9, label: "Nhỏ", meta: "90%" },
    { value: 1, label: "Mặc định", meta: "100%" },
    { value: 1.15, label: "Lớn", meta: "115%" },
    { value: 1.3, label: "Rất lớn", meta: "130%" },
];

export const DEFAULT_APPEARANCE: NivrisAppearance = { theme: "element", fontScale: 1 };

/** Key for useLocalStorageState, which adds the "mx_nivris_" prefix. */
export const APPEARANCE_KEY = "appearance";

export function normalizeAppearance(raw: unknown): NivrisAppearance {
    const value = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof NivrisAppearance, unknown>>;
    return {
        theme: THEME_OPTIONS.find((o) => o.value === value.theme)?.value ?? DEFAULT_APPEARANCE.theme,
        fontScale: FONT_SCALE_OPTIONS.find((o) => o.value === value.fontScale)?.value ?? DEFAULT_APPEARANCE.fontScale,
    };
}

/** For code running outside React; components use useLocalStorageState with APPEARANCE_KEY. */
export function loadAppearance(): NivrisAppearance {
    try {
        return normalizeAppearance(JSON.parse(window.localStorage.getItem("mx_nivris_" + APPEARANCE_KEY) ?? "null"));
    } catch {
        return DEFAULT_APPEARANCE;
    }
}

/**
 * Element's Compound tokens are declared on the .cpd-theme-* classes rather than only on body, so
 * putting one on a Nivris element re-themes just that subtree and leaves Element's setting alone.
 */
export function themeClassName(theme: NivrisTheme): string {
    return theme === "element" ? "" : `mx_NivrisThemeScope cpd-theme-${theme}`;
}
