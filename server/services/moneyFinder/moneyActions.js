// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The built-in actions of the workflow `money-finder`. Models read the
 * documents in the steps before; everything here is code, and only reads.
 *
 * - `money.check-files` reads the payment and index files first, so a wrong
 *   file stops the run before an hour of reading and not after it.
 * - `money.match-tasks` gives the names a model has to match, one entry per
 *   supplier.
 * - `money.open-cases` puts the papers and payments of each supplier into one
 *   file. A model reads it and proposes claims the fixed rules cannot see.
 * - `money.open-reviews` checks every quote of a proposal, works out its
 *   amount and gives all claims to a second model that tries to refute them.
 * - `money.find` keeps the claims that stood. It loads every document again with
 *   the rights of the run's person, so each quote is looked up in the text
 *   itself. A claim that a second calculation does not confirm is dropped.
 * - `money.report` writes the report with the letters the person approved.
 *
 * The calculations are in `calculations.js`.
 *
 * @module services/moneyFinder/moneyActions
 */
import { Worker } from 'node:worker_threads';
import { recordMoneyCalculation } from '../../telemetry/metrics.js';
import { errorTypeOf, withSpan } from '../../telemetry/spans.js';
import { threadResourceLimits } from '../../utils/workerSizing.js';
import { runInCalculationSlot } from './calculationSlots.js';
import { CALCULATIONS, NEEDS_DOCUMENTS, readArchive } from './calculations.js';

/** The actions of this module, as a workflow names them. */
export const MONEY_ACTIONS = Object.freeze(Object.keys(CALCULATIONS));

/** Documents loaded at the same time. */
const PARALLEL_LOADS = 8;

/** The calculations that read the payment file. The others take milliseconds. */
const ON_A_THREAD = new Set(['money.check-files', ...NEEDS_DOCUMENTS]);
const THREAD = { memoryMb: 1024, timeoutMs: 10 * 60 * 1000 };

const stopped = () =>
  Object.assign(new Error('The run was stopped'), { name: 'AbortError', code: 'STEP_CANCELLED' });

/** Load the text of each document; one that cannot be loaded is missing in the result. */
async function loadAll(documents, loadText, context) {
  const loaded = [];
  const waiting = [...documents.values()].filter(Boolean);
  const work = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      if (context.signal?.aborted) return;
      try {
        const { text } = typeof next.text === 'string' ? next : await loadText(next, context);
        const { id, title, url } = next;
        loaded.push({ id, title, url, pages: String(text ?? '').split('\f') });
      } catch {
        // The caller counts it as a document that was not read.
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_LOADS }, work));
  if (context.signal?.aborted) throw stopped();
  return loaded;
}

/** Run a calculation on its own thread, which ends with it, with the run or with its time. */
function onThread(workerData, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./calculationWorker.js', import.meta.url), {
      workerData,
      resourceLimits: threadResourceLimits(THREAD.memoryMb)
    });
    const end = settle => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      settle();
      worker.terminate();
    };
    const fail = (message, code) =>
      end(() => reject(Object.assign(new Error(message), code && { code })));
    const onAbort = () => end(() => reject(stopped()));
    const timer = setTimeout(
      () => fail('The calculation took too long.', 'TIMEOUT'),
      THREAD.timeoutMs
    );
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    worker.on('message', ({ result, error }) =>
      end(() =>
        error
          ? reject(Object.assign(new Error(error.message), error.code && { code: error.code }))
          : resolve(result)
      )
    );
    worker.on('error', error =>
      error?.code === 'ERR_WORKER_OUT_OF_MEMORY'
        ? fail(
            'The calculation needs too much memory. Search for fewer documents, or for one supplier.',
            'OUT_OF_MEMORY'
          )
        : fail('The calculation stopped unexpectedly.')
    );
    worker.on('exit', () => fail('The calculation stopped unexpectedly.'));
  });
}

/** The thread as an operator sees it: a span, and a duration with what went wrong. */
async function measured(action, work) {
  const start = performance.now();
  let errorType;
  try {
    return await withSpan(`money_finder ${action}`, {}, work);
  } catch (error) {
    // The same type as on the span. A person who stops the run is no error.
    errorType = errorTypeOf(error);
    throw error;
  } finally {
    recordMoneyCalculation(action, (performance.now() - start) / 1000, errorType);
  }
}

/**
 * Run one of {@link MONEY_ACTIONS}.
 *
 * @param {string} action
 * @param {Object} args - The values of the step's `with`.
 * @param {Object} context
 * @param {Function} context.loadText - Loads a found document (`createTextLoader`).
 * @param {Object} context.user - Whom the run acts for.
 * @param {string} context.executionId
 * @param {AbortSignal} [context.signal]
 * @returns {Promise<Object>} The result of the step.
 */
export async function runMoneyAction(action, args, { loadText, ...context }) {
  if (!ON_A_THREAD.has(action)) return CALCULATIONS[action](args, []);
  if (context.signal?.aborted) throw stopped();
  try {
    return await runInCalculationSlot(async () => {
      const documents = NEEDS_DOCUMENTS.includes(action)
        ? await loadAll(readArchive(args).documents, loadText, context)
        : [];
      return measured(action, () => onThread({ action, args, documents }, context.signal));
    }, context.signal);
  } catch (error) {
    throw context.signal?.aborted ? stopped() : error;
  }
}
