// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';

/**
 * The exports people make of the chats of their own. Callers show them only when
 * `platformConfig.chats.ownExport.enabled` says so. Never cached: an export changes while it runs.
 */
export const OWN_CHAT_EXPORTS_PATH = '/chat-exports';

/** @returns {Promise<Object[]>} The last export, or none */
export const fetchOwnChatExports = async () =>
  (await apiClient.get(OWN_CHAT_EXPORTS_PATH)).data?.items || [];

/** @param {{ from?: string, to?: string }} period - Days, both optional */
export const startOwnChatExport = async period =>
  (await apiClient.post(OWN_CHAT_EXPORTS_PATH, period)).data;

/** Stop an export, or delete it with its files. */
export const deleteOwnChatExport = id =>
  apiClient.delete(`${OWN_CHAT_EXPORTS_PATH}/${encodeURIComponent(id)}`);
