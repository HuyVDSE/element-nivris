/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { getMatrixClient } from "../matrixClient";
import type { ThreadFile } from "./threadContext";

const DOWNLOAD_TIMEOUT_MS = 60_000;

/** Downloads an attachment with the signed-in Element session. Encrypted files stay encrypted here. */
export async function downloadThreadFile(file: ThreadFile, signal?: AbortSignal): Promise<ArrayBuffer> {
    const client = getMatrixClient();
    const useAuth = await client.isVersionSupported("v1.11");
    const url = client.mxcUrlToHttp(file.url, undefined, undefined, undefined, false, true, useAuth);
    if (!url) throw new Error("địa chỉ file không hợp lệ");
    const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    const res = await fetch(url, {
        headers: useAuth ? { Authorization: `Bearer ${client.getAccessToken()}` } : {},
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) throw new Error(`không tải được, HTTP ${res.status}`);
    return res.arrayBuffer();
}
