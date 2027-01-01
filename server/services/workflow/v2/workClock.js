// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The longest time a run may take (`config.maxExecutionTime`): only the time
 * the run works counts, not the time it waits for a person. Each segment of a
 * run has its own clock, which starts with what the earlier ones took.
 *
 * @module services/workflow/v2/workClock
 */

/** The code of a run that took longer than it may. */
export const TIME_LIMIT_CODE = 'WORKFLOW_TIME_LIMIT';

/**
 * @param {Object} params
 * @param {number} [params.limitMs] - The limit of the workflow; none without it.
 * @param {number} [params.spentMs=0] - What earlier segments took.
 * @param {() => number} [params.now]
 * @returns {{spent: () => number, signal: AbortSignal|null, stop: () => void}} `signal` aborts
 *   with an error of {@link TIME_LIMIT_CODE} when the time is used up.
 */
export function startWorkClock({ limitMs, spentMs = 0, now = Date.now } = {}) {
  const startedAt = now();
  const spent = () => spentMs + Math.max(0, now() - startedAt);
  if (!Number.isFinite(limitMs) || limitMs <= 0) return { spent, signal: null, stop: () => {} };
  const limit = new AbortController();
  const timer = setTimeout(
    () => {
      const seconds = Math.round(limitMs / 1000);
      const error = new Error(`The run took longer than its time limit of ${seconds} seconds`);
      limit.abort(Object.assign(error, { code: TIME_LIMIT_CODE }));
    },
    Math.max(0, limitMs - spentMs)
  );
  timer.unref?.();
  return { spent, signal: limit.signal, stop: () => clearTimeout(timer) };
}
