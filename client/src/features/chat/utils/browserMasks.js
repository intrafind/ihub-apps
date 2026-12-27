// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createContext, use } from 'react';
import {
  placeholderTokens,
  restorePlaceholders
} from '../../../../../shared/guardrails/placeholders.js';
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

/**
 * The numbering of one chat, read once from the tab: `{ byValue, byToken,
 * next }`. `next` counts on per word and outlives the values, so a number is
 * never given to a second value of the chat.
 */
function numberingOf(scope) {
  let numbering = loaded.get(scope);
  if (numbering) return numbering;
  numbering = { byValue: new Map(), byToken: new Map(), next: new Map() };
  try {
    const stored = JSON.parse(storage()?.getItem(STORAGE_PREFIX + scope) || '{}');
    const entries = Array.isArray(stored?.entries) ? stored.entries : [];
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length !== 3) continue;
      const [token, kind, value] = entry.map(String);
      numbering.byToken.set(token, value);
      numbering.byValue.set(`${kind}\u0000${value}`, token);
    }
    for (const [word, number] of Object.entries(stored?.next || {})) {
      if (Number.isSafeInteger(number) && number > 0) numbering.next.set(word, number);
    }
  } catch {
    // An unreadable entry starts the chat's numbering anew.
  }
  loaded.set(scope, numbering);
  return numbering;
}

function save(scope, numbering) {
  // The newest values win when there are too many. Their numbers stay used.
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
  }
  try {
    storage()?.setItem(
      STORAGE_PREFIX + scope,
      JSON.stringify({ entries, next: Object.fromEntries(numbering.next) })
    );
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
 * @param {Array<unknown>} [chatTexts] - The chat's messages: a placeholder they
 *   hold that this tab did not give out (the server's own) keeps its number,
 *   so the browser never gives it to another value
 * @returns {string}
 */
export function maskForChat(text, findings, scope, chatTexts = []) {
  if (!scope) return maskText(text, findings);
  const numbering = numberingOf(scope);
  const taken = new Set();
  for (const chatText of chatTexts) {
    if (typeof chatText !== 'string') continue;
    // Every form the answer restores (`<pii type="Email" id="1">` too), so none collides.
    for (const token of placeholderTokens(chatText)) {
      if (!numbering.byToken.has(token)) taken.add(token);
    }
  }
  const before = numbering.byToken.size;
  const masked = maskText(text, findings, { ...numbering, taken });
  if (numbering.byToken.size !== before) save(scope, numbering);
  return masked;
}

/** Whether the character at `index` of `text` is part of a word. */
const inWord = (text, index) => /[\p{L}\p{N}_]/u.test(text[index] ?? '');

/**
 * Where a text repeats values "Send masked" replaced earlier in this chat
 * (#4437): the model in the browser may find a name once and miss it later.
 *
 * @param {string} text
 * @param {string|null} scope - The chat
 * @param {string[]} kinds - Only values of these kinds
 * @returns {Array<{kind: string, detector: string, start: number, end: number}>}
 */
export function knownValueFindings(text, scope, kinds) {
  if (!scope || !text) return [];
  const findings = [];
  for (const key of numberingOf(scope).byValue.keys()) {
    const cut = key.indexOf('\u0000');
    const kind = key.slice(0, cut);
    const value = key.slice(cut + 1);
    if (!value || !kinds.includes(kind)) continue;
    for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + value.length)) {
      const end = at + value.length;
      if (!inWord(text, at - 1) && !inWord(text, end)) {
        findings.push({ kind, detector: 'entities', start: at, end });
      }
    }
  }
  return findings;
}

/**
 * Parts of a message the browser loads or opens by itself: link and image
 * targets in Markdown and HTML, and bare web addresses. A value restored there
 * would leave the browser in a request, so they keep their placeholders.
 */
const ADDRESS =
  /\]\(|^[ \t]*\[[^\]\n]+\]:[^\n]*|\b(?:src|srcset|href|action|poster|data)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)|\b(?:https?|ftp|mailto|data):[^\s<>"'`]+/gim;

/** Whether `text` is a JSON object or list, as a custom answer renderer reads it. */
function isJson(text) {
  const start = text.trimStart()[0];
  if (start !== '{' && start !== '[') return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * The text with the values the browser masked in this chat put back, for the
 * screen only. A placeholder this tab does not know (the server's own,
 * another tab's) stays, and so does one in an address (see {@link ADDRESS}).
 * In JSON a value is put back escaped, so the JSON stays readable.
 *
 * Never send the result anywhere: feedback, read-aloud and the like take the
 * message as it came.
 *
 * @param {string} text
 * @param {string|null} scope
 * @returns {string}
 */
export function restoreForChat(text, scope) {
  if (!scope || typeof text !== 'string' || !text) return text;
  const numbering = numberingOf(scope);
  if (numbering.byToken.size === 0) return text;
  const json = isJson(text);
  const valueOf = (token, at, part) => {
    const value = numbering.byToken.get(token);
    if (value === undefined) return undefined;
    // A placeholder in a word that looks like part of an address (written
    // in a way the patterns above miss) stays.
    if (at && URL_LIKE.test(wordAround(part, at, json))) return undefined;
    return json ? JSON.stringify(value).slice(1, -1) : value;
  };
  const restore = part => restorePlaceholders(part, (token, at) => valueOf(token, at, part));
  let out = '';
  let at = 0;
  for (const [start, end] of addressRanges(text)) {
    out += restore(text.slice(at, start)) + text.slice(start, end);
    at = end;
  }
  return out + restore(text.slice(at));
}

/** A word that may be part of an address: a path, a query, a tag, a link target. */
const URL_LIKE = /[<>=/]|\]\(/;

/**
 * The text around a placeholder up to the spaces on either side, without it.
 * In JSON a string ends a word too: `{"company":"<pii type='term' id='1'/>","path":"/docs"}`
 * reads the placeholder alone, and `/docs` keeps its own value.
 */
function wordAround(text, { offset, length }, json = false) {
  const ends = i => /\s/.test(text[i]) || (json && text[i] === '"' && text[i - 1] !== '\\');
  let start = offset;
  while (start > 0 && !ends(start - 1)) start -= 1;
  let end = offset + length;
  while (end < text.length && !ends(end)) end += 1;
  return text.slice(start, offset) + text.slice(offset + length, end);
}

/**
 * Where {@link ADDRESS} matches, with a Markdown link or image target read to
 * its closing parenthesis as Markdown does: `](/a(b)c?e=…)` is one target.
 * Sorted, without overlaps.
 */
function addressRanges(text) {
  const ranges = [];
  for (const match of text.matchAll(ADDRESS)) {
    let end = match.index + match[0].length;
    // A `](` inside a target read already ends no later than that target as
    // Markdown reads it: not read again, so many of them stay one pass.
    if (match[0].startsWith('](') && ranges.length && match.index < ranges.at(-1)[1]) continue;
    if (match[0].startsWith('](')) {
      let depth = 0;
      end = text.length;
      let start = match.index + 2;
      while (text[start] === ' ' || text[start] === '\t') start += 1;
      if (text[start] === '<') {
        // An angle-bracket target runs to its `>`, whatever parentheses and
        // spaces it holds; the title and the closing `)` follow it.
        let close = start + 1;
        while (close < text.length && text[close] !== '>' && text[close] !== '\n') {
          close += text[close] === '\\' ? 2 : 1;
        }
        start = close + 1;
      }
      for (let i = start; i < text.length; i += 1) {
        const char = text[i];
        if (char === '\\') {
          i += 1;
        } else if (char === '(') {
          depth += 1;
        } else if (char === ')') {
          if (depth === 0) {
            end = i + 1;
            break;
          }
          depth -= 1;
        } else if (char === '\n' && text[i + 1] === '\n') {
          end = i;
          break;
        }
      }
    }
    const last = ranges.at(-1);
    if (last && match.index < last[1]) last[1] = Math.max(last[1], end);
    else ranges.push([match.index, end]);
  }
  return ranges;
}

/** Forget what this module read (tests). */
export function resetBrowserMasks() {
  loaded.clear();
}
