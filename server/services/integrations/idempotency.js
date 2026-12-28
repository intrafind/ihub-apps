// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The idempotency key of an action call, as other systems get it (#4657).
 * Every attempt of one call carries the same key, so a system that knows
 * such keys carries the change out once.
 *
 * @module services/integrations/idempotency
 */
import { createHash } from 'crypto';

/** The header an HTTP or OpenAPI action sends the key in. */
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

/** Where an MCP tool call carries the key, in the `_meta` of the request. */
export const IDEMPOTENCY_META = 'ihub-apps/idempotency-key';

/**
 * A key in the form of a UUID, derived from iHub's own `<run>:<call>`, which
 * never leaves iHub.
 *
 * @param {string} key
 * @returns {string}
 */
export function outboundKey(key) {
  const hex = createHash('sha256').update(key).digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32)
  ].join('-');
}

/**
 * The key to send with an action, or null: a read changes nothing and needs
 * none, and a call without one of iHub's keys has none to send.
 *
 * @param {{sideEffect?: string}|null|undefined} action
 * @param {{idempotencyKey?: string}|null|undefined} options - The tool runner's options.
 * @returns {string|null}
 */
export function idempotencyKeyFor(action, options) {
  const key = options?.idempotencyKey;
  if (typeof key !== 'string' || !key || action?.sideEffect === 'read') return null;
  return outboundKey(key);
}

/**
 * The headers with the key added, unless they carry one of their own.
 *
 * @param {Object<string, string>} headers
 * @param {string|null} key
 * @returns {Object<string, string>}
 */
export function withIdempotencyHeader(headers, key) {
  if (!key) return headers;
  const wanted = IDEMPOTENCY_HEADER.toLowerCase();
  if (Object.keys(headers || {}).some(name => name.toLowerCase() === wanted)) return headers;
  return { ...headers, [IDEMPOTENCY_HEADER]: key };
}
