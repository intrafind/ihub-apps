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
  windowDays: 30,
  checkTasks: Object.freeze([])
});

/** The bounds of the learning settings. */
export const AGENT_LEARNING_LIMITS = Object.freeze({
  minRunsMin: 2,
  minRunsMax: 20,
  windowDaysMin: 1,
  windowDaysMax: 365,
  /** Characters of the text of one lesson. */
  lessonChars: 500,
  /** Check tasks an owner writes, which every check of a lesson answers too. */
  checkTasksMax: 3,
  /** Characters of the request of a check task. */
  checkTaskChars: 2000,
  /** Characters of what a good answer to a check task does. */
  checkExpectChars: 500
});

/**
 * The learning settings of an agent with every default filled in.
 *
 * @param {Object|null|undefined} content - The agent's content.
 * @returns {{enabled: boolean, minRuns: number, windowDays: number,
 *   checkTasks: Array<{request: string, expect: string}>}}
 */
export function learningOf(content) {
  const learning = content?.learning || {};
  return {
    checkTasks: checkTasksOf(learning.checkTasks),
    enabled: learning.enabled === true,
    minRuns: Number.isInteger(learning.minRuns) ? learning.minRuns : DEFAULT_AGENT_LEARNING.minRuns,
    windowDays: Number.isInteger(learning.windowDays)
      ? learning.windowDays
      : DEFAULT_AGENT_LEARNING.windowDays
  };
}

/**
 * The check tasks of the learning settings: the owner's own requests, each
 * with what a good answer does, which every check of a lesson answers with
 * and without the lesson besides the agent's earlier runs.
 *
 * @param {unknown} tasks
 * @returns {Array<{request: string, expect: string}>}
 */
export function checkTasksOf(tasks) {
  if (!Array.isArray(tasks)) return [];
  return tasks
    .filter(task => typeof task?.request === 'string' && task.request.trim())
    .slice(0, AGENT_LEARNING_LIMITS.checkTasksMax)
    .map(task => ({
      request: task.request.trim().slice(0, AGENT_LEARNING_LIMITS.checkTaskChars),
      expect:
        typeof task.expect === 'string'
          ? task.expect.trim().slice(0, AGENT_LEARNING_LIMITS.checkExpectChars)
          : ''
    }));
}
