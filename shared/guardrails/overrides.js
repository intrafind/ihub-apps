// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The guardrails a person overruled to send a message ("Send anyway",
 * #4432), as the chat stores them with the message and shows them under it:
 * which guardrail, what it did, what it found by kind and how often, the
 * person's reason and when. Never the text that matched, never offsets.
 *
 * Pure: used by the server when it stores a message and by the client when
 * it shows one.
 *
 * @module shared/guardrails/overrides
 */

/** Longest reason kept with an override. */
export const MAX_OVERRIDE_REASON_CHARS = 500;
/** Most overrides kept with one message. */
export const MAX_OVERRIDES = 20;

/**
 * A stored override as the chat keeps it: no values, no offsets.
 *
 * @param {Object} override
 * @returns {Object|null}
 */
export function storableOverride(override) {
  if (!override || typeof override !== 'object') return null;
  if (typeof override.guardrailId !== 'string' || !override.guardrailId) return null;
  const kinds = {};
  for (const [kind, count] of Object.entries(override.kinds || {}).slice(0, 20)) {
    if (/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(kind) && Number.isInteger(count) && count > 0) {
      kinds[kind] = Math.min(count, 10000);
    }
  }
  return {
    guardrailId: override.guardrailId.slice(0, 64),
    name: typeof override.name === 'string' ? override.name.slice(0, 200) : override.guardrailId,
    action: override.action === 'block' ? 'block' : 'warn',
    kinds,
    ...(typeof override.reason === 'string' && override.reason.trim()
      ? { reason: override.reason.trim().slice(0, MAX_OVERRIDE_REASON_CHARS) }
      : {}),
    at: typeof override.at === 'string' ? override.at.slice(0, 40) : new Date().toISOString()
  };
}

/**
 * The overrides a message may carry, in their stored form.
 *
 * @param {*} list
 * @returns {Object[]}
 */
export function storableOverrides(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_OVERRIDES).map(storableOverride).filter(Boolean);
}
