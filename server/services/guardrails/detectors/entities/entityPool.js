// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Worker } from 'node:worker_threads';
import logger from '../../../../utils/logger.js';
import { disableRuntimeTelemetry } from './runtime.js';

/**
 * One thread that runs entity models off the event loop (#4433 slice 3).
 *
 * A model needs tens to hundreds of milliseconds per text and several hundred
 * megabytes once loaded; on the event loop it would hold up every chat of the
 * process. The thread starts on first use, keeps the models it loaded, and is
 * stopped when it answers nothing for {@link ENTITY_JOB_TIMEOUT_MS} (a model's
 * first load counts too) or has had no job for {@link ENTITY_IDLE_MS}. Jobs run one after the other; the evaluation runner
 * sends one text at a time, so no queue builds up. The thread does not keep
 * the process alive while it has no job.
 *
 * Only the evaluation uses it in this story; #4434 wires it into the chain.
 *
 * @module services/guardrails/detectors/entities/entityPool
 */

/** A thread with a job that answers nothing in this time is stopped. */
export const ENTITY_JOB_TIMEOUT_MS = 120_000;
/** A thread without a job for this long is stopped, and its models freed. */
export const ENTITY_IDLE_MS = 5 * 60_000;

const WORKER_URL = new URL('./entityWorker.js', import.meta.url);

let worker = null;
let nextId = 0;
const jobs = new Map();
let timer = null;
let idleTimer = null;

const poolError = code => Object.assign(new Error('Entity model thread failed'), { code });

function failAll(code) {
  clearTimeout(timer);
  timer = null;
  for (const job of jobs.values()) job.reject(poolError(code));
  jobs.clear();
}

function stopWhenIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (jobs.size > 0 || !worker) return;
    const thread = worker;
    worker = null;
    void thread.terminate().catch(() => {});
  }, ENTITY_IDLE_MS);
  idleTimer.unref?.();
}

function watch() {
  clearTimeout(timer);
  timer = null;
  if (jobs.size === 0) {
    stopWhenIdle();
    return;
  }
  timer = setTimeout(() => {
    const thread = worker;
    worker = null;
    failAll('THREAD_TIMEOUT');
    void thread?.terminate().catch(() => {});
  }, ENTITY_JOB_TIMEOUT_MS);
  timer.unref?.();
}

function ensureWorker() {
  if (worker) return worker;
  // Set in the main thread: a worker cannot change the process environment.
  disableRuntimeTelemetry();
  const thread = new Worker(WORKER_URL);
  thread.unref();
  thread.on('message', ({ id, ok, found, backend, error }) => {
    const job = jobs.get(id);
    jobs.delete(id);
    if (job) {
      if (ok) job.resolve({ found, backend });
      else job.reject(poolError(error?.code || 'DETECT_FAILED'));
    }
    if (jobs.size === 0) thread.unref();
    watch();
  });
  const end = code => {
    if (worker !== thread) return;
    worker = null;
    failAll(code);
  };
  thread.on('error', error => {
    logger.warn('Entity model thread failed', {
      component: 'EntityPool',
      error: error?.code || error?.name
    });
    end('THREAD_ERROR');
  });
  thread.on('exit', () => end('THREAD_EXIT'));
  worker = thread;
  return thread;
}

/**
 * Find entities in a text with the model in `dir`.
 *
 * @param {string} dir - Absolute path of a model directory
 * @param {string} text
 * @param {{version?: string}} [options] - `version` (from `modelVersion`) pins the model's files:
 *   the job fails with `MODEL_CHANGED` when they changed since, so one evaluation run never mixes
 *   two configurations
 * @returns {Promise<{found: Array<{start: number, end: number, kind: string, score: number}>, backend: string}>}
 *   `backend` is the runtime that ran the model: `native-gpu`, `native-cpu` or `wasm`
 * @throws {Error} With `code` `MODEL_INVALID`, `MODEL_CHANGED`, `DETECT_FAILED`, `THREAD_TIMEOUT`,
 *   `THREAD_ERROR` or `THREAD_EXIT`
 */
export function detectEntities(dir, text, { version } = {}) {
  return new Promise((resolve, reject) => {
    const thread = ensureWorker();
    const id = ++nextId;
    jobs.set(id, { resolve, reject });
    clearTimeout(idleTimer);
    idleTimer = null;
    thread.ref();
    // A new job does not restart the deadline of the one the thread works on.
    if (!timer) watch();
    thread.postMessage({ id, dir, text, version });
  });
}

/** Stop the thread; the next job starts a new one (tests, shutdown). */
export async function resetEntityPool() {
  clearTimeout(idleTimer);
  idleTimer = null;
  const thread = worker;
  worker = null;
  failAll('THREAD_STOPPED');
  if (thread) await thread.terminate();
}
