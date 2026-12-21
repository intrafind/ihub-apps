// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createContext, use } from 'react';
import { restorePlaceholders } from '../../../../../shared/guardrails/placeholders.js';
import { maskText } from './composerGuardrails';

/**
 * The values that "Send masked" replaced with placeholders (#4434 Q5): kept in
 * this browser tab only, per chat, so the answer shows the real values again
 * and a value sent masked twice gets the same placeholder. The values never
 * go to the server: the request, the stored chat and the history sent with
 * the next message hold the placeholders.
 *
 * They live in `sessionStorage`: a reload of the tab keeps them, closing it
 * drops them, and the answers then show the placeholders.
 */

const STORAGE_PREFIX = 'ihub.maskedInBrowser.';

/** Values one chat keeps at most: the oldest go first. */
export const MAX_MASKED_VALUES = 500;

/** The chat the composer and the answers belong to; null keeps nothing. */
export const BrowserMaskScopeContext = createContext(null);

/** @returns {string|null} The chat whose masked values apply here */
export function useBrowserMaskScope() {
  return use(BrowserMaskScopeContext);
}

const loaded = new Map();

function storage() {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

/** The numbering of one chat: `{ byValue, byToken }`, read once from the tab. */
function numberingOf(scope) {
  let numbering = loaded.get(scope);
  if (numbering) return numbering;
  numbering = { byValue: new Map(), byToken: new Map() };
  try {
    const entries = JSON.parse(storage()?.getItem(STORAGE_PREFIX + scope) || '[]');
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!Array.isArray(entry) || entry.length !== 3) continue;
      const [token, kind, value] = entry.map(String);
      numbering.byToken.set(token, value);
      numbering.byValue.set(`${kind}\u0000${value}`, token);
    }
  } catch {
    // An unreadable entry starts the chat's numbering anew.
  }
  loaded.set(scope, numbering);
  return numbering;
}

function save(scope, numbering) {
  // The newest values win when there are too many.
  const entries = [...numbering.byValue.entries()]
    .map(([key, token]) => {
      const cut = key.indexOf('\u0000');
      return [token, key.slice(0, cut), key.slice(cut + 1)];
    })
    .slice(-MAX_MASKED_VALUES);
  if (entries.length < numbering.byValue.size) {
    numbering.byValue = new Map(
      entries.map(([token, kind, value]) => [`${kind}\u0000${value}`, token])
    );
    numbering.byToken = new Map(entries.map(([token, , value]) => [token, value]));
    loaded.set(scope, numbering);
  }
  try {
    storage()?.setItem(STORAGE_PREFIX + scope, JSON.stringify(entries));
  } catch {
    // Full or blocked: the values stay for this page only.
  }
}

/**
 * Mask a message for "Send masked", numbered on from the chat's earlier
 * placeholders, and keep the new values in this tab.
 *
 * @param {string} text
 * @param {Array<{kind: string, start: number, end: number}>} findings
 * @param {string|null} scope - The chat; null masks without keeping anything
 * @returns {string}
 */
export function maskForChat(text, findings, scope) {
  if (!scope) return maskText(text, findings);
  const numbering = numberingOf(scope);
  const before = numbering.byToken.size;
  const masked = maskText(text, findings, numbering);
  if (numbering.byToken.size !== before) save(scope, numbering);
  return masked;
}

/**
 * The text with the values the browser masked in this chat put back. A
 * placeholder this tab does not know (the server's own, another tab's) stays.
 *
 * @param {string} text
 * @param {string|null} scope
 * @returns {string}
 */
export function restoreForChat(text, scope) {
  if (!scope || typeof text !== 'string' || !text) return text;
  const numbering = numberingOf(scope);
  if (numbering.byToken.size === 0) return text;
  return restorePlaceholders(text, token => numbering.byToken.get(token));
}

/** Forget what this module read (tests). */
export function resetBrowserMasks() {
  loaded.clear();
}
