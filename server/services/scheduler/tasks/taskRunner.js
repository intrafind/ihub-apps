// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The runner — executes queued scheduled runs on the scheduler owner, within
 * the unattended pool of `platform.runs`: `unattended.maxConcurrent` runs at
 * once across the installation and `unattended.maxConcurrentPerUser` per
 * owner, which the owner's groups can lower (`services/run/limits.js`).
 *
 * Runs wait here in memory; what makes them durable is the run document
 * (`queued`) and the task's `activeRun`. If this process dies, the next owner
 * finds them queued in storage and enqueues them again.
 *
 * @module services/scheduler/tasks/taskRunner
 */
import logger from '../../../utils/logger.js';
import { executeTaskRun } from './taskExecution.js';
import { resolve as resolveRunLimits } from '../../run/limits.js';

const COMPONENT = 'ScheduledTaskRunner';

/**
 * The unattended pool as the runner reads it: the installation's cap, and the
 * cap of one owner, from the groups the task's owner snapshot holds.
 *
 * @returns {{maxConcurrent: number, maxConcurrentPerUser: (job: Object) => number}}
 */
export function unattendedPoolLimits() {
  return {
    maxConcurrent: resolveRunLimits('unattended').maxConcurrent,
    maxConcurrentPerUser: job =>
      resolveRunLimits('unattended', { groups: job?.ownerGroups || [] }).maxConcurrentPerUser
  };
}

export class ScheduledTaskRunner {
  /**
   * @param {Object} [options]
   * @param {(job: {taskId: string, runId: string}) => Promise<void>} [options.execute]
   * @param {() => {maxConcurrent: number, maxConcurrentPerUser: number|((job: Object) => number)}} [options.limits]
   *   The pool: runs at once, and runs at once of the job's owner (a number, or one per job)
   */
  constructor({ execute = job => executeTaskRun(job), limits = unattendedPoolLimits } = {}) {
    this.execute = execute;
    this.limits = limits;
    /** @type {Array<{taskId: string, runId: string, ownerId: string, ownerGroups: string[]}>} */
    this.queue = [];
    /** @type {Map<string, {taskId: string, runId: string, ownerId: string, promise: Promise}>} */
    this.active = new Map();
  }

  /** Whether a run is waiting or executing here. */
  has(runId) {
    return this.active.has(runId) || this.queue.some(job => job.runId === runId);
  }

  /** Whether a run is executing here. */
  isRunning(runId) {
    return this.active.has(runId);
  }

  /**
   * Add a run. A run already here is not added twice.
   *
   * @param {{taskId: string, runId: string, ownerId: string, ownerGroups?: string[]}} job -
   *   `ownerGroups`: the groups of the task's owner snapshot, which can lower the owner's cap
   */
  enqueue(job) {
    if (!job?.taskId || !job?.runId || this.has(job.runId)) return;
    this.queue.push({
      taskId: job.taskId,
      runId: job.runId,
      ownerId: job.ownerId || '',
      ownerGroups: Array.isArray(job.ownerGroups) ? job.ownerGroups.map(String) : []
    });
    this.pump();
  }

  _activeFor(ownerId) {
    let n = 0;
    for (const job of this.active.values()) if (job.ownerId === ownerId) n += 1;
    return n;
  }

  /** Start whatever the limits allow. */
  pump() {
    const { maxConcurrent, maxConcurrentPerUser } = this.limits();
    const capOf =
      typeof maxConcurrentPerUser === 'function'
        ? maxConcurrentPerUser
        : () => maxConcurrentPerUser;
    while (this.active.size < maxConcurrent) {
      const index = this.queue.findIndex(job => this._activeFor(job.ownerId) < capOf(job));
      if (index < 0) return;
      const [job] = this.queue.splice(index, 1);
      const promise = Promise.resolve()
        .then(() => this.execute(job))
        .catch(error =>
          logger.error('Scheduled run failed to execute', {
            component: COMPONENT,
            taskId: job.taskId,
            runId: job.runId,
            error: error.message
          })
        )
        .finally(() => {
          this.active.delete(job.runId);
          this.pump();
        });
      this.active.set(job.runId, { ...job, promise });
    }
  }

  /** Forget waiting runs (this process is no longer the owner). */
  clearQueue() {
    this.queue = [];
  }

  /** Wait for every executing run — tests and shutdown. */
  async drain() {
    while (this.active.size > 0 || this.queue.length > 0) {
      await Promise.all([...this.active.values()].map(job => job.promise));
      if (this.active.size === 0 && this.queue.length > 0) this.pump();
      if (this.active.size === 0) break;
    }
  }

  describe() {
    return {
      active: [...this.active.values()].map(({ taskId, runId }) => ({ taskId, runId })),
      queued: this.queue.map(({ taskId, runId }) => ({ taskId, runId }))
    };
  }
}

export default ScheduledTaskRunner;
