// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Shared SSE transport for every run-scoped stream (chat, workflow execution,
 * agent run, tool-service progress).
 *
 * Uses `fetch` + `ReadableStream` instead of the native `EventSource` so that
 * custom `Authorization` headers can be injected (Office add-in / PKCE Bearer
 * tokens) and a 401 can be recovered with a silent token refresh. Host-specific
 * token handling is plugged in via `setSseAuthProvider()` so this shared module
 * never depends on a feature (the Office bridge registers itself at startup). Both
 * `useEventSource` (chat) and `useRunStream` (workflow / agent) sit on top of
 * this module so there is exactly one place that knows how a stream is opened.
 *
 * SSE v2 wire contract: every frame is `event: <type>` + `data: <envelope>`
 * where envelope = `{ v: 2, seq, runId, ts, type, data }` (see
 * shared/runEvents.js and server/services/loop/contracts/sseV2.js).
 *
 * @module shared/utils/openSseStream
 */
import { parseSseStream } from './parseSseStream';
import { authTokenKey } from '../../utils/authTokenKey';

/** SSE v2 protocol version accepted by the client reducer. */
export const SSE_PROTOCOL_VERSION = 2;

/** Error code used for envelopes the client synthesises when the transport fails. */
export const TRANSPORT_ERROR_CODES = Object.freeze({
  CONNECTION: 'CONNECTION_ERROR',
  HTTP: 'HTTP_ERROR',
  TIMEOUT: 'CONNECTION_TIMEOUT',
  READ: 'STREAM_READ_ERROR'
});

/**
 * Error thrown when the stream endpoint answers with a non-2xx status.
 */
export class SseHttpError extends Error {
  /**
   * @param {string} message - Human readable message (server `message` or a fallback)
   * @param {number} status - HTTP status code
   * @param {Object|null} body - Parsed JSON body when the server sent one
   */
  constructor(message, status, body = null) {
    super(message);
    this.name = 'SseHttpError';
    this.status = status;
    this.body = body;
  }
}

/**
 * Host-specific auth provider, registered by embedded hosts (Office add-in,
 * browser extension, Nextcloud) that carry their own token lifecycle.
 * `null` in the plain SPA, which relies on cookies plus the `authToken`
 * localStorage fallback.
 *
 * @type {{ getToken?: () => (string|null), onUnauthorized?: () => Promise<boolean> } | null}
 */
let sseAuthProvider = null;

/**
 * Register (or clear, with `null`) the auth provider used by every SSE stream.
 *
 * @param {Object|null} provider
 * @param {Function} [provider.getToken] - Returns the host's access token, or null.
 *   Takes precedence over the main app's `authToken`.
 * @param {Function} [provider.onUnauthorized] - Called on a 401. Should attempt a
 *   silent refresh and resolve `true` to retry the request once, or `false` to
 *   report the 401 as-is. May throw when the refresh itself fails.
 */
export function setSseAuthProvider(provider) {
  sseAuthProvider = provider || null;
}

/** Whether a host (the Office add-in) handles this app's sign-in on streams. */
export function hasSseAuthProvider() {
  return sseAuthProvider !== null;
}

/**
 * Build auth headers for stream / re-sync requests.
 * Mirrors the behaviour of the apiClient request interceptors:
 * - Prefers the registered host provider's token (e.g. Office PKCE token)
 * - Falls back to `authToken` from localStorage (main app session)
 *
 * @returns {Object} `{ Authorization }` or an empty object when no token is stored
 */
export function getSseAuthHeaders() {
  let token = null;
  try {
    token = sseAuthProvider?.getToken?.() || localStorage.getItem(authTokenKey()) || null;
  } catch {
    // localStorage unavailable (privacy mode / sandbox) — fall back to cookies only
  }
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * `fetch` with credentials, Bearer header and — when a host auth provider is
 * registered — a single silent-refresh retry on 401.
 *
 * @param {string} url - Absolute or relative URL
 * @param {RequestInit} [init] - Fetch options (headers are merged with the auth header)
 * @returns {Promise<Response>}
 */
export async function fetchWithAuthRetry(url, init = {}) {
  const doFetch = () =>
    fetch(url, {
      method: 'GET',
      credentials: 'include',
      ...init,
      headers: { ...init.headers, ...getSseAuthHeaders() }
    });

  let res = await doFetch();
  const onUnauthorized = sseAuthProvider?.onUnauthorized;
  if (res.status === 401 && onUnauthorized && (await onUnauthorized())) {
    res = await doFetch();
  }
  return res;
}

/**
 * Open an SSE stream and pump every dispatched frame into `onEvent(name, data)`.
 * Resolves when the server closes the stream or `signal` is aborted; rejects
 * with `SseHttpError` on a non-OK response, or with the underlying fetch error.
 *
 * Also used to send a chat turn that streams on its own POST: pass `method`,
 * `body` and `headers`. Such an endpoint may still answer with JSON (an
 * `@workflow` mention streams elsewhere); the parsed body is then the resolved
 * value instead of a stream.
 *
 * @param {string} url - Stream URL
 * @param {Object} options
 * @param {AbortSignal} [options.signal] - Abort to close the stream
 * @param {Function} options.onEvent - `(eventName, payload) => void` for each frame
 * @param {Function} [options.onOpen] - Called once with the Response when headers arrived
 * @param {Function} [options.onChunk] - Called for every chunk read, heartbeat comments included
 * @param {string} [options.method='GET'] - HTTP method
 * @param {Object} [options.body] - JSON request body (sent as `application/json`)
 * @param {Object} [options.headers] - Extra request headers
 * @returns {Promise<Object|undefined>} The parsed body of a JSON answer, else undefined
 */
export async function openSseStream(
  url,
  { signal, onEvent, onOpen, onChunk, method = 'GET', body, headers } = {}
) {
  const res = await fetchWithAuthRetry(url, {
    method,
    headers: {
      Accept: 'text/event-stream',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal
  });

  if (!res.ok) {
    let errorBody = null;
    try {
      errorBody = await res.json();
    } catch {
      // non-JSON error body — keep the status-based message
    }
    throw new SseHttpError(
      (errorBody && (errorBody.detail || errorBody.message)) ||
        `SSE connection failed (${res.status})`,
      res.status,
      errorBody
    );
  }

  if (/application\/json/i.test(res.headers?.get?.('content-type') || '')) {
    return res.json();
  }

  if (!res.body) {
    throw new Error('SSE response has no readable body');
  }

  if (onOpen) onOpen(res);
  await parseSseStream(res.body, onEvent, signal, onChunk);
  return undefined;
}

/**
 * Build a client-side `stream/error` envelope for transport failures so that
 * consumers only ever deal with v2 envelopes. Has no `seq` (it never took part
 * in the server sequence) and is flagged `synthetic: true`.
 *
 * @param {string|null} streamId - Stream id the error belongs to (chatId / executionId)
 * @param {string} message - Human readable message
 * @param {string} [code] - One of TRANSPORT_ERROR_CODES
 * @param {Object} [details] - Extra details (e.g. `{ status }`)
 * @returns {Object} SSE v2 envelope
 */
export function syntheticStreamError(
  streamId,
  message,
  code = TRANSPORT_ERROR_CODES.CONNECTION,
  details = undefined
) {
  return {
    v: SSE_PROTOCOL_VERSION,
    runId: streamId || 'stream',
    ts: new Date().toISOString(),
    type: 'stream/error',
    data: {
      code,
      message,
      retryable: false,
      ...(details !== undefined ? { details } : {})
    },
    synthetic: true
  };
}

/**
 * Normalise a raw SSE frame into an SSE v2 envelope.
 *
 * - `data` that already is a v2 envelope is returned as-is.
 * - A parser-level `error` frame (emitted by parseSseStream on read failures)
 *   becomes a synthetic `stream/error` envelope.
 * - Anything else (heartbeat comments, legacy frames) is dropped (`null`).
 *
 * @param {string} name - SSE event name
 * @param {Object} data - Parsed frame payload
 * @param {string|null} streamId - Stream id used for synthetic errors
 * @returns {Object|null}
 */
export function toRunEnvelope(name, data, streamId) {
  if (
    data &&
    typeof data === 'object' &&
    data.v === SSE_PROTOCOL_VERSION &&
    typeof data.type === 'string'
  ) {
    return data;
  }
  if (name === 'error') {
    return syntheticStreamError(
      streamId,
      (data && data.message) || 'Stream reading error',
      TRANSPORT_ERROR_CODES.READ
    );
  }
  return null;
}
