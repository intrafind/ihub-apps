// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * User scheduled tasks as a scheduler source: the due-finder.
 *
 * The scheduler owner keeps an in-memory index — task id → next run, queued
 * run — rebuilt from storage when it becomes the owner (and periodically),
 * and updated on every change any worker announces (`taskEvents.js`). The
 * filesystem provider has no query index, so this is what keeps a tick from
 * reading every task; a database provider could answer "what is due" from an
 * indexed column instead without changing anything above this file.
 *
 * On a tick it
 *   - hands runs that are `queued` (run-now, an approved continuation, a run
 *     whose submit did not get through) to the run executor
 *     (`services/run/jobs/RunExecutor.js`), which executes them as jobs
 *     anywhere in the cluster, within the unattended pool;
 *   - plans every task whose next run is due: under the task's lock it
 *     re-reads the task, plans the slot (`taskModel.planDueSlot`: run it,
 *     skip it because the previous run is still going, or record what a
 *     stopped scheduler missed and catch up the latest missed slot), moves
 *     the task to its next run, stores the run records and submits the run.
 *
 * The plan is a conditional write under the advisory scheduler lock, which a
 * stalled due-finder can outlive, so two due-finders can plan the same slot.
 * The run of a planned slot therefore has an id derived from the task and the
 * slot time, its document is created create-only, and so is its job: the
 * second plan overwrites nothing and its submit is the same job. A task the
 * stalled plan left pointing at a run that has ended is released from it at
 * the next hand-over.
 *
 * At every rebuild it also settles what an earlier version left (the
 * switch-over): a run document left `queued` or `running` by the runner of an
 * earlier version (it carries no job id) is closed as failed and interrupted,
 * and a task whose owner snapshot has no `capturedAt` gets the time of this
 * start, so no task pauses at the upgrade.
 *
 * @module services/scheduler/tasks/taskSource
 */
import logger from '../../../utils/logger.js';
import { getScheduledTaskRepository } from './ScheduledTaskRepository.js';
import {
  applyRunOutcome,
  holdTask,
  isFinalRunStatus,
  isOlderThanDays,
  jobRunIdOf,
  planDueSlot,
  reasonOf
} from './taskModel.js';
import { onTaskChanged, announceTaskChanged } from './taskEvents.js';
import { currentPolicy, failAwaitingRun, pruneTaskRuns } from './taskService.js';
import { closeTaskRun, endSupersededRun, PRINCIPAL_STALE_MESSAGE } from './taskExecution.js';
import { getRunExecutor, SHUTTING_DOWN } from '../../run/jobs/RunExecutor.js';
import { scheduledActsAs } from '../../agents/runAgent.js';
import { scheduledRunSpec } from '../../run/jobs/recipes.js';
import { isFinalState } from '../../run/jobs/lease.js';
import { isOwnerSnapshotStale } from './ownerPrincipal.js';
import { runLimitSettings } from '../../run/limits.js';
import { RUN_QUEUE_FULL } from '../../run/jobs/admission.js';
import { recordModelWait } from '../../../telemetry/metrics.js';
import { ModelRecovery, WAITING_FOR_MODEL } from './modelWait.js';
import { getWebhookNonceStore } from './taskWebhooks.js';

const COMPONENT = 'ScheduledTaskSource';

/** The reason of a run the server stopped while it was in flight. */
const INTERRUPTED_MESSAGE = 'The server stopped while the run was in progress';

export const SCHEDULED_TASK_SOURCE_ID = 'scheduled-tasks';

/** How often the run history retention sweep runs. */
const RETENTION_SWEEP_MS = 24 * 60 * 60_000;
/** How often the nonces of webhook calls that are too old are deleted. */
const NONCE_SWEEP_MS = 10 * 60_000;
/** Runs started per tick and model after an outage. */
const STARTS_PER_TICK = 2;

/**
 * Whether a task's owner has not been seen for longer than
 * `platform.runs.principalMaxAgeDays` (`ownerPrincipal.isOwnerSnapshotStale`).
 *
 * @param {Object} task
 * @param {Object} options
 * @param {number} options.now
 * @param {Object} [options.platform]
 * @returns {boolean}
 */
export function isTaskOwnerStale(task, { now, platform }) {
  const maxAgeDays = runLimitSettings(platform || currentPolicy().platform).principalMaxAgeDays;
  return isOwnerSnapshotStale(task, { now, maxAgeDays });
}

/**
 * The groups of a task's owner as the task holds them now, for a claim of the
 * task's job (`claim.js`, `principalRefresh`): the owner's requests refresh
 * the task's snapshot (`principalRefresh.js`), not the job, so a job that
 * waited (for an approval) judges the owner's age by the task. Only for the
 * job's own principal; null without a time.
 *
 * @param {Object} task
 * @param {Object|null} job - As `JobStore.read` answers
 * @returns {{id: string, groups: string[], capturedAt: string}|null}
 */
export function principalRefreshOf(task, job) {
  const owner = task?.owner;
  if (!owner?.capturedAt || !Number.isFinite(Date.parse(owner.capturedAt))) return null;
  const id = String(owner.userId || task.ownerId);
  if (job?.head?.principalRef?.id !== id) return null;
  return {
    id,
    groups: Array.isArray(owner.groups) ? owner.groups.map(String) : [],
    capturedAt: owner.capturedAt
  };
}

export class ScheduledTaskSource {
  /**
   * @param {Object} [options]
   * @param {() => Object} [options.repository]
   * @param {() => (import('../../run/jobs/RunExecutor.js').RunExecutor|null)} [options.executor]
   * @param {() => ReturnType<typeof currentPolicy>} [options.policy]
   * @param {() => void} [options.poke] - Ask the scheduler for a tick soon.
   * @param {ModelRecovery} [options.recovery] - Which models answer again.
   */
  constructor({
    repository = () => getScheduledTaskRepository(),
    executor = () => getRunExecutor(),
    policy = currentPolicy,
    poke = () => {},
    recovery = new ModelRecovery({ onReady: () => poke() }),
    sweepNonces = now => getWebhookNonceStore().sweep(now)
  } = {}) {
    this.id = SCHEDULED_TASK_SOURCE_ID;
    this.repository = repository;
    this.executor = executor;
    this.policy = policy;
    this.poke = poke;
    this.recovery = recovery;
    this.sweepNonces = sweepNonces;
    /** @type {Map<string, {nextRunAt: number|null, queuedRunId: string|null, waiting: Object|null, ownerId: string}>} */
    this.index = new Map();
    /** Queued runs handed to the executor since the task last changed. */
    this.handed = new Set();
    /**
     * `<taskId>/<runId>` of a queued `activeRun` without a run document, seen
     * at a rebuild. 'Run now' writes the task before the run document, so one
     * sighting may be that window; the second rebuild releases the task.
     */
    this._unwritten = new Set();
    this.active = false;
    this._lastSweep = 0;
    this._warnedNoExecutor = false;
    this._unsubscribe = onTaskChanged(taskId => {
      if (!this.active) return;
      this.refresh(taskId)
        .then(() => this.poke())
        .catch(error =>
          logger.warn('Scheduled task index refresh failed', {
            component: COMPONENT,
            taskId,
            error: error.message
          })
        );
    });
  }

  /** Put a task into (or take it out of) the index. */
  _indexTask(task) {
    const queuedRunId = task.activeRun?.status === 'queued' ? task.activeRun.id : null;
    const nextRunAt =
      task.status === 'active' && task.nextRunAt ? Date.parse(task.nextRunAt) : null;
    const waiting =
      task.activeRun?.status === WAITING_FOR_MODEL && task.activeRun.waiting
        ? { runId: task.activeRun.id, ...task.activeRun.waiting }
        : null;
    if (!queuedRunId && !waiting && (nextRunAt === null || !Number.isFinite(nextRunAt))) {
      this.index.delete(task.id);
      return;
    }
    this.index.set(task.id, {
      nextRunAt: Number.isFinite(nextRunAt) ? nextRunAt : null,
      queuedRunId,
      waiting,
      ownerId: task.ownerId
    });
  }

  /**
   * Re-read one task into the index.
   *
   * @param {string} taskId
   */
  async refresh(taskId) {
    const task = await this.repository().getTask(taskId);
    this.handed.delete(taskId);
    if (!task) this.index.delete(taskId);
    else this._indexTask(task);
  }

  async rebuild({ now, reason }) {
    const { configured } = this.policy();
    const repository = this.repository();
    if (!configured || !repository.isAvailable()) {
      this.active = false;
      this.index.clear();
      return;
    }
    this.active = true;
    this.handed.clear();
    const next = new Map();
    this.index = next;
    const unwritten = new Set();
    for await (const task of repository.scanTasks()) {
      let current = task;
      try {
        current = (await this._switchOver(current, now, unwritten)) || current;
        current = current.activeRun ? (await this._recover(current, now)) || current : current;
      } catch (error) {
        logger.warn('Could not settle the state of a scheduled task at a rebuild', {
          component: COMPONENT,
          taskId: task.id,
          error: error.message
        });
      }
      this._indexTask(current);
    }
    this._unwritten = unwritten;
    logger.info('Scheduled task index built', {
      component: COMPONENT,
      reason,
      indexed: this.index.size
    });
  }

  /**
   * The switch-over from an earlier version: an owner snapshot without
   * `capturedAt` gets the time of this start (no task pauses at the upgrade),
   * and a run document the runner of an earlier version left `queued` or
   * `running` (it carries no job id) is closed as failed and interrupted.
   * Nothing starts twice.
   *
   * A task in flight without a run document is released too: at once when
   * the run was `running`, and at the second rebuild that sees it when it was
   * `queued` ('Run now' stores the task before the run document, so the first
   * sighting can fall between the two writes).
   *
   * @param {Object} task
   * @param {number} now
   * @param {Set<string>} [unwritten] - Collects the queued runs without a document seen now
   * @returns {Promise<Object|null>} The task as it is now
   */
  async _switchOver(task, now, unwritten = new Set()) {
    const repository = this.repository();
    let current = task;
    if (current.owner && !current.owner.capturedAt) {
      const { task: updated } = await repository.mutateTask(current.id, stored => {
        if (!stored.owner || stored.owner.capturedAt) return null;
        stored.owner = { ...stored.owner, capturedAt: new Date(now).toISOString() };
        return stored;
      });
      current = updated || current;
    }
    const active = current.activeRun;
    if (!active || (active.status !== 'queued' && active.status !== 'running')) return current;
    const run = await repository.getRun(current.id, active.id);
    if (run?.jobRunId) return current;
    if (!run && active.status === 'queued') {
      const key = `${current.id}/${active.id}`;
      unwritten.add(key);
      if (!this._unwritten.has(key)) return current;
    }
    // A continuation approved after the upgrade carries its job id; one that
    // does not was left by the earlier runner.
    await closeTaskRun(
      current.id,
      active.id,
      { status: 'failed', code: 'INTERRUPTED', message: INTERRUPTED_MESSAGE },
      { repository, now: () => now }
    );
    if (!run) {
      // No run document at all (a partial write, a deletion): release the task.
      await repository.mutateTask(current.id, stored => {
        if (stored.activeRun?.id !== active.id) return null;
        return applyRunOutcome(
          stored,
          {
            ...active,
            status: 'failed',
            finishedAt: new Date(now).toISOString(),
            reason: reasonOf('INTERRUPTED', INTERRUPTED_MESSAGE, now)
          },
          { now, settings: this.policy().settings }
        );
      });
    }
    return repository.getTask(current.id);
  }

  /**
   * Settle what the executor cannot see from its records: a run whose job
   * ended or is gone while the run document still says it is in flight, and
   * an approval that expired while nobody swept.
   */
  async _recover(task, now) {
    const active = task.activeRun;
    if (!active) return task;
    const repository = this.repository();
    if (active.status === 'running' || active.status === 'queued') {
      const run = await repository.getRun(task.id, active.id);
      if (run && isFinalRunStatus(run.status)) return (await this._releaseEnded(task, run)) || task;
      const executor = this.executor();
      if (!run?.jobRunId || !executor) return task;
      let job;
      try {
        job = await executor.store.read(run.jobRunId);
      } catch (error) {
        // A failed read says nothing about the job: decide at the next rebuild.
        logger.warn('Could not read the job of a scheduled run; it is looked at again later', {
          component: COMPONENT,
          taskId: task.id,
          error: error.code || error.message
        });
        return task;
      }
      if (job && isFinalState(job.state)) {
        await closeTaskRun(
          task.id,
          active.id,
          {
            status: job.state === 'done' ? 'succeeded' : job.state,
            code: job.latest?.endState?.code || 'INTERRUPTED',
            message: 'The run ended while the server was busy elsewhere'
          },
          { repository, now: () => now }
        );
        return repository.getTask(task.id);
      }
      if (!job && active.status === 'running') {
        await closeTaskRun(
          task.id,
          active.id,
          { status: 'failed', code: 'INTERRUPTED', message: INTERRUPTED_MESSAGE },
          { repository, now: () => now }
        );
        return repository.getTask(task.id);
      }
      return task;
    }
    if (active.status === 'awaiting_approval') {
      const run = await repository.getRun(task.id, active.id);
      const expiresAt = run?.approval?.expiresAt ? Date.parse(run.approval.expiresAt) : null;
      if (!run || (expiresAt && expiresAt < now)) {
        await failAwaitingRun(
          task.id,
          active.id,
          null,
          'APPROVAL_TIMED_OUT',
          'The approval timed out'
        );
        return repository.getTask(task.id);
      }
    }
    return task;
  }

  async runDue({ now }) {
    if (now - (this._lastNonceSweep || 0) >= NONCE_SWEEP_MS) {
      this._lastNonceSweep = now;
      // The nonces of webhook calls too old to be accepted again. Webhooks of workflows
      // keep theirs in the same store, so this runs without scheduled tasks too.
      Promise.resolve()
        .then(() => this.sweepNonces(now))
        .catch(error =>
          logger.warn('Webhook nonce sweep failed', { component: COMPONENT, error: error.message })
        );
    }
    const { configured, settings } = this.policy();
    if (!configured) {
      if (this.active) this.clear();
      return;
    }
    // Switched on since the last rebuild: build the index now rather than
    // at the next periodic rebuild.
    if (!this.active) await this.rebuild({ now, reason: 'enabled' });
    if (!this.active) return;
    await this._startWaiting(now);
    for (const [taskId, entry] of [...this.index]) {
      if (entry.queuedRunId && !this.handed.has(taskId)) {
        try {
          await this._handOver(taskId, entry.queuedRunId, now);
        } catch (error) {
          logger.error('Could not hand a queued scheduled run to the executor', {
            component: COMPONENT,
            taskId,
            error: error.message
          });
        }
      }
      if (entry.nextRunAt !== null && entry.nextRunAt <= now) {
        try {
          await this._claim(taskId, now, settings);
        } catch (error) {
          logger.error('Could not claim a scheduled task slot', {
            component: COMPONENT,
            taskId,
            error: error.message
          });
        }
      }
    }
    if (now - this._lastSweep >= RETENTION_SWEEP_MS) {
      this._lastSweep = now;
      this.sweepRuns(now, settings).catch(error =>
        logger.warn('Scheduled run retention sweep failed', {
          component: COMPONENT,
          error: error.message
        })
      );
    }
  }

  /**
   * The runs that wait for their model: end those whose time ran out, and
   * start those whose model answers again. A few per model and tick, so that
   * a model that just came back is not overloaded again.
   *
   * @param {number} now
   */
  async _startWaiting(now) {
    const waiting = [...this.index]
      .filter(([, entry]) => entry.waiting)
      .sort(([, a], [, b]) => Date.parse(a.waiting.since) - Date.parse(b.waiting.since));
    this.recovery.keepOnly(new Set(waiting.map(([, entry]) => entry.waiting.modelId)));
    const started = new Map();
    for (const [taskId, { waiting: wait }] of waiting) {
      const { runId, modelId, until, notBefore } = wait;
      try {
        if (Date.parse(until) <= now) {
          await this._endWait(taskId, runId, now);
          continue;
        }
        if (Date.parse(notBefore) > now || !this.recovery.isReady(modelId)) continue;
        const count = started.get(modelId) || 0;
        if (count >= STARTS_PER_TICK) continue;
        started.set(modelId, count + 1);
        await this._endOfWait(taskId, runId);
      } catch (error) {
        logger.error('Could not go on with a scheduled run that waits for its model', {
          component: COMPONENT,
          taskId,
          error: error.message
        });
      }
    }
  }

  /** The model answers: the run goes back into the line, from its beginning. */
  async _endOfWait(taskId, runId) {
    const repository = this.repository();
    let queued = false;
    const run = await repository.mutateRun(taskId, runId, stored => {
      if (stored.status !== WAITING_FOR_MODEL) return null;
      queued = true;
      return {
        ...stored,
        status: 'queued',
        reason: null,
        ...(stored.outage ? { outage: { ...stored.outage, passed: true } } : {}),
        startedAt: null,
        jobRunId: stored.jobRunId || jobRunIdOf(taskId, runId)
      };
    });
    if (queued) recordModelWait('started');
    if (run?.status !== 'queued') return;
    await repository.mutateTask(taskId, stored => {
      if (stored.activeRun?.id !== runId) return null;
      const { waiting: _waited, ...active } = stored.activeRun;
      stored.activeRun = { ...active, status: 'queued', startedAt: null };
      return stored;
    });
    // Handed over by this tick, which goes through the index next.
    await this.refresh(taskId);
    announceTaskChanged(taskId);
  }

  /** The model did not answer in time: the run ends as failed. */
  async _endWait(taskId, runId, now) {
    const repository = this.repository();
    await closeTaskRun(
      taskId,
      runId,
      {
        status: 'failed',
        code: 'MODEL_WAIT_EXPIRED',
        message: 'The model did not answer again in time'
      },
      { repository, now: () => now }
    );
    recordModelWait('expired');
    await this._endJob(taskId, runId, 'MODEL_WAIT_EXPIRED');
    await this.refresh(taskId);
  }

  /** End the job of a run that waited and will not start. */
  async _endJob(taskId, runId, code) {
    await this.executor()?.cancel(jobRunIdOf(taskId, runId), { by: 'system', code });
  }

  /**
   * Hand a queued run to the executor: submit its job, or wake the job that
   * waits (an approval was given), or leave it to the executor when its job
   * is queued or running already.
   */
  async _handOver(taskId, runId, now = Date.now()) {
    const executor = this.executor();
    if (!executor) {
      if (!this._warnedNoExecutor) {
        this._warnedNoExecutor = true;
        logger.warn('No run executor in this process; queued scheduled runs wait', {
          component: COMPONENT
        });
      }
      return;
    }
    const repository = this.repository();
    const [task, run] = await Promise.all([
      repository.getTask(taskId),
      repository.getRun(taskId, runId)
    ]);
    if (task && run && isFinalRunStatus(run.status)) {
      await this._releaseEnded(task, run);
      return;
    }
    if (!task || !run || run.status !== 'queued') return;
    const jobRunId = run.jobRunId || jobRunIdOf(taskId, runId);
    // A failed read is thrown (and logged by the tick, which tries again):
    // only a job that is not there is submitted.
    const job = await executor.store.read(jobRunId);
    this.handed.add(taskId);
    if (!job) {
      await this.submit(task, run, { now });
      return;
    }
    const principalRefresh = principalRefreshOf(task, job);
    const claimWith = principalRefresh ? { principalRefresh } : {};
    if (job.state === 'waiting') {
      await executor.wake(jobRunId, claimWith);
      return;
    }
    if (isFinalState(job.state)) {
      await closeTaskRun(
        taskId,
        runId,
        {
          status: job.state === 'done' ? 'succeeded' : job.state,
          code: job.latest?.endState?.code || 'RUN_FAILED',
          message: 'The run ended before it started'
        },
        { repository }
      );
      return;
    }
    if (job.state === 'queued') await executor.poke(jobRunId, claimWith);
  }

  /**
   * A task still in flight with a run that has ended: the end was applied to
   * a version of the task that a stalled due-finder overwrote afterwards. It
   * is applied again to the task as it is now; as long as the task points at
   * the run the end was not applied to it.
   *
   * @returns {Promise<Object|null>} The task as it is now
   */
  async _releaseEnded(task, run) {
    if (task.activeRun?.id !== run.id) return task;
    const { settings } = this.policy();
    const { task: updated } = await this.repository().mutateTask(task.id, stored => {
      if (stored.activeRun?.id !== run.id) return null;
      return applyRunOutcome(stored, run, {
        now: Date.parse(run.finishedAt) || Date.now(),
        settings
      });
    });
    if (updated) announceTaskChanged(task.id);
    return updated || task;
  }

  /**
   * Submit a queued run's job. Refused over the owner's quota: the run is
   * skipped with `RUN_QUEUE_FULL`. While this process shuts down the run
   * stays queued.
   *
   * @param {Object} task
   * @param {Object} run
   * @param {Object} [options]
   * @param {number} [options.now] - The time of the tick (ms)
   * @returns {Promise<boolean>} Whether it was admitted
   */
  async submit(task, run, { now = Date.now() } = {}) {
    const executor = this.executor();
    if (!executor) return false;
    try {
      await executor.submit(
        scheduledRunSpec(task, run, { now, actsAs: await scheduledActsAs(run) })
      );
      return true;
    } catch (error) {
      if (error?.code === SHUTTING_DOWN) {
        // No refusal: the run stays queued for the next start's hand-over.
        logger.info('A queued scheduled run waits for the next start', {
          component: COMPONENT,
          taskId: task.id
        });
        return false;
      }
      if (error?.code !== RUN_QUEUE_FULL) throw error;
      await closeTaskRun(
        task.id,
        run.id,
        {
          status: 'cancelled',
          code: RUN_QUEUE_FULL,
          message: 'The owner had as many runs waiting and running as allowed'
        },
        { repository: this.repository() }
      );
      return false;
    }
  }

  async _claim(taskId, now, settings) {
    const repository = this.repository();
    let plan = null;
    let stale = false;
    const { platform } = this.policy();
    const { task } = await repository.mutateTask(taskId, stored => {
      plan = null;
      stale = false;
      if (stored.status === 'active' && isTaskOwnerStale(stored, { now, platform })) {
        // Day 31 without a sign-in: the task pauses instead of running on
        // groups this old. The owner's next request resumes it.
        stale = true;
        holdTask(stored, 'paused', reasonOf('PRINCIPAL_STALE', PRINCIPAL_STALE_MESSAGE, now));
        return stored;
      }
      plan = planDueSlot(stored, { now, settings });
      return plan ? plan.task : null;
    });
    if (!task) {
      this.index.delete(taskId);
      return;
    }
    if (stale) {
      logger.info('Scheduled task paused until its owner signs in again', {
        component: COMPONENT,
        taskId
      });
      announceTaskChanged(taskId);
    }
    if (plan) {
      // Create-only: a second due-finder that planned the same slot after a
      // stall finds the run (with its chat, its start and maybe its end) and
      // leaves it alone.
      for (const run of plan.runs) await repository.createRun(run);
      if (plan.queued?.supersedes) {
        const waited = plan.queued.supersedes;
        await endSupersededRun(taskId, waited, { repository, now: () => now });
        await this._endJob(taskId, waited, 'NEWER_RUN_WAITS');
      }
      if (plan.queued) {
        logger.info('Scheduled task run queued', {
          component: COMPONENT,
          taskId,
          runId: plan.queued.id,
          trigger: plan.queued.trigger
        });
      }
      if (plan.runs.some(run => run.status === 'skipped')) announceTaskChanged(taskId);
    }
    this._indexTask(task);
    if (plan?.queued) {
      this.handed.add(taskId);
      await this.submit(task, plan.queued, { now });
    }
  }

  /**
   * Apply every task's retention limits (its own and the platform's) to its
   * run history, then remove runs whose task is gone. The count limit is also
   * applied when a run ends; this sweep is what makes the age limit take
   * effect for tasks that rarely run.
   *
   * @param {number} now
   * @param {Object} settings
   * @returns {Promise<number>} Runs deleted.
   */
  async sweepRuns(now, settings) {
    const repository = this.repository();
    const taskIds = new Set();
    let deleted = 0;
    for await (const task of repository.scanTasks()) {
      taskIds.add(task.id);
      try {
        deleted += await pruneTaskRuns(task, settings, now);
      } catch (error) {
        logger.warn('Could not prune the runs of a scheduled task', {
          component: COMPONENT,
          taskId: task.id,
          error: error.message
        });
      }
    }
    deleted += await this.sweepOrphanRuns(taskIds, now, settings);
    return deleted;
  }

  /**
   * Delete run records left behind by a deleted task (its delete could not
   * remove all of them) once they are past `runRetentionDays`.
   *
   * @param {Set<string>} taskIds - Tasks that exist.
   * @param {number} now
   * @param {Object} settings
   * @returns {Promise<number>}
   */
  async sweepOrphanRuns(taskIds, now, settings) {
    if (!(settings.runRetentionDays > 0)) return 0;
    const repository = this.repository();
    const orphans = [];
    for await (const run of repository.scanRuns()) {
      if (taskIds.has(run.taskId) || !isFinalRunStatus(run.status)) continue;
      if (isOlderThanDays(run.finishedAt || run.queuedAt, settings.runRetentionDays, now)) {
        orphans.push(run);
      }
    }
    for (const run of orphans) await repository.deleteRun(run.taskId, run.id);
    return orphans.length;
  }

  clear() {
    this.active = false;
    this.index.clear();
    this.handed.clear();
  }

  describe() {
    return {
      indexed: this.index.size,
      ...(this.executor()?.describe?.() || {})
    };
  }
}

export default ScheduledTaskSource;
