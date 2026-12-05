// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One GET of iFinder's internal searchbar API (`/internal-api/v2/search`), as
 * the user: the part every action shares. `iFinderSearchProfiles.js`
 * (`getconfiguration`) and `iFinderFacetEntries.js` (`getfacetentries`) call
 * iFinder through here, so the URL, the token, the deadline, the wrapping of
 * failures and the reading of bodies are written once.
 *
 * - The URL is the base URL without trailing slashes, {@link CONFIGURATION_PATH}
 *   and a query built with `URLSearchParams` only ({@link internalApiUrl}).
 *   The servlet reads every parameter but `action` from the query string, so
 *   the parameters travel there (`SearchbarServletRequest.java:33-80`).
 * - The call is a GET with `Authorization` (`iFinderTokenProvider`) and
 *   `Accept: application/json`, through `throttledFetch` → `httpFetch` (SSL
 *   whitelist, proxy, outbound metrics) unless the caller passes its own
 *   `fetch` (a test).
 * - No error message, `cause` or stack this module throws holds the URL's
 *   path or query: only the host ({@link hostOnly}). The query can hold the
 *   user's search, a folder level or a filter value.
 * - Bodies are read with a cap: a JSON answer up to
 *   {@link MAX_JSON_BODY_BYTES}, an error body up to
 *   {@link MAX_ERROR_BODY_CHARS} characters, read from the stream and the rest
 *   dropped unread ({@link readErrorText}, {@link discardBody}).
 *
 * @module services/integrations/ifinder/internalApi
 */
import { throttledFetch } from '../../../requestThrottler.js';
import { withHostOnlyMessage } from '../../../utils/urlForLog.js';
import iFinderTokenProvider from '../iFinderTokenProvider.js';
import { IFinderError, fromFailure, fromResponse } from './IFinderError.js';

/** The path of iFinder's internal searchbar API. */
export const CONFIGURATION_PATH = '/internal-api/v2/search';

/** The iFinder application whose profile list is read: the searchbar's. */
export const DEFAULT_APPLICATION = 'ifinder';

/** The largest JSON answer read, in bytes; a larger one is an unreadable answer. */
export const MAX_JSON_BODY_BYTES = 5 * 1024 * 1024;

/** How much of an error body is read at most, in characters; the rest is dropped unread. */
export const MAX_ERROR_BODY_CHARS = 2000;

/**
 * The URL of one internal API call: the base URL without trailing slashes,
 * {@link CONFIGURATION_PATH} and the parameters.
 *
 * @param {string} baseUrl - The installation's base URL, e.g. `https://ifinder.example.com/`.
 * @param {URLSearchParams} parameters - Built with `URLSearchParams` only.
 * @returns {string}
 *
 * @example
 * internalApiUrl('https://ifinder.example.com/', new URLSearchParams({ action: 'getconfiguration' }));
 * // 'https://ifinder.example.com/internal-api/v2/search?action=getconfiguration'
 */
export function internalApiUrl(baseUrl, parameters) {
  return `${withoutTrailingSlashes(String(baseUrl))}${CONFIGURATION_PATH}?${parameters}`;
}

/**
 * `value` without trailing slashes. A loop rather than `/\/+$/`, whose
 * backtracking is quadratic on input made of many slashes.
 *
 * @param {string} value
 * @returns {string}
 *
 * @example
 * withoutTrailingSlashes('https://ifinder.example.com//'); // 'https://ifinder.example.com'
 */
export function withoutTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end--;
  return value.slice(0, end);
}

/**
 * The size of a URL's request target (path and query, as the request line
 * carries it), in bytes.
 *
 * @param {string} url
 * @returns {number}
 *
 * @example
 * requestTargetBytes('https://ifinder.example.com/internal-api/v2/search?a=%C3%A4'); // 33
 */
export function requestTargetBytes(url) {
  const { pathname, search } = new URL(url);
  return Buffer.byteLength(`${pathname}${search}`, 'utf8');
}

/**
 * An error whose message and stack name the URL's host only (a `FetchError`
 * of node-fetch names the whole URL, query included).
 *
 * @param {unknown} error
 * @param {string} url
 * @returns {unknown} the same error
 */
function hostOnly(error, url) {
  return withHostOnlyMessage(error, url);
}

/**
 * One GET of the internal API as `user`. Answers the response whatever its
 * status; the caller reads or drops the body ({@link readJsonBody},
 * {@link readErrorText}, {@link discardBody}).
 *
 * @param {Object} params
 * @param {string} params.url - {@link internalApiUrl}.
 * @param {Object} params.user - The signed-in user; the call runs as them.
 * @param {string} params.operation - The operation an `IFinderError` names (`profiles`, `facet_entries`).
 * @param {string} params.throttleId - The throttle bucket (`iFinder…`: dependency `ifinder`).
 * @param {number} [params.timeout] - The call's own deadline, in milliseconds.
 * @param {AbortSignal} [params.signal] - The caller's signal.
 * @param {'follow'|'manual'} [params.redirect] - Left out: the fetch's default (`follow`).
 * @param {Function} [params.fetch=throttledFetch] - `(id, url, options) => Promise<Response>`.
 * @returns {Promise<Response>}
 * @throws {IFinderError} `fromFailure`: aborted, timeout, network or TLS.
 */
export async function fetchInternalApi({
  url,
  user,
  operation,
  throttleId,
  timeout,
  signal,
  redirect,
  fetch = throttledFetch
}) {
  const authorization = await iFinderTokenProvider.getAuthorizationHeader(user);
  try {
    return await fetch(throttleId, url, {
      method: 'GET',
      headers: { Authorization: authorization, Accept: 'application/json' },
      ...(timeout ? { timeout } : {}),
      ...(signal ? { signal } : {}),
      ...(redirect ? { redirect } : {})
    });
  } catch (error) {
    throw fromFailure(operation, hostOnly(error, url), signal);
  }
}

/**
 * The chunks of a response body, as `Uint8Array`s, for a node-fetch body (a
 * Node stream) and a WHATWG body alike. Leaving the loop early stops the
 * read and drops the rest.
 *
 * @param {Response} response
 * @returns {AsyncIterable<Uint8Array>}
 */
async function* chunksOf(response) {
  const body = response?.body;
  if (!body) return;
  for await (const chunk of body) {
    yield typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
  }
}

/**
 * The error of a body read that broke off after iFinder had answered: the
 * caller leaving or a deadline as `fromFailure` reads them; anything else a
 * transport failure (`kind: 'network'`) that says the answer broke off. Not
 * `fromFailure`'s "could not be reached": iFinder was reached, and a reset
 * in the middle of a body is no refused connection.
 *
 * @param {string} operation
 * @param {unknown} error - What the read rejected with.
 * @param {string} url - For the host in the cause's message.
 * @param {AbortSignal} [signal]
 * @returns {IFinderError}
 */
function brokenBody(operation, error, url, signal) {
  const cause = hostOnly(error, url);
  const name = cause && typeof cause === 'object' ? cause.name : undefined;
  if (signal?.aborted || name === 'AbortError' || name === 'TimeoutError') {
    return fromFailure(operation, cause, signal);
  }
  return new IFinderError(`iFinder ${operation} answer broke off`, {
    kind: 'network',
    operation,
    cause
  });
}

/** The error of a body that grew past its cap. */
class BodyTooLargeError extends Error {
  constructor() {
    super('The answer is larger than iHub reads');
    this.name = 'BodyTooLargeError';
  }
}

/**
 * The body as text, read up to `maxBytes` bytes.
 *
 * @param {Response} response
 * @param {number} maxBytes
 * @returns {Promise<string>}
 * @throws {BodyTooLargeError} when the body is larger; the rest is not read.
 */
async function readCappedText(response, maxBytes) {
  const decoder = new TextDecoder('utf-8');
  let size = 0;
  let text = '';
  for await (const chunk of chunksOf(response)) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new BodyTooLargeError();
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * The JSON body of a 2xx answer, read up to {@link MAX_JSON_BODY_BYTES}.
 *
 * @param {Response} response
 * @param {Object} params
 * @param {string} params.operation
 * @param {string} params.url - For the host in an error message.
 * @param {AbortSignal} [params.signal]
 * @param {number} [params.maxBytes=MAX_JSON_BODY_BYTES]
 * @returns {Promise<unknown>}
 * @throws {IFinderError} `kind: 'shape'` for a body that is not JSON or is too
 *   large (no `cause`: a parser's message quotes the body); for a read that
 *   broke off, `aborted` or `timeout` as `fromFailure` reads them, else
 *   `kind: 'network'` ({@link brokenBody}).
 */
export async function readJsonBody(
  response,
  { operation, url, signal, maxBytes = MAX_JSON_BODY_BYTES }
) {
  let text;
  try {
    text = await readCappedText(response, maxBytes);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      throw new IFinderError(`iFinder ${operation} answered with a body too large to read`, {
        kind: 'shape',
        operation
      });
    }
    throw brokenBody(operation, error, url, signal);
  }
  try {
    return JSON.parse(text);
  } catch {
    // The parser's message quotes the body, which can echo the query.
    throw new IFinderError(`iFinder ${operation} answered with an unreadable body`, {
      kind: 'shape',
      operation
    });
  }
}

/**
 * The start of an error body, at most `maxChars` characters, read from the
 * stream: the rest is dropped unread. Never throws; a body that cannot be
 * read is `''`.
 *
 * @param {Response} response
 * @param {number} [maxChars=MAX_ERROR_BODY_CHARS]
 * @returns {Promise<string>}
 */
export async function readErrorText(response, maxChars = MAX_ERROR_BODY_CHARS) {
  const decoder = new TextDecoder('utf-8');
  let text = '';
  try {
    for await (const chunk of chunksOf(response)) {
      text += decoder.decode(chunk, { stream: true });
      if (text.length >= maxChars) break;
    }
  } catch {
    // What was read so far is all there is.
  }
  return text.slice(0, maxChars);
}

/**
 * Drop a body that is not read: at most {@link MAX_ERROR_BODY_CHARS}
 * characters are read, so a small body frees the connection and a large one
 * is cut off. Never throws.
 *
 * @param {Response} response
 * @returns {Promise<void>}
 */
export async function discardBody(response) {
  await readErrorText(response);
}

/**
 * One GET of the internal API whose 2xx answer is JSON: the answer, read.
 * Any other status drops the body and throws `fromResponse`.
 *
 * @param {Object} params - {@link fetchInternalApi}'s, and:
 * @param {string} params.label - How the message of a failed status names the call.
 * @returns {Promise<unknown>} the parsed body
 * @throws {IFinderError} `fromFailure`, `fromResponse`, or `kind: 'shape'` ({@link readJsonBody}).
 *
 * @example
 * const payload = await getInternalApiJson({
 *   url: internalApiUrl(baseUrl, new URLSearchParams({ action: 'getconfiguration' })),
 *   user, operation: 'profiles', throttleId: 'iFinderSearchProfiles',
 *   label: 'Reading the iFinder search profiles', timeout: 30000
 * });
 */
export async function getInternalApiJson({ label, ...params }) {
  const response = await fetchInternalApi(params);
  if (!response.ok) {
    // A raw upstream body never goes into a message or a log line.
    await discardBody(response);
    throw fromResponse(params.operation, response, label);
  }
  return readJsonBody(response, params);
}
