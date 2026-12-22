// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Agents that learn from their runs (feature `agentLearning`): the names and
 * limits the server and the client share.
 *
 * A background job reads the runs of an agent whose owner turned learning on,
 * and keeps candidate lessons. A candidate becomes a proposal only when it
 * was seen in enough different runs within the window, or once when it is
 * critical. The owner approves, edits or rejects every proposal; nothing
 * changes the agent without them.
 *
 * @module shared/agentLearning
 */

/** The feature that turns the learning job on for the platform. */
export const AGENT_LEARNING_FEATURE = 'agentLearning';

/** What a lesson changes when it is approved. */
export const LESSON_KINDS = Object.freeze(['instruction', 'memory']);

/**
 * Where a lesson stands: `candidate` (counted, not shown as a proposal yet),
 * `proposed` (waits for the owner), `approved`, `rejected`.
 */
export const LESSON_STATUSES = Object.freeze(['candidate', 'proposed', 'approved', 'rejected']);

/** The learning settings of a new agent: off until its owner turns it on. */
export const DEFAULT_AGENT_LEARNING = Object.freeze({
  enabled: false,
  minRuns: 3,
  windowDays: 30
});

/** The bounds of the learning settings. */
export const AGENT_LEARNING_LIMITS = Object.freeze({
  minRunsMin: 2,
  minRunsMax: 20,
  windowDaysMin: 1,
  windowDaysMax: 365,
  /** Characters of the text of one lesson. */
  lessonChars: 500
});

/**
 * The learning settings of an agent with every default filled in.
 *
 * @param {Object|null|undefined} content - The agent's content.
 * @returns {{enabled: boolean, minRuns: number, windowDays: number}}
 */
export function learningOf(content) {
  const learning = content?.learning || {};
  return {
    enabled: learning.enabled === true,
    minRuns: Number.isInteger(learning.minRuns) ? learning.minRuns : DEFAULT_AGENT_LEARNING.minRuns,
    windowDays: Number.isInteger(learning.windowDays)
      ? learning.windowDays
      : DEFAULT_AGENT_LEARNING.windowDays
  };
}
