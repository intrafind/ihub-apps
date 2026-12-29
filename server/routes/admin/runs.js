// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Runs: every run on the run service, an audited stop, and the pause
 * of unattended runs (#3782).
 *
 *   GET  /api/admin/runs                          every job: state, process, attempts, principal, model
 *   POST /api/admin/runs/{runId}/_cancel          stop a run and the runs it started (audited)
 *   POST /api/admin/runs/_pause-unattended        `{ drainMinutes }`: no unattended run starts (audited)
 *   POST /api/admin/runs/_resume                  unattended runs start again (audited)
 *   GET  /api/admin/workflow-health               per workflow: runs in 30 days, share failed, …
 *   GET  /api/admin/pending-interactions          the questions and approvals that wait, without their text
 *
 * The list holds metadata only: ids, states, times, the process that holds a
 * run and whom it runs as. A job record holds no message, no tool argument and
 * no key (`services/run/jobs/JobStore.js`), so nothing of a conversation can
 * reach this list.
 *
 * The owner stops their own run through `POST /api/runs/{runId}/human-events`;
 * an admin stops anybody's here, and every call is written to the audit log
 * with the admin, the run and whom it runs as, also one that found nothing
 * running.
 *
 * @module routes/admin/runs
 */
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { assertValidId } from '../../utils/pathSecurity.js';
import { limitFrom, pageOfList } from '../../utils/pagination.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { logAudit } from '../../services/AuditLogService.js';
import logger from '../../utils/logger.js';
import runLog from '../../services/loop/RunLog.js';
import { resolveActorId } from '../../services/loop/runIdentity.js';
import { authorizeRun } from '../../services/loop/runAccess.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { userAbortCause } from '../../services/chat/abortCause.js';
import { cancelRunTree } from '../../services/run/stopRun.js';
import { NEEDS_ATTENTION, readRunJob, runStateOf } from '../../services/run/runState.js';
import { JOB_STATES } from '../../services/run/jobs/lease.js';
import { getJobStore, isJobRunId } from '../../services/run/jobs/JobStore.js';
import { getAdmission } from '../../services/run/jobs/admission.js';
import {
  getRunExecutor,
  poolOfHead,
  TAKEOVER_MS,
  HEARTBEAT_MS,
  HEARTBEATS_PER_TAKEOVER
} from '../../services/run/jobs/RunExecutor.js';
import { listWaitingInteractions } from '../../services/run/waitingInteractions.js';
import { runLimitSettings } from '../../services/run/limits.js';
import { listPendingFollowUps } from '../../services/followups/followUpAdmin.js';
import {
  HEALTH_DAYS,
  SUB_AGENT_RUN_KIND,
  WORKFLOW_RUN_KIND,
  isSubAgentSummary,
  isWorkflowV2Summary,
  listWorkflowRunSummaries,
  workflowHealthOf,
  workflowUseOf,
  workflowRunItemOf,
  workflowRunStateOf
} from '../../services/workflow/v2/runHealth.js';
import { describeSubAgents, subAgentsOfRuns } from '../../services/delegation/adminDelegates.js';
import { getChatRepository } from '../../services/chat/ChatRepository.js';
import { describeRunAgents, isIdentityOfAgent } from '../../services/agents/runAgent.js';
import { runAgentIdOf } from '../../services/agents/runAgentRef.js';
import { isAgentId } from '../../../shared/agentDefinition.js';
import {
  pauseUnattended,
  readUnattendedPause,
  resumeUnattended
} from '../../services/run/unattendedPause.js';

const COMPONENT = 'AdminRuns';

/** Keys of the job list read per storage page. */
const LIST_PAGE = 100;

/** The most jobs one request looks at, so a narrow filter cannot read every job at once. */
export const MAX_SCAN = 2000;

/** The states a list can be filtered by. */
export const LIST_STATES = Object.freeze([...JOB_STATES, NEEDS_ATTENTION]);

/** A kind, a user or a workflow as a filter: a name without spaces or control characters. */
const FILTER_NAME = /^[^\s\u0000-\u001f\u007f]{1,256}$/;

function invalid(field, message) {
  return new ServiceError('VALIDATION_FAILED', `${field}: ${message}`, {
    details: [{ field, message }]
  });
}

/** A day or a time as the lower or upper bound of `createdAt`; a day as `to` includes it. */
function boundOf(value, field, { end = false } = {}) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string') throw invalid(field, 'must be a date or a date-time');
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const time = Date.parse(day ? `${value}T00:00:00.000Z` : value);
  if (!Number.isFinite(time)) throw invalid(field, 'must be a date or a date-time');
  return day && end ? time + 24 * 60 * 60_000 - 1 : time;
}

function nameOf(value, field) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !FILTER_NAME.test(value)) throw invalid(field, 'is not a name');
  return value;
}

function agentIdFilterOf(value) {
  if (value === undefined || value === '') return null;
  if (!isAgentId(value)) throw invalid('agentId', 'is not the id of an agent');
  return value;
}

function booleanOf(value, field) {
  if (value === undefined || value === '') return null;
  if (value !== 'true' && value !== 'false') throw invalid(field, 'must be true or false');
  return value === 'true';
}

/**
 * The filters of a list request.
 *
 * @param {Object} query - req.query
 * `workflow` keeps only the runs of that workflow (new-engine workflow runs);
 * `failedOrStuck` only the runs that failed, need attention or show no
 * progress (`stalled`); `agentId` only the runs of that agent.
 *
 * @returns {{kind: string|null, user: string|null, workflow: string|null, agentId: string|null,
 *   state: string|null,
 *   needsAttention: boolean|null, failedOrStuck: boolean|null, from: number|null,
 *   to: number|null}}
 * @throws {ServiceError} `VALIDATION_FAILED`
 */
export function listFiltersOf(query = {}) {
  const state = query.state === undefined || query.state === '' ? null : query.state;
  if (state !== null && !LIST_STATES.includes(state)) {
    throw invalid('state', `must be one of ${LIST_STATES.join(', ')}`);
  }
  return {
    kind: nameOf(query.kind, 'kind'),
    user: nameOf(query.user, 'user'),
    workflow: nameOf(query.workflow, 'workflow'),
    agentId: agentIdFilterOf(query.agentId),
    state,
    needsAttention: booleanOf(query.needsAttention, 'needsAttention'),
    failedOrStuck: booleanOf(query.failedOrStuck, 'failedOrStuck'),
    withSubAgents: booleanOf(query.withSubAgents, 'withSubAgents'),
    from: boundOf(query.from, 'from'),
    to: boundOf(query.to, 'to', { end: true })
  };
}

/**
 * The opaque cursor: the storage page a list stopped in (`s`) and the last run
 * id it looked at there (`after`). The page is read again and the list goes on
 * after that id, not at a position in the page: a run removed or added before
 * it in the meantime neither skips a run nor shows one twice.
 *
 * After the jobs come the runs of the new workflow engine, which have no job:
 * `w` is the last of their run ids a page looked at (`''` before the first).
 */
function encodeCursor(position) {
  return Buffer.from(JSON.stringify(position), 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return { s: null, after: null };
  try {
    const { s, after, w } = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (w !== undefined) {
      if (typeof w === 'string') return { s: null, after: null, w };
    } else if (
      (s === null || typeof s === 'string') &&
      (after === null || typeof after === 'string')
    ) {
      return { s, after };
    }
  } catch {
    // falls through to the refusal
  }
  throw new ServiceError('INVALID_CURSOR', 'The cursor is not valid');
}

/** The takeover time in effect, for `reservedUntil` (as the executor raises it). */
function takeoverMsOf() {
  const settings = runLimitSettings();
  const heartbeatMs = settings.heartbeatMs || HEARTBEAT_MS;
  return Math.max(settings.takeoverMs || TAKEOVER_MS, HEARTBEATS_PER_TAKEOVER * heartbeatMs);
}

function isoOrNull(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/**
 * One row of the admin's run list: metadata of a job, never content.
 *
 * - `worker`: the process that holds the run or held it last
 *   (`<bootId>:<workerIndex>:<pid>`), shown as "Picked up by";
 * - `claimedAt` and `claimAgeSeconds`: when that process claimed it;
 * - `reservedUntil`: for a running run, when another process takes it over if
 *   its process shows no further sign of life;
 * - `attempts`: how often it was started (a pickup after a restart and a
 *   takeover count);
 * - `lastActivityAt`: the run's last sign of life: the heartbeat of its
 *   process, its claim, its end, or its admission;
 * - `agentId`: the agent the run belongs to; `actsAs` is `agent` when it acts as
 *   that agent's own identity, not as the person who set it up. The list adds
 *   `agentName` and `agentKind` ({@link nameAgents});
 * - `principal`: whom it runs as (`type`, `id`); `model`: the model it was
 *   admitted under, when known.
 *
 * @param {Object} job - `JobStore.read`
 * @param {Object} state - `runStateOf` of the run
 * @param {Object} [options]
 * @param {Object|null} [options.entry] - Its admission entry, while it has not ended
 * @param {number} [options.now]
 * @param {number} [options.takeoverMs]
 * @returns {Object}
 */
export function adminRunItemOf(job, state, { entry = null, now = Date.now(), takeoverMs } = {}) {
  const head = job.head || {};
  const latest = job.latest || null;
  const recipe = head.recipe || {};
  const claimedAt = isoOrNull(latest?.createdAt);
  const times = [latest?.heartbeatAt, latest?.endState?.at, latest?.createdAt, head.createdAt]
    .map(value => Date.parse(value || ''))
    .filter(Number.isFinite);
  const heartbeat = Date.parse(latest?.heartbeatAt || '');
  const agentId = agentIdOfHead(head);
  return {
    runId: job.runId,
    kind: head.kind ?? null,
    origin: head.origin ?? null,
    pool: job.head ? poolOfHead(head) : null,
    state: state.state,
    endReason: state.endReason ?? null,
    needsAttention: state.state === NEEDS_ATTENTION,
    stalled: state.stalled === true,
    cancelRequested: state.cancelRequested === true,
    attempts: state.attempt ?? 0,
    worker: latest?.workerId ?? null,
    claimedAt,
    claimAgeSeconds: claimedAt
      ? Math.max(0, Math.floor((now - Date.parse(claimedAt)) / 1000))
      : null,
    reservedUntil:
      state.state === 'running' && Number.isFinite(heartbeat) && Number.isFinite(takeoverMs)
        ? new Date(heartbeat + takeoverMs).toISOString()
        : null,
    lastActivityAt: times.length > 0 ? new Date(Math.max(...times)).toISOString() : null,
    createdAt: isoOrNull(head.createdAt),
    principal: head.principalRef
      ? { type: head.principalRef.type ?? null, id: head.principalRef.id ?? null }
      : null,
    model: entry?.model ?? recipe.modelId ?? null,
    appId: recipe.appId ?? null,
    chatId: recipe.chatId ?? head.chatId ?? null,
    taskId: recipe.taskId ?? null,
    agentId,
    actsAs:
      head.actsAs === 'agent' || isIdentityOfAgent(head.principalRef?.id, agentId) ? 'agent' : null,
    parentRunId: head.parentRunId ?? null,
    ...(job.integrity ? { integrity: job.integrity } : {})
  };
}

/** The agent of a job: stored on its head, or the app of a chat with an agent. */
function agentIdOfHead(head) {
  return runAgentIdOf({ agentId: head?.agentId, appId: head?.recipe?.appId });
}

/** Whether a job's head passes the filters that need no more than the head. */
function headMatches(job, filters) {
  const head = job.head;
  if (!head) return false;
  if (filters.parents && !filters.parents.has(job.runId)) return false;
  if (filters.kind && head.kind !== filters.kind) return false;
  if (filters.agentId && agentIdOfHead(head) !== filters.agentId) return false;
  if (filters.user && head.principalRef?.id !== filters.user && job.ownerId !== filters.user) {
    return false;
  }
  const created = Date.parse(head.createdAt || '');
  if (filters.from !== null && !(created >= filters.from)) return false;
  if (filters.to !== null && !(created <= filters.to)) return false;
  return true;
}

/** Whether a run failed, needs attention or shows no progress. */
export function isFailedOrStuck(item) {
  return item.state === 'failed' || item.needsAttention === true || item.stalled === true;
}

function itemMatches(item, filters) {
  if (filters.state && item.state !== filters.state) return false;
  if (filters.needsAttention !== null && item.needsAttention !== filters.needsAttention) {
    return false;
  }
  if (filters.failedOrStuck !== null && isFailedOrStuck(item) !== filters.failedOrStuck) {
    return false;
  }
  return true;
}

/** Whether the summary of a workflow run or a sub-agent passes the filters it carries. */
function summaryMatches(summary, filters) {
  if (filters.parents && !filters.parents.has(summary.runId)) return false;
  if (filters.kind && summary.kind !== filters.kind) return false;
  if (filters.agentId && runAgentIdOf(summary.refs) !== filters.agentId) return false;
  if (filters.user && summary.ownerId !== filters.user) return false;
  if (filters.workflow && (summary.workflowId || summary.refs?.workflowId) !== filters.workflow) {
    return false;
  }
  const created = Date.parse(summary.startedAt || '');
  if (filters.from !== null && !(created >= filters.from)) return false;
  if (filters.to !== null && !(created <= filters.to)) return false;
  return true;
}

/**
 * Which parts the list has: the jobs of the run service, and after them the
 * runs known from their summaries only (`match`): the new-engine workflow
 * runs, and the sub-agents. A sub-agent is listed when the list asks for one
 * agent or for sub-agents, so the runs a chat starts do not bury the others.
 */
function partsOf(filters) {
  const summariesOnly =
    filters.kind === WORKFLOW_RUN_KIND ||
    filters.kind === SUB_AGENT_RUN_KIND ||
    filters.workflow !== null;
  const subAgents =
    filters.kind === SUB_AGENT_RUN_KIND || (filters.agentId !== null && filters.kind === null);
  return {
    jobs: !summariesOnly,
    workflows: filters.kind === null || summariesOnly,
    match: subAgents
      ? summary => isWorkflowV2Summary(summary) || isSubAgentSummary(summary)
      : isWorkflowV2Summary
  };
}

/**
 * The new-engine workflow runs of a page, after the jobs: in the order of
 * their run ids, going on after `after`.
 *
 * @returns {Promise<{items: Object[], nextCursor: string|null}>}
 */
async function listWorkflowRuns({ filters, limit, after, items, scanned }, { workflowRuns, now }) {
  let summaries;
  try {
    summaries = await workflowRuns();
  } catch (error) {
    // The jobs are still listed; the workflow runs are missing from this page.
    logger.warn('The workflow runs could not be read for the run list', {
      component: COMPONENT,
      error: error.message
    });
    return { items, nextCursor: null };
  }
  const ordered = summaries
    .filter(summary => typeof summary?.runId === 'string' && summary.runId > after)
    .sort((a, b) => (a.runId < b.runId ? -1 : 1));
  let last = after;
  let looked = scanned;
  for (const summary of ordered) {
    if (items.length >= limit || looked >= MAX_SCAN) {
      return { items, nextCursor: encodeCursor({ w: last }) };
    }
    looked += 1;
    last = summary.runId;
    if (!summaryMatches(summary, filters)) continue;
    const state = await workflowRunStateOf(summary);
    const item = workflowRunItemOf(summary, state, { now });
    if (itemMatches(item, filters)) items.push(item);
  }
  return { items, nextCursor: null };
}

/** The runs of a page, without the names of their agents: see {@link listAdminRuns}. */
async function collectRuns(
  { filters, limit, cursor },
  {
    store = getRunExecutor()?.store ?? getJobStore(),
    admission,
    workflowRuns = match => listWorkflowRunSummaries({ match }),
    now = Date.now()
  } = {}
) {
  const position = decodeCursor(cursor);
  const parts = partsOf(filters);
  const workflowPart = (items, scanned, after = '') =>
    parts.workflows
      ? listWorkflowRuns(
          { filters, limit, after, items, scanned },
          { workflowRuns: () => workflowRuns(parts.match), now }
        )
      : { items, nextCursor: null };
  if (position.w !== undefined) return workflowPart([], 0, position.w);
  if (!parts.jobs) return workflowPart([], 0);
  const entries = new Map();
  try {
    const { quotas } = await (
      admission ??
      getRunExecutor()?.admission ??
      getAdmission()
    ).snapshot();
    for (const quota of quotas) for (const entry of quota.entries) entries.set(entry.runId, entry);
  } catch (error) {
    // Without the queue records the rows lack the model of runs that have not ended.
    logger.warn('The admission records could not be read for the run list', {
      component: COMPONENT,
      error: error.message
    });
  }
  const takeoverMs = takeoverMsOf();
  const jobs = { isJobRunId, read: async () => null };
  const items = [];
  let pageCursor = position.s;
  let after = position.after;
  let scanned = 0;
  for (;;) {
    let page;
    try {
      page = await store.listRunIds({ cursor: pageCursor, limit: LIST_PAGE });
    } catch (error) {
      if (error?.code === 'INVALID_CURSOR') {
        throw new ServiceError('INVALID_CURSOR', 'The cursor is not valid');
      }
      throw error;
    }
    for (const runId of page.runIds) {
      // Looked at before: the storage lists keys in ascending code-unit order.
      if (after !== null && runId <= after) continue;
      if (items.length >= limit || scanned >= MAX_SCAN) {
        return { items, nextCursor: encodeCursor({ s: pageCursor, after }) };
      }
      scanned += 1;
      after = runId;
      let job;
      try {
        job = await store.read(runId);
      } catch (error) {
        logger.warn('A job could not be read for the run list', {
          component: COMPONENT,
          runId,
          error: error.code || error.message
        });
        continue;
      }
      if (!job || !headMatches(job, filters)) continue;
      // A new-engine workflow run is listed from its summary, with its workflow: not twice.
      if (parts.workflows && job.head.kind === WORKFLOW_RUN_KIND) continue;
      const state = await runStateOf(runId, { jobs: { ...jobs, read: async () => job } });
      const item = adminRunItemOf(job, state, {
        entry: entries.get(runId) || null,
        now,
        takeoverMs
      });
      if (itemMatches(item, filters)) items.push(item);
    }
    // `after` is kept across pages: keys only grow, and a re-read page that
    // no longer reaches it (runs added before it) must not list them twice.
    if (!page.nextCursor) {
      if (!parts.workflows) return { items, nextCursor: null };
      // A full page goes on with the workflow runs on the next one.
      if (items.length >= limit || scanned >= MAX_SCAN) {
        return { items, nextCursor: encodeCursor({ w: '' }) };
      }
      return workflowPart(items, scanned);
    }
    pageCursor = page.nextCursor;
  }
}

/**
 * The rows with the name and the kind of their agent, read now: a renamed
 * agent shows its new name, a deleted one has none (`agentKind: 'deleted'`).
 */
async function nameAgents(items, agents) {
  const described = await describeRunAgents(
    items.map(item => item.agentId),
    { repository: agents }
  );
  return items.map(item => {
    const agent = described.get(item.agentId);
    return { ...item, agentName: agent?.name ?? null, agentKind: agent?.kind ?? null };
  });
}

/**
 * One page of the admin's run list, in the order the storage lists the jobs'
 * run ids (not by time: the client sorts a page), then the runs of the new
 * workflow engine in the order of their run ids. A page holds at most
 * `limit` rows and looks at most at {@link MAX_SCAN} runs; with a narrow
 * filter it can hold fewer rows and still have a `nextCursor`.
 *
 * @param {Object} params
 * @param {Object} params.filters - {@link listFiltersOf}
 * @param {number} params.limit
 * @param {string} [params.cursor]
 * @param {Object} [deps]
 * @param {Object} [deps.store] - The job store
 * @param {Object} [deps.admission]
 * @param {(match: Function) => Promise<Object[]>} [deps.workflowRuns] - The run summaries of
 *   the new workflow engine and, when asked for, of the sub-agents (default
 *   `listWorkflowRunSummaries`)
 * @param {number} [deps.now]
 * @param {Object} [deps.agents] - The agent repository
 * @returns {Promise<{items: Object[], nextCursor: string|null}>}
 */
export async function listAdminRuns(params, { agents, chats, ...deps } = {}) {
  const subAgentRuns = await subAgentSummaries(deps.workflowRuns);
  const filters =
    params.filters.withSubAgents === true
      ? {
          ...params.filters,
          parents: new Set(subAgentRuns.map(summary => summary.parentRunId).filter(Boolean))
        }
      : params.filters;
  const page = await collectRuns({ ...params, filters }, deps);
  const items = await withSubAgents(page.items, subAgentRuns, chats);
  return { ...page, items: await nameAgents(items, agents) };
}

/** The run summaries of every sub-agent; none when they cannot be read. */
async function subAgentSummaries(workflowRuns = match => listWorkflowRunSummaries({ match })) {
  try {
    return await workflowRuns(isSubAgentSummary);
  } catch (error) {
    logger.warn('The sub-agents could not be read for the run list', {
      component: COMPONENT,
      error: error.message
    });
    return [];
  }
}

/** What a row says of a sub-agent: no id of the run that started it twice. */
function subAgentFieldsOf({
  runId,
  state,
  reason,
  startedAt,
  endedAt,
  tokens,
  background,
  actions
}) {
  return { runId, state, reason, startedAt, endedAt, tokens, background, actions };
}

/**
 * The rows with the sub-agents each run started (`subAgents`, newest first, and
 * `subAgentCount`), and for the row of a sub-agent where it stands itself
 * (`subAgent`). Metadata only: never the task, the report or a step.
 */
async function withSubAgents(items, subAgentRuns, chats) {
  if (subAgentRuns.length === 0) {
    return items.map(item => ({ ...item, subAgents: [], subAgentCount: 0 }));
  }
  let repository = chats ?? null;
  if (!repository) {
    try {
      repository = getChatRepository();
    } catch {
      repository = null;
    }
  }
  const deps = { repository, runLog };
  const own = new Set(
    items.filter(item => item.kind === SUB_AGENT_RUN_KIND).map(item => item.runId)
  );
  const [below, themselves] = await Promise.all([
    subAgentsOfRuns(
      subAgentRuns,
      items.map(item => item.runId),
      deps
    ),
    describeSubAgents(
      subAgentRuns.filter(summary => own.has(summary.runId)),
      deps
    )
  ]);
  const self = new Map(themselves.map(entry => [entry.runId, entry]));
  return items.map(item => {
    const started = below.get(item.runId);
    const itself = self.get(item.runId);
    return {
      ...item,
      subAgents: (started?.items ?? []).map(subAgentFieldsOf),
      subAgentCount: started?.total ?? 0,
      ...(itself ? { subAgent: subAgentFieldsOf(itself) } : {})
    };
  });
}

/**
 * The record of a run an admin stops: the run's own record, or for a run that
 * has not started yet, its job.
 *
 * @returns {Promise<{meta: Object, ledger: boolean}|null>} `ledger`: the run has a ledger
 *   record (its stop is recorded there too)
 */
async function runToStop(runId, user) {
  const auth = await authorizeRun(runId, user, { intent: 'adminStop' });
  if (auth.ok) return { meta: auth.meta, ledger: true };
  if (auth.status !== 404) return null;
  const job = await readRunJob(runId);
  if (!job?.head) return null;
  const head = job.head;
  return {
    ledger: false,
    meta: {
      runId,
      kind: head.kind ?? null,
      anonymous: false,
      startedAt: null,
      principalId: head.principalRef?.id ?? job.ownerId ?? null,
      refs: {
        ...(head.recipe?.chatId || head.chatId
          ? { chatId: head.recipe?.chatId || head.chatId }
          : {}),
        ...(head.recipe?.appId ? { appId: head.recipe.appId } : {}),
        ...(head.recipe?.taskId ? { taskId: head.recipe.taskId } : {})
      },
      identityMode: null
    }
  };
}

/** What the audit entry of an admin stop says. */
function cancelSummary(completed, stoppedSomething) {
  if (!completed) return 'Admin stop of a run failed';
  if (!stoppedSomething) return 'Admin sent a stop to a run; nothing was running';
  return 'Admin stopped a run';
}

/**
 * Stop a run and the runs it started for an admin: the stop is recorded on the
 * run and, whatever became of it, in the audit log.
 *
 * @param {Object} req - The admin's request.
 * @param {string} runId
 * @param {{meta: Object, ledger: boolean}} target - {@link runToStop}
 * @param {Object} options
 * @param {string} options.via - The route that stops it.
 * @returns {Promise<Object>} the outcome of `cancelRunTree`
 */
async function stopRunAsAdmin(req, runId, target, { via }) {
  const { meta } = target;
  const mode = meta.identityMode || runLog.identityMode();
  if (target.ledger) {
    // On the run's own record, as the owner's stop is.
    const by = await resolveActorId(req.user, { mode });
    await runLog
      .appendRecovered(
        runId,
        RUN_LOG_EVENTS.HUMAN_EVENT,
        { kind: 'stop', by, at: new Date().toISOString() },
        { kind: meta.kind || 'chat' }
      )
      .catch(error =>
        logger.warn('An admin stop could not be recorded on the run', {
          component: COMPONENT,
          runId,
          error: error.message
        })
      );
  }
  const cause = await userAbortCause('run_stop', req.user, {
    mode,
    admin: true,
    via,
    related: { runId }
  });
  let outcome = null;
  try {
    outcome = await cancelRunTree(runId, meta, cause, {
      by: 'admin',
      reason: 'admin_stop',
      ledger: target.ledger
    });
  } finally {
    // Every admin stop is on record, whatever became of it.
    logAudit({
      req,
      action: 'update',
      resource: 'run',
      resourceId: runId,
      summary: cancelSummary(Boolean(outcome), outcome?.stoppedSomething === true),
      result: outcome?.stoppedSomething ? 'success' : 'failure',
      details: {
        event: 'stop',
        runKind: meta.kind || null,
        // Whom the run runs as, as its record names it (a pseudonym in that mode).
        principalId: meta.principalId || null,
        anonymous: meta.anonymous === true,
        effect: outcome?.effect ?? null,
        jobState: outcome?.job?.state ?? null,
        children: outcome ? outcome.children.map(child => child.runId) : [],
        stoppedSomething: outcome?.stoppedSomething === true
      }
    });
  }
  return outcome;
}

/** The states of a run that still works, waits or is about to. */
const ACTIVE_STATES = new Set(['queued', 'running', 'waiting', NEEDS_ATTENTION]);

/**
 * Stop every run of an agent that has not ended, as {@link stopRunAsAdmin} stops
 * one. A run that ends meanwhile, or cannot be stopped, does not keep the others.
 *
 * @param {Object} req
 * @param {string} agentId
 * @param {{via: string}} options
 * @returns {Promise<{stopped: number, failed: number}>}
 */
export async function stopRunsOfAgent(req, agentId, { via }) {
  const active = [];
  let cursor;
  do {
    const page = await listAdminRuns({
      filters: listFiltersOf({ agentId }),
      limit: 200,
      cursor
    });
    for (const item of page.items) {
      if (ACTIVE_STATES.has(item.state) && !item.cancelRequested) active.push(item);
    }
    cursor = page.nextCursor;
  } while (cursor);
  // A stop takes the runs a run started with it.
  const ids = new Set(active.map(item => item.runId));
  const roots = active.filter(item => !ids.has(item.parentRunId));
  let stopped = 0;
  let failed = 0;
  for (const { runId } of roots) {
    try {
      const target = await runToStop(runId, req.user);
      const outcome = target ? await stopRunAsAdmin(req, runId, target, { via }) : null;
      if (outcome?.stoppedSomething) stopped += 1;
    } catch (error) {
      failed += 1;
      logger.warn('A run of a paused agent could not be stopped', {
        component: COMPONENT,
        runId,
        error: error.message
      });
    }
  }
  return { stopped, failed };
}

function auditPause(req, summary, details) {
  logAudit({
    req,
    action: 'update',
    resource: 'runs',
    resourceId: 'unattended',
    summary,
    result: 'success',
    details
  });
}

/**
 * @param {import('express').Application} app
 */
export default function registerAdminRunRoutes(app) {
  /**
   * @swagger
   * /api/admin/runs:
   *   get:
   *     summary: List every run on the run service
   *     description: |
   *       Every run that waits to start, runs, waits for an answer or has ended on the
   *       run service (scheduled runs, and chat answers when `platform.runs.chatJobs` is
   *       on), with metadata only: state, the server process that holds it (`worker`),
   *       when it was claimed (`claimedAt`, `claimAgeSeconds`), until when it is reserved
   *       (`reservedUntil`), how often it was started (`attempts`), whom it runs as
   *       (`principal`), the model, and its last sign of life (`lastActivityAt`). No
   *       message text and no tool argument.
   *
   *       The rows come in the order of their run ids, not by time. A page holds at most
   *       `limit` rows and looks at no more than 2000 runs; with a narrow filter it can
   *       hold fewer rows, or none, and still have a `nextCursor`: follow it until it is
   *       null. The cursor goes on after the last run id a page looked at: no run is listed
   *       twice, and a run created while paging is listed only when its id comes after it.
   *
   *       After the jobs come the runs of the new workflow engine (`kind: workflow`), with
   *       `workflowId` and `workflowName`, `planned` when an agent wrote its steps (there is
   *       no stored workflow to open), and for a failed one `failureCategory` (`input`,
   *       `model`, `tool`, `limit`, `server`, `needs_attention`, `step`), `failureCode` and
   *       `failure` (`stepId`, `stepKind`, `stepTitle` and `requestId`, the request that
   *       started the run; of an agent's plan only the kind of the step). They have no
   *       process and no claim; one that runs and showed no progress for 30 minutes is
   *       `stalled`.
   *
   *       A run of an agent names it: `agentId`, `agentName` (read now; null for a deleted
   *       agent) and `agentKind` (`provided`, `shared`, `private`, `deleted`). `actsAs` is
   *       `agent` when it runs as the agent's own identity; `principal` is then the admin
   *       who set the task up. A run created before this was recorded has no `agentId`,
   *       except a chat with an agent. Sub-agents are listed with `kind=subagent` or with
   *       `agentId`, never in the unfiltered list.
   *
   *       Every row names the sub-agents its run started: `subAgentCount`, and `subAgents`
   *       (the newest 50) with `runId`, `state` (`running`, `completed`, `rounds`, `tokens`,
   *       `time`, `stopped`, `failed`), `reason` (why it ended without finishing: `time`,
   *       `rounds`, `tokens`, `stopped_by_user`, `stopped_by_admin`, `stopped_with_answer`, `restart`,
   *       `error`), `startedAt`, `endedAt`, `tokens` (input and output together; null when
   *       none were counted), `background` and `actions` (`['cancel']` for one that works in
   *       the background and runs: `POST /api/admin/runs/{runId}/_cancel` with its `runId`).
   *       The row of a sub-agent carries the same for itself as `subAgent`. Never the task,
   *       the report or a step of a sub-agent. `withSubAgents=true` keeps the runs that
   *       started at least one.
   *
   *       Not listed: chat answers while `platform.runs.chatJobs` is off, and legacy
   *       workflow and agent executions (`GET /api/admin/workflows/executions`).
   *
   *       `unattendedPause` says whether unattended runs are paused
   *       (`POST /api/admin/runs/_pause-unattended`).
   *     tags: [Admin - Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - { in: query, name: kind, schema: { type: string }, description: 'The run kind (`scheduled`, `chat`, `workflow`, `subagent`)' }
   *       - { in: query, name: agentId, schema: { type: string }, description: Only the runs of the agent with this id }
   *       - { in: query, name: user, schema: { type: string }, description: The id of the user it runs as }
   *       - { in: query, name: workflow, schema: { type: string }, description: Only the runs of the workflow with this id }
   *       - { in: query, name: withSubAgents, schema: { type: boolean }, description: Only runs that started a sub-agent }
   *       - { in: query, name: failedOrStuck, schema: { type: boolean }, description: Only runs that failed, need attention or show no progress }
   *       - { in: query, name: state, schema: { type: string, enum: [queued, running, waiting, done, failed, cancelled, needs_attention] } }
   *       - { in: query, name: needsAttention, schema: { type: boolean } }
   *       - { in: query, name: from, schema: { type: string }, description: 'Created at or after (a date or a date-time)' }
   *       - { in: query, name: to, schema: { type: string }, description: 'Created at or before (a date includes the whole day)' }
   *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 200, default: 50 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *     responses:
   *       200:
   *         description: '`{ items, nextCursor, unattendedPause }`'
   *       400:
   *         description: '`VALIDATION_FAILED` (a filter), `INVALID_CURSOR`'
   *       403:
   *         description: Admin access required
   */
  app.get(buildServerPath('/api/admin/runs'), adminAuth, async (req, res) => {
    const filters = listFiltersOf(req.query);
    const limit = limitFrom(req.query.limit, { fallback: 50, max: 200 });
    const page = await listAdminRuns({ filters, limit, cursor: req.query.cursor });
    let unattendedPause = null;
    try {
      unattendedPause = await readUnattendedPause();
    } catch (error) {
      logger.warn('The pause of unattended runs could not be read for the run list', {
        component: COMPONENT,
        error: error.message
      });
    }
    res.json({ ...page, unattendedPause });
  });

  /**
   * @swagger
   * /api/admin/workflow-health:
   *   get:
   *     summary: The health of each workflow over the last 30 days
   *     description: |
   *       Per workflow of the new engine that ran in the last 30 days: how many runs
   *       started (`runs`), how many failed or need their owner's choice (`failed`) and
   *       their share (`failedShare`, 0 to 1), the median duration of the runs that ended
   *       (`medianDurationSeconds`), and the category and time of the last failure
   *       (`lastFailure`: `input`, `model`, `tool`, `limit`, `server`, `needs_attention`,
   *       `step`). Read from the run summaries: no input, answer or message. A workflow
   *       without runs in that time is not listed. `use` counts all workflows together:
   *       `workflows` that ran, `people` who started a run themselves, `runs` started,
   *       `ended` and `finished` ones, `finishedShare` (of the ended ones, 0 to 1, or null)
   *       and `medianWaitSeconds` a run waited for an answer of a person (or null). Tests
   *       from the editor count nowhere.
   *     tags: [Admin - Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: '`{ items: [{ workflowId, runs, failed, failedShare, medianDurationSeconds, lastFailure }], use, days }`'
   *       403:
   *         description: Admin access required
   */
  app.get(buildServerPath('/api/admin/workflow-health'), adminAuth, async (req, res) => {
    const summaries = await listWorkflowRunSummaries();
    res.json({
      items: workflowHealthOf(summaries),
      use: workflowUseOf(summaries),
      days: HEALTH_DAYS
    });
  });

  /**
   * @swagger
   * /api/admin/pending-interactions:
   *   get:
   *     summary: List the questions and approvals that wait for an answer
   *     description: |
   *       What holds up a workflow run, what names an approver group, and what belongs to a run
   *       of no person, the oldest first. A person's own chat is not listed. A row says which
   *       run waits (`runId`, `workflow`, `stepTitle`), since when (`createdAt`), whom the run
   *       runs as (`principal`) and who answers (`waitsFor.type`: `owner`, `groups` with their
   *       ids and names, or `admins` for a run of no person). `mayAnswer` says whether an admin
   *       may answer it. Never the question itself: `GET /api/interactions/pending` returns
   *       those the caller may read, and is written to the audit log.
   *     tags: [Admin - Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 200, default: 50 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *     responses:
   *       200:
   *         description: '`{ items, nextCursor }`'
   *       400:
   *         description: '`INVALID_CURSOR`'
   *       403:
   *         description: Admin access required
   */
  app.get(buildServerPath('/api/admin/pending-interactions'), adminAuth, async (req, res) => {
    const limit = limitFrom(req.query.limit, { fallback: 50, max: 200 });
    res.json(pageOfList(await listWaitingInteractions(), { limit, cursor: req.query.cursor }));
  });

  /**
   * @swagger
   * /api/admin/follow-ups:
   *   get:
   *     summary: List the follow-ups that have not run yet
   *     description: |
   *       Every follow-up a chat scheduled that waits for its time (`scheduled`) or is being
   *       started (`starting`), the earliest due first. A follow-up that ran or was cancelled
   *       is not listed: its run is in `GET /api/admin/runs` (origin `followup`). Metadata
   *       only: the chat, the owner, when it is due, its generation, and whether it was
   *       scheduled in a run that read content from outside (`tainted`). Never the prompt.
   *     tags: [Admin - Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - { in: query, name: state, schema: { type: string, enum: [scheduled, starting] } }
   *       - { in: query, name: user, schema: { type: string }, description: The id of the owner }
   *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 200, default: 50 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *     responses:
   *       200:
   *         description: '`{ items, nextCursor }`'
   *       400:
   *         description: '`VALIDATION_FAILED` (a filter), `INVALID_CURSOR`'
   *       403:
   *         description: Admin access required
   */
  app.get(buildServerPath('/api/admin/follow-ups'), adminAuth, async (req, res) => {
    const limit = limitFrom(req.query.limit, { fallback: 50, max: 200 });
    const state = req.query.state === undefined || req.query.state === '' ? null : req.query.state;
    res.json(
      await listPendingFollowUps({
        state: typeof state === 'string' || state === null ? state : String(state),
        user: nameOf(req.query.user, 'user'),
        limit,
        cursor: req.query.cursor
      })
    );
  });

  /**
   * @swagger
   * /api/admin/runs/_pause-unattended:
   *   post:
   *     summary: Pause unattended runs
   *     description: |
   *       No unattended run starts from now on: a scheduled run (also "Run now") stays
   *       queued, one whose approval is answered waits, a legacy workflow's schedule
   *       trigger is held and its webhook answers 503 (the payload is not kept). Runs
   *       that are running may finish for `drainMinutes`; after that each server process
   *       puts back what it still runs: a run that can be continued goes back to the
   *       queue (the time paused does not count against `resumeMaxAgeMinutes`), any
   *       other ends as interrupted. Chat answers are not affected. The pause is stored and survives a restart; it ends only with
   *       `POST /api/admin/runs/_resume`. Sent while paused, it keeps the start of the
   *       pause and sets a new drain time from now. Written to the audit log.
   *     tags: [Admin - Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [drainMinutes]
   *             properties:
   *               drainMinutes: { type: integer, minimum: 0, maximum: 1440 }
   *     responses:
   *       200:
   *         description: '`{ paused: true, since, drainMinutes, drainEndsAt, draining, resumedAt: null }`'
   *       400:
   *         description: '`VALIDATION_FAILED`: drainMinutes missing or out of range'
   *       403:
   *         description: Admin access required
   */
  app.post(buildServerPath('/api/admin/runs/_pause-unattended'), adminAuth, async (req, res) => {
    const { pause, changed } = await pauseUnattended({ drainMinutes: req.body?.drainMinutes });
    auditPause(
      req,
      changed ? 'Admin paused unattended runs' : 'Admin changed the drain time of the pause',
      {
        drainMinutes: pause.drainMinutes,
        drainEndsAt: pause.drainEndsAt,
        since: pause.since
      }
    );
    res.json(pause);
  });

  /**
   * @swagger
   * /api/admin/runs/_resume:
   *   post:
   *     summary: Resume unattended runs
   *     description: |
   *       Ends the pause: the queued unattended runs start (the runs put back at the end
   *       of the drain time continue where they were), and each held legacy schedule
   *       trigger the workflow still has fires once (on the server that runs the
   *       schedules, within a scheduler tick). Without a pause nothing changes. Written
   *       to the audit log.
   *     tags: [Admin - Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: '`{ paused: false, since: null, drainMinutes: null, drainEndsAt: null, draining: false, resumedAt }`'
   *       403:
   *         description: Admin access required
   */
  app.post(buildServerPath('/api/admin/runs/_resume'), adminAuth, async (req, res) => {
    const { pause, changed } = await resumeUnattended();
    auditPause(
      req,
      changed
        ? 'Admin resumed unattended runs'
        : 'Admin resumed unattended runs; they were not paused',
      { wasPaused: changed }
    );
    res.json(pause);
  });

  /**
   * @swagger
   * /api/admin/runs/{runId}/_cancel:
   *   post:
   *     summary: Stop a run and the runs it started
   *     description: |
   *       Stops any user's run: what it does right now (a model call, a workflow it
   *       launched), its stored job, and every run it started that waits or runs on the
   *       run service. A run that waited to start ends as cancelled; a running one stops
   *       at its next step on whichever server process runs it. Every call is written to
   *       the audit log with the admin, the run and whom it runs as, also one that found
   *       nothing running (a run, and a workflow or agent execution, that has ended is
   *       left as it is). The owner stops their own run with
   *       `POST /api/runs/{runId}/human-events` (`kind: 'stop'`).
   *
   *       A sub-agent that works in the background is stopped by its own run id; its
   *       owner reads "An administrator stopped it." on its row. A sub-agent the answer
   *       waits for has nothing of its own to stop (`409`): stop the run that started it.
   *     tags: [Admin - Runs]
   *     security:
   *       - bearerAuth: []
   *       - sessionAuth: []
   *     parameters:
   *       - { in: path, name: runId, required: true, schema: { type: string } }
   *     responses:
   *       200:
   *         description: >-
   *           Stopped. `effect` names what was aborted (`chat_aborted`, `execution_cancelled`,
   *           `execution_cancel_relayed`, `sub_agent_stopped`), `jobState` the job's state after the stop
   *           (`cancelled`, or `running` while its process stops it), `children` the runs it
   *           started that were stopped with it.
   *       403:
   *         description: Admin access required
   *       404:
   *         description: No such run (NOT_FOUND)
   *       409:
   *         description: '`RUN_NOT_ACTIVE`: the run and the runs it started have ended'
   */
  app.post(buildServerPath('/api/admin/runs/:runId/_cancel'), adminAuth, async (req, res) => {
    const { runId } = req.params;
    assertValidId(runId, 'run');
    const target = await runToStop(runId, req.user);
    if (!target) throw new ServiceError('NOT_FOUND', 'Run not found');
    const outcome = await stopRunAsAdmin(req, runId, target, {
      via: 'POST /api/admin/runs/:runId/_cancel'
    });
    if (!outcome.stoppedSomething) {
      throw new ServiceError('RUN_NOT_ACTIVE', 'The run and the runs it started have ended');
    }
    res.json({
      runId,
      effect: outcome.effect,
      jobState: outcome.job?.state ?? null,
      children: outcome.children.map(child => ({
        runId: child.runId,
        effect: child.effect,
        jobState: child.job?.state ?? null
      }))
    });
  });
}
