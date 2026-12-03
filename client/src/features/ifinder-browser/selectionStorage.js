// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  SELECTION_CAP,
  SELECTION_KEY_PREFIX,
  SELECTION_MAX_AGE_MS,
  SELECTION_MAX_BYTES
} from './config';

/**
 * Where the browser keeps a selection while the dialog is closed (plan
 * decision 10, security controls C35/C36): `sessionStorage` of the tab, under
 * `ihub.ifinderBrowser.selection.v1.<userId>.<destinationKey>`, as
 * `{ v: 1, userId, savedAt, entries: [{ documentId, profile }] }`.
 *
 * What is stored is deliberately poor: **document ids and profile ids only,
 * never a title**, a file name or a path. A selection is only ever *offered*
 * for restore; accepting it asks iFinder again as the current user (E3
 * `documentIds`), so a document that user can no longer open is never named.
 *
 * Every access is wrapped: in a private window, with storage blocked or full,
 * reading gives nothing and writing gives `false`, and the browser keeps the
 * selection in memory only. Nothing here throws.
 *
 * Logout clears the whole of `sessionStorage` already
 * (`AuthContext.jsx` → `clearSessionStorageKeepingEmbed`); a different user
 * signing in in the same tab is handled by {@link removeOtherUsersSelections}.
 *
 * @module features/ifinder-browser/selectionStorage
 */

/** Longest document id the server accepts (plan 4.5). */
const MAX_DOCUMENT_ID_LENGTH = 1024;

/**
 * The tab's `sessionStorage`, or `null` when the browser refuses access
 * (blocked storage throws on the property read itself).
 *
 * @returns {Storage|null}
 */
export function getSelectionStorage() {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

/**
 * A user id as one key segment: dots and every character `encodeURIComponent`
 * leaves alone except letters, digits, `-` and `_` are escaped, so
 * `a.b@example.com` and `a` never share a prefix.
 *
 * @param {string} userId
 * @returns {string}
 */
function userSegment(userId) {
  return encodeURIComponent(String(userId)).replace(
    /[.!~*'()]/g,
    char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/**
 * The storage key of one user's selection for one destination.
 *
 * @param {string} userId
 * @param {string} destinationKey - E.g. `project:prj_1`, `adminProject:prj_1`.
 * @returns {string}
 */
export function selectionKey(userId, destinationKey) {
  return `${SELECTION_KEY_PREFIX}${userSegment(userId)}.${destinationKey}`;
}

/** Every key of `storage`, or `[]` when it cannot be listed. */
function keysOf(storage) {
  try {
    const keys = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (typeof key === 'string') keys.push(key);
    }
    return keys;
  } catch {
    return [];
  }
}

/**
 * Remove every stored selection that does not belong to `userId`: called when
 * the browser opens and whenever the signed-in user changes, so user B never
 * gets an offer built from user A's ids.
 *
 * @param {Storage|null} storage
 * @param {string} userId
 * @returns {number} How many keys were removed.
 */
export function removeOtherUsersSelections(storage, userId) {
  if (!storage) return 0;
  const own = `${SELECTION_KEY_PREFIX}${userSegment(userId)}.`;
  let removed = 0;
  for (const key of keysOf(storage)) {
    if (key.startsWith(SELECTION_KEY_PREFIX) && !key.startsWith(own)) {
      try {
        storage.removeItem(key);
        removed += 1;
      } catch {
        // Nothing to do: a storage that refuses removal refuses reads too.
      }
    }
  }
  return removed;
}

/**
 * Remove one stored selection.
 *
 * @param {Storage|null} storage
 * @param {string} userId
 * @param {string} destinationKey
 * @returns {void}
 */
export function removeSelection(storage, userId, destinationKey) {
  if (!storage) return;
  try {
    storage.removeItem(selectionKey(userId, destinationKey));
  } catch {
    // Blocked storage: nothing was stored either.
  }
}

/** A stored entry as it may be read back: a document id and a profile id, nothing else. */
function storedEntryOf(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const { documentId, profile } = entry;
  if (typeof documentId !== 'string' || documentId.length === 0) return null;
  if (documentId.length > MAX_DOCUMENT_ID_LENGTH) return null;
  return { documentId, profile: typeof profile === 'string' && profile ? profile : null };
}

/**
 * The stored selection of `userId` for `destinationKey`, if one exists, is
 * readable, belongs to that user and is younger than 8 hours. An expired or
 * unreadable value is removed.
 *
 * @param {Storage|null} storage
 * @param {string} userId
 * @param {string} destinationKey
 * @param {number} [now=Date.now()]
 * @returns {{savedAt: number, entries: Array<{documentId: string, profile: string|null}>}|null}
 */
export function readSelection(storage, userId, destinationKey, now = Date.now()) {
  if (!storage) return null;
  let raw;
  try {
    raw = storage.getItem(selectionKey(userId, destinationKey));
  } catch {
    return null;
  }
  if (typeof raw !== 'string') return null;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    value = null;
  }
  const valid =
    value &&
    value.v === 1 &&
    value.userId === userId &&
    Number.isFinite(value.savedAt) &&
    now - value.savedAt <= SELECTION_MAX_AGE_MS &&
    value.savedAt <= now &&
    Array.isArray(value.entries);
  if (!valid) {
    removeSelection(storage, userId, destinationKey);
    return null;
  }
  const seen = new Set();
  const entries = [];
  for (const entry of value.entries.slice(0, SELECTION_CAP)) {
    const stored = storedEntryOf(entry);
    if (stored && !seen.has(stored.documentId)) {
      seen.add(stored.documentId);
      entries.push(stored);
    }
  }
  return entries.length > 0 ? { savedAt: value.savedAt, entries } : null;
}

/**
 * The size of a string in UTF-8 bytes, without `TextEncoder` (missing in some
 * embedded browsers and in jsdom).
 *
 * @param {string} text
 * @returns {number}
 */
export function utf8ByteLength(text) {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code < 0x10000) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

/**
 * Store a selection: at most {@link SELECTION_CAP} entries, each reduced to
 * `{ documentId, profile }` whatever the caller passes (titles never reach
 * storage). An empty selection removes the key. A value above 64 KB (UTF-8
 * bytes), a full or a blocked storage is not written, and an older stored
 * selection under the key is removed: a later restore must never offer a
 * selection the user has since changed.
 *
 * @param {Storage|null} storage
 * @param {string} userId
 * @param {string} destinationKey
 * @param {Array<{documentId: string, profile?: string|null}>} entries
 * @param {number} [now=Date.now()]
 * @returns {boolean} Whether the selection is stored now.
 */
export function writeSelection(storage, userId, destinationKey, entries, now = Date.now()) {
  if (!storage) return false;
  const stored = entries
    .slice(0, SELECTION_CAP)
    .map(storedEntryOf)
    .filter(Boolean)
    .map(({ documentId, profile }) => ({ documentId, profile }));
  if (stored.length === 0) {
    removeSelection(storage, userId, destinationKey);
    return true;
  }
  const serialized = JSON.stringify({ v: 1, userId, savedAt: now, entries: stored });
  if (utf8ByteLength(serialized) > SELECTION_MAX_BYTES) {
    removeSelection(storage, userId, destinationKey);
    return false;
  }
  try {
    storage.setItem(selectionKey(userId, destinationKey), serialized);
    return true;
  } catch {
    removeSelection(storage, userId, destinationKey);
    return false;
  }
}
