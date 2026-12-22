/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import fs from "node:fs";
import path from "node:path";

const DISALLOWED_EXT = /\.(cmd|bat|ps1)$/i;

function isAllowedExecutable(filePath) {
    return typeof filePath === "string" && filePath.trim().length > 0 && !DISALLOWED_EXT.test(filePath.trim());
}

function getPathValue(env) {
    if (!env) return "";
    if (typeof env.PATH === "string") return env.PATH;
    if (typeof env.Path === "string") return env.Path;
    for (const [k, v] of Object.entries(env)) {
        if (k.toLowerCase() === "path" && typeof v === "string") return v;
    }
    return "";
}

export function locate(
    provider,
    { env = process.env, platform = process.platform, exists = fs.existsSync, override } = {},
) {
    // Không bao giờ chạy file .cmd/.bat/.ps1 vì Node không spawn được chúng khi shell: false.
    if (isAllowedExecutable(override) && exists(override)) {
        return override;
    }

    const pathSep = platform === "win32" ? ";" : ":";
    const joinPath = platform === "win32" ? path.win32.join : path.posix.join;
    const exeNames = provider.exeNames(platform);
    const pathDirs = getPathValue(env)
        .split(pathSep)
        .map((d) => d.trim())
        .filter(Boolean);

    for (const dir of pathDirs) {
        for (const name of exeNames) {
            const full = joinPath(dir, name);
            if (isAllowedExecutable(full) && exists(full)) {
                return full;
            }
        }
    }

    for (const candidate of provider.candidates(env)) {
        if (isAllowedExecutable(candidate) && exists(candidate)) {
            return candidate;
        }
    }

    return null;
}
