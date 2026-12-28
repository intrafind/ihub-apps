// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Runs of the new workflow engine for administrators: the rows Admin → Runs
 * lists as the kind "Workflow", and the health of each workflow that
 * Admin → Workflows shows (runs in 30 days, the share that failed, the median
 * duration, the category of the last failure).
 *
 * Both are read from the run summaries (`RunSummaryRepository`), ids, states,
 * times and codes only: no input, no answer, no message. A new-engine run has
 * no job on the run service; its summary is its record.
 *
 * @module services/workflow/v2/runHealth
 */
import { isPlanWorkflowId } from '../../agents/planMode.js';
import { isIdentityOfAgent } from '../../agents/runAgent.js';
import { runAgentIdOf } from '../../agents/runAgentRef.js';
import { getRunSummaryRepository } from '../../runtime/RunSummaryRepository.js';
import { failureCategoryOf } from '../../run/failureCategory.js';
import { runStateOf, NEEDS_ATTENTION } from '../../run/runState.js';
import { TEST_RUN_SOURCE } from '../testRunSource.js';
import { UNATTENDED_STARTS } from './runTelemetry.js';

/** The run kind Admin → Runs lists a new-engine workflow run as. */
export const WORKFLOW_RUN_KIND = 'workflow';

/** The run kind of a sub-agent, which has a summary and no job. */
export const SUB_AGENT_RUN_KIND = 'subagent';

/** How long a running workflow run may show no progress before it counts as stuck. */
export const WORKFLOW_STUCK_MS = 30 * 60_000;

/** The days the health of a workflow covers. */
export const HEALTH_DAYS = 30;

/** Whether a run summary is the run of a sub-agent. */
export function isSubAgentSummary(summary) {
  return summary?.kind === SUB_AGENT_RUN_KIND;
}

/** Whether a run summary is a run of the new workflow engine. */
export function isWorkflowV2Summary(summary) {
  return (
    summary?.kind === WORKFLOW_RUN_KIND &&
    (summary.refs?.engine === 'v2' || typeof summary.refs?.definitionHash === 'string')
  );
}

function isoOrNull(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function text(value) {
  return typeof value === 'string' && value ? value : null;
}

/** The workflow's name as the summary keeps it: localized (`{en: …}`) or a string. */
function nameOf(summary) {
  const name = summary.workflowName;
  if (name && typeof name === 'object') return { ...name };
  return text(name);
}

/**
 * The execution registry writes `failed` and `cancelled` into a summary's
 * status where the ledger writes `error` and `aborted` (the orphan sweeper, or
 * a registry patch that lands after the ledger's end). Read both alike.
 */
const REGISTRY_STATUS_WORDS = Object.freeze({ failed: 'error', cancelled: 'aborted' });

/** The summary with the ledger's word for its status. */
export function ledgerWordsOf(summary) {
  const word = REGISTRY_STATUS_WORDS[summary?.status];
  return word ? { ...summary, status: word } : summary;
}

/**
 * The state of a run from its summary alone (no job), as `runStateOf` reads it.
 *
 * @param {Object} summary
 * @returns {Promise<Object>}
 */
export function workflowRunStateOf(summary) {
  const read = ledgerWordsOf(summary);
  return runStateOf(read.runId, {
    jobs: { isJobRunId: () => false, read: async () => null },
    summaries: { get: async () => read },
    ended: Boolean(summary.endedAt)
  });
}

/**
 * One row of Admin → Runs for a new-engine workflow run or a sub-agent, in the shape of
 * `adminRunItemOf` (`routes/admin/runs.js`): what the run service knows of a
 * job (the process, the claim, the attempts) is null, and the workflow's id
 * and name are added. Metadata only.
 *
 * A run that runs and showed no progress for {@link WORKFLOW_STUCK_MS} is
 * `stalled`, as a job whose process missed its signs of life is.
 *
 * @param {Object} summary - The run summary
 * @param {Object} state - {@link workflowRunStateOf}
 * @param {Object} [options]
 * @param {number} [options.now]
 * @returns {Object}
 */
export function workflowRunItemOf(summary, state, { now = Date.now() } = {}) {
  const refs = summary.refs || {};
  const agentId = runAgentIdOf(refs);
  const lastActivityAt = isoOrNull(summary.endedAt || summary.updatedAt || summary.startedAt);
  const quietMs = lastActivityAt ? now - Date.parse(lastActivityAt) : 0;
  const failed = state.state === 'failed' || state.state === NEEDS_ATTENTION;
  return {
    runId: summary.runId,
    kind: summary.kind === SUB_AGENT_RUN_KIND ? SUB_AGENT_RUN_KIND : WORKFLOW_RUN_KIND,
    origin: text(summary.triggeredBy?.type) || text(summary.source),
    pool: null,
    state: state.state,
    endReason: state.endReason ?? null,
    needsAttention: state.state === NEEDS_ATTENTION,
    stalled: state.state === 'running' && quietMs > WORKFLOW_STUCK_MS,
    cancelRequested: false,
    attempts: state.attempt ?? 1,
    worker: null,
    claimedAt: null,
    claimAgeSeconds: null,
    reservedUntil: null,
    lastActivityAt,
    createdAt: isoOrNull(summary.startedAt),
    principal: summary.ownerId
      ? { type: summary.anonymous ? 'anonymous' : 'user', id: summary.ownerId }
      : null,
    model: text(summary.model),
    appId: text(refs.appId),
    chatId: text(refs.chatId),
    taskId: null,
    agentId,
    actsAs: isIdentityOfAgent(summary.ownerId, agentId) ? 'agent' : null,
    parentRunId: text(summary.parentRunId),
    workflowId: text(summary.workflowId) || text(refs.workflowId),
    workflowName: nameOf(summary),
    // An agent's plan: no stored workflow to open.
    planned: isPlanWorkflowId(text(summary.workflowId) || text(refs.workflowId)),
    failureCategory: failed ? failureCategoryOf(summary.failureCode) || 'step' : null,
    // For the admin who helps: the code, the step and the request to look up
    // in the log. No values and no message.
    failureCode: failed ? text(summary.failureCode) : null,
    failure: failed ? (summary.failure ?? null) : null
  };
}

/**
 * Every run summary of the new workflow engine, from the bounded scan of the
 * run summaries (anonymous runs are left out, as every listing does).
 *
 * @param {Object} [deps]
 * @param {Object} [deps.summaries] - `{ listAll }`; default the run summaries
 * @param {(summary: Object) => boolean} [deps.match] - Which summaries; default the runs of the
 *   new workflow engine
 * @returns {Promise<Object[]>}
 */
export async function listWorkflowRunSummaries({ summaries, match = isWorkflowV2Summary } = {}) {
  const repo = summaries ?? getRunSummaryRepository();
  const { items } = await repo.listAll({ match });
  return items;
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The health of each workflow over the last {@link HEALTH_DAYS} days, from its
 * runs' summaries: how many runs started, how many failed (a run that needs
 * its owner's choice counts as failed) and their share, the median duration
 * of the runs that ended, and the category and time of the last failure.
 *
 * @param {Object[]} summaries - Run summaries of the new engine
 * @param {Object} [options]
 * @param {number} [options.now]
 * @param {number} [options.days]
 * @returns {Object[]} `{ workflowId, runs, failed, failedShare, medianDurationSeconds,
 *   lastFailure: {category, at}|null }`, by workflow id
 */
export function workflowHealthOf(summaries, { now = Date.now(), days = HEALTH_DAYS } = {}) {
  const since = now - days * 24 * 60 * 60_000;
  const byWorkflow = new Map();
  for (const summary of summaries) {
    const workflowId = text(summary.workflowId) || text(summary.refs?.workflowId);
    const started = Date.parse(summary.startedAt || '');
    if (!workflowId || !Number.isFinite(started) || started < since) continue;
    // A test from the editor says nothing about how the workflow does.
    if (summary.source === TEST_RUN_SOURCE) continue;
    let entry = byWorkflow.get(workflowId);
    if (!entry) {
      entry = { workflowId, runs: 0, failed: 0, durations: [], lastFailure: null };
      byWorkflow.set(workflowId, entry);
    }
    entry.runs += 1;
    const failed =
      ledgerWordsOf(summary).status === 'error' ||
      summary.status === 'budget_exhausted' ||
      Boolean(summary.attention && !summary.attention.resolution);
    const ended = Date.parse(summary.endedAt || '');
    if (Number.isFinite(ended) && ended >= started) entry.durations.push(ended - started);
    if (failed) {
      entry.failed += 1;
      const at = Number.isFinite(ended) ? ended : started;
      if (!entry.lastFailure || at > entry.lastFailure.time) {
        const code = summary.attention?.code || summary.failureCode;
        entry.lastFailure = { time: at, category: failureCategoryOf(code) || 'step' };
      }
    }
  }
  return [...byWorkflow.values()]
    .map(entry => {
      const mid = median(entry.durations);
      return {
        workflowId: entry.workflowId,
        runs: entry.runs,
        failed: entry.failed,
        failedShare: entry.runs > 0 ? Math.round((entry.failed / entry.runs) * 1000) / 1000 : 0,
        medianDurationSeconds: mid === null ? null : Math.round(mid / 1000),
        lastFailure: entry.lastFailure
          ? {
              category: entry.lastFailure.category,
              at: new Date(entry.lastFailure.time).toISOString()
            }
          : null
      };
    })
    .sort((a, b) => (a.workflowId < b.workflowId ? -1 : a.workflowId > b.workflowId ? 1 : 0));
}

/**
 * Whether workflows are used, over the last {@link HEALTH_DAYS} days, in four
 * numbers for Admin → Workflows. A test from the editor and an agent's plan
 * for itself count nowhere.
 *
 * @param {Object[]} summaries - Run summaries of the new engine
 * @param {Object} [options]
 * @param {number} [options.now]
 * @param {number} [options.days]
 * @returns {{workflows: number, people: number, runs: number, ended: number, finished: number,
 *   finishedShare: number|null, medianWaitSeconds: number|null}} `workflows` that ran, `people`
 *   who started a run themselves, `runs` that started, how many of them `ended` and `finished`
 *   (a run that needs its owner's choice did not), their share of the ended ones, and the median
 *   time a run waited for an answer; null when there is nothing to measure
 */
export function workflowUseOf(summaries, { now = Date.now(), days = HEALTH_DAYS } = {}) {
  const since = now - days * 24 * 60 * 60_000;
  const workflows = new Set();
  const people = new Set();
  const waits = [];
  let runs = 0;
  let ended = 0;
  let finished = 0;
  for (const summary of summaries) {
    const workflowId = text(summary.workflowId) || text(summary.refs?.workflowId);
    const started = Date.parse(summary.startedAt || '');
    if (!workflowId || !Number.isFinite(started) || started < since) continue;
    if (summary.source === TEST_RUN_SOURCE || isPlanWorkflowId(workflowId)) continue;
    runs += 1;
    workflows.add(workflowId);
    const byAgent = isIdentityOfAgent(summary.ownerId, runAgentIdOf(summary.refs || {}));
    if (
      summary.ownerId &&
      !summary.anonymous &&
      !byAgent &&
      !UNATTENDED_STARTS.has(summary.source)
    ) {
      people.add(summary.ownerId);
    }
    if (Number.isFinite(Date.parse(summary.endedAt || ''))) {
      ended += 1;
      const open = summary.attention && !summary.attention.resolution;
      if (summary.status === 'completed' && !open) finished += 1;
    }
    waits.push(...(summary.waits || []));
  }
  const wait = median(waits);
  return {
    workflows: workflows.size,
    people: people.size,
    runs,
    ended,
    finished,
    finishedShare: ended > 0 ? Math.round((finished / ended) * 1000) / 1000 : null,
    medianWaitSeconds: wait === null ? null : Math.round(wait)
  };
}
