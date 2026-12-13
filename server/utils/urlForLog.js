// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What of a request URL may go into a log line or an error message: its host,
 * and nothing else. Pure functions without network dependencies, so a module
 * that only needs to clean an error (`ifinder/internalApi.js`) does not load
 * the HTTP stack (`httpConfig.js`, node-fetch, the proxy agents).
 *
 * @module utils/urlForLog
 */

/**
 * The host of a URL for a log line, and nothing else of it.
 *
 * A URL's path and query string are the request's content: a document id in
 * `…/docs/{id}`, search terms in `?sSearchTerm=`, a signed link's token. Log
 * lines about routing and TLS name the host only (`docs/observability-guidelines.md`:
 * no URL queries on any signal).
 *
 * @param {string} url
 * @returns {string} the host name, or `'invalid'` for a value that is not a URL
 *
 * @example
 * hostForLog('https://ifinder.example.com/internal-api/v2/search?sSearchTerm=x'); // 'ifinder.example.com'
 */
export function hostForLog(url) {
  try {
    return new URL(url).hostname || 'invalid';
  } catch {
    return 'invalid';
  }
}

/**
 * A node-fetch failure with a message that names the host only.
 *
 * node-fetch writes the whole request URL into its message
 * (`request to https://host/…/docs/<id>?token=… failed, reason: …`), and that
 * message reaches log lines, error bodies and traces through every caller that
 * logs the error. The path can carry a document id, the query string search
 * terms or a signed link's token. The message (and the first line of the stack)
 * is rewritten to `request to <host> failed, reason: <code or type>`.
 *
 * The error object stays the same: `name`, `type`, `code`, `errno`,
 * `erroredSysCall` and any `cause` are kept, so callers that branch on them
 * (`isDnsFailure`, `tlsCertificateErrorCode`, `networkErrorClass`) work as
 * before. A caller must not match on the message text of the system error
 * (`unable to verify the first certificate`); match on `code`.
 *
 * Errors that are not node-fetch's `FetchError` (an `AbortError`, an error of
 * the agent thrown before node-fetch wraps it) are returned unchanged.
 *
 * @param {unknown} error - What node-fetch rejected with.
 * @param {string} url - The request URL, for its host.
 * @returns {unknown} the same error, its message rewritten when it is a `FetchError`
 *
 * @example
 * withHostOnlyMessage(fetchError, 'https://ifinder.example.com/docs/abc');
 * // fetchError.message === 'request to ifinder.example.com failed, reason: ECONNREFUSED'
 */
export function withHostOnlyMessage(error, url) {
  if (!error || typeof error !== 'object' || error.name !== 'FetchError') return error;
  const reason = error.code || error.type || 'unknown';
  const message = `request to ${hostForLog(url)} failed, reason: ${reason}`;
  const original = typeof error.message === 'string' ? error.message : '';
  try {
    error.message = message;
    if (typeof error.stack === 'string') {
      // The stack starts with "<name>: <old message>"; the frames after it carry no URL.
      const end =
        original && error.stack.includes(original)
          ? error.stack.indexOf(original) + original.length
          : error.stack.indexOf('\n');
      error.stack = `${error.name}: ${message}${end === -1 ? '' : error.stack.slice(end)}`;
    }
  } catch {
    // A frozen error keeps its message; nothing else depends on it.
  }
  return error;
}
