// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which step of a workflow the events of a run belong to.
 *
 * The steps of a workflow run write into one ledger, and steps can run side
 * by side: without a mark, nothing tells whose tool call an event is. The run
 * service runs a step's model work inside this scope, and `RunLog.append`
 * puts the scope's `segment` and `stepId` on the events of that run. A chat
 * turn has no scope, and its events carry neither.
 *
 * @module services/loop/segmentScope
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';

const scope = new AsyncLocalStorage();

/** The events that say what a step did: only these carry the mark. */
const MARKED_EVENTS = new Set([
  RUN_LOG_EVENTS.SEGMENT_START,
  RUN_LOG_EVENTS.MESSAGE_ASSISTANT,
  RUN_LOG_EVENTS.TOOL_CALL,
  RUN_LOG_EVENTS.TOOL_RESULT,
  RUN_LOG_EVENTS.SOURCES_ADDED,
  RUN_LOG_EVENTS.CONTEXT_COMPACTION,
  RUN_LOG_EVENTS.ERROR
]);

/**
 * Run `fn` as the work of one step.
 *
 * @param {{runId: string, segment: string, stepId: string}} step
 * @param {() => T} fn
 * @returns {T}
 * @template T
 */
export function withSegment(step, fn) {
  return scope.run(step, fn);
}

/**
 * The data of an event with the step it belongs to, or the data as it is: a
 * run started inside the step (a sub-agent) has a ledger of its own.
 *
 * @param {string} runId
 * @param {string} type
 * @param {Object} data
 * @returns {Object}
 */
export function markSegment(runId, type, data) {
  const current = scope.getStore();
  if (!current || current.runId !== runId || !MARKED_EVENTS.has(type)) return data;
  return { segment: current.segment, stepId: current.stepId, ...data };
}
