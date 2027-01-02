// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The sub-agent a `delegate` call stands for, as its chat row shows it: the
 * `child` of `tool/started` and `tool/completed`, and of the run log's
 * `tool.call` and `tool.result`, so a chat rebuilt from the log shows the
 * same row the live stream did.
 *
 * @module services/delegation/childRows
 */
import { isDelegateTool } from './delegateToolIds.js';
import { childRunIdOf, titleOfTask } from './childRunIds.js';
import { childOutcomeOf } from './childOutcomes.js';

function callIdOf(info) {
  return String(info.call?.id || (info.call?.index ?? '0'));
}

/**
 * A `delegate` call's sub-agent as the call starts it, or `null` for any
 * other call, or a call outside a run.
 * @param {string|null|undefined} runId - the parent run
 * @param {{toolDef?:Object, call?:Object, args?:Object}} info - the call
 * @returns {{runId:string, title:string, state:'running'}|null}
 */
export function startedChildOf(runId, info) {
  if (!runId || !isDelegateTool(info?.toolDef)) return null;
  return {
    runId: childRunIdOf(runId, callIdOf(info)),
    title: titleOfTask(info.args?.task),
    state: 'running'
  };
}

/**
 * A `delegate` call's sub-agent as it ended (`childOutcomes.js`). A call
 * that failed before its outcome was recorded ended `failed`.
 * @param {string|null|undefined} runId - the parent run
 * @param {{toolDef?:Object, call?:Object, args?:Object}} info - the call
 * @returns {Object|null}
 */
export function endedChildOf(runId, info) {
  const started = startedChildOf(runId, info);
  if (!started) return null;
  const outcome = childOutcomeOf(started.runId) || { state: 'failed', reason: 'error' };
  return {
    runId: started.runId,
    title: started.title,
    state: outcome.state,
    ...(outcome.reason ? { reason: outcome.reason } : {}),
    ...(outcome.report ? { report: { ...outcome.report } } : {}),
    ...(Number.isInteger(outcome.openQuestions) ? { openQuestions: outcome.openQuestions } : {}),
    ...(outcome.unanswered > 0 ? { unanswered: outcome.unanswered } : {}),
    ...(outcome.tokens ? { tokens: { ...outcome.tokens } } : {}),
    ...(outcome.refusal ? { refusal: { ...outcome.refusal } } : {})
  };
}
