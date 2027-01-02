// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How many calculations of the money finder run at once in one process. Each
 * holds the text of all its documents, twice for a moment, and a thread of its own.
 *
 * @module services/moneyFinder/calculationSlots
 */
import {
  recordMoneyCalculationQueued,
  recordMoneyCalculationWait
} from '../../telemetry/metrics.js';
import { ServiceError } from '../../utils/ServiceError.js';

const MAX_RUNNING = 2;
const MAX_WAITING = 20;

let running = 0;
/** The calculations that wait, the oldest first: each entry starts one. */
const waiting = [];

/**
 * Run a calculation when there is a place for it.
 *
 * @template T
 * @param {() => Promise<T>} work
 * @param {AbortSignal} [signal] - Leaves the queue when it aborts.
 * @returns {Promise<T>}
 * @throws {ServiceError} `SERVICE_UNAVAILABLE` when too many wait; the signal's reason when it aborts
 */
export async function runInCalculationSlot(work, signal) {
  signal?.throwIfAborted();
  if (running >= MAX_RUNNING) await placeInQueue(signal);
  else {
    running += 1;
    recordMoneyCalculationWait('started', 0);
  }
  try {
    return await work();
  } finally {
    // The place goes to the next one that waits, or becomes free.
    if (waiting.length) waiting.shift()();
    else running -= 1;
  }
}

function placeInQueue(signal) {
  if (waiting.length >= MAX_WAITING) {
    recordMoneyCalculationWait('refused', 0);
    throw new ServiceError(
      'SERVICE_UNAVAILABLE',
      'Too many calculations of the money finder wait. Try again later.'
    );
  }
  return new Promise((resolve, reject) => {
    const askedAt = performance.now();
    recordMoneyCalculationQueued(1);
    const end = outcome => {
      signal?.removeEventListener('abort', onAbort);
      recordMoneyCalculationQueued(-1);
      recordMoneyCalculationWait(outcome, (performance.now() - askedAt) / 1000);
    };
    const start = () => {
      end('started');
      resolve();
    };
    const onAbort = () => {
      waiting.splice(waiting.indexOf(start), 1);
      end('cancelled');
      reject(signal.reason);
    };
    waiting.push(start);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
