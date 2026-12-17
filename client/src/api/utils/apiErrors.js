// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How a failed API request reads in the UI, shared by the axios client and by
 * requests that bypass it (a chat turn streamed on its own POST). Kept free of
 * the axios client so either can import it.
 *
 * @module api/utils/apiErrors
 */

import i18next from 'i18next';
import { isCancelledRequest } from './retryPolicy';
import { authTokenKey } from '../../utils/authTokenKey';

/**
 * A text of `shared/i18n` in the language of the UI. This module is no React
 * component, so it reads the i18next instance the app initialised; until that
 * has happened (and wherever it never does) the English text is used.
 *
 * @param {string} key - Translation key
 * @param {string} fallback - The English text
 * @returns {string}
 */
const translate = (key, fallback) =>
  i18next.isInitialized ? i18next.t(key, { defaultValue: fallback }) : fallback;

// Request timeout detection
export const isTimeoutError = error => {
  return (
    error?.message?.includes('timeout') ||
    error?.originalError?.message?.includes('timeout') ||
    error?.code === 'ECONNABORTED'
  );
};

/**
 * Whether one transport error (what axios or `fetch` rejected with) is a
 * cancellation: axios' `CanceledError` (`__CANCEL__`, `ERR_CANCELED`) or a
 * DOM `AbortError`. A cancellation never carries a response.
 *
 * @param {Object} error
 * @returns {boolean}
 */
function isCancelledTransport(error) {
  if (error.response) return false;
  return (
    error.__CANCEL__ === true ||
    error.code === 'ERR_CANCELED' ||
    error.name === 'CanceledError' ||
    error.name === 'AbortError'
  );
}

/**
 * Whether a request failed because its `AbortSignal` was aborted (a newer
 * request replaced it, the dialog closed). An abort is no error: callers show
 * nothing for it, and the shared client neither logs nor retries it.
 *
 * Reads the transport error only: the error itself, or the one
 * {@link enhanceApiError} wrapped as `originalError`. On such a wrapper only
 * its `name` and `__CANCEL__` count, never its `code`: that is the server's
 * problem `code`, and a server that answered `code: 'ERR_CANCELED'` did answer.
 *
 * @param {unknown} error - An axios error, a DOM `AbortError`, or the error
 *   `enhanceApiError` made of either.
 * @returns {boolean}
 *
 * @example
 * try {
 *   await searchIFinderDocuments({ q, signal });
 * } catch (error) {
 *   if (isAbort(error)) return; // replaced or closed: nothing to show
 *   setError(browserErrorOf(error));
 * }
 */
export function isAbort(error) {
  if (!error || typeof error !== 'object') return false;
  const wrapped = error.originalError;
  if (!wrapped || typeof wrapped !== 'object') return isCancelledTransport(error);
  if (wrapped.response) return false;
  return (
    isCancelledTransport(wrapped) ||
    error.__CANCEL__ === true ||
    error.name === 'CanceledError' ||
    error.name === 'AbortError'
  );
}

/**
 * Who refused a request for being too large: `'proxy'` for a 413 that carries no iHub error
 * (a reverse proxy in front of iHub answered, usually with an HTML page: nginx allows 1 MB by
 * default), `'server'` for iHub's own `PAYLOAD_TOO_LARGE` (`requestBodyLimitMB`). Any other
 * 413 (`QUOTA_FILE_BYTES`, `UPLOAD_TOO_LARGE`, ...) names its own cause, so it is neither.
 *
 * @param {Object} error - An axios error, an error enhanced by `enhanceApiError`, or anything
 *   shaped like one (`response.status`, `response.data`)
 * @returns {'proxy'|'server'|undefined}
 */
export function requestTooLargeBy(error) {
  const response = error?.response ?? error?.originalError?.response;
  if (response?.status !== 413) return undefined;
  const code = response.data?.code;
  if (!code) return 'proxy';
  return code === 'PAYLOAD_TOO_LARGE' ? 'server' : undefined;
}

/**
 * The error an API call failed with, as the UI shows it: a friendly message
 * for timeouts, 401, 403, 404 and 5xx, the server's `detail` otherwise, and
 * the flags and `code` callers branch on.
 *
 * @param {Object} error - An axios error, or anything shaped like one
 *   (`message`, `response.status`, `response.data`)
 * @returns {Error} with `status`, `userFriendlyMessage`, `originalMessage`,
 *   `isAccessDenied`, `isAuthRequired`, `isTimeout`, `requestTooLarge` (see
 *   `requestTooLargeBy`) and `code`
 */
export function enhanceApiError(error) {
  // Create user-friendly error messages
  let userMessage = error.response?.data?.detail || error.message || 'An unexpected error occurred';
  let userFriendlyMessage = userMessage;

  // Handle specific error types with better messages
  if (isTimeoutError(error)) {
    userFriendlyMessage = translate(
      'error.requestTimedOut',
      'Request timed out. The operation may have taken longer than expected.'
    );
  } else if (error.response?.status === 403) {
    userFriendlyMessage =
      'You do not have permission to access this resource. Please contact your administrator if you believe this is an error.';
  } else if (error.response?.status === 401) {
    // For authentication errors, prioritize the server's message if it's more descriptive
    if (error.response?.data?.detail && error.response.data.detail !== 'Authentication required') {
      userFriendlyMessage = error.response.data.detail;
    } else {
      userFriendlyMessage = 'Authentication required. Please log in to access this resource.';
    }
  } else if (error.response?.status === 404) {
    userFriendlyMessage = 'The requested resource was not found.';
  } else if (requestTooLargeBy(error) === 'proxy') {
    userFriendlyMessage =
      'The request was too large and was refused before it reached iHub. A reverse proxy in front of iHub may limit the request size.';
  } else if (requestTooLargeBy(error) === 'server') {
    userFriendlyMessage = 'The request is larger than iHub accepts.';
  } else if (error.response?.status >= 500) {
    userFriendlyMessage = 'A server error occurred. Please try again later.';
  }

  // Enhance error object with useful information
  const enhancedError = new Error(userFriendlyMessage);
  enhancedError.status = error.response?.status || 500;
  enhancedError.originalError = error;
  enhancedError.originalMessage = userMessage;
  enhancedError.userFriendlyMessage = userFriendlyMessage;
  enhancedError.isAccessDenied = error.response?.status === 403;
  enhancedError.isAuthRequired = error.response?.status === 401;
  enhancedError.isTimeout = isTimeoutError(error);
  // The caller cancelled it (its AbortSignal fired): not an error to show.
  enhancedError.isCancelled = isCancelledRequest(error);
  enhancedError.requestTooLarge = requestTooLargeBy(error);
  enhancedError.code = error.response?.data?.code; // Extract error code from server response
  return enhancedError;
}

/**
 * A request was answered 401: forget the stored token and, unless told not
 * to, raise `authTokenExpired` (AuthContext then signs the user out or
 * redirects to the login). Also used by requests that bypass this client
 * (a chat turn streamed on its own POST).
 *
 * @param {Object} [options]
 * @param {boolean} [options.notify=true] - Dispatch `authTokenExpired`
 */
export function expireSession({ notify = true } = {}) {
  // Token expired or invalid - clear localStorage token for backward compatibility
  if (localStorage.getItem(authTokenKey())) {
    console.log('Authentication token expired or invalid, clearing localStorage token');
    localStorage.removeItem(authTokenKey());
  }
  if (notify) window.dispatchEvent(new CustomEvent('authTokenExpired'));
}
