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
 * slot time, and its job is created create-only: the second plan writes the
 * same run and its submit is the same job.
 *
 * At every rebuild it also settles what an earlier version left (the
 * switch-over): a run left `queued` or `running` by the runner of an earlier
 * version (it carries no job id) is closed as failed and interrupted, and a
 * task whose owner snapshot has no `capturedAt` gets the time of this start,
 * so no task pauses at the upgrade.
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
import { closeTaskRun, PRINCIPAL_STALE_MESSAGE } from './taskExecution.js';
import { getRunExecutor } from '../../run/jobs/RunExecutor.js';
import { scheduledRunSpec } from '../../run/jobs/recipes.js';
import { isFinalState } from '../../run/jobs/lease.js';
import { isOwnerSnapshotStale } from './ownerPrincipal.js';
import { runLimitSettings } from '../../run/limits.js';
import { RUN_QUEUE_FULL } from '../../run/jobs/admission.js';

const COMPONENT = 'ScheduledTaskSource';

export const SCHEDULED_TASK_SOURCE_ID = 'scheduled-tasks';

/** How often the run history retention sweep runs. */
const RETENTION_SWEEP_MS = 24 * 60 * 60_000;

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

export class ScheduledTaskSource {
  /**
   * @param {Object} [options]
   * @param {() => Object} [options.repository]
   * @param {() => (import('../../run/jobs/RunExecutor.js').RunExecutor|null)} [options.executor]
   * @param {() => ReturnType<typeof currentPolicy>} [options.policy]
   * @param {() => void} [options.poke] - Ask the scheduler for a tick soon.
   */
  constructor({
    repository = () => getScheduledTaskRepository(),
    executor = () => getRunExecutor(),
    policy = currentPolicy,
    poke = () => {}
  } = {}) {
    this.id = SCHEDULED_TASK_SOURCE_ID;
    this.repository = repository;
    this.executor = executor;
    this.policy = policy;
    this.poke = poke;
    /** @type {Map<string, {nextRunAt: number|null, queuedRunId: string|null, ownerId: string}>} */
    this.index = new Map();
    /** Queued runs handed to the executor since the task last changed. */
    this.handed = new Set();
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
    if (!queuedRunId && (nextRunAt === null || !Number.isFinite(nextRunAt))) {
      this.index.delete(task.id);
      return;
    }
    this.index.set(task.id, {
      nextRunAt: Number.isFinite(nextRunAt) ? nextRunAt : null,
      queuedRunId,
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
    for await (const task of repository.scanTasks()) {
      let current = task;
      try {
        current = (await this._switchOver(current, now)) || current;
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
    logger.info('Scheduled task index built', {
      component: COMPONENT,
      reason,
      indexed: this.index.size
    });
  }

  /**
   * The switch-over from an earlier version: an owner snapshot without
   * `capturedAt` gets the time of this start (no task pauses at the upgrade),
   * and a run the runner of an earlier version left `queued` or `running`
   * is closed as failed and interrupted. Nothing starts twice.
   *
   * @returns {Promise<Object|null>} The task as it is now
   */
  async _switchOver(task, now) {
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
    // A continuation approved after the upgrade carries its job id; one that
    // does not was left by the earlier runner.
    await closeTaskRun(
      current.id,
      active.id,
      {
        status: 'failed',
        code: 'INTERRUPTED',
        message: 'The server stopped while the run was in progress'
      },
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
            reason: reasonOf('INTERRUPTED', 'The server stopped while the run was in progress', now)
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
      const executor = this.executor();
      if (!run?.jobRunId || !executor) return task;
      const job = await executor.store.read(run.jobRunId).catch(() => null);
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
          {
            status: 'failed',
            code: 'INTERRUPTED',
            message: 'The server stopped while the run was in progress'
          },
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
    const { configured, settings } = this.policy();
    if (!configured) {
      if (this.active) this.clear();
      return;
    }
    // Switched on since the last rebuild: build the index now rather than
    // at the next periodic rebuild.
    if (!this.active) await this.rebuild({ now, reason: 'enabled' });
    if (!this.active) return;
    for (const [taskId, entry] of [...this.index]) {
      if (entry.queuedRunId && !this.handed.has(taskId)) {
        try {
          await this._handOver(taskId, entry.queuedRunId);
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
   * Hand a queued run to the executor: submit its job, or wake the job that
   * waits (an approval was given), or leave it to the executor when its job
   * is queued or running already.
   */
  async _handOver(taskId, runId) {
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
    if (!task || !run || run.status !== 'queued') return;
    this.handed.add(taskId);
    const jobRunId = run.jobRunId || jobRunIdOf(taskId, runId);
    const job = await executor.store.read(jobRunId).catch(() => null);
    if (!job) {
      await this.submit(task, run);
      return;
    }
    if (job.state === 'waiting') {
      await executor.wake(jobRunId);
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
    if (job.state === 'queued') executor.poke(jobRunId);
  }

  /**
   * Submit a queued run's job. Refused over the owner's quota: the run is
   * skipped with `RUN_QUEUE_FULL`.
   *
   * @param {Object} task
   * @param {Object} run
   * @returns {Promise<boolean>} Whether it was admitted
   */
  async submit(task, run) {
    const executor = this.executor();
    if (!executor) return false;
    try {
      await executor.submit(scheduledRunSpec(task, run));
      return true;
    } catch (error) {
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
      for (const run of plan.runs) await repository.putRun(run);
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
      await this.submit(task, plan.queued);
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
