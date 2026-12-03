// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which notice a failed browser call shows (frontend.md 1.11, plan 4.4).
 *
 * The text is chosen by the problem's `code` (and the HTTP status where no
 * code came back); the server's `detail` and the error's `message` are never
 * shown. `message` may hold the request, and the browser's requests hold the
 * user's query. A hook keeps only `browserErrorOf(error)`; this module reads
 * that value and nothing else.
 *
 * @module features/ifinder-browser/errorStates
 */

import { isPlainToken } from './contract';

/**
 * The notices, by kind. `titleKey` / `bodyKey` are i18n keys under
 * `ifinderBrowser.*` (picked here, not passed to `t()` literally, so
 * `ifinder-browser-i18n.test.jsx` checks them in English and German).
 *
 * - `tone`: `error` (red, iFinder failed), `warning` (amber, the user can fix
 *   it or wait), `info` (gray, nothing to retry).
 * - `retry`: offers "Try again".
 * - `uploadInstead`: offers "Upload files instead" (state 7a).
 * - `showCode`: shows the error code, the time and the request id in small
 *   monospace text for support (mockup 7a).
 * - `field: 'q'`: the notice belongs under the query field, which gets
 *   `aria-invalid`.
 */
export const NOTICES = Object.freeze({
  unavailable: {
    titleKey: 'ifinderBrowser.states.unavailableTitle',
    bodyKey: 'ifinderBrowser.states.unavailableBody',
    tone: 'error',
    retry: true,
    uploadInstead: true,
    showCode: true
  },
  timeout: {
    titleKey: 'ifinderBrowser.states.timeout',
    tone: 'error',
    retry: true,
    showCode: true
  },
  rateLimited: {
    titleKey: 'ifinderBrowser.states.rateLimited',
    tone: 'warning',
    retry: true
  },
  forbidden: {
    titleKey: 'ifinderBrowser.states.forbiddenTitle',
    bodyKey: 'ifinderBrowser.states.forbiddenBody',
    tone: 'info',
    showCode: true
  },
  noProfiles: {
    titleKey: 'ifinderBrowser.states.noProfilesTitle',
    bodyKey: 'ifinderBrowser.states.noProfilesBody',
    tone: 'info'
  },
  notSetUp: {
    titleKey: 'ifinderBrowser.states.notSetUp',
    tone: 'info'
  },
  profileGone: {
    titleKey: 'ifinderBrowser.states.profileGone',
    tone: 'warning'
  },
  integrationAuth: {
    titleKey: 'ifinderBrowser.states.integrationAuthTitle',
    bodyKey: 'ifinderBrowser.states.integrationAuthBody',
    tone: 'warning',
    retry: true
  },
  signedOut: {
    titleKey: 'ifinderBrowser.states.signedOutTitle',
    bodyKey: 'ifinderBrowser.states.signedOutBody',
    tone: 'info'
  },
  querySyntax: {
    titleKey: 'ifinderBrowser.states.querySyntax',
    tone: 'warning',
    field: 'q'
  },
  invalidRequest: {
    titleKey: 'ifinderBrowser.states.invalidRequest',
    tone: 'warning',
    showCode: true
  },
  noRoom: {
    titleKey: 'ifinderBrowser.results.noRoom',
    tone: 'warning'
  }
});

/**
 * Codes whose notice does not depend on anything but the code (plan 4.4).
 *
 * `FORBIDDEN` is iFinder's own 401 passed on: iHub's sign-in to iFinder for
 * this user was refused, so the user can connect again and retry
 * (`integrationAuth`). `INTEGRATION_NOT_GRANTED` is iHub saying the user may
 * not use iFinder at all (`forbidden`, nothing to retry).
 */
const KIND_BY_CODE = Object.freeze({
  INTEGRATION_NOT_GRANTED: 'forbidden',
  FORBIDDEN: 'integrationAuth',
  INTEGRATION_NOT_CONFIGURED: 'notSetUp',
  INTEGRATION_NOT_FOUND: 'notSetUp',
  INTEGRATION_SCOPE_NOT_ALLOWED: 'profileGone',
  INTEGRATION_AUTH_REQUIRED: 'integrationAuth',
  AUTH_REQUIRED: 'signedOut',
  NOT_FOUND: 'invalidRequest',
  RATE_LIMITED: 'rateLimited',
  SERVICE_UNAVAILABLE: 'unavailable',
  UPSTREAM_ERROR: 'unavailable',
  IFINDER_FACET_UNAVAILABLE: 'unavailable',
  TIMEOUT: 'timeout',
  QUOTA_FILES: 'noRoom'
});

/** The profile listing's `hint` (E1) as a notice kind; `unavailable` shows the 7a state. */
const KIND_BY_HINT = Object.freeze({
  forbidden: 'forbidden',
  'no-profiles': 'noProfiles',
  unavailable: 'unavailable'
});

/**
 * Whether the error marks the query field as unreadable for iFinder
 * (`VALIDATION_FAILED` with `errors: [{ pointer: '/q', code: 'QUERY_SYNTAX' }]`).
 *
 * @param {import('./contract').IFinderBrowserError|null} error
 * @returns {boolean}
 */
export function isQuerySyntaxError(error) {
  return (
    error?.code === 'VALIDATION_FAILED' &&
    Array.isArray(error.errors) &&
    error.errors.some(entry => entry.pointer === '/q' && entry.code === 'QUERY_SYNTAX')
  );
}

/**
 * The notice kind of a failed call, or `null` when it shows nothing:
 * `INVALID_CURSOR` restarts at page 1 silently (the search hook does that).
 *
 * @param {import('./contract').IFinderBrowserError|null} error - `browserErrorOf(...)`.
 * @returns {keyof NOTICES|null}
 *
 * @example
 * noticeKindOf({ code: 'RATE_LIMITED', status: 429, retryAfter: 30 }); // 'rateLimited'
 * noticeKindOf({ code: null, status: null, timeout: true });            // 'timeout'
 */
export function noticeKindOf(error) {
  if (!error) return null;
  if (error.code === 'INVALID_CURSOR') return null;
  if (error.code === 'VALIDATION_FAILED') {
    return isQuerySyntaxError(error) ? 'querySyntax' : 'invalidRequest';
  }
  // Own members only: a code such as `toString` or `__proto__` names no notice.
  if (typeof error.code === 'string' && Object.hasOwn(KIND_BY_CODE, error.code)) {
    return KIND_BY_CODE[error.code];
  }
  if (error.timeout || error.status === 504) return 'timeout';
  if (error.status === 429) return 'rateLimited';
  if (error.status === 401) return 'signedOut';
  // No answer (network), a 5xx, or a proxy page: iFinder cannot be reached.
  if (error.status === null || error.status >= 500) return 'unavailable';
  return 'invalidRequest';
}

/**
 * The notice kind of a profile listing that explains itself (`hint`), or of
 * a listing with no profile at all.
 *
 * @param {import('./contract').IFinderProfileListing|null} listing
 * @returns {keyof NOTICES|null}
 */
export function listingNoticeKindOf(listing) {
  if (!listing) return null;
  if (typeof listing.hint === 'string' && Object.hasOwn(KIND_BY_HINT, listing.hint)) {
    // A configured default to search in is still usable when iFinder was only unreachable.
    if (listing.hint === 'unavailable' && listing.items.length > 0) return null;
    return KIND_BY_HINT[listing.hint];
  }
  return listing.items.length === 0 ? 'noProfiles' : null;
}

/**
 * A notice kind the browser knows, or `'unavailable'` for anything else, so
 * a notice always renders (an own member of {@link NOTICES} only).
 *
 * @param {unknown} kind
 * @returns {keyof NOTICES}
 */
export function knownNoticeKind(kind) {
  return typeof kind === 'string' && Object.hasOwn(NOTICES, kind) ? kind : 'unavailable';
}

/**
 * The title of a notice as text, for the notice itself and for the
 * announcement of it. A rate limit with no wait left says "Try again now"
 * instead of "in 0 s".
 *
 * @param {string} kind
 * @param {Object} values - Interpolation values: `seconds`, `count`, `profile`, `fallback`.
 * @param {(key: string, options?: Object) => string} t
 * @returns {string}
 */
export function noticeTitleOf(kind, values, t) {
  const known = knownNoticeKind(kind);
  // No `seconds` at all counts as no wait left, as 0 does.
  if (known === 'rateLimited' && (values?.seconds ?? 0) <= 0) {
    return t('ifinderBrowser.states.rateLimitedNow');
  }
  return t(NOTICES[known].titleKey, values);
}

/**
 * The support line of a server error: "Error code UPSTREAM_ERROR", the time
 * and the request id when the server sent one, joined with " · " (mockup 7a).
 * Never the detail or the message. A code that is not a plain token
 * (`isPlainToken`, the rule of the request id) is not shown; the HTTP status
 * stands in for it.
 *
 * @param {import('./contract').IFinderBrowserError} error
 * @param {Date} at - When the error was seen.
 * @param {string} locale
 * @param {(key: string, options?: Object) => string} t
 * @returns {string}
 */
export function supportLineOf(error, at, locale, t) {
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(at);
  const status = Number.isInteger(error?.status) ? `HTTP ${error.status}` : null;
  const code = isPlainToken(error?.code) ? error.code : status;
  return [code && t('ifinderBrowser.states.code', { code }), time, error?.requestId]
    .filter(Boolean)
    .join(' · ');
}
