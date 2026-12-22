// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Worker } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import logger from '../../../../utils/logger.js';
import {
  recordGuardrailEntityLoad,
  recordGuardrailEntityWait,
  registerEntityQueueObserver
} from '../../../../telemetry/metrics.js';
import { disableRuntimeTelemetry } from './runtime.js';

/**
 * One thread that runs entity models off the event loop (#4433 slice 3,
 * #4434 slice 4).
 *
 * A model needs tens to hundreds of milliseconds per text and several hundred
 * megabytes once loaded; on the event loop it would hold up every chat of the
 * process, so it never runs there. The thread starts on first use, keeps the
 * models it loaded, and is stopped when it answers nothing for
 * {@link ENTITY_JOB_TIMEOUT_MS} (a model's first load counts too) or has had
 * no job for {@link ENTITY_IDLE_MS}. A thread that fails or stops is replaced
 * by the next job; the jobs it held fail, so their guardrails follow
 * `onError`.
 *
 * The thread reads one text at a time. Texts wait in two queues: chats and
 * tool calls (`interactive`) go before the evaluation and warm-up (`batch`),
 * so an evaluation does not hold up a person's message. A caller that gives
 * up takes its text out of the queue. The thread does not keep the process
 * alive while it has no job.
 *
 * @module services/guardrails/detectors/entities/entityPool
 */

/** A thread with a job that answers nothing in this time is stopped. */
export const ENTITY_JOB_TIMEOUT_MS = 120_000;
/** A thread without a job for this long is stopped, and its models freed. */
export const ENTITY_IDLE_MS = 5 * 60_000;
/** The most texts that wait for the thread; more are refused at once (`QUEUE_FULL`). */
export const MAX_ENTITY_QUEUE = 500;

const WORKER_URL = new URL('./entityWorker.js', import.meta.url);

let worker = null;
let nextId = 0;
/** The job the thread works on, or null. */
let running = null;
const queues = { interactive: [], batch: [] };
let timer = null;
let idleTimer = null;

const poolError = code => Object.assign(new Error('Entity model thread failed'), { code });

const queued = () => queues.interactive.length + queues.batch.length;
registerEntityQueueObserver(queued);

function failRunning(code) {
  clearTimeout(timer);
  timer = null;
  const job = running;
  running = null;
  job?.reject(poolError(code));
}

function stopWhenIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (running || queued() > 0 || !worker) return;
    const thread = worker;
    worker = null;
    void thread.terminate().catch(() => {});
  }, ENTITY_IDLE_MS);
  idleTimer.unref?.();
}

function watch() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const thread = worker;
    worker = null;
    failRunning('THREAD_TIMEOUT');
    void thread?.terminate().catch(() => {});
    next();
  }, ENTITY_JOB_TIMEOUT_MS);
  timer.unref?.();
}

function ensureWorker() {
  if (worker) return worker;
  // Set in the main thread: a worker cannot change the process environment.
  disableRuntimeTelemetry();
  const thread = new Worker(WORKER_URL);
  thread.unref();
  thread.on('message', ({ id, ok, found, backend, loadMs, error }) => {
    if (!running || running.id !== id) return;
    const job = running;
    running = null;
    clearTimeout(timer);
    timer = null;
    if (Number.isFinite(loadMs)) {
      recordGuardrailEntityLoad(loadMs / 1000, ok ? undefined : error?.code);
    }
    if (ok) job.resolve({ found, backend });
    else job.reject(poolError(error?.code || 'DETECT_FAILED'));
    next();
  });
  const end = code => {
    if (worker !== thread) return;
    worker = null;
    failRunning(code);
    // The next job starts a new thread.
    next();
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

/** Hand the next waiting job to the thread. */
function next() {
  if (running) return;
  const job = queues.interactive.shift() ?? queues.batch.shift();
  if (!job) {
    worker?.unref();
    stopWhenIdle();
    return;
  }
  job.signal?.removeEventListener('abort', job.onAbort);
  recordGuardrailEntityWait(job.priority, (performance.now() - job.queuedAt) / 1000);
  clearTimeout(idleTimer);
  idleTimer = null;
  const thread = ensureWorker();
  thread.ref();
  running = job;
  watch();
  thread.postMessage({
    id: job.id,
    dir: job.dir,
    info: job.info,
    text: job.text,
    version: job.version
  });
}

/**
 * Find entities in a text with a model.
 *
 * @param {{dir: string, info: Object}} model - Its directory and settings (`entityModels.js`)
 * @param {string} text
 * @param {Object} [options]
 * @param {string} [options.version] - From `modelVersion`: pins the model's files; the job fails
 *   with `MODEL_CHANGED` when they changed since, so one evaluation run never mixes two
 *   configurations
 * @param {'interactive'|'batch'} [options.priority='batch'] - Chats and tool calls go first
 * @param {AbortSignal} [options.signal] - Takes a waiting text out of the queue
 * @returns {Promise<{found: Array<{start: number, end: number, kind: string, score: number}>, backend: string}>}
 *   `backend` is the runtime that ran the model: `native-gpu`, `native-cpu` or `wasm`
 * @throws {Error} With `code` `MODEL_INVALID`, `MODEL_CHANGED`, `DETECT_FAILED`, `THREAD_TIMEOUT`,
 *   `THREAD_ERROR`, `THREAD_EXIT`, `THREAD_STOPPED` or `QUEUE_FULL`; the caller's abort reason
 *   when it gave up while the text waited
 */
export function detectEntities(model, text, { version, priority = 'batch', signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? poolError('ABORTED'));
      return;
    }
    if (queued() >= MAX_ENTITY_QUEUE) {
      reject(poolError('QUEUE_FULL'));
      return;
    }
    const level = priority === 'interactive' ? 'interactive' : 'batch';
    const job = {
      id: ++nextId,
      dir: model.dir,
      info: model.info,
      text,
      version,
      priority: level,
      signal,
      queuedAt: performance.now(),
      resolve,
      reject
    };
    if (signal) {
      job.onAbort = () => {
        const list = queues[level];
        const at = list.indexOf(job);
        if (at === -1) return;
        list.splice(at, 1);
        reject(signal.reason ?? poolError('ABORTED'));
      };
      signal.addEventListener('abort', job.onAbort, { once: true });
    }
    queues[level].push(job);
    next();
  });
}

/**
 * Load a model before its first text, so a person's first message does not
 * wait for it. Runs behind every other text; a failure is only logged.
 *
 * @param {{dir: string, info: Object}} model
 * @returns {Promise<boolean>} Whether the model loaded
 */
export async function warmUpEntityModel(model) {
  try {
    await detectEntities(model, '', { priority: 'batch' });
    return true;
  } catch (error) {
    logger.warn('Entity model could not be loaded in advance', {
      component: 'EntityPool',
      error: error?.code || error?.name
    });
    return false;
  }
}

/** How many texts wait for the thread, and whether it reads one now. */
export function entityPoolState() {
  return { queued: queued(), busy: Boolean(running), started: Boolean(worker) };
}

/** Stop the thread; the next job starts a new one (tests, shutdown). */
export async function resetEntityPool() {
  clearTimeout(idleTimer);
  idleTimer = null;
  const thread = worker;
  worker = null;
  failRunning('THREAD_STOPPED');
  for (const level of ['interactive', 'batch']) {
    for (const job of queues[level].splice(0)) {
      job.signal?.removeEventListener('abort', job.onAbort);
      job.reject(poolError('THREAD_STOPPED'));
    }
  }
  if (thread) await thread.terminate();
}
