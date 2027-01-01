// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Runs one task of `parliamentTasks.js` in a thread of its own.
 *
 * Checking a draft against five long answers takes up to two seconds, and an
 * inquiry has many questions: on the event loop that would hold up everybody.
 * The texts also come from uploads and from a search, so a task that takes too
 * long is stopped with its thread. Starting a thread takes a fraction of the
 * model call before it, so there is no pool.
 *
 * @module services/parliamentaryAnswers/parliamentThread
 */
import { Worker } from 'node:worker_threads';
import { startSpan } from '../../telemetry/spans.js';
import { threadResourceLimits } from '../../utils/workerSizing.js';
import { actionError } from './parliamentTasks.js';

const WORKER_URL = new URL('./parliamentWorker.js', import.meta.url);

/** The longest a task may take. */
export const TASK_TIMEOUT_MS = 60_000;

const THREAD_MEMORY_MB = 256;

/**
 * @param {'split'|'check'} task
 * @param {Object} args - What the task reads; copied to the thread
 * @param {{signal?: AbortSignal, timeoutMs?: number, workerUrl?: URL}} [options]
 * @returns {Promise<Object>} The task's result
 */
export function runInThread(
  task,
  args,
  { signal, timeoutMs = TASK_TIMEOUT_MS, workerUrl = WORKER_URL } = {}
) {
  const span = startSpan('parliament check_thread', {
    attributes: { 'ihub.parliament.task': task }
  });
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, {
      workerData: { task, args },
      resourceLimits: threadResourceLimits(THREAD_MEMORY_MB)
    });
    let done = false;
    const finish = (error, result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      void worker.terminate().catch(() => {});
      if (error?.code === 'STEP_CANCELLED') span.abort();
      else if (error) span.fail(error);
      span.end();
      if (error) reject(error);
      else resolve(result);
    };
    const failed = () =>
      finish(actionError('STEP_ACTION_FAILED', 'The text could not be checked. Try again'));
    const onAbort = () => finish(actionError('STEP_CANCELLED', 'The run was stopped'));
    const timer = setTimeout(
      () => finish(actionError('STEP_TIMED_OUT', 'Checking the text took too long')),
      timeoutMs
    );
    worker.on('message', ({ error, result }) => {
      if (!error) finish(null, result);
      else if (error.code) finish(actionError(error.code, error.message));
      else failed();
    });
    // Out of memory, or a thread that ended without an answer.
    worker.on('error', failed);
    worker.on('exit', failed);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}
