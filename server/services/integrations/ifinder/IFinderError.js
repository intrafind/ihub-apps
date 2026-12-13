// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The one typed error of an iFinder call, and the one place it becomes an API
 * error (plan section 4.4, controls C7 and C8).
 *
 * An {@link IFinderError} is thrown where the call meets the network (the HTTP
 * edge of `iFinderService`, `iFinderSearchProfiles`, the document download)
 * and is kept through every wrapper: `_handleError` rethrows it unchanged,
 * `IFinderHandler` wraps it with `{ cause }` and copies `status`, `kind` and
 * `code`. Whoever decides what a failure means reads those three fields, never
 * the message:
 *
 * - {@link toServiceError} turns it into the `ServiceError` a route answers
 *   with (status, registry code, `details.reason`, `Retry-After`);
 * - {@link outcomeOf} names the outcome of `ihub.ifinder.browser.requests`;
 * - {@link unreadableReasonOf} and {@link knowledgeCodeOf} classify the read of
 *   a linked project item.
 *
 * The message of an `IFinderError` names the operation and the status only.
 * iFinder's response body can echo the search terms (a query syntax error
 * quotes the query), so it is never read into a message, a log line or an
 * answer.
 *
 * @module services/integrations/ifinder/IFinderError
 */
import { ServiceError } from '../../../utils/ServiceError.js';
import { isTimeoutReason, networkErrorClass } from '../../../telemetry/networkErrors.js';

/**
 * What went wrong, as a closed set:
 *
 * - `http`: iFinder answered with a status outside 2xx (`status` is set);
 * - `timeout`: a deadline ran out before iFinder answered;
 * - `aborted`: the caller went away (the client closed the connection);
 * - `network`: iFinder could not be reached (refused, reset, DNS);
 * - `tls`: the TLS handshake or the certificate check failed;
 * - `shape`: iFinder answered 2xx with a body that cannot be read;
 * - `auth`: no iFinder token could be had for the user (token exchange).
 */
export const IFINDER_ERROR_KINDS = Object.freeze([
  'http',
  'timeout',
  'aborted',
  'network',
  'tls',
  'shape',
  'auth'
]);

/** How long a 429 or 503 without a usable `Retry-After` asks the client to wait. */
export const DEFAULT_RETRY_AFTER_MS = 5000;

/** The longest wait passed on from iFinder's `Retry-After`: a broken header must not park a client. */
export const MAX_RETRY_AFTER_MS = 120000;

/** Token provider codes that mean "the user must sign in (again)" (`iFinderTokenProvider.js`). */
const SIGN_IN_CODES = new Set(['ifinder_reauthorization_required', 'ifinder_sign_in_required']);

/** A failed iFinder call. */
export class IFinderError extends Error {
  /**
   * @param {string} message - Names the operation and the status; never upstream text or the query.
   * @param {Object} facts
   * @param {string} facts.kind - One of {@link IFINDER_ERROR_KINDS}.
   * @param {number} [facts.status] - The HTTP status iFinder answered with (kind `http`).
   * @param {number} [facts.retryAfterMs] - iFinder's `Retry-After`, in milliseconds.
   * @param {string} [facts.operation] - What was asked (`search`, `content`, `profiles`, …).
   * @param {string} [facts.code] - A code that travels with the error (a token provider code).
   * @param {unknown} [facts.cause] - The underlying error, for the log only.
   */
  constructor(message, { kind, status, retryAfterMs, operation, code, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'IFinderError';
    this.kind = IFINDER_ERROR_KINDS.includes(kind) ? kind : 'http';
    if (Number.isInteger(status)) this.status = status;
    if (Number.isFinite(retryAfterMs) && retryAfterMs >= 0) this.retryAfterMs = retryAfterMs;
    if (typeof operation === 'string') this.operation = operation;
    if (typeof code === 'string') this.code = code;
  }
}

/**
 * The three date forms RFC 9110 (section 5.6.7) allows for an HTTP date:
 * IMF-fixdate (`Sun, 06 Nov 1994 08:49:37 GMT`), the obsolete RFC 850 form
 * (`Sunday, 06-Nov-94 08:49:37 GMT`) and asctime (`Sun Nov  6 08:49:37 1994`).
 * Anything else is not a date, however `Date.parse` reads it: V8 takes `-5`
 * for May 2001 and `1.5` for January 2001.
 */
const HTTP_DATE_FORMS = [
  /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/,
  /^[A-Z][a-z]{5,8}, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT$/,
  /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/
];

/**
 * The wait a `Retry-After` header asks for, in milliseconds, capped at
 * {@link MAX_RETRY_AFTER_MS}: delay-seconds (digits only) or an HTTP date in
 * one of the forms of {@link HTTP_DATE_FORMS}. A date in the past is a wait
 * of 0; {@link toServiceError} then asks for {@link DEFAULT_RETRY_AFTER_MS}.
 *
 * @param {unknown} value - The header value.
 * @param {number} [now] - The current time, for an HTTP date.
 * @returns {number|undefined} undefined for a missing or unreadable header
 *   (`-5`, `1.5`, `+5`, `soon`)
 *
 * @example
 * retryAfterMsOf('7'); // 7000
 * retryAfterMsOf('-5'); // undefined
 */
export function retryAfterMsOf(value, now = Date.now()) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Math.min(Number(text) * 1000, MAX_RETRY_AFTER_MS);
  if (!HTTP_DATE_FORMS.some(form => form.test(text))) return undefined;
  const at = Date.parse(text);
  if (Number.isNaN(at)) return undefined;
  return Math.min(Math.max(0, at - now), MAX_RETRY_AFTER_MS);
}

/**
 * The wait a 429 or 503 answer asks for: iFinder's own when it is a real
 * wait, else {@link DEFAULT_RETRY_AFTER_MS}. A wait of 0 (`Retry-After: 0`,
 * a date in the past) would leave the answer without a `Retry-After` header.
 *
 * @param {number|undefined} retryAfterMs
 * @returns {number}
 */
function waitOf(retryAfterMs) {
  return retryAfterMs > 0 ? retryAfterMs : DEFAULT_RETRY_AFTER_MS;
}

/**
 * The error of a response outside 2xx. The body is not read here: the caller
 * drains and drops it.
 *
 * @param {string} operation - What was asked (`search`, `content`, …).
 * @param {{status: number, headers?: {get?: Function}}} response - A fetch response.
 * @param {string} [label] - How the message names the call; `iFinder <operation>` by default.
 * @returns {IFinderError}
 *
 * @example
 * throw fromResponse('search', response); // "iFinder search failed with status 503"
 */
export function fromResponse(operation, response, label = `iFinder ${operation}`) {
  const status = response?.status;
  const header =
    typeof response?.headers?.get === 'function' ? response.headers.get('retry-after') : undefined;
  return new IFinderError(`${label} failed with status ${status}`, {
    kind: 'http',
    status,
    retryAfterMs: retryAfterMsOf(header),
    operation
  });
}

/** The kind of a failure `networkErrorClass` names; every other type is `network`. */
const KIND_BY_NETWORK_TYPE = Object.freeze({ tls: 'tls', timeout: 'timeout' });

/**
 * The error of a call that got no answer: the caller went away, a deadline ran
 * out, iFinder could not be reached or the TLS check failed.
 *
 * Which of them is read from the caller's signal first: an aborted signal
 * whose reason is a `TimeoutError` (`AbortSignal.timeout`) is a deadline, any
 * other aborted signal is the caller leaving. Without an aborted signal, an
 * abort is a deadline too: nobody asked for it (httpFetch's own `timeout`
 * rejects with a `TimeoutError`, a body read after it with an `AbortError`).
 *
 * @param {string} operation
 * @param {unknown} error - What the fetch (or the body read) rejected with.
 * @param {AbortSignal} [signal] - The caller's signal.
 * @returns {IFinderError}
 */
export function fromFailure(operation, error, signal) {
  if (error instanceof IFinderError) return error;
  if (signal?.aborted) {
    const kind = isTimeoutReason(signal.reason) ? 'timeout' : 'aborted';
    return new IFinderError(
      `iFinder ${operation} ${kind === 'timeout' ? 'timed out' : 'was aborted'}`,
      {
        kind,
        operation,
        cause: error
      }
    );
  }
  const name = error && typeof error === 'object' ? error.name : undefined;
  if (name === 'AbortError' || name === 'TimeoutError') {
    return new IFinderError(`iFinder ${operation} timed out`, {
      kind: 'timeout',
      operation,
      cause: error
    });
  }
  if (name === 'SyntaxError' || error?.type === 'invalid-json') {
    return new IFinderError(`iFinder ${operation} answered with an unreadable body`, {
      kind: 'shape',
      operation,
      cause: error
    });
  }
  const { type } = networkErrorClass(error);
  const kind = KIND_BY_NETWORK_TYPE[type] || 'network';
  return new IFinderError(`iFinder ${operation} could not be reached (${type})`, {
    kind,
    operation,
    cause: error
  });
}

/**
 * An error and the errors of its `cause` chain, in that order. A chain with a
 * cycle ends where it comes back.
 *
 * @param {unknown} error
 * @returns {Object[]}
 */
function causeChain(error) {
  const chain = [];
  for (let current = error; current && typeof current === 'object'; current = current.cause) {
    if (chain.includes(current)) break;
    chain.push(current);
  }
  return chain;
}

/**
 * The {@link IFinderError} behind an error: the error itself, or the first one
 * in its `cause` chain.
 *
 * @param {unknown} error
 * @returns {IFinderError|null}
 */
export function findIFinderError(error) {
  return causeChain(error).find(current => current instanceof IFinderError) || null;
}

/** The facts {@link factsOf} reads, and what makes a value one. */
const FACT_READERS = Object.freeze({
  status: value => Number.isInteger(value),
  kind: value => IFINDER_ERROR_KINDS.includes(value),
  code: value => typeof value === 'string',
  retryAfterMs: value => Number.isFinite(value)
});

/**
 * The facts a classification reads: `status`, `kind`, `code` and
 * `retryAfterMs`, each from the error or the first error in its `cause`
 * chain that carries it. A wrapper that copied them is read like the
 * original. A token provider code that asks for a sign-in is kind `auth`.
 *
 * @param {unknown} error
 * @returns {{status?: number, kind?: string, code?: string, retryAfterMs?: number}}
 */
export function factsOf(error) {
  const facts = {};
  for (const current of causeChain(error)) {
    for (const [name, isFact] of Object.entries(FACT_READERS)) {
      if (facts[name] === undefined && isFact(current[name])) facts[name] = current[name];
    }
  }
  if (!Object.hasOwn(facts, 'kind') && SIGN_IN_CODES.has(facts.code)) facts.kind = 'auth';
  return facts;
}

/**
 * Whether an error is an iFinder failure {@link toServiceError} can map: a
 * `ServiceError` already, or an error with iFinder facts (an
 * {@link IFinderError} in its `cause` chain, a wrapper that copied its
 * `kind`, or a token provider code that asks for a sign-in). Anything else (a
 * `TypeError`, a failed import, a plain `Error`) is a fault of iHub's own and
 * is not answered as iFinder's: the caller rethrows it, and the error
 * middleware answers 500 and logs it.
 *
 * @param {unknown} error
 * @returns {boolean}
 *
 * @example
 * isIFinderFailure(new IFinderError('x', { kind: 'timeout' })); // true
 * isIFinderFailure(new TypeError('x is undefined'));            // false
 */
export function isIFinderFailure(error) {
  return error instanceof ServiceError || factsOf(error).kind !== undefined;
}

/** The `details.reason` of a 502 `UPSTREAM_ERROR`, by kind. */
const UPSTREAM_REASON_BY_KIND = Object.freeze({
  network: 'unreachable',
  tls: 'tls',
  shape: 'unreadable'
});

/**
 * The `ServiceError` an iFinder failure is answered with: the single mapping
 * of plan section 4.4. `detail` is always ours, never iFinder's body and never
 * the query.
 *
 * | Failure                                | Answer                                                     |
 * | -------------------------------------- | ---------------------------------------------------------- |
 * | upstream 400 on a call with a query    | 400 `VALIDATION_FAILED`, `errors[0]`: `{ pointer, code: 'QUERY_SYNTAX' }` |
 * | upstream 401                           | 403 `FORBIDDEN`, `details.reason: 'upstream'`               |
 * | upstream 403 / 404 on a profile call   | 403 `INTEGRATION_SCOPE_NOT_ALLOWED`                         |
 * | upstream 403 otherwise                 | 403 `FORBIDDEN`, `details.reason: 'upstream'`               |
 * | upstream 404 on a document call        | 404 `NOT_FOUND`                                            |
 * | upstream 429                           | 429 `RATE_LIMITED` + `Retry-After`                          |
 * | upstream 503                           | 503 `SERVICE_UNAVAILABLE` + `Retry-After`                   |
 * | other upstream status, network, TLS, unreadable body | 502 `UPSTREAM_ERROR`, `details.reason` ∈ `upstream`, `unreachable`, `tls`, `unreadable` |
 * | deadline                               | 504 `TIMEOUT`                                              |
 * | no stored sign-in for the token exchange | 409 `INTEGRATION_AUTH_REQUIRED`                           |
 * | a `ServiceError` already               | itself                                                     |
 *
 * A caller that went away (`kind: 'aborted'`) gets no answer at all: the
 * route checks its own signal before it maps anything. Should one reach here
 * anyway, it is a 502 like any other failure.
 *
 * Map iFinder failures only ({@link isIFinderFailure}): an error without
 * iFinder facts falls through to the last row, a 502 that blames iFinder for
 * what is iHub's own fault.
 *
 * @param {unknown} error
 * @param {Object} [options]
 * @param {string} [options.queryPointer] - JSON pointer of the query member
 *   (`/q`); set for calls whose 400 means "the query cannot be parsed".
 * @param {'profile'|'document'} [options.target] - What a 403/404 is about: a
 *   search profile (a search) or a document (metadata, content).
 * @returns {ServiceError}
 *
 * @example
 * throw toServiceError(error, { queryPointer: '/q', target: 'profile' });
 */
export function toServiceError(error, { queryPointer, target = 'profile' } = {}) {
  if (error instanceof ServiceError) return error;
  const { status, kind, code, retryAfterMs } = factsOf(error);
  const options = { cause: error };

  if (kind === 'auth') {
    return new ServiceError(
      'INTEGRATION_AUTH_REQUIRED',
      'Sign in again to let iHub search iFinder for you',
      { ...options, details: { integration: 'ifinder' } }
    );
  }
  if (kind === 'timeout') {
    return new ServiceError('TIMEOUT', 'iFinder did not answer in time', options);
  }
  if (kind && kind !== 'http' && kind !== 'aborted') {
    return new ServiceError('UPSTREAM_ERROR', 'iFinder could not be asked', {
      ...options,
      details: { reason: UPSTREAM_REASON_BY_KIND[kind] || 'upstream' }
    });
  }
  if (code === 'INTEGRATION_SCOPE_NOT_ALLOWED') {
    return new ServiceError(
      'INTEGRATION_SCOPE_NOT_ALLOWED',
      'This iFinder search profile is not available to you',
      options
    );
  }
  if (status === 400 && queryPointer) {
    return new ServiceError('VALIDATION_FAILED', 'iFinder could not read the search query.', {
      ...options,
      details: [
        {
          path: queryPointer.split('/').filter(Boolean),
          code: 'QUERY_SYNTAX',
          message: 'iFinder could not read the search query. Check brackets and quotation marks.'
        }
      ]
    });
  }
  if (status === 401) {
    return new ServiceError('FORBIDDEN', 'iFinder refused the request for this user', {
      ...options,
      details: { reason: 'upstream' }
    });
  }
  if ((status === 403 || status === 404) && target === 'profile') {
    return new ServiceError(
      'INTEGRATION_SCOPE_NOT_ALLOWED',
      'iFinder refused this search profile for this user',
      options
    );
  }
  if (status === 403) {
    return new ServiceError('FORBIDDEN', 'iFinder refused the request for this user', {
      ...options,
      details: { reason: 'upstream' }
    });
  }
  if (status === 404) {
    return new ServiceError('NOT_FOUND', 'Document not found', options);
  }
  if (status === 429) {
    return new ServiceError('RATE_LIMITED', 'iFinder is busy; try again shortly', {
      ...options,
      details: { retryAfterMs: waitOf(retryAfterMs) }
    });
  }
  if (status === 503) {
    return new ServiceError('SERVICE_UNAVAILABLE', 'iFinder is not available right now', {
      ...options,
      details: { retryAfterMs: waitOf(retryAfterMs) }
    });
  }
  return new ServiceError('UPSTREAM_ERROR', 'iFinder could not answer the request', {
    ...options,
    details: { reason: 'upstream' }
  });
}

/** The outcome of an `IFINDER_FACET_UNAVAILABLE` by its `details.reason`; any other is `upstream_error`. */
const FACET_UNAVAILABLE_OUTCOMES = Object.freeze({
  unreadable: 'unreadable',
  forbidden: 'forbidden'
});

/**
 * The outcome label of `ihub.ifinder.browser.requests` for a failure (plan
 * section 4.8). A success is `ok` or `empty`, decided by the route.
 *
 * @param {unknown} error
 * @returns {string} one of `invalid_query`, `invalid_request`, `forbidden`,
 *   `not_granted`, `scope_denied`, `rate_limited`, `timeout`,
 *   `upstream_error`, `unreadable`, `aborted`
 */
export function outcomeOf(error) {
  const { kind } = factsOf(error);
  if (kind === 'aborted') return 'aborted';
  if (kind === 'shape') return 'unreadable';
  const mapped = error instanceof ServiceError ? error : toServiceError(error);
  switch (mapped.code) {
    case 'VALIDATION_FAILED':
      return mapped.cause && findIFinderError(mapped.cause) ? 'invalid_query' : 'invalid_request';
    case 'BAD_REQUEST':
    case 'INVALID_CURSOR':
      return 'invalid_request';
    case 'INTEGRATION_NOT_GRANTED':
      return 'not_granted';
    case 'INTEGRATION_SCOPE_NOT_ALLOWED':
      return 'scope_denied';
    case 'FORBIDDEN':
    case 'INTEGRATION_AUTH_REQUIRED':
      return 'forbidden';
    case 'RATE_LIMITED':
      return 'rate_limited';
    case 'TIMEOUT':
      return 'timeout';
    case 'NOT_FOUND':
      return 'invalid_request';
    case 'IFINDER_FACET_UNAVAILABLE':
      // The folder view (slice S4b): iFinder's answer could not be read, or
      // iFinder refused the call; an iFinder without the action is a failure.
      return Object.hasOwn(FACET_UNAVAILABLE_OUTCOMES, mapped.details?.reason ?? '')
        ? FACET_UNAVAILABLE_OUTCOMES[mapped.details.reason]
        : 'upstream_error';
    default:
      return 'upstream_error';
  }
}

/**
 * The knowledge error code of a failed read of a linked iFinder item (plan
 * section 4.4, control C8): by `status`, `kind` and `code`, never by the
 * message, so a document titled "Forbidden" is not a refusal.
 *
 * @param {unknown} error
 * @returns {'SOURCE_FORBIDDEN'|'SOURCE_GONE'|'INTEGRATION_SCOPE_NOT_ALLOWED'|'SOURCE_TIMEOUT'|'SOURCE_FAILED'|'INVALID_REF'}
 *   `INVALID_REF`: a saved search's stored filters no longer fit its profile
 *   (`IFinderHandler.resolveQueryScope`); counted as `failed`.
 */
export function knowledgeCodeOf(error) {
  const { status, kind, code } = factsOf(error);
  if (code === 'INTEGRATION_SCOPE_NOT_ALLOWED') return 'INTEGRATION_SCOPE_NOT_ALLOWED';
  // A saved search whose stored filters no longer fit its profile (slice S7, C37):
  // a broken item, not iFinder's failure.
  if (code === 'INVALID_REF') return 'INVALID_REF';
  if (kind === 'timeout') return 'SOURCE_TIMEOUT';
  if (kind === 'auth') return 'SOURCE_FORBIDDEN';
  if (kind === 'http' || kind === undefined) {
    if (status === 401 || status === 403) return 'SOURCE_FORBIDDEN';
    if (status === 404) return 'SOURCE_GONE';
  }
  return 'SOURCE_FAILED';
}

/** The `ihub.item.unreadable_reason` of each knowledge code. */
const UNREADABLE_REASON_BY_CODE = Object.freeze({
  SOURCE_FORBIDDEN: 'forbidden',
  SOURCE_GONE: 'gone',
  INTEGRATION_SCOPE_NOT_ALLOWED: 'scope',
  SOURCE_TIMEOUT: 'timeout',
  SOURCE_FAILED: 'failed'
});

/**
 * The `ihub.item.unreadable_reason` label of a knowledge code.
 *
 * @param {string} code - A code {@link knowledgeCodeOf} returns.
 * @returns {string}
 */
export function unreadableReasonOf(code) {
  return UNREADABLE_REASON_BY_CODE[code] || 'failed';
}

/**
 * Whether a failed iFinder call may pass in a while: iFinder answered 5xx,
 * the call ran past its deadline, or iFinder could not be reached. A caller
 * that left (`aborted`), a refusal (4xx) or an unreadable answer is not.
 *
 * @param {unknown} error
 * @returns {boolean}
 *
 * @example
 * isTransientFailure(new IFinderError('x', { kind: 'http', status: 503 })); // true
 */
export function isTransientFailure(error) {
  if (!(error instanceof IFinderError)) return false;
  if (error.kind === 'timeout' || error.kind === 'network') return true;
  return error.kind === 'http' && error.status >= 500;
}
