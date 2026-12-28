// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which steps of a workflow may run a second time without a person's word,
 * and when a failed one is worth another try (#4657).
 *
 * @module services/workflow/v2/repeat
 */
import { isReadOnlyKind } from './steps/index.js';
import { BUILT_IN_ACTIONS } from './steps/ActionStep.js';

/** Tools of an Agent step that only read and belong to iHub itself. */
const READING_TOOLS = Object.freeze(['web-search']);

/** The waits before each new try of a step whose model or source was busy. */
export const BUSY_RETRY_DELAYS_MS = Object.freeze([15_000, 60_000]);

/** The codes of a failure that passes by itself: too many requests, no connection. */
const BUSY_CODES = new Set(['RATE_LIMITED', 'NETWORK', 'SERVICE_UNAVAILABLE', 'OVERLOADED']);

/** The HTTP states of the same. */
const BUSY_STATUS = new Set([429, 502, 503]);

/**
 * Whether running a step again changes nothing outside the run: a read-only
 * kind, a result written from the run's own values, a model call without
 * tools or with web search only. An Agent step of a run whose model may
 * change its plan is not one, and neither is one with skills or integrations.
 *
 * @param {Object|null|undefined} step - The step's definition.
 * @param {Object} [options]
 * @param {boolean} [options.planned] - A planned agent's run.
 * @param {ReadonlySet<string>} [options.readActions] - The actions
 *   (`integration:action`) known to only read.
 * @returns {boolean}
 */
export function isRepeatableStep(step, { planned = false, readActions = null } = {}) {
  if (!step) return false;
  if (isReadOnlyKind(step.kind) || step.kind === 'write-result') return true;
  if (step.kind === 'action') {
    // An action is written as `jira:search` or `jira.search`.
    const action = String(step.action || '').replace(/[:.]/, ':');
    return BUILT_IN_ACTIONS.includes(step.action) || readActions?.has(action) === true;
  }
  if (step.kind !== 'agent-step' || planned) return false;
  if (step.skills?.length > 0) return false;
  return (step.tools || []).every(tool => READING_TOOLS.includes(tool));
}

/**
 * Whether a step failed because its model or source was busy or could not be
 * reached for a moment. A step or model that ran out of time is not: the same
 * work would take as long again.
 *
 * @param {{code?: string, providerCode?: string, status?: number}|null|undefined} error
 * @returns {boolean}
 */
export function isBusyError(error) {
  // A name that does not resolve is a wrong address, not a busy system.
  if (!error || error.providerCode === 'DNS') return false;
  return (
    BUSY_CODES.has(error.code) ||
    BUSY_CODES.has(error.providerCode) ||
    BUSY_STATUS.has(error.status)
  );
}

const WAIT_MESSAGES = Object.freeze({
  en: (seconds, number, total) =>
    `The model or service is busy. Trying again in ${seconds} seconds (${number} of ${total}).`,
  de: (seconds, number, total) =>
    `Das Modell oder der Dienst ist ausgelastet. Neuer Versuch in ${seconds} Sekunden (${number} von ${total}).`
});

/** What the run page says while a step waits for its next try. */
export function waitMessage(delayMs, number, total, language = 'en') {
  const say = Object.hasOwn(WAIT_MESSAGES, language) ? WAIT_MESSAGES[language] : WAIT_MESSAGES.en;
  return say(Math.round(delayMs / 1000), number, total);
}

/**
 * Wait, or return early when the run is stopped.
 *
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function pauseFor(ms, signal) {
  return new Promise(resolve => {
    if (signal?.aborted) return resolve();
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', done);
      resolve();
    };
    timer = setTimeout(done, ms);
    signal?.addEventListener?.('abort', done, { once: true });
  });
}
