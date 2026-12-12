// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where a run stands, in one shape for every run (#3777): the fields
 * `GET /api/runs/{runId}` adds to the run's record, and the `activeRun` of a
 * chat in the chat list.
 *
 * - `state`: `queued`, `running`, `waiting`, `done`, `failed` or `cancelled`
 *   (`run/jobs/lease.js`, `JOB_STATES`), or `needs_attention`: the run ended at
 *   a call whose outcome is unknown and its owner has not chosen yet what to do
 *   (`services/run/needsAttention.js`). A run that is a stored job takes its
 *   state from the job, except a job that ended because its turn paused: that
 *   run waits, or runs again under its id, as its ledger says; any other run
 *   (an in-memory chat turn, a workflow, an API call) from its ledger.
 * - `attempt`: how often the job was started (0 while it waits for its first
 *   start); a run without a job ran once.
 * - `parentRunId`: the run that started this one, or null.
 * - `needs[]`: what the job waits for before it can go on; empty for a run
 *   without a job.
 * - `endReason`: why the run ended, as a code (`DONE`, `PAUSED`, `ABORTED`,
 *   `SUPERSEDED`, `INTERRUPTED`, `PRINCIPAL_DELETED`, …), or null while it has
 *   not ended. The client translates the code; it never infers one.
 * - `stalled: true` (only then present): a running job whose holder missed
 *   two heartbeats ({@link STALLED_HEARTBEATS}); it is taken over once its
 *   heartbeat stood still for `takeoverMs`.
 * - `cancelRequested: true` (only then present): a stop was requested for a
 *   job that has not ended; its holder ends it at its next step.
 *
 * Nothing here decides anything: the job store and the chat's run claim
 * decide, this only reports what they say.
 *
 * @module services/run/runState
 */
import logger from '../../utils/logger.js';
import { runLimitSettings } from './limits.js';
import { getRunSummaryRepository } from '../runtime/RunSummaryRepository.js';

const COMPONENT = 'runState';

/** How a ledger status reads as a run state. */
const LEDGER_STATES = Object.freeze({
  running: 'running',
  paused: 'waiting',
  completed: 'done',
  aborted: 'cancelled',
  error: 'failed',
  budget_exhausted: 'failed'
});

/** The end code of an ended ledger status (the codes a chat turn's job ends with). */
const LEDGER_END_REASONS = Object.freeze({
  paused: 'PAUSED',
  completed: 'DONE',
  aborted: 'ABORTED',
  error: 'RUN_FAILED',
  budget_exhausted: 'BUDGET_EXHAUSTED'
});

/** The run state of a ledger status, or null for one this module does not know. */
export function stateOfLedgerStatus(status) {
  return LEDGER_STATES[status] ?? null;
}

/**
 * The job of a run as the job store reads it, or null (no job, or none can be
 * read). The store is the run executor's, the one that writes the jobs.
 *
 * @param {string} runId
 * @param {Object} [options]
 * @param {Object} [options.jobs] - `{ isJobRunId, read }`; default the executor's job store
 * @returns {Promise<Object|null>}
 */
export async function readRunJob(runId, { jobs } = {}) {
  return readJob(runId, { jobs });
}

async function readJob(runId, { jobs }) {
  try {
    const store = jobs ?? (await defaultJobs());
    if (!store || !store.isJobRunId(runId)) return null;
    const job = await store.read(runId);
    return job && !job.headMissing ? job : null;
  } catch (error) {
    logger.warn('The job of a run could not be read', {
      component: COMPONENT,
      runId,
      error: error.code || error.message
    });
    return null;
  }
}

async function defaultJobs() {
  const [{ getJobStore, isJobRunId }, { getRunExecutor }] = await Promise.all([
    import('./jobs/JobStore.js'),
    import('./jobs/RunExecutor.js')
  ]);
  let store;
  try {
    store = getRunExecutor()?.store ?? getJobStore();
  } catch {
    return null;
  }
  return { isJobRunId, read: runId => store.read(runId) };
}

async function readSummary(runId, { summaries }) {
  try {
    return (await (summaries ?? getRunSummaryRepository()).get(runId)) || null;
  } catch (error) {
    logger.warn('The summary of a run could not be read', {
      component: COMPONENT,
      runId,
      error: error.message
    });
    return null;
  }
}

/** The `needs[]` of a job's epoch, as stored (labelled by the server). */
function needsOf(latest) {
  return Array.isArray(latest?.needs) ? latest.needs : [];
}

/** Heartbeats a running job may miss before it reads as `stalled`. */
export const STALLED_HEARTBEATS = 2;

/** The heartbeat interval of the installation (`platform.runs.heartbeatMs`). */
function heartbeatMsOf() {
  try {
    return runLimitSettings().heartbeatMs || 45_000;
  } catch {
    return 45_000;
  }
}

/**
 * Whether a running job's holder missed {@link STALLED_HEARTBEATS} heartbeats.
 *
 * @param {Object} job - `JobStore.read`
 * @param {Object} [options]
 * @param {number} [options.now]
 * @param {number} [options.heartbeatMs]
 * @returns {boolean}
 */
export function isJobStalled(job, { now = Date.now(), heartbeatMs } = {}) {
  if (job?.state !== 'running') return false;
  const beat = Date.parse(job.latest?.heartbeatAt || '');
  if (!Number.isFinite(beat)) return false;
  return now - beat > STALLED_HEARTBEATS * (heartbeatMs ?? heartbeatMsOf());
}

/**
 * The state of a run that is a stored job.
 *
 * @param {Object} job - `JobStore.read`
 * @param {Object} [options] - For `stalled` ({@link isJobStalled})
 * @returns {{state: string, attempt: number, parentRunId: string|null, needs: Object[],
 *   endReason: string|null, stalled?: true, cancelRequested?: true}}
 */
export function jobRunState(job, options = {}) {
  const latest = job.latest || null;
  // A record that does not verify ended the job (`JOB_INTEGRITY`).
  const state = job.state ?? (job.integrity ? 'failed' : 'queued');
  let endReason = null;
  if (latest?.endState?.code) endReason = latest.endState.code;
  else if (job.integrity) endReason = 'JOB_INTEGRITY';
  const open = ['queued', 'running', 'waiting'].includes(state);
  return {
    state,
    attempt: Number.isInteger(latest?.attempt) ? latest.attempt : 0,
    parentRunId: job.head?.parentRunId ?? null,
    needs: needsOf(latest),
    endReason,
    ...(isJobStalled(job, options) ? { stalled: true } : {}),
    ...(open && job.cancelRequested === true ? { cancelRequested: true } : {})
  };
}

/**
 * The state of a run that ended at a call whose outcome is unknown and whose
 * owner has not chosen yet ("Run again" or "Leave as is"): it is final, and
 * it needs its owner (`services/run/needsAttention.js`).
 */
export const NEEDS_ATTENTION = 'needs_attention';

/** Whether a run's summary says that it waits for its owner's choice. */
function awaitsOwner(summary) {
  return Boolean(summary?.attention && !summary.attention.resolution);
}

/** The end code of a job whose turn paused for an approval or a question. */
const PAUSED = 'PAUSED';

/**
 * The state of a run whose job ended because its turn paused. The job is done,
 * but the run is not: it waits for its answer, and the turn that answers it
 * runs in memory under the same run id (`chatTurnJob.reportedRunId`), so only
 * the ledger knows whether it runs again or has ended since. The same run
 * reads the same with `platform.runs.chatJobs` off, where it has no job.
 *
 * @param {string} runId
 * @param {Object} fromJob - {@link jobRunState} of the paused job
 * @param {Object} options
 * @param {boolean} [options.ended] - Whether the ledger of this process recorded the run's end
 * @param {Object} [options.summaries]
 * @returns {Promise<Object>}
 */
async function pausedJobState(runId, fromJob, { ended, summaries }) {
  const status = (await readSummary(runId, { summaries }))?.status;
  // Continued under its id: open again in the ledger (`RunLog.continueRun`).
  if (ended === false || (ended !== true && status === 'running')) {
    return { ...fromJob, state: 'running', needs: [], endReason: null };
  }
  const state = stateOfLedgerStatus(status);
  // Continued, and ended since.
  if (state !== null && state !== 'running' && state !== 'waiting') {
    return { ...fromJob, state, needs: [], endReason: LEDGER_END_REASONS[status] };
  }
  return { ...fromJob, state: 'waiting', endReason: PAUSED };
}

/**
 * Where a run stands (see the module description).
 *
 * @param {string} runId
 * @param {Object} [options]
 * @param {Object} [options.meta] - The run's record as the access check read it
 * @param {boolean} [options.ended] - Whether the ledger recorded the run's end
 * @param {Object} [options.jobs] - `{ isJobRunId, read }`; default the job store
 * @param {Object} [options.summaries] - `{ get }`; default the run summaries
 * @returns {Promise<{state: string, attempt: number, parentRunId: string|null,
 *   needs: Object[], endReason: string|null}>}
 */
export async function runStateOf(runId, { meta = null, ended, jobs, summaries } = {}) {
  const job = await readJob(runId, { jobs });
  if (job) {
    const fromJob = jobRunState(job);
    if (fromJob.endReason === PAUSED) return pausedJobState(runId, fromJob, { ended, summaries });
    // Ended at a call whose outcome is unknown: it needs its owner until they chose.
    if (fromJob.state === 'failed' && fromJob.needs.length > 0) {
      const summary = await readSummary(runId, { summaries });
      if (awaitsOwner(summary)) return { ...fromJob, state: NEEDS_ATTENTION };
    }
    return fromJob;
  }
  const summary = await readSummary(runId, { summaries });
  // A run without a job (a scheduled run's chat turn) that ended the same way.
  if (awaitsOwner(summary)) {
    return {
      state: NEEDS_ATTENTION,
      attempt: 1,
      parentRunId: summary.parentRunId ?? meta?.parentRunId ?? null,
      needs: summary.attention.needs,
      endReason: summary.attention.code
    };
  }
  const status = summary?.status;
  let state = stateOfLedgerStatus(status);
  // The summary is written behind the ledger: an end the ledger recorded wins.
  if (ended === true && (state === null || state === 'running')) state = 'done';
  if (state === null) state = ended === true ? 'done' : 'running';
  const endReason =
    state === 'running' ? null : (LEDGER_END_REASONS[status] ?? (ended ? 'DONE' : null));
  return {
    state,
    attempt: 1,
    parentRunId: summary?.parentRunId ?? meta?.parentRunId ?? null,
    needs: [],
    endReason
  };
}
