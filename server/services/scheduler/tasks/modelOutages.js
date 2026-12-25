// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The model outages of the last days, from the scheduled runs that failed in
 * them, and their restart by an administrator (#4588).
 *
 * An outage is a model and the failures that followed each other closely.
 * Nothing about it is stored: it is read from `run.outage` of the runs
 * (`modelWait.js`).
 *
 * A restart starts only what can start without doing anything twice
 * ({@link leftOutBecause}). A started run is a new run of the task with the
 * trigger `restart`. It waits for its model like any run after an outage, so
 * it starts when the model answers, a few at a time, as whom the task runs and
 * with the rights, the pause and the limits of that moment.
 *
 * @module services/scheduler/tasks/modelOutages
 */
import { createHash } from 'node:crypto';
import { recordOutageRestart } from '../../../telemetry/metrics.js';
import { pauseRefusalOf } from '../../agents/agentPause.js';
import { getScheduledTaskRepository, MAX_RUN_PAGE, slotRunId } from './ScheduledTaskRepository.js';
import { announceTaskChanged } from './taskEvents.js';
import { attachQueuedRun, endedInOutage, newRunDocument } from './taskModel.js';
import { WAITING_FOR_MODEL } from './modelWait.js';
import { currentPolicy } from './taskService.js';

const HOUR_MS = 60 * 60_000;

/** How far back outages are listed. */
export const OUTAGE_DAYS = 7;
/** Failures of a model further apart than this belong to two outages. */
const GAP_MS = 2 * HOUR_MS;
/** Hours a restarted run waits for its model when waiting is switched off. */
const RESTART_WAIT_HOURS = 1;

/** How long the list of the administration page is reused. */
const LIST_TTL_MS = 15_000;

const timeOf = run => Date.parse(run.outage.at);
const lastTimeOf = run => Date.parse(run.outage.lastAt || run.outage.at);

function outageIdOf(modelId, startedAt) {
  const digest = createHash('sha256').update(`${modelId}|${startedAt}`).digest('hex');
  return `out-${digest.slice(0, 24)}`;
}

/** The runs of a task that a model outage hit since `from`, newest first. */
async function outageRunsOf(repository, taskId, from) {
  const found = [];
  let cursor = null;
  do {
    const page = await repository.listRuns(taskId, {
      limit: MAX_RUN_PAGE,
      ...(cursor ? { cursor } : {})
    });
    for (const run of page.items) {
      // Newest first by when the run was planned; a wait ends at most days later.
      if (Date.parse(run.queuedAt) < from) return found;
      if (run.outage?.modelId && Number.isFinite(timeOf(run))) found.push(run);
    }
    cursor = page.nextCursor;
  } while (cursor);
  return found;
}

/** Every outage with its runs: `{ id, modelId, startedAt, lastFailureAt, hits: [{task, run}] }`. */
async function outagesWithRuns(repository, now) {
  const from = now - OUTAGE_DAYS * 24 * HOUR_MS;
  const byModel = new Map();
  for await (const task of repository.scanTasks()) {
    // Most tasks met no outage: their runs are not read.
    if (!(Date.parse(task.lastOutageAt) >= from)) continue;
    for (const run of await outageRunsOf(repository, task.id, from)) {
      const { modelId } = run.outage;
      if (!byModel.has(modelId)) byModel.set(modelId, []);
      byModel.get(modelId).push({ task, run });
    }
  }
  const outages = [];
  for (const [modelId, hits] of byModel) {
    // A restarted run keeps the time of the failure it repeats: the later one is newer.
    hits.sort(
      (a, b) =>
        timeOf(a.run) - timeOf(b.run) || Date.parse(a.run.queuedAt) - Date.parse(b.run.queuedAt)
    );
    let current = null;
    for (const hit of hits) {
      const { at } = hit.run.outage;
      if (!current || Date.parse(at) - Date.parse(current.lastFailureAt) > GAP_MS) {
        current = {
          id: outageIdOf(modelId, at),
          modelId,
          startedAt: at,
          lastFailureAt: at,
          hits: []
        };
        outages.push(current);
      }
      if (lastTimeOf(hit.run) > Date.parse(current.lastFailureAt)) {
        current.lastFailureAt = hit.run.outage.lastAt;
      }
      current.hits.push(hit);
    }
  }
  return outages.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

/**
 * Why a failed run is not started again; null when it can be.
 *
 * @param {Object} task - As it is now
 * @param {Object} run
 * @param {Set<string>} newest - The newest failed run of each task in the outage
 * @returns {string|null} One of `OUTAGE_RESTART_OUTCOMES` (`telemetry/metrics.js`)
 */
function leftOutBecause(task, run, newest) {
  if (run.restartedAs) return 'already_restarted';
  // What a webhook call brought is not stored for a second run; and a run that
  // may have changed something is its owner's to decide.
  if (run.mayHaveChanged === true || run.trigger === 'webhook' || (run.continuations || 0) > 0) {
    return 'may_have_changed';
  }
  if (!newest.has(run.id)) return 'newer_run';
  if (Date.parse(task.lastSuccessfulRunAt) > timeOf(run)) return 'later_success';
  if (task.status === 'paused' || task.status === 'disabled') return 'not_active';
  if (task.activeRun) return 'busy';
  return null;
}

/** The runs of an outage that failed, each with why it is left out (or null). */
function sorted(outage) {
  const failed = outage.hits.filter(({ run }) => endedInOutage(run));
  const newest = new Map();
  for (const { task, run } of failed) newest.set(task.id, run.id);
  const newestIds = new Set(newest.values());
  return failed.map(({ task, run }) => ({
    task,
    run,
    leftOut: leftOutBecause(task, run, newestIds)
  }));
}

function countsOf(reasons) {
  const counts = {};
  for (const reason of reasons) if (reason) counts[reason] = (counts[reason] || 0) + 1;
  return counts;
}

/**
 * The model outages of the last {@link OUTAGE_DAYS} days, newest first. Counts
 * only: no task, agent or person is named.
 *
 * @param {Object} [options]
 * @param {Object} [options.repository]
 * @param {number} [options.now]
 * @returns {Promise<Object[]>}
 */
export async function listModelOutages({
  repository = getScheduledTaskRepository(),
  now = Date.now()
} = {}) {
  const outages = await outagesWithRuns(repository, now);
  return outages.map(outage => {
    const runs = sorted(outage);
    return {
      id: outage.id,
      modelId: outage.modelId,
      startedAt: outage.startedAt,
      lastFailureAt: outage.lastFailureAt,
      failed: runs.length,
      waiting: outage.hits.filter(({ run }) => run.status === WAITING_FOR_MODEL).length,
      restartable: runs.filter(({ leftOut }) => !leftOut).length,
      leftOut: countsOf(runs.map(({ leftOut }) => leftOut))
    };
  });
}

let cached = null;

/**
 * {@link listModelOutages} for a page that asks often: one read at a time, and
 * its answer again for {@link LIST_TTL_MS}. A restart always reads anew.
 *
 * @param {Object} [options]
 * @param {number} [options.now]
 * @param {() => Promise<Object[]>} [options.read]
 * @returns {Promise<Object[]>}
 */
export function recentModelOutages({ now = Date.now(), read = () => listModelOutages() } = {}) {
  if (cached && now - cached.at < LIST_TTL_MS) return cached.items;
  const entry = { at: now, items: read() };
  cached = entry;
  // A failed read is not kept.
  entry.items.catch(() => {
    if (cached === entry) cached = null;
  });
  return entry.items;
}

/** Start one run again. Everything is checked once more under the task's lock. */
async function restartRun({ task, run }, { repository, now, waitHours }) {
  // The same id for the same failed run: a second click finds the first one.
  const id = slotRunId(task.id, Date.parse(run.queuedAt), `restart|${run.id}`);
  let outcome = null;
  let next = null;
  await repository.mutateTask(task.id, stored => {
    next = null;
    outcome =
      stored.activeRun?.id === id || stored.lastRun?.id === id
        ? 'already_restarted'
        : leftOutBecause(stored, run, new Set([run.id]));
    if (outcome) return null;
    next = newRunDocument(stored, {
      trigger: 'restart',
      status: 'queued',
      now,
      id,
      scheduledFor: run.scheduledFor,
      extra: {
        status: WAITING_FOR_MODEL,
        restartOf: run.id,
        // Still the outage of the first run, until the model answers: a wait
        // that expires is an outage too, not a failure of the task.
        outage: { modelId: run.outage.modelId, reason: run.outage.reason, at: run.outage.at },
        waiting: {
          modelId: run.outage.modelId,
          since: new Date(now).toISOString(),
          until: new Date(now + waitHours * HOUR_MS).toISOString(),
          tries: 0,
          notBefore: new Date(now).toISOString()
        }
      }
    });
    attachQueuedRun(stored, next);
    stored.activeRun.waiting = next.waiting;
    return stored;
  });
  if (outcome || !next) return outcome || 'not_active';
  await repository.createRun(next);
  await repository.mutateRun(task.id, run.id, stored => ({ ...stored, restartedAs: id }));
  announceTaskChanged(task.id);
  return null;
}

/**
 * Start the runs of an outage again that can start safely.
 *
 * @param {string} outageId
 * @param {Object} [options]
 * @param {Object} [options.repository]
 * @param {number} [options.now]
 * @returns {Promise<{modelId: string, started: number, leftOut: Object<string, number>}|null>}
 *   null for an outage that is not known (any more)
 */
export async function restartOutage(
  outageId,
  { repository = getScheduledTaskRepository(), now = Date.now() } = {}
) {
  const outage = (await outagesWithRuns(repository, now)).find(({ id }) => id === outageId);
  if (!outage) return null;
  const waitHours = currentPolicy().settings.modelWaitHours || RESTART_WAIT_HOURS;
  const reasons = [];
  let started = 0;
  for (const { task, run, leftOut } of sorted(outage)) {
    const reason =
      leftOut ||
      ((await pauseRefusalOf(task.agentId)) ? 'not_active' : null) ||
      (await restartRun({ task, run }, { repository, now, waitHours }));
    if (reason) reasons.push(reason);
    else started += 1;
  }
  cached = null;
  const leftOut = countsOf(reasons);
  recordOutageRestart('started', started);
  for (const [reason, count] of Object.entries(leftOut)) recordOutageRestart(reason, count);
  return { modelId: outage.modelId, started, leftOut };
}
