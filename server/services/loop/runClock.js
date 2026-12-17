// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The wall-clock deadline of a run that stands still while a person answers.
 *
 * The agent loop's `maxWallClockMs` is a timer. A sub-agent that waits for
 * the person in its parent's chat (an approval, a question) must not use up
 * its own minutes or its parent's while it waits: whoever waits calls
 * {@link suspendRunClocks} with the runs concerned, and gets the function
 * that starts them again.
 *
 * A clock counts how many waits hold it, so two sub-agents of one parent that
 * wait at the same time keep the parent's clock stopped until both answered.
 *
 * @module services/loop/runClock
 */

/** The live deadlines, by run id. */
const clocks = new Map();

/**
 * A deadline that can be paused.
 *
 * @param {number} ms - the time the run has
 * @param {() => void} onExpire - called once when the time is up
 * @returns {{pause: () => void, resume: () => void, clear: () => void, remainingMs: () => number}}
 */
export function createDeadline(ms, onExpire) {
  let remaining = ms;
  let startedAt = Date.now();
  let timer = null;
  let holds = 0;
  let done = false;
  const arm = () => {
    startedAt = Date.now();
    // Not unref'd: while a call is in flight this timer is what ends the run.
    timer = setTimeout(() => {
      done = true;
      timer = null;
      onExpire();
    }, remaining);
  };
  arm();
  return {
    pause() {
      if (done || holds++ > 0 || !timer) return;
      clearTimeout(timer);
      timer = null;
      remaining = Math.max(0, remaining - (Date.now() - startedAt));
    },
    resume() {
      if (done || holds === 0) return;
      holds -= 1;
      if (holds === 0 && !timer) arm();
    },
    clear() {
      done = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    remainingMs() {
      if (done) return 0;
      return timer ? Math.max(0, remaining - (Date.now() - startedAt)) : remaining;
    }
  };
}

/**
 * Register a run's deadline, so a wait can stop it.
 *
 * @param {string} runId
 * @param {ReturnType<typeof createDeadline>} deadline
 * @returns {() => void} unregister
 */
export function registerRunClock(runId, deadline) {
  if (!runId || !deadline) return () => {};
  const key = String(runId);
  let set = clocks.get(key);
  if (!set) {
    set = new Set();
    clocks.set(key, set);
  }
  set.add(deadline);
  return () => {
    const current = clocks.get(key);
    if (!current) return;
    current.delete(deadline);
    if (current.size === 0) clocks.delete(key);
  };
}

/**
 * Stop the deadlines of the given runs while a person is asked.
 *
 * @param {Array<string|null|undefined>} runIds
 * @returns {() => void} start them again; calling it twice does nothing more
 */
export function suspendRunClocks(runIds) {
  const held = [];
  for (const runId of new Set((runIds || []).filter(Boolean).map(String))) {
    for (const deadline of clocks.get(runId) || []) {
      deadline.pause();
      held.push(deadline);
    }
  }
  let resumed = false;
  return () => {
    if (resumed) return;
    resumed = true;
    for (const deadline of held) deadline.resume();
  };
}

/** Whether a run has a registered deadline. Tests only. */
export function _hasRunClock(runId) {
  return clocks.has(String(runId));
}
