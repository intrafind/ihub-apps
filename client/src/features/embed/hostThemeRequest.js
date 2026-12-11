// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The frame parameters of the host theme bridge, read before the first render.
 *
 * A host such as iFinder frames iHub with `?embed=true&hostTheme=1&hostOrigin=<its origin>`
 * when it will send its colours (protocol: `hostThemeProtocol.js`). This module only remembers
 * that request and covers the wait for the first theme message; the bridge itself
 * (`hostThemeBridge.js`) checks the origin against the allowed list and applies the theme.
 *
 * - The request is kept in the tab's `sessionStorage` (`ihubHostTheme`, an embed session key of
 *   `utils/embedMode.js`), so it survives in-app navigation and a reload of the frame, which both
 *   drop the query string. A new `?embed=true` URL resets it.
 * - **Flash avoidance:** while the theme has not arrived, `<html data-host-theme-pending>` turns
 *   the primary colours into neutral greys (`client/src/styles/tokens.css`), for at most
 *   {@link HOST_THEME_PENDING_TIMEOUT_MS}. After that iHub shows its own theme; a theme that
 *   arrives later still applies.
 *
 * It must not import the API layer: `utils/embedBootstrap.js` imports it, and the i18n service
 * imports that one (see the note there).
 *
 * @module features/embed/hostThemeRequest
 */

import { getSessionValue, isEmbedMode, setSessionValue } from '../../utils/embedMode';

/** `sessionStorage` key of the host theme request: `{"hostOrigin":"https://…"}`. */
export const HOST_THEME_SESSION_KEY = 'ihubHostTheme';

/** `<html>` attribute that shows neutral greys until the host's theme arrives. */
export const HOST_THEME_PENDING_ATTRIBUTE = 'data-host-theme-pending';

/** The longest wait for the host's first theme message before iHub shows its own theme. */
export const HOST_THEME_PENDING_TIMEOUT_MS = 1000;

let pendingTimer = null;

/**
 * The canonical origin of a URL-like string: an `http(s)` origin without path, query, fragment
 * or credentials, the same rule as `canonicalizeOrigin()` in `server/utils/hostOrigins.js`.
 *
 * @param {unknown} raw - e.g. `https://ifinder.example.com`
 * @returns {string|null} the origin, or null when the value is not one
 * @example
 * canonicalHostOrigin('https://ifinder.example.com/'); // 'https://ifinder.example.com'
 * canonicalHostOrigin('https://ifinder.example.com/search'); // null
 */
export function canonicalHostOrigin(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return null;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.pathname && url.pathname !== '/') return null;
  if (url.search || url.hash) return null;
  return url.origin;
}

/**
 * Remember the host theme request of a frame URL. Only `hostTheme=1` with a valid `hostOrigin`
 * counts, and only in embed mode; anything else leaves the stored request as it is.
 *
 * @param {URLSearchParams|string} search - The URL's query string or its parsed parameters.
 * @param {boolean} embedded - Whether this page is an embed.
 * @returns {boolean} whether the URL asked for the host theme
 */
export function rememberHostThemeRequest(search, embedded) {
  if (!embedded) return false;
  const params = new URLSearchParams(search);
  if (params.get('hostTheme') !== '1') return false;
  const hostOrigin = canonicalHostOrigin(params.get('hostOrigin'));
  if (!hostOrigin) return false;
  setSessionValue(HOST_THEME_SESSION_KEY, JSON.stringify({ hostOrigin }));
  return true;
}

/**
 * The host theme request of this embed.
 *
 * @returns {{hostOrigin: string}|null} null outside embed mode or when the host asked for none
 */
export function getHostThemeRequest() {
  if (!isEmbedMode()) return null;
  try {
    const stored = JSON.parse(getSessionValue(HOST_THEME_SESSION_KEY) || 'null');
    const hostOrigin = canonicalHostOrigin(stored?.hostOrigin);
    return hostOrigin ? { hostOrigin } : null;
  } catch {
    return null;
  }
}

/**
 * Show neutral greys until the host's theme arrives, for at most `timeoutMs`.
 *
 * @param {Object} [options]
 * @param {Document} [options.doc=document]
 * @param {number} [options.timeoutMs=HOST_THEME_PENDING_TIMEOUT_MS]
 */
export function markHostThemePending({
  doc = document,
  timeoutMs = HOST_THEME_PENDING_TIMEOUT_MS
} = {}) {
  doc.documentElement.setAttribute(HOST_THEME_PENDING_ATTRIBUTE, '');
  if (pendingTimer !== null) clearTimeout(pendingTimer);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    doc.documentElement.removeAttribute(HOST_THEME_PENDING_ATTRIBUTE);
  }, timeoutMs);
}

/**
 * End the wait: the theme arrived, or the bridge will not run.
 *
 * @param {Document} [doc=document]
 */
export function clearHostThemePending(doc = document) {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  doc.documentElement.removeAttribute(HOST_THEME_PENDING_ATTRIBUTE);
}

/**
 * Bootstrap step (`utils/embedBootstrap.js`): remember a request from the URL and, while one is
 * in force, start the neutral wait.
 *
 * @param {URLSearchParams|string} search
 * @param {boolean} embedded
 */
export function bootstrapHostTheme(search, embedded) {
  rememberHostThemeRequest(search, embedded);
  if (typeof document !== 'undefined' && getHostThemeRequest()) markHostThemePending();
}
