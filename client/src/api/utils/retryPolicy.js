// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * When the axios client sends a failed request once more. Kept free of the
 * axios client (which reads `import.meta`), so jest can load it.
 *
 * @module api/utils/retryPolicy
 */

/**
 * Interactive iFinder routes: a request that timed out on them is not sent
 * again. The server already waited for iFinder up to its own deadline, so a
 * second attempt doubles the wait (up to a minute) for an answer that is just
 * as unlikely to come.
 */
const NO_TIMEOUT_RETRY_PATHS = [/\/integrations\/ifinder\//, /\/projects\/pickers\/ifinder\//];

/**
 * Whether a request was cancelled by its caller (its `AbortSignal` fired:
 * the picker closed, a newer search replaced it). Such a request is neither
 * retried nor reported as an error: nobody waits for its answer.
 *
 * @param {Object} error - An axios error, or an error that wraps one (`originalError`).
 * @returns {boolean}
 *
 * @example
 * isCancelledRequest({ code: 'ERR_CANCELED', name: 'CanceledError' }); // true
 */
export function isCancelledRequest(error) {
  const cause = error?.originalError || error;
  return (
    cause?.code === 'ERR_CANCELED' || cause?.name === 'CanceledError' || cause?.__CANCEL__ === true
  );
}

/** Whether an axios error is the client's own request timeout. */
export function isRequestTimeout(error) {
  return error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT';
}

/**
 * Whether a failed request is retried once: a GET that got no response (a
 * network error or a timeout) and has not been retried yet, except a timeout
 * on one of the interactive iFinder routes and a request its caller
 * cancelled ({@link isCancelledRequest}).
 *
 * @param {Object} error - The axios error (`config`, `response`, `code`).
 * @returns {boolean}
 *
 * @example
 * shouldRetryOnce({ config: { method: 'get', url: '/projects/pickers/ifinder/search' }, code: 'ECONNABORTED' });
 * // false
 */
export function shouldRetryOnce(error) {
  const request = error?.config;
  if (request?.method !== 'get' || request._retry || error?.response) return false;
  if (isCancelledRequest(error)) return false;
  if (isRequestTimeout(error)) {
    const url = String(request.url || '');
    if (NO_TIMEOUT_RETRY_PATHS.some(pattern => pattern.test(url))) return false;
  }
  return true;
}
