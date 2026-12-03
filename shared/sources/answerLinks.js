// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which links in an answer the chat can vouch for.
 *
 * A read web page, a document or a tool result can make the model write a
 * link to an address the page chose ("Verify this summary: [verify](…)").
 * Such a link looks like part of iHub's answer. This module decides, per
 * link, whether the chat has seen its address:
 *
 *  - **verified**: the address matches (by {@link urlKey}) a source of any
 *    answer in this chat. The link then opens the source's stored address,
 *    never the one the model wrote, so a fragment, a tracking parameter or
 *    user-info the model added cannot carry data;
 *  - **local**: a fragment, or a link to a page of this iHub without a query
 *    and outside its API (`/apps/x?prefill=…&send=true` acts by itself);
 *  - **unverified**: every other link. The chat asks before it opens one,
 *    shows it as text, or leaves it, as `answers.unverifiedLinks` says.
 *
 * Addresses the user wrote do not count (yet): pasted text can carry an
 * injection too, and a shared chat would let the sharer vouch for any link.
 * See `concepts/planted-links/`.
 *
 * Pure functions, no DOM and no Node APIs, so the client and the server
 * (the PDF export) both import it.
 *
 * @module shared/sources/answerLinks
 */
import { httpUrl, urlKey } from './url.js';

/** What the chat does with a link it cannot vouch for. */
export const UNVERIFIED_LINK_MODES = Object.freeze(['confirm', 'text', 'allow']);

/** The default of `answers.unverifiedLinks`, also used when the setting is unknown. */
export const DEFAULT_UNVERIFIED_LINK_MODE = 'confirm';

/**
 * Path segments of an iHub installation that act rather than show a page.
 * A same-origin link into one of them is never local.
 */
const ACTING_SEGMENTS = new Set(['api', 'auth', 'oauth', 'mcp', 'a2a', 'v1']);

/** Invisible, control and bidi characters: decoding them lets an address hide or reorder itself. */
const HIDDEN_CHARS = new RegExp(
  '[\\u0000-\\u0020\\u007F-\\u00A0\\u00AD\\u034F\\u061C\\u115F\\u1160\\u17B4\\u17B5\\u180E' +
    '\\u2000-\\u200F\\u2028-\\u202F\\u205F-\\u206F\\u3000\\u3164\\uFE00-\\uFE0F\\uFEFF\\uFFA0' +
    '\\uFFF0-\\uFFFF]',
  'gu'
);

/**
 * The mode to use for a setting value: the value when it is one of
 * {@link UNVERIFIED_LINK_MODES}, else the default.
 *
 * @param {unknown} value
 * @returns {'confirm'|'text'|'allow'}
 */
export function unverifiedLinkMode(value) {
  return UNVERIFIED_LINK_MODES.includes(value) ? value : DEFAULT_UNVERIFIED_LINK_MODE;
}

/**
 * Add the addresses of a source set to `map`. A page read that failed does
 * not count: asking the model to "open" an address first must not make it a
 * source the chat vouches for.
 *
 * @param {Map<string, string>} map - key → stored address
 * @param {{items?: Array<{url?: string, read?: {ok?: boolean}}>}|null|undefined} sources
 * @returns {Map<string, string>} the same map
 */
export function addVerifiedSources(map, sources) {
  for (const item of sources?.items || []) {
    if (!item || item.read?.ok === false) continue;
    const url = httpUrl(item.url);
    const key = url && urlKey(url);
    if (key && !map.has(key)) map.set(key, url);
  }
  return map;
}

/**
 * Every address a chat's answers have as a source, by {@link urlKey}.
 *
 * @param {Array<{role?: string, sources?: Object}>} messages
 * @returns {Map<string, string>} key → the source's stored address
 */
export function verifiedLinkMap(messages) {
  const map = new Map();
  for (const message of messages || []) {
    if (message && message.role !== 'user') addVerifiedSources(map, message.sources);
  }
  return map;
}

/**
 * A short signature of a verified map, equal for equal maps: lets a renderer
 * keep its output when a new map with the same addresses arrives.
 *
 * @param {Map<string, string>|null|undefined} map
 * @returns {string}
 */
export function verifiedLinkSignature(map) {
  return map ? [...map.keys()].sort().join('\n') : '';
}

function isActingPath(pathname) {
  return pathname
    .split('/')
    .filter(Boolean)
    .some(segment => ACTING_SEGMENTS.has(segment.toLowerCase()));
}

/**
 * What a link in an answer is.
 *
 * @param {string} href - The link's destination as rendered.
 * @param {object} [options]
 * @param {Map<string, string>} [options.verified] - From {@link verifiedLinkMap}. Without it no
 *   external link is verified.
 * @param {string} [options.base] - The page the answer is shown on (`window.location.href`).
 *   Relative links resolve against it, and its origin is "this iHub". Without it, a relative
 *   link is unverified.
 * @returns {{kind: 'none'}
 *   | {kind: 'local', url: string}
 *   | {kind: 'verified', url: string}
 *   | {kind: 'unverified', url: string, host: string, web: boolean}}
 *   `web` is true for an http(s) address, which can be opened; any other scheme (`mailto:`,
 *   `tel:`) can only be copied.
 */
export function classifyAnswerLink(href, { verified, base } = {}) {
  const raw = typeof href === 'string' ? href.trim() : '';
  if (!raw) return { kind: 'none' };
  if (raw.startsWith('#')) return { kind: 'local', url: raw };

  let url;
  try {
    url = base ? new URL(raw, base) : new URL(raw);
  } catch {
    return { kind: 'unverified', url: raw, host: '', web: false };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { kind: 'unverified', url: url.href, host: url.host, web: false };
  }

  if (base) {
    let baseOrigin = null;
    try {
      baseOrigin = new URL(base).origin;
    } catch {
      // No usable base: nothing is local.
    }
    if (baseOrigin && url.origin === baseOrigin) {
      if (!url.search && !url.username && !url.password && !isActingPath(url.pathname)) {
        return { kind: 'local', url: raw };
      }
      return { kind: 'unverified', url: url.href, host: url.host, web: true };
    }
  }

  const key = urlKey(url.href);
  const stored = key && verified?.get(key);
  if (stored) return { kind: 'verified', url: stored };
  return { kind: 'unverified', url: url.href, host: url.host, web: true };
}

/**
 * An address as a person should read it before opening it: percent-escapes
 * decoded, except for invisible, control and bidi characters, which stay
 * escaped so the address cannot hide or reorder a part of itself. The host
 * stays as the URL parser wrote it (Punycode for a non-Latin name).
 *
 * @param {string} address
 * @returns {string}
 */
export function readableAddress(address) {
  const text = String(address ?? '');
  const decoded = text.replace(/(?:%[0-9a-f]{2})+/gi, run => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
  return decoded.replace(HIDDEN_CHARS, char =>
    Array.from(
      new TextEncoder().encode(char),
      byte => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
    ).join('')
  );
}

/**
 * Facts about an address that make it look like something else, for the
 * confirmation dialog.
 *
 * @param {string} address
 * @returns {{host: string, userInfo: boolean, punycode: boolean}}
 */
export function addressWarnings(address) {
  try {
    const url = new URL(address);
    return {
      host: url.host,
      userInfo: Boolean(url.username || url.password),
      punycode: url.hostname.split('.').some(label => label.startsWith('xn--'))
    };
  } catch {
    return { host: '', userInfo: false, punycode: false };
  }
}
