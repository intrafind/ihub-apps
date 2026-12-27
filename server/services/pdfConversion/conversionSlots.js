// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How many PDF conversions run at once.
 *
 * A running conversion holds the file, the PDF and a base64 copy of each in
 * memory. The request throttle (`requestThrottler.js`) gives out the places,
 * over all worker processes; here a conversion that waits for one gives up
 * after a while, or as soon as nobody waits for its PDF any more.
 *
 * @module services/pdfConversion/conversionSlots
 */
import { throttledRun } from '../../requestThrottler.js';
import logger from '../../utils/logger.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { recordPdfConversionQueued, recordPdfConversionWait } from '../../telemetry/metrics.js';

/** The queue all conversions share, whichever integration converts. */
const THROTTLE_ID = 'pdf-conversion';

/** Conversions at once when the integration has no `maxParallel` setting of its own. */
export const DEFAULT_MAX_PARALLEL = 4;

/** How long a conversion waits for a place before the user is told that the service is busy. */
const MAX_WAIT_MS = 30_000;

/** Conversions of one process that may wait: each holds its file in memory. */
const MAX_WAITING = 20;

let waiting = 0;

function busy() {
  logger.warn('PDF conversion refused: too many conversions at once', {
    component: 'PdfConversion'
  });
  return new ServiceError('SERVICE_UNAVAILABLE', 'Too many PDF conversions run, try again later');
}

/**
 * Run a conversion when there is a place for it.
 *
 * @template T
 * @param {() => Promise<T>} convert - Started once a place is free. A conversion that has
 *   started runs to its end: the service works on it either way.
 * @param {Object} [options]
 * @param {number} [options.maxParallel]
 * @param {AbortSignal} [options.signal] - Leaves the queue when it aborts.
 * @param {number} [options.maxWaitMs]
 * @returns {Promise<T>}
 * @throws {ServiceError} `SERVICE_UNAVAILABLE` when no place gets free in time; the signal's
 *   reason when it aborts first
 */
export function runInConversionSlot(
  convert,
  { maxParallel, signal, maxWaitMs = MAX_WAIT_MS } = {}
) {
  const concurrency = maxParallel >= 1 ? maxParallel : DEFAULT_MAX_PARALLEL;
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    if (waiting >= MAX_WAITING) {
      recordPdfConversionWait('refused', 0);
      throw busy();
    }
    // Emptied when the wait ends without a place, so the queue does not keep the file.
    let job = convert;
    const askedAt = performance.now();
    waiting += 1;
    recordPdfConversionQueued(1);

    const stopWaiting = outcome => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      waiting -= 1;
      recordPdfConversionQueued(-1);
      recordPdfConversionWait(outcome, (performance.now() - askedAt) / 1000);
      const started = job;
      job = null;
      return started;
    };
    const onAbort = () => {
      stopWaiting('cancelled');
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      stopWaiting('refused');
      reject(busy());
    }, maxWaitMs);
    signal?.addEventListener('abort', onAbort, { once: true });

    throttledRun(THROTTLE_ID, () => (job ? stopWaiting('started')() : undefined), {
      concurrency
    }).then(resolve, reject);
  });
}
