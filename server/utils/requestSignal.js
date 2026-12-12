// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Abort signals for work a request started on behalf of a client.
 *
 * @module utils/requestSignal
 */

/**
 * An AbortSignal that fires when the client goes away before the answer: the
 * response closed without having been written to the end. Pass it to the
 * outbound calls a route makes, so a closed tab stops them.
 *
 * The signal aborts with the default `AbortError` reason, which tells a
 * client that left apart from a deadline (`AbortSignal.timeout`, reason
 * `TimeoutError`) when both are combined with {@link interactiveSignal}.
 *
 * @param {import('express').Response} res
 * @returns {AbortSignal}
 *
 * @example
 * const results = await service.search({ query, signal: requestSignal(res) });
 */
export function requestSignal(res) {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}

/**
 * The signal of an interactive call: the client's {@link requestSignal}
 * combined with a deadline. Whichever fires first aborts the call; the
 * deadline's reason is a `TimeoutError`, the client's an `AbortError`.
 *
 * @param {import('express').Response} res
 * @param {number} timeoutMs - The deadline, in milliseconds.
 * @returns {AbortSignal}
 *
 * @example
 * const signal = interactiveSignal(res, 10_000);
 */
export function interactiveSignal(res, timeoutMs) {
  return AbortSignal.any([requestSignal(res), AbortSignal.timeout(timeoutMs)]);
}

/**
 * A promise that settles like `promise`, or rejects once `signal` aborts: the
 * caller stops waiting while the work goes on for whoever else waits for it
 * (a shared read), or runs out by itself (a request queued in a throttle,
 * which sends nothing once it gets its slot). A rejection of `promise` after
 * the caller stopped waiting is dropped, never unhandled.
 *
 * With `graceMs`, the work is given that long after the abort to settle by
 * itself, and its own outcome wins: an outbound call that listens to the
 * same signal fails at once with its own error, after it has hung up. Only
 * work that does not settle in time (a request waiting for a throttle slot)
 * is answered with `errorOf`.
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal} [signal] - Without one, `promise` itself is returned.
 * @param {(signal: AbortSignal) => unknown} [errorOf] - What to reject with on
 *   abort; the signal's reason by default.
 * @param {{graceMs?: number}} [options]
 * @returns {Promise<T>}
 *
 * @example
 * const result = await untilAborted(work(signal), signal, s => s.reason, { graceMs: 250 });
 */
export function untilAborted(
  promise,
  signal,
  errorOf = aborted => aborted.reason,
  { graceMs = 0 } = {}
) {
  if (!signal) return promise;
  const work = Promise.resolve(promise);
  return new Promise((resolve, reject) => {
    let timer = null;
    const giveUp = () => {
      work.catch(() => {});
      reject(errorOf(signal));
    };
    const onAbort = () => {
      if (graceMs > 0) timer = setTimeout(giveUp, graceMs);
      else giveUp();
    };
    const settle = settled => value => {
      signal.removeEventListener('abort', onAbort);
      if (timer) clearTimeout(timer);
      settled(value);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    work.then(settle(resolve), settle(reject));
  });
}
