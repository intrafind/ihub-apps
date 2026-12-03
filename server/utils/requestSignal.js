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
