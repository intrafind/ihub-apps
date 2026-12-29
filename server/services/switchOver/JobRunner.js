// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The imports and comparisons of switch-overs, run in the background (the
 * pattern of the guardrail evaluation, `EvalRunner`): a job runs on the
 * worker that accepted it, jobs of one worker go one after the other, and an
 * installation-wide lock makes the jobs of all workers do so too. A job whose
 * heartbeat stopped was left by a worker that stopped; it becomes
 * `interrupted` when jobs are read next. Cancel is a flag on the job, read
 * between two steps.
 *
 * @module services/switchOver/JobRunner
 */
import logger from '../../utils/logger.js';
import { LockTimeoutError } from '../../storage/errors.js';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { withSpan } from '../../telemetry/spans.js';
import { recordSwitchOver } from '../../telemetry/metrics.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { SWITCH_OVER_LIMITS } from './limits.js';
import { jobStore, newJobId } from './store.js';

const COMPONENT = 'SwitchOver';
export const STALE_MS = 2 * 60_000;
const HEARTBEAT_MS = 30_000;
const RECOVER_EVERY_MS = 60_000;
const now = () => new Date().toISOString();
const operationOf = job => (job.kind === 'import' ? 'import' : 'compare');

export const isActive = job => job.state === 'queued' || job.state === 'running';

/** Thrown out of a job's step when the job was cancelled or ended elsewhere. */
class JobStopped extends Error {
  name = 'JobStopped';
}

export class JobRunner {
  /**
   * @param {object} [options]
   * @param {(job: object) => Promise<void>} [options.onInterrupted] - Notes what a job of a
   *   stopped worker left behind
   * @param {() => Promise<void>} [options.onRecovered] - Tidies up what jobs left behind; only
   *   while no job runs
   */
  constructor({ onInterrupted = async () => {}, onRecovered = async () => {} } = {}) {
    this.onInterrupted = onInterrupted;
    this.onRecovered = onRecovered;
    this.queue = [];
    this.draining = null;
    this.heartbeat = null;
    this.recoveredAt = 0;
  }

  /** Mark jobs without a heartbeat as `interrupted`; at most once a minute. */
  async recoverStale() {
    if (Date.now() - this.recoveredAt < RECOVER_EVERY_MS) return;
    this.recoveredAt = Date.now();
    const limit = Date.now() - STALE_MS;
    const isStale = job => isActive(job) && Date.parse(job.heartbeatAt) <= limit;
    for (const job of (await jobStore.list()).filter(isStale)) {
      if (this.queue.some(entry => entry.job.id === job.id)) continue;
      let changed = false;
      const stored = await jobStore.update(job, current => {
        // The heartbeat may have moved on since the listing.
        changed = isStale(current);
        return changed ? { ...current, state: 'interrupted', endedAt: now() } : null;
      });
      if (!changed || !stored) continue;
      recordSwitchOver(operationOf(stored), stored.product, 'interrupted');
      await this.onInterrupted(stored);
    }
    await this.whenIdle(this.onRecovered).catch(error =>
      logger.error('What switch-over jobs left behind could not be tidied up', {
        component: COMPONENT,
        errorType: error?.code || error?.name
      })
    );
  }

  /** Do something no job may run beside; not at all when one runs. */
  async whenIdle(work) {
    try {
      await this.withLock('switch-over:runner', work, { ttlMs: STALE_MS, waitMs: 1 });
    } catch (error) {
      if (!(error instanceof LockTimeoutError)) throw error;
    }
  }

  /**
   * Accept a job.
   *
   * @param {object} fields - `kind`, `switchOverId`, `product`, `progress` and the job's own
   * @param {(step: (mutate?: (job: object) => object) => Promise<object>) => Promise<void>} work -
   *   Does the job. `step` stores a change with a heartbeat, returns the stored job, and
   *   throws when the job was cancelled.
   * @param {(job: object) => Promise<void>} [prepare] - Stores what goes with the job, before
   *   anyone can see it
   * @returns {Promise<object>} The queued job
   * @throws {ServiceError} `SWITCH_OVER_BUSY`, `SWITCH_OVER_STATE` (the switch-over has an
   *   active import and this is another one)
   */
  async start(fields, work, prepare = async () => {}) {
    await this.recoverStale();
    const createdAt = now();
    const job = {
      id: newJobId(),
      ...fields,
      state: 'queued',
      createdAt,
      heartbeatAt: createdAt,
      startedAt: null,
      endedAt: null,
      cancelRequested: false
    };
    const busy = seconds =>
      new ServiceError('SWITCH_OVER_BUSY', 'Too many imports and comparisons are waiting', {
        details: { retryAfterSeconds: seconds }
      });
    const admit = async () => {
      const jobs = (await jobStore.list()).filter(isActive);
      if (job.kind === 'import') {
        const same = jobs.find(
          other => other.kind === 'import' && other.switchOverId === job.switchOverId
        );
        if (same) {
          throw new ServiceError('SWITCH_OVER_STATE', 'An import of this switch-over is running', {
            details: { reason: 'importActive', jobId: same.id }
          });
        }
      }
      if (jobs.filter(other => other.state === 'queued').length >= SWITCH_OVER_LIMITS.queuedJobs) {
        throw busy(60);
      }
      await prepare(job);
      await jobStore.create(job);
    };
    try {
      await this.withLock('switch-over:admission', admit, { ttlMs: 30_000, waitMs: 10_000 });
    } catch (error) {
      throw error instanceof LockTimeoutError ? busy(10) : error;
    }
    this.queue.push({ job, work });
    this.beat();
    this.drain();
    return job;
  }

  /** Ask a job to stop: a queued one ends at once, a running one after its step. */
  async cancel(job) {
    await this.recoverStale();
    let refused = null;
    let ended = false;
    const stored = await jobStore.update(job, current => {
      refused = isActive(current) ? null : current.state;
      ended = current.state === 'queued';
      if (refused) return null;
      return ended
        ? { ...current, state: 'cancelled', endedAt: now() }
        : { ...current, cancelRequested: true };
    });
    if (refused || !stored) {
      throw new ServiceError('SWITCH_OVER_STATE', 'This job has already ended', {
        details: { reason: 'ended', state: refused || 'deleted' }
      });
    }
    if (ended) recordSwitchOver(operationOf(job), job.product, 'cancelled');
    return stored;
  }

  withLock(name, work, options) {
    const locks = readFacet(getStorage(), 'locks');
    return locks ? locks.withLock(name, work, options) : work();
  }

  beat() {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      if (this.queue.length === 0) {
        clearInterval(this.heartbeat);
        this.heartbeat = null;
        return;
      }
      for (const { job } of this.queue) {
        jobStore
          .update(job, current => (isActive(current) ? { ...current, heartbeatAt: now() } : null))
          .catch(() => {});
      }
    }, HEARTBEAT_MS);
    this.heartbeat.unref?.();
  }

  drain() {
    this.draining ??= (async () => {
      try {
        while (this.queue.length > 0) {
          await this.runWhenFree(this.queue[0]).catch(error =>
            logger.error('A switch-over job could not be run', {
              component: COMPONENT,
              errorType: error?.code || error?.name
            })
          );
          this.queue.shift();
        }
      } finally {
        this.draining = null;
      }
    })();
    return this.draining;
  }

  /** Wait for the jobs of other workers, as long as this one is still wanted. */
  async runWhenFree(entry) {
    for (;;) {
      let started = false;
      try {
        return await this.withLock(
          'switch-over:runner',
          () => {
            started = true;
            return this.run(entry);
          },
          { ttlMs: STALE_MS, waitMs: 15 * 60_000 }
        );
      } catch (error) {
        if (started || !(error instanceof LockTimeoutError)) throw error;
      }
    }
  }

  async run({ job, work }) {
    let cancelled = false;
    const step = async (mutate = current => current) => {
      let going = false;
      cancelled = false;
      const stored = await jobStore.update(job, current => {
        going = current.state === 'running' && !current.cancelRequested;
        cancelled = current.state === 'running' && current.cancelRequested;
        // What the last step did is kept even when the job stops here.
        return current.state === 'running' ? { ...mutate(current), heartbeatAt: now() } : null;
      });
      if (!going || !stored) throw new JobStopped();
      return stored;
    };
    let runs = false;
    await jobStore.update(job, current => {
      runs = current.state === 'queued';
      return runs ? { ...current, state: 'running', startedAt: now(), heartbeatAt: now() } : null;
    });
    if (!runs) return;
    const started = performance.now();
    await withSpan(`switch_over.${operationOf(job)}`, { root: true }, async span => {
      let outcome = 'done';
      try {
        await work(step);
      } catch (error) {
        if (error instanceof JobStopped) outcome = cancelled ? 'cancelled' : null;
        else {
          outcome = 'failed';
          span.fail(error);
          logger.error('A switch-over job failed', {
            component: COMPONENT,
            jobId: job.id,
            kind: job.kind,
            errorType: error?.code || error?.name
          });
        }
      }
      // Ended elsewhere (deleted, taken for stale): nothing left to end.
      if (!outcome) return;
      await jobStore.update(job, current =>
        isActive(current)
          ? { ...current, state: outcome, endedAt: now(), cancelRequested: false }
          : null
      );
      span.setAttributes({ 'switch_over.outcome': outcome });
      recordSwitchOver(
        operationOf(job),
        job.product,
        outcome,
        (performance.now() - started) / 1000
      );
    });
  }

  /** For tests: wait until this worker's queue is empty. */
  async idle() {
    while (this.draining) await this.draining;
  }
}
