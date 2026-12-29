// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Stopping a run: the side effect of the owner's stop
 * (`POST /api/runs/{runId}/human-events`, `kind: 'stop'`) and of an admin's
 * audited stop (`POST /api/admin/runs/{runId}/_cancel`).
 *
 * {@link stopRun} aborts what the run is doing right now: a chat run's model
 * call (and a workflow it launched), or a workflow or agent execution on the
 * engine. {@link cancelRunTree} also ends the stored job of the run and of
 * every run it started (`parentRunId`) that waits or runs on the run service:
 * a queued or waiting one is settled as cancelled and its host told, a running
 * one gets the stop marker and stops at its next step on whichever process
 * holds it (#3782).
 *
 * @module services/run/stopRun
 */
import runLog from '../loop/RunLog.js';
import { getStreamRun } from '../loop/RunStream.js';
import { getExecutionRegistry } from '../workflow/ExecutionRegistry.js';
import { getWorkflowEngineV2 } from '../workflow/v2/engine.js';
import { WorkflowStatus } from '../workflow/StateManager.js';
import { abortChatRequest } from '../../sse.js';
import { cancelChatWorkflow } from '../../tools/workflowRunner.js';
import logger from '../../utils/logger.js';
import { getRunExecutor } from './jobs/RunExecutor.js';
import { isFinalState } from './jobs/lease.js';
import { stopBackgroundRun } from '../delegation/background.js';

const COMPONENT = 'StopRun';

/** The most runs one stop reaches below the run it names (a guard against a loop in the records). */
export const MAX_TREE_RUNS = 500;

/** The states of a workflow or agent execution that has ended: a stop finds nothing to stop. */
const ENDED_EXECUTION = new Set([
  WorkflowStatus.COMPLETED,
  WorkflowStatus.CANCELLED,
  WorkflowStatus.FAILED
]);

/**
 * Abort what a run is doing right now. A chat run aborts its active model call
 * (and any workflow it launched); a workflow or agent run is cancelled on the
 * engine.
 *
 * Abortable chat work is keyed by chat id, so the side effect is applied only
 * when the addressed run is the one currently producing on that chat: a run
 * that already ended, or that is no longer the run bound to the chat's stream,
 * records the event without aborting a newer turn of the same chat.
 *
 * A workflow or agent execution that has ended (completed, cancelled or
 * failed) is left as it is: nothing was stopped, and a failed one keeps its
 * state.
 *
 * @param {string} runId
 * @param {Object|null} meta - The run's record (`kind`, `refs`)
 * @param {Object} cause - Why and by whom (`services/chat/abortCause.js`)
 * @param {Object} [options]
 * @param {string} [options.reason='user_stop'] - The reason the engine records for a workflow
 * @param {{getState: Function, cancelAnywhere: Function}} [options.engine] - Default: the
 *   workflow engine
 * @returns {Promise<string|null>} What was stopped: `chat_aborted`, `execution_cancelled`,
 *   `execution_cancel_relayed`, `sub_agent_stopped` (a sub-agent that works in the
 *   background), or null for nothing
 */
export async function stopRun(runId, meta, cause, { reason = 'user_stop', engine } = {}) {
  const refs = runLog.getRunMeta(runId)?.refs || meta?.refs || {};
  if (meta?.kind === 'chat' && refs.chatId) {
    if (await runLog.hasEnded(runId)) return null;
    const bound = getStreamRun(refs.chatId);
    if (bound && bound.runId !== runId) return null;
    abortChatRequest(refs.chatId, cause);
    await cancelChatWorkflow(refs.chatId);
    return 'chat_aborted';
  }
  if (meta?.kind === 'subagent') {
    // A sub-agent that waits for nobody is stopped by itself, and its record
    // says who stopped it. One the answer waits for ends with that answer.
    const admin = cause?.actor?.type === 'admin';
    return (await stopBackgroundRun(runId, { admin })) ? 'sub_agent_stopped' : null;
  }
  // The registry read is async now that execution records live in the shared
  // `runs` namespace instead of a per-worker Map. Left inside the `||` chain
  // unawaited it would be a promise — always truthy — and every chat run
  // would try to cancel a workflow. `||` still short-circuits, so a run the
  // metadata already identifies never pays for the read.
  const targetsExecution =
    meta?.kind === 'workflow' ||
    meta?.kind === 'agent' ||
    Boolean(await getExecutionRegistry().get(runId));
  if (targetsExecution) {
    try {
      const workflows = engine || getWorkflowEngineV2();
      const current = await workflows.getState(runId);
      if (!current || ENDED_EXECUTION.has(current.status)) return null;
      // The execution may run in another process: the engine asks its holder to stop.
      const state = await workflows.cancelAnywhere(runId, reason);
      return state?.cancelRelayed ? 'execution_cancel_relayed' : 'execution_cancelled';
    } catch (err) {
      if (err.code === 'EXECUTION_NOT_FOUND') return null;
      throw err;
    }
  }
  logger.debug('human/event stop recorded without an abortable target', {
    component: COMPONENT,
    runId,
    kind: meta?.kind || null
  });
  return null;
}

/**
 * The runs on the run service below `runId` that have not ended: every
 * admission entry whose `parentRunId` leads to it, depth first.
 *
 * @param {string} runId
 * @param {import('./jobs/admission.js').Admission} admission
 * @returns {Promise<string[]>}
 */
export async function activeDescendants(runId, admission) {
  const { quotas } = await admission.snapshot();
  const childrenOf = new Map();
  for (const quota of quotas) {
    for (const entry of quota.entries) {
      if (typeof entry.parentRunId !== 'string' || !entry.parentRunId) continue;
      const list = childrenOf.get(entry.parentRunId) || [];
      list.push(entry.runId);
      childrenOf.set(entry.parentRunId, list);
    }
  }
  const found = [];
  const seen = new Set([runId]);
  const stack = [...(childrenOf.get(runId) || [])];
  while (stack.length > 0 && found.length < MAX_TREE_RUNS) {
    const next = stack.pop();
    if (seen.has(next)) continue;
    seen.add(next);
    found.push(next);
    stack.push(...(childrenOf.get(next) || []));
  }
  return found;
}

/**
 * End the stored job of one run: a queued or waiting job is settled as
 * cancelled and its host is told (the chat's question gets its answer, the
 * scheduled run is closed), a running one is asked to stop at its next step.
 *
 * @param {string} runId
 * @param {Object} executor - The run executor
 * @param {Object} options
 * @param {'owner'|'admin'|'system'} options.by
 * @param {string} options.message - What the host records for a run that had not started
 * @returns {Promise<{state: string|null, settled?: boolean, stopRequested?: boolean}|null>}
 *   Null when the run has no job
 */
export async function cancelJob(runId, executor, { by, message }) {
  let job = null;
  try {
    job = await executor.store.read(runId);
  } catch {
    job = null;
  }
  if (!job) return null;
  if (isFinalState(job.state)) return { state: job.state };
  const result = await executor.cancel(runId, { by, code: 'CANCELLED' });
  if (result?.settled && job.head) {
    // The job ended before its host ran it: the host records the end.
    try {
      await executor
        .recipeFor(job.head)
        ?.onEnded?.(job.head, { state: 'cancelled', code: 'CANCELLED', message });
    } catch (error) {
      logger.warn('The host of a stopped run could not record its end', {
        component: COMPONENT,
        runId,
        error: error.message
      });
    }
  }
  return result;
}

/**
 * Stop a run and every run it started that waits or runs on the run service.
 *
 * @param {string} runId
 * @param {Object|null} meta - The run's record (`kind`, `refs`), or what its job says of it
 *   when the run has no record (one that has not started, or that ended without one)
 * @param {Object} cause - Why and by whom (`services/chat/abortCause.js`)
 * @param {Object} [options]
 * @param {boolean} [options.ledger=false] - Whether `meta` is the run's ledger record rather
 *   than one built from its job. Only a caller that read the ledger passes true: a chat run
 *   taken for recorded while its job has ended would get `stopRun`'s abort, which is keyed
 *   by the chat and so reaches whatever turn the chat runs now
 * @param {'owner'|'admin'|'system'} [options.by='admin']
 * @param {Object} [options.executor] - Default: this process's run executor
 * @param {string} [options.reason] - For a workflow (`stopRun`)
 * @param {Object} [options.engine] - The workflow engine (`stopRun`)
 * @returns {Promise<{effect: string|null, job: Object|null, children: Array<{runId: string,
 *   effect: string|null, job: Object|null}>, stoppedSomething: boolean}>}
 */
export async function cancelRunTree(
  runId,
  meta,
  cause,
  { by = 'admin', executor = getRunExecutor(), reason, engine, ledger = false } = {}
) {
  const message =
    by === 'admin'
      ? 'An administrator stopped this run before it started.'
      : 'The run was stopped before it started.';
  const one = async (id, record, hasRecord) => {
    let job = null;
    if (executor) {
      try {
        job = await cancelJob(id, executor, { by, message });
      } catch (error) {
        logger.warn('The job of a run could not be stopped', {
          component: COMPONENT,
          runId: id,
          error: error.code || error.message
        });
      }
    }
    // A job that waited to start ran nothing that could be aborted. A chat
    // job that ended without a record of its run (refused, or stopped while
    // queued) has nothing left to abort either: a chat's abort is keyed by the
    // chat, not the run, so it would reach whatever the chat runs now, and
    // `stopRun` cannot tell that apart without a record. A chat run that has
    // a record is left to `stopRun`, which reads whether it ended and whether
    // it is the run bound to the chat's stream: its job may be final while it
    // still runs (a turn that paused for an approval settles its job, and the
    // answer then runs in memory under the same run id). A workflow or agent
    // run is stopped by its execution, which `stopRun` reads itself.
    const ended =
      job?.settled === true ||
      (record?.kind === 'chat' && !hasRecord && isFinalState(job?.state ?? null));
    const started = !ended;
    const effect = started ? await stopRun(id, record, cause, { reason, engine }) : null;
    return { runId: id, effect, job };
  };
  const self = await one(runId, meta, ledger);
  const children = [];
  if (executor) {
    let below = [];
    try {
      below = await activeDescendants(runId, executor.admission);
    } catch (error) {
      logger.warn('The runs a run started could not be listed; only the run is stopped', {
        component: COMPONENT,
        runId,
        error: error.message
      });
    }
    for (const childId of below) {
      const record = await runLog.resolveRunMeta(childId).catch(() => null);
      children.push(await one(childId, record, Boolean(record)));
    }
  }
  const stopped = item =>
    Boolean(item.effect) ||
    item.job?.settled === true ||
    item.job?.stopRequested === true ||
    item.job?.state === 'running';
  return {
    effect: self.effect,
    job: self.job,
    children,
    stoppedSomething: stopped(self) || children.some(stopped)
  };
}
