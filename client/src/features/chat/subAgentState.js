// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where the sub-agents of an answer stand (#3196), from the rows of its
 * activity (`buildToolActivity`: a row of kind `delegate` carries the `child`
 * the server sent). The state is the server's word; this module only maps it
 * onto the badge states of `RunStateBadge` and counts.
 *
 * @module features/chat/subAgentState
 */

/** The badge state of each state the server sends for a sub-agent (`child.state`). */
export const SUB_AGENT_BADGE_STATES = Object.freeze({
  running: 'running',
  completed: 'done',
  // It used up a limit: it stopped before it finished, and its report says so.
  rounds: 'stopped',
  tokens: 'stopped',
  time: 'stopped',
  stopped: 'stopped',
  failed: 'failed',
  refused: 'blocked',
  // It goes on after the answer (`delegate` with `background: true`): its
  // report comes back to the chat later. Not running in this answer.
  background: 'scheduled'
});

/**
 * The badge state of a sub-agent row. A running sub-agent whose question or
 * approval waits for the person (`child.waiting`, from its paused run) is
 * `waiting`.
 *
 * @param {Object|null} child - `item.child` of a `delegate` row
 * @returns {string} one of `RUN_STATES`, or the server's state when it is not known
 */
export function subAgentStateOf(child) {
  const state = child?.state || 'running';
  if (state === 'running' && child?.waiting) return 'waiting';
  return Object.hasOwn(SUB_AGENT_BADGE_STATES, state) ? SUB_AGENT_BADGE_STATES[state] : state;
}

/**
 * The sub-agent rows of an activity.
 *
 * @param {{items?: Object[]}|null} activity
 * @returns {Object[]}
 */
export function subAgentItemsOf(activity) {
  return (activity?.items || []).filter(item => item?.kind === 'delegate' && item.child);
}

/**
 * How many sub-agents are in each badge state, and in all.
 *
 * @param {Object[]} items - `delegate` rows
 * @returns {{total: number, running: number, waiting: number, done: number,
 *   stopped: number, failed: number, blocked: number, scheduled: number}} `scheduled`
 *   counts the ones that continue in the background
 */
export function subAgentCounts(items) {
  const counts = {
    total: 0,
    running: 0,
    waiting: 0,
    done: 0,
    stopped: 0,
    failed: 0,
    blocked: 0,
    scheduled: 0
  };
  for (const item of items || []) {
    counts.total += 1;
    const state = subAgentStateOf(item.child);
    if (Object.hasOwn(counts, state)) counts[state] += 1;
  }
  return counts;
}

/**
 * The sub-agents a stop of the answer stops: those still running or waiting.
 *
 * @param {{items?: Object[]}|null} activity
 * @returns {number}
 */
export function activeSubAgentCount(activity) {
  const counts = subAgentCounts(subAgentItemsOf(activity));
  return counts.running + counts.waiting;
}

/**
 * Mark the rows whose sub-agent waits for the person: its run is paused on
 * the chat's stream (a question or an approval, `run/paused`).
 *
 * @param {{items?: Object[]}|null} activity
 * @param {Object[]} childRuns - runs of the stream whose `parentRunId` is the answer's
 * @returns {{items?: Object[]}|null} the same activity when nothing waits
 */
export function withWaitingSubAgents(activity, childRuns) {
  const paused = new Set(
    (childRuns || []).filter(run => run?.status === 'paused').map(run => run.runId)
  );
  if (!activity?.items?.length || paused.size === 0) return activity;
  let changed = false;
  const items = activity.items.map(item => {
    if (item?.kind !== 'delegate' || !item.child || !paused.has(item.child.runId)) return item;
    changed = true;
    return { ...item, child: { ...item.child, waiting: true } };
  });
  return changed ? { ...activity, items } : activity;
}
