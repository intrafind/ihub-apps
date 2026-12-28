// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What this process knows of the sub-agents of `delegate` calls (#3196): how
 * each call ended, for its `tool/completed` frame, and which children work now
 * under a run, for the Notifications page.
 *
 * Kept apart from `childRun.js` so the chat's tool seams and the activity
 * list can read it without loading the run service.
 *
 * @module services/delegation/childOutcomes
 */

/** Calls whose outcome is kept; the oldest is forgotten first. */
const MAX_OUTCOMES = 500;

/** Parent runs whose working children are kept; the oldest is forgotten first. */
const MAX_PARENTS = 5000;

/** How each call ended, by the child's run id. */
const outcomes = new Map();
/** Per parent run: its children working now, by run id. */
const runningByParent = new Map();

/** Forget everything. Tests only. */
export function _resetChildOutcomes() {
  outcomes.clear();
  runningByParent.clear();
}

/**
 * Record how a call ended.
 *
 * @param {string} childRunId - the run id the call gave its child
 * @param {{state: string, report?: Object, openQuestions?: number, refusal?: Object,
 *   tokens?: {inputTokens: number, outputTokens: number}}} outcome
 */
export function recordOutcome(childRunId, outcome) {
  if (outcomes.size >= MAX_OUTCOMES && !outcomes.has(childRunId)) {
    outcomes.delete(outcomes.keys().next().value);
  }
  outcomes.set(childRunId, outcome);
}

/**
 * How the call that gave this child its run id ended, as its `tool/completed`
 * frame says it: `{ state, report?, openQuestions?, refusal?, tokens? }`, or null
 * for a call that has not ended in this process.
 *
 * @param {string} childRunId
 * @returns {Object|null}
 */
export function childOutcomeOf(childRunId) {
  return outcomes.get(childRunId) || null;
}

/**
 * Mark a child as working under its parent.
 *
 * @param {string} parentRunId
 * @param {{runId: string, title: string, startedAt: string}} child
 * @returns {Function} unmarks it
 */
export function markRunning(parentRunId, child) {
  let children = runningByParent.get(parentRunId);
  if (!children) {
    if (runningByParent.size >= MAX_PARENTS) {
      runningByParent.delete(runningByParent.keys().next().value);
    }
    children = new Map();
    runningByParent.set(parentRunId, children);
  }
  children.set(child.runId, { ...child });
  return () => {
    children.delete(child.runId);
    if (children.size === 0 && runningByParent.get(parentRunId) === children) {
      runningByParent.delete(parentRunId);
    }
  };
}

/**
 * The children of a run that work now in this process, oldest first: what the
 * Notifications page lists under their parent.
 *
 * @param {string} parentRunId
 * @returns {Array<{runId: string, title: string, startedAt: string}>}
 */
export function runningSubAgentsOf(parentRunId) {
  const children = runningByParent.get(parentRunId);
  return children ? [...children.values()].map(child => ({ ...child })) : [];
}
