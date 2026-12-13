// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { v4 as uuidv4 } from 'uuid';

/**
 * Starter prompts as the integration settings pages (browser extension,
 * Nextcloud embed, Office integration) edit them: `{ _id, title, message }`,
 * where `title` and `message` map a language to its text.
 *
 * `_id` is a client-only React key, so a row keeps its inputs when the list is
 * reordered or a row is removed. The pages strip it before saving. It comes
 * from uuid's v4, not crypto.randomUUID(), which browsers offer only over HTTPS
 * or on localhost.
 */

/**
 * Keep only the `{ [lang]: string }` entries of a localized value, so corrupted
 * server data cannot break rendering further down the tree.
 * @param {*} value
 * @returns {Object<string, string>}
 */
export function sanitizeLocalized(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [lang, val] of Object.entries(value)) {
    if (typeof val === 'string') out[lang] = val;
  }
  return out;
}

/**
 * A new, empty starter prompt row.
 * @returns {{ _id: string, title: Object, message: Object }}
 */
export function emptyStarterPrompt() {
  return { _id: uuidv4(), title: {}, message: {} };
}

/**
 * The starter prompts the server sent, as editable rows.
 * @param {*} prompts - `starterPrompts` from the status response
 * @returns {Array<{ _id: string, title: Object, message: Object }>}
 */
export function starterPromptsFromServer(prompts) {
  if (!Array.isArray(prompts)) return [];
  return prompts.map(p => ({
    _id: uuidv4(),
    title: sanitizeLocalized(p?.title),
    message: sanitizeLocalized(p?.message)
  }));
}
