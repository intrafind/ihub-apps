// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Worker } from 'node:worker_threads';
import logger from '../../utils/logger.js';
import { recordGuardrailThreadJob } from '../../telemetry/metrics.js';
import { startSpan } from '../../telemetry/spans.js';

/**
 * One thread that runs the guardrail checks of long texts off the event loop.
 *
 * The built-in patterns need about 170 ms per million characters. A message
 * with a large attachment checked on the event loop held up every other
 * request of the process for that long. Texts of at least
 * {@link OFF_THREAD_MIN_CHARS} characters go to this thread; shorter ones stay
 * on the event loop, where a thread round trip would cost more than the check.
 *
 * The thread starts on first use and is replaced when it ends. A thread that
 * has jobs but answers none for {@link THREAD_JOB_TIMEOUT_MS} is stuck and is
 * stopped; the time a job waits behind others that are answered does not count.
 * The queue has a limit ({@link MAX_THREAD_JOBS}). A job that fails, misses
 * its deadline or finds the queue full is checked on the event loop by the
 * caller, so a broken or busy thread never turns a guardrail off. A caller that
 * gives up (its signal aborts) stops waiting at once. The thread does not keep
 * the process alive.
 *
 * @module services/guardrails/checkPool
 */

/** Texts at least this long (all parts together) are checked off the event loop. */
export const OFF_THREAD_MIN_CHARS = 256 * 1024;

/**
 * A thread with jobs that answers none in this time is stopped; its callers
 * check on the event loop. Each answer starts the time again.
 */
export const THREAD_JOB_TIMEOUT_MS = 30_000;

/** Jobs waiting for the thread at most; one more is checked on the event loop. */
export const MAX_THREAD_JOBS = 32;

const WORKER_URL = new URL('./checkWorker.js', import.meta.url);

let worker = null;
let workerUrl = WORKER_URL;
let jobTimeoutMs = THREAD_JOB_TIMEOUT_MS;
let nextId = 0;
// The jobs of each thread: a thread that ends rejects only its own, never the
// jobs of the thread that replaced it.
const jobsByThread = new Map();
// The stuck-thread timer of each thread, running while it has jobs.
const watchdogs = new Map();

const threadError = (message, code) => Object.assign(new Error(message), { code });

/**
 * (Re)start the timer of a thread that has jobs, or stop it when it has none.
 * Called on every new job and every answer: only a thread that makes no
 * progress at all for the deadline is taken for stuck.
 */
function watch(thread) {
  clearTimeout(watchdogs.get(thread));
  watchdogs.delete(thread);
  if (!jobsByThread.get(thread)?.size) return;
  const timer = setTimeout(() => {
    watchdogs.delete(thread);
    if (worker === thread) worker = null;
    failJobs(thread, threadError('Guardrail check thread timed out', 'THREAD_TIMEOUT'));
    void thread.terminate().catch(() => {});
  }, jobTimeoutMs);
  timer.unref?.();
  watchdogs.set(thread, timer);
}

function failJobs(thread, error) {
  clearTimeout(watchdogs.get(thread));
  watchdogs.delete(thread);
  const jobs = jobsByThread.get(thread);
  if (!jobs) return;
  jobsByThread.delete(thread);
  for (const job of jobs.values()) job.settle(error);
}

function pendingCount() {
  let count = 0;
  for (const jobs of jobsByThread.values()) count += jobs.size;
  return count;
}

function ensureWorker() {
  if (worker) return worker;
  const thread = new Worker(workerUrl);
  thread.unref();
  const jobs = new Map();
  jobsByThread.set(thread, jobs);
  thread.on('message', ({ id, ok, result, error }) => {
    const job = jobs.get(id);
    // A job holds its place until the thread answers it, also after its
    // caller gave up: the thread still works on it.
    jobs.delete(id);
    if (job) {
      if (ok) job.settle(null, result);
      else job.settle(threadError('Guardrail check failed', error?.code || 'CHECK_FAILED'));
    }
    if (jobs.size === 0) thread.unref();
    // An answer, even to a job its caller gave up on, shows the thread works.
    watch(thread);
  });
  const end = reason => {
    if (worker === thread) worker = null;
    failJobs(thread, threadError('Guardrail check thread ended', reason));
  };
  thread.on('error', error => {
    logger.warn('Guardrail check thread failed', {
      component: 'GuardrailCheckPool',
      error: error?.code || error?.name
    });
    end('THREAD_ERROR');
  });
  thread.on('exit', () => end('THREAD_EXIT'));
  worker = thread;
  return thread;
}

const OUTCOME_OF_CODE = {
  THREAD_TIMEOUT: 'timeout',
  THREAD_QUEUE_FULL: 'queue_full',
  THREAD_CANCELLED: 'cancelled',
  THREAD_ERROR: 'thread_ended',
  THREAD_EXIT: 'thread_ended',
  THREAD_STOPPED: 'thread_ended'
};

/**
 * Run `runChain` in the check thread.
 *
 * Rejects with `code` `THREAD_QUEUE_FULL`, `THREAD_TIMEOUT`, `THREAD_ERROR`,
 * `THREAD_EXIT`, `THREAD_STOPPED` or `CHECK_FAILED`: the caller then checks on
 * the event loop. Rejects with the signal's reason when the caller aborts.
 *
 * @param {{guardrails: Object[], parts: Array, unattended: boolean, secrets: string[]}} payload
 * @param {{signal?: AbortSignal}} [options]
 * @returns {Promise<{verdict: string, results: Array<Object>}>}
 */
export function runChainOffThread(payload, { signal } = {}) {
  const started = performance.now();
  // A child of the active span (the guardrail input check); ended in `settle`.
  const span = startSpan('guardrail check_thread');
  return new Promise((resolve, reject) => {
    let thread = null;
    let done = false;
    // The caller gives up: its wait ends now, whatever the reason (even a falsy one).
    const onAbort = () =>
      settle(
        'cancelled',
        signal.reason ?? threadError('Guardrail check cancelled', 'THREAD_CANCELLED')
      );
    /** @param {'ok'|'error'|'cancelled'} kind */
    function settle(kind, value) {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', onAbort);
      const outcome = kind === 'error' ? OUTCOME_OF_CODE[value?.code] || 'error' : kind;
      recordGuardrailThreadJob(outcome, (performance.now() - started) / 1000);
      span.setAttributes({ 'ihub.guardrail.thread_outcome': outcome });
      if (kind === 'cancelled') span.abort();
      else if (kind === 'error') span.fail(value);
      span.end();
      if (kind === 'ok') resolve(value);
      else reject(value);
    }
    if (signal?.aborted) {
      onAbort();
      return;
    }
    if (pendingCount() >= MAX_THREAD_JOBS) {
      settle('error', threadError('Guardrail check thread is busy', 'THREAD_QUEUE_FULL'));
      return;
    }
    try {
      thread = ensureWorker();
    } catch (error) {
      settle('error', error);
      return;
    }
    const jobs = jobsByThread.get(thread);
    const id = ++nextId;
    jobs.set(id, {
      settle: (error, result) => (error ? settle('error', error) : settle('ok', result))
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    // A thread stuck on one job holds every job behind it: the watchdog stops
    // it, and its jobs are checked on the event loop. The first job starts it.
    if (!watchdogs.has(thread)) watch(thread);
    thread.ref();
    // `compiled` holds the word lists compiled on this side: the thread builds its own.
    const guardrails = payload.guardrails.map(({ compiled: _compiled, ...guardrail }) => guardrail);
    thread.postMessage({ id, payload: { ...payload, guardrails } });
  });
}

/** Whether a check thread is running now (tests). */
export function hasCheckThread() {
  return worker !== null;
}

/**
 * Stop the thread; the next check starts a new one (tests, shutdown).
 *
 * @param {{workerUrl?: URL, timeoutMs?: number}} [options] - `workerUrl` replaces the
 *   thread's entry and `timeoutMs` the stuck-thread deadline (tests)
 */
export async function resetCheckPool({ workerUrl: url, timeoutMs } = {}) {
  workerUrl = url || WORKER_URL;
  jobTimeoutMs = timeoutMs || THREAD_JOB_TIMEOUT_MS;
  const thread = worker;
  worker = null;
  if (!thread) return;
  failJobs(thread, threadError('Guardrail check thread stopped', 'THREAD_STOPPED'));
  await thread.terminate();
}
