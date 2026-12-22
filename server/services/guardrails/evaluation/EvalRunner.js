// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Runs guardrail evaluations (#4433): one set, one or more detectors or
 * guardrails, scored with `shared/guardrails/evaluation/score.js`.
 *
 * - A run starts on the worker that accepted it. Runs of one worker go one
 *   after the other, and an installation-wide lock makes runs of all workers
 *   do so too: an evaluation is a background job and must not slow chats down.
 * - At most {@link MAX_QUEUED} runs wait; one more is refused (429).
 * - Progress is written every {@link PROGRESS_EVERY} texts, with a heartbeat.
 *   Queued runs and the run in hand also get one every {@link HEARTBEAT_MS}.
 *   A run whose heartbeat is older than {@link STALE_MS} was left by a worker that stopped, and becomes
 *   `interrupted` when runs are read next (checked at most once a minute).
 * - Cancel is a flag on the run, read between batches, so it works whichever
 *   worker the request reaches.
 * - Nothing of a text is logged, put on a span or a metric. An evaluation
 *   writes no guardrail event and records no `ihub.guardrail.checks`.
 *
 * @module services/guardrails/evaluation/EvalRunner
 */
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_THRESHOLDS,
  scoreRun,
  thresholdTable
} from '../../../../shared/guardrails/evaluation/score.js';
import logger from '../../../utils/logger.js';
import { LockTimeoutError } from '../../../storage/errors.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { getStorage, readFacet } from '../../../storage/bootstrap.js';
import { startSpan } from '../../../telemetry/spans.js';
import { recordGuardrailEvalDetector, recordGuardrailEvalRun } from '../../../telemetry/metrics.js';
import { resolveEvalDetector } from './adapters.js';
import './entityAdapter.js';
import { getSet, readEntries } from './setStore.js';
import { getRunStore, newRunId } from './runStore.js';

/** Runs that may wait at once. */
export const MAX_QUEUED = 5;
/** Detectors one run may measure. */
export const MAX_DETECTORS = 10;
/** Texts between two progress writes. */
export const PROGRESS_EVERY = 25;
/** A queued or running run without a heartbeat for this long was left behind. */
export const STALE_MS = 2 * 60_000;
const HEARTBEAT_MS = 30_000;
/** A detector that failed this often in a row is not asked for the run's other texts. */
export const MAX_FAILURES_IN_A_ROW = 5;
const LOCK_NAME = 'guardrail-eval:runner';
const LOCK_OPTIONS = { ttlMs: STALE_MS, waitMs: 15 * 60_000 };
const ADMISSION_LOCK_NAME = 'guardrail-eval:admission';
const ADMISSION_LOCK_OPTIONS = { ttlMs: 30_000, waitMs: 10_000 };

const ACTIVE_STATES = new Set(['queued', 'running']);

function now() {
  return new Date().toISOString();
}

function round(value) {
  return typeof value === 'number' ? Math.round(value * 1000) / 1000 : value;
}

function roundScores(scores) {
  const roundRow = row =>
    Object.fromEntries(Object.entries(row).map(([key, value]) => [key, round(value)]));
  return {
    overall: roundRow(scores.overall),
    byKind: Object.fromEntries(
      Object.entries(scores.byKind).map(([kind, row]) => [kind, roundRow(row)])
    ),
    byLanguage: Object.fromEntries(
      Object.entries(scores.byLanguage).map(([language, row]) => [language, roundRow(row)])
    )
  };
}

/**
 * Precision and recall at each threshold, for a detector whose findings carry
 * a score (entity models, NER services); `null` for one without (patterns).
 * Thresholds below the model's own minimum are left out: the model never
 * passed those finds on, so they were not measured.
 */
function roundedThresholds(scored, kinds, minScore) {
  const floor = typeof minScore === 'number' ? minScore : 0;
  const thresholds = DEFAULT_THRESHOLDS.filter(threshold => threshold >= floor);
  if (thresholds.length === 0) return null;
  const table = thresholdTable(scored, thresholds, { kinds });
  return table
    ? table.map(row => ({
        threshold: row.threshold,
        precision: round(row.precision),
        recall: round(row.recall)
      }))
    : null;
}

export class EvalRunner {
  /**
   * @param {Object} [deps]
   * @param {import('./runStore.js').RunStore} [deps.store]
   * @param {() => Object|null} [deps.locks] - The lock manager; defaults to the provider's
   */
  constructor({ store, locks } = {}) {
    this._store = store;
    this._locks = locks;
    this.queue = [];
    /** Resolved detectors of the runs in {@link queue}, by run id. */
    this.pending = new Map();
    this.running = null;
    this.heartbeat = null;
    this.recoveredAt = 0;
  }

  get store() {
    return this._store ?? getRunStore();
  }

  get locks() {
    return this._locks ? this._locks() : readFacet(getStorage(), 'locks');
  }

  /**
   * Mark runs a stopped worker left behind as `interrupted`. Runs on a read,
   * at most once a minute.
   */
  async recoverStale() {
    if (Date.now() - this.recoveredAt < 60_000) return;
    this.recoveredAt = Date.now();
    const runs = await this.store.all();
    const limit = Date.now() - STALE_MS;
    for (const run of runs) {
      if (!ACTIVE_STATES.has(run.state)) continue;
      if (this.isLocal(run.id)) continue;
      if (Date.parse(run.heartbeatAt || run.createdAt) > limit) continue;
      let interrupted = false;
      const stored = await this.store.update(run.id, current => {
        // Check the heartbeat again on the stored copy: it may have moved on.
        interrupted =
          ACTIVE_STATES.has(current.state) &&
          Date.parse(current.heartbeatAt || current.createdAt) <= limit;
        return interrupted
          ? { ...current, state: 'interrupted', endedAt: now(), cancelRequested: false }
          : null;
      });
      // Another worker may have ended it first, or it was deleted after a
      // conflicting write: count only a transition that was stored.
      if (interrupted && stored) recordGuardrailEvalRun('interrupted');
    }
  }

  isLocal(runId) {
    return this.running === runId || this.queue.includes(runId);
  }

  /**
   * Accept a run: check the set and the detectors, store it as `queued` and
   * start it on this worker.
   *
   * @param {Object} request - Validated run request: `{ setId, detectors }`
   * @returns {Promise<Object>} The stored run
   * @throws {ServiceError} `GUARDRAIL_EVAL_SET_NOT_FOUND`, `GUARDRAIL_EVAL_DETECTOR_UNAVAILABLE`,
   *   `GUARDRAIL_EVAL_QUEUE_FULL`
   */
  async start(request) {
    await this.recoverStale();
    const set = await getSet(request.setId);
    if (!set) {
      throw new ServiceError('GUARDRAIL_EVAL_SET_NOT_FOUND', 'No evaluation set with this id', {
        details: { setId: request.setId }
      });
    }
    if (set.type !== 'findings') {
      throw new ServiceError(
        'GUARDRAIL_EVAL_DETECTOR_UNAVAILABLE',
        'Verdict sets need the model check, which is not available yet',
        { details: { setId: set.id } }
      );
    }
    const resolved = await Promise.all(request.detectors.map(resolveEvalDetector));
    const keys = new Set();
    const detectors = [];
    resolved.forEach((detector, index) => {
      if (keys.has(detector.key)) return;
      keys.add(detector.key);
      // A detector that pins files (an entity model) is resolved again when
      // the run starts: the files may change while the run waits.
      detectors.push(
        detector.resolveAtStart ? { ...detector, spec: request.detectors[index] } : detector
      );
    });
    const createdAt = now();
    const run = {
      id: newRunId(),
      setId: set.id,
      setContentHash: set.contentHash,
      setLanguage: set.language,
      state: 'queued',
      progress: { done: 0, total: set.entries * detectors.length },
      createdAt,
      heartbeatAt: createdAt,
      startedAt: null,
      endedAt: null,
      cancelRequested: false,
      detectors: detectors.map(detector => ({
        key: detector.key,
        type: detector.type,
        configHash: detector.configHash,
        snapshot: detector.snapshot,
        kinds: detector.kinds
      }))
    };
    // Count and create under one installation-wide lock, so two requests on
    // two workers cannot both take the last place in the queue.
    const admit = async () => {
      const waiting = (await this.store.all()).filter(item => item.state === 'queued').length;
      if (waiting >= MAX_QUEUED) {
        throw new ServiceError(
          'GUARDRAIL_EVAL_QUEUE_FULL',
          'Too many evaluation runs are waiting',
          {
            details: { retryAfterSeconds: 60 }
          }
        );
      }
      await this.store.create(run);
    };
    const locks = this.locks;
    if (locks) {
      try {
        await locks.withLock(ADMISSION_LOCK_NAME, admit, ADMISSION_LOCK_OPTIONS);
      } catch (error) {
        if (!(error instanceof LockTimeoutError)) throw error;
        // Other admins are starting runs right now: the same answer as a full queue.
        throw new ServiceError(
          'GUARDRAIL_EVAL_QUEUE_FULL',
          'Too many evaluation runs are waiting',
          {
            details: { retryAfterSeconds: 10 }
          }
        );
      }
    } else await admit();
    this.queue.push(run.id);
    this.pending.set(run.id, detectors);
    this.startHeartbeat();
    this.drain();
    return run;
  }

  /**
   * Cancel a run: a queued one at once, a running one between two batches.
   *
   * @param {string} runId
   * @returns {Promise<Object>} The run
   * @throws {ServiceError} `GUARDRAIL_EVAL_RUN_NOT_FOUND`, `GUARDRAIL_EVAL_RUN_STATE`
   */
  async cancel(runId) {
    await this.recoverStale();
    let refused = null;
    const run = await this.store.update(runId, current => {
      if (current.state === 'queued') {
        return { ...current, state: 'cancelled', endedAt: now() };
      }
      if (current.state === 'running') {
        return current.cancelRequested ? null : { ...current, cancelRequested: true };
      }
      refused = current.state;
      return null;
    });
    if (!run) {
      throw new ServiceError('GUARDRAIL_EVAL_RUN_NOT_FOUND', 'No evaluation run with this id', {
        details: { runId }
      });
    }
    if (refused) {
      throw new ServiceError('GUARDRAIL_EVAL_RUN_STATE', 'This run has already ended', {
        details: { runId, state: refused }
      });
    }
    if (run.state === 'cancelled') {
      this.queue = this.queue.filter(id => id !== runId);
      this.pending.delete(runId);
      // It never started, so it has no duration.
      recordGuardrailEvalRun('cancelled');
    }
    return run;
  }

  startHeartbeat() {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      const ids = [...this.queue];
      if (ids.length === 0 && !this.running) {
        clearInterval(this.heartbeat);
        this.heartbeat = null;
        return;
      }
      for (const id of ids) {
        this.store
          .update(id, run => (run.state === 'queued' ? { ...run, heartbeatAt: now() } : null))
          .catch(() => {});
      }
      // The run in hand too: a slow detector (an NER service) can take longer
      // than the stale limit between two progress writes.
      if (this.running) {
        this.store
          .update(this.running, run =>
            run.state === 'running' ? { ...run, heartbeatAt: now() } : null
          )
          .catch(() => {});
      }
    }, HEARTBEAT_MS);
    this.heartbeat.unref?.();
  }

  /**
   * Run an evaluation once no other worker of the installation runs one. A
   * long run elsewhere (a slow NER service) is waited for, not taken as a
   * failure of this run; the wait ends when this run was cancelled meanwhile.
   */
  async executeWhenFree(runId, detectors) {
    const locks = this.locks;
    if (!locks) return this.execute(runId, detectors);
    for (;;) {
      let started = false;
      try {
        return await locks.withLock(
          LOCK_NAME,
          () => {
            started = true;
            return this.execute(runId, detectors);
          },
          LOCK_OPTIONS
        );
      } catch (error) {
        // Only a wait for the lock is retried. A storage lock that timed out
        // inside the run is the run's failure, for drain() to record.
        if (started || !(error instanceof LockTimeoutError)) throw error;
        const stored = await this.store.get(runId);
        if (stored?.state !== 'queued' || stored.cancelRequested) return undefined;
      }
    }
  }

  /** Work through this worker's queue, one run at a time. */
  drain() {
    if (this.draining) return this.draining;
    this.draining = (async () => {
      try {
        while (this.queue.length > 0) {
          const runId = this.queue[0];
          const detectors = this.pending.get(runId);
          this.running = runId;
          try {
            await this.executeWhenFree(runId, detectors);
          } catch (error) {
            logger.warn('Guardrail evaluation run failed', {
              component: 'GuardrailEval',
              runId,
              errorType: error?.name || 'Error'
            });
            await this.store
              .update(runId, run =>
                ACTIVE_STATES.has(run.state)
                  ? { ...run, state: 'failed', endedAt: now(), cancelRequested: false }
                  : null
              )
              .catch(() => {});
            // `execute` records a failure after its run started, with its duration.
            if (!error?.evalOutcomeRecorded) recordGuardrailEvalRun('failed');
          } finally {
            // By id: a cancel may have taken other runs out of the queue meanwhile.
            this.queue = this.queue.filter(id => id !== runId);
            this.pending.delete(runId);
            this.running = null;
          }
        }
      } finally {
        this.draining = null;
      }
    })();
    return this.draining;
  }

  /**
   * Run one evaluation.
   *
   * @param {string} runId
   * @param {Array<import('./adapters.js').ResolvedDetector>} queuedDetectors - As resolved
   *   when the run was queued
   */
  async execute(runId, queuedDetectors) {
    const store = this.store;
    let run = await store.get(runId);
    if (!run || run.state !== 'queued') return;
    // Resolved now, not when the run was queued: a model updated meanwhile is
    // measured as it is now, instead of every text failing with MODEL_CHANGED.
    // A model that is gone now fails the run.
    const detectors = await Promise.all(
      queuedDetectors.map(detector =>
        detector.spec ? resolveEvalDetector(detector.spec) : detector
      )
    );
    const entries = await readEntries(run.setId);
    // A set deleted or replaced since the run was queued: fail instead of
    // finishing "done" with nothing measured.
    if (!entries) {
      const error = new Error('The sample texts of this run cannot be read');
      error.name = 'EvalSetUnavailableError';
      throw error;
    }
    const started = performance.now();
    const span = startSpan('guardrail_eval.run', {
      root: true,
      attributes: {
        'guardrail_eval.entries': entries.length,
        'guardrail_eval.detectors': detectors.length
      }
    });
    // Set when the run ends here; a throw is recorded as `failed` by `drain`.
    let outcome = null;
    try {
      // Every write below is conditional on the stored state, so a cancel or a
      // recovery that ended the run is never overwritten by this worker.
      run = await store.update(runId, current =>
        current.state === 'queued' && !current.cancelRequested
          ? {
              ...current,
              state: 'running',
              startedAt: now(),
              heartbeatAt: now(),
              progress: { done: 0, total: entries.length * detectors.length }
            }
          : null
      );
      if (run?.state !== 'running') return;
      const items = [];
      const results = [];
      let done = 0;
      for (const detector of detectors) {
        const detectorStarted = performance.now();
        const child = startSpan(`guardrail_eval.detect ${detector.type}`, {
          parentContext: span.context,
          attributes: {
            'guardrail.detector': detector.type,
            'guardrail_eval.entries': entries.length
          }
        });
        const scored = [];
        let errors = 0;
        let failuresInARow = 0;
        try {
          for (const entry of entries) {
            let found = [];
            let error = null;
            if (failuresInARow >= MAX_FAILURES_IN_A_ROW) {
              // A detector that keeps failing (a service that is down) is not
              // asked again: each try can take its whole timeout.
              errors += 1;
              error = 'skipped';
            } else {
              try {
                found = await detector.detect(entry.text);
                failuresInARow = 0;
              } catch (failure) {
                errors += 1;
                failuresInARow += 1;
                error =
                  failure?.name === 'GuardrailTimeoutError' || failure?.code === 'GUARDRAIL_TIMEOUT'
                    ? 'timeout'
                    : 'error';
              }
            }
            items.push({
              entryId: entry.id,
              detector: detector.key,
              found,
              ...(error ? { error } : {})
            });
            // A text the detector could not check is no miss: it stays out of
            // the scores, and `errors` says how many there were.
            if (!error)
              scored.push({
                text: entry.text,
                language: entry.language || run.setLanguage,
                expected: Array.isArray(entry.expect) ? entry.expect : [],
                found
              });
            done += 1;
            // After a failure too: a failing try can take long, and a cancel
            // should not wait for a whole batch of them.
            if (done % PROGRESS_EVERY === 0 || error === 'timeout' || error === 'error') {
              // Let chats and other requests in between two batches.
              await new Promise(resolve => setImmediate(resolve));
              let cancelled = false;
              run = await store.update(runId, current => {
                // A retried write must not keep the answer of a declined try.
                cancelled = false;
                if (current.state !== 'running') return null;
                cancelled = Boolean(current.cancelRequested);
                return cancelled
                  ? {
                      ...current,
                      state: 'cancelled',
                      endedAt: now(),
                      progress: { done, total: current.progress.total }
                    }
                  : {
                      ...current,
                      heartbeatAt: now(),
                      progress: { done, total: current.progress.total }
                    };
              });
              if (cancelled && run?.state === 'cancelled') outcome = 'cancelled';
              if (run?.state !== 'running') return;
            }
          }
        } finally {
          child.setAttributes({
            'guardrail_eval.errors': errors,
            ...(detector.runtime ? { 'guardrail_eval.runtime': detector.runtime } : {})
          });
          child.end();
        }
        const seconds = (performance.now() - detectorStarted) / 1000;
        recordGuardrailEvalDetector(detector.type, seconds, errors > 0 ? 'error' : undefined);
        results.push({
          key: detector.key,
          type: detector.type,
          configHash: detector.configHash,
          snapshot: detector.snapshot,
          kinds: detector.kinds,
          durationMs: Math.round(seconds * 100000) / 100,
          errors,
          ...(detector.runtime ? { runtime: detector.runtime } : {}),
          ...roundScores(scoreRun(scored, { kinds: detector.kinds })),
          thresholds: roundedThresholds(scored, detector.kinds, detector.snapshot?.minScore)
        });
      }
      await store.putItems(runId, items);
      // A cancel accepted after the last batch check still wins.
      let ended = null;
      const stored = await store.update(runId, current => {
        ended = null;
        if (current.state !== 'running') return null;
        ended = current.cancelRequested ? 'cancelled' : 'done';
        return ended === 'cancelled'
          ? {
              ...current,
              state: 'cancelled',
              endedAt: now(),
              progress: { done, total: current.progress.total }
            }
          : {
              ...current,
              state: 'done',
              endedAt: now(),
              heartbeatAt: now(),
              cancelRequested: false,
              progress: { done, total: current.progress.total },
              detectors: results
            };
      });
      // A run deleted or ended elsewhere meanwhile ended nothing here: the
      // store returns the stored run when the update declined.
      outcome = stored && ended && stored.state === ended ? ended : null;
    } catch (error) {
      span.fail(error);
      outcome = 'failed';
      if (error && typeof error === 'object') error.evalOutcomeRecorded = true;
      throw error;
    } finally {
      if (outcome) {
        span.setAttributes({ 'guardrail_eval.outcome': outcome });
        recordGuardrailEvalRun(outcome, (performance.now() - started) / 1000);
      }
      span.end();
    }
  }

  /** For tests: wait until this worker's queue is empty. */
  async idle() {
    while (this.draining) await this.draining;
  }
}

let defaultRunner = null;

/** The evaluation runner of this process. */
export function getEvalRunner() {
  if (!defaultRunner) defaultRunner = new EvalRunner();
  return defaultRunner;
}

/** For tests: use another runner. */
export function _setEvalRunnerForTests(runner) {
  defaultRunner = runner;
}
