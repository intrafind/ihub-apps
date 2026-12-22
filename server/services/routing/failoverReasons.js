// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which failed model calls may move to another model (#4516). Apart from the
 * plan in `failover.js`, so `LLMClient` can classify a failure without loading
 * the chat's model filters.
 *
 * @module services/routing/failoverReasons
 */
import { LLM_ERROR_CODES } from '../loop/contracts/errors.js';

/** Why a model call failed over. */
export const FAILOVER_REASONS = Object.freeze({
  RATE_LIMIT: 'rate_limit',
  OVERLOADED: 'overloaded',
  UNAVAILABLE: 'unavailable',
  TIMEOUT: 'timeout',
  CIRCUIT: 'circuit'
});

/**
 * Why a failed model call may move to another model, or null when it may not.
 * Only failures that say nothing about the question count: a bad request, a
 * refusal, a guardrail block, the person's own usage limit or a missing key
 * (401/403, the admin's problem) never do.
 *
 * @param {Error & {code?: string, status?: number|null, providerCode?: string|null}} err
 * @returns {string|null} One of {@link FAILOVER_REASONS}
 */
export function failoverReasonOf(err) {
  if (!err || typeof err !== 'object') return null;
  const status = typeof err.status === 'number' ? err.status : null;
  if (status === 429 || (status === null && err.code === LLM_ERROR_CODES.RATE_LIMITED)) {
    return FAILOVER_REASONS.RATE_LIMIT;
  }
  if (status === 503 || status === 529) return FAILOVER_REASONS.OVERLOADED;
  if (status === 502 || status === 504) return FAILOVER_REASONS.UNAVAILABLE;
  if (status !== null) return null;
  if (err.code === LLM_ERROR_CODES.TIMEOUT) {
    // The caller's own deadline for the whole call (a chat title, a review)
    // ran out: it also covers iHub's own checks, so it says nothing about the
    // model. Only a connect, header or stream-idle timeout does.
    if (err.providerCode === 'TIMEOUT' || err.providerCode === 'WALL_CLOCK') return null;
    return err.providerCode === 'CONNECT_TIMEOUT'
      ? FAILOVER_REASONS.UNAVAILABLE
      : FAILOVER_REASONS.TIMEOUT;
  }
  if (err.code === LLM_ERROR_CODES.NETWORK) {
    // A name that does not resolve is a setup mistake, not an outage.
    return err.providerCode === 'DNS' ? null : FAILOVER_REASONS.UNAVAILABLE;
  }
  return null;
}
