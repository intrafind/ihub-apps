// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Worker } from 'node:worker_threads';
import logger from '../../utils/logger.js';

/**
 * One thread that runs the guardrail checks of long texts off the event loop.
 *
 * The built-in patterns need about 170 ms per million characters. A message
 * with a large attachment checked on the event loop held up every other
 * request of the process for that long. Texts of at least
 * {@link OFF_THREAD_MIN_CHARS} characters go to this thread; shorter ones stay
 * on the event loop, where a thread round trip would cost more than the check.
 *
 * The thread starts on first use and is replaced when it ends. A check whose
 * thread fails is run on the event loop by the caller, so a broken thread
 * never turns a guardrail off. The thread does not keep the process alive.
 *
 * @module services/guardrails/checkPool
 */

/** Texts at least this long (all parts together) are checked off the event loop. */
export const OFF_THREAD_MIN_CHARS = 256 * 1024;

const WORKER_URL = new URL('./checkWorker.js', import.meta.url);

let worker = null;
let workerUrl = WORKER_URL;
let nextId = 0;
const pending = new Map();

function failAll(error) {
  for (const { reject } of pending.values()) reject(error);
  pending.clear();
}

function ensureWorker() {
  if (worker) return worker;
  const thread = new Worker(workerUrl);
  thread.unref();
  thread.on('message', ({ id, ok, result, error }) => {
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    if (pending.size === 0) thread.unref();
    if (ok) job.resolve(result);
    else job.reject(Object.assign(new Error('Guardrail check failed'), { code: error?.code }));
  });
  const end = reason => {
    if (worker === thread) worker = null;
    failAll(Object.assign(new Error('Guardrail check thread ended'), { code: reason }));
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

/**
 * Run `runChain` in the check thread.
 *
 * @param {{guardrails: Object[], parts: Array, unattended: boolean, secrets: string[]}} payload
 * @returns {Promise<{verdict: string, results: Array<Object>}>}
 */
export function runChainOffThread(payload) {
  return new Promise((resolve, reject) => {
    let thread;
    try {
      thread = ensureWorker();
    } catch (error) {
      reject(error);
      return;
    }
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    thread.ref();
    // `compiled` holds the word lists compiled on this side: the thread builds its own.
    const guardrails = payload.guardrails.map(({ compiled: _compiled, ...guardrail }) => guardrail);
    thread.postMessage({ id, payload: { ...payload, guardrails } });
  });
}

/**
 * Stop the thread; the next check starts a new one (tests, shutdown).
 *
 * @param {{workerUrl?: URL}} [options] - `workerUrl` replaces the thread's entry (tests)
 */
export async function resetCheckPool({ workerUrl: url } = {}) {
  workerUrl = url || WORKER_URL;
  const thread = worker;
  worker = null;
  if (thread) await thread.terminate();
  failAll(Object.assign(new Error('Guardrail check thread stopped'), { code: 'THREAD_STOPPED' }));
}
