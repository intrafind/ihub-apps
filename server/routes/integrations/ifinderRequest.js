// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One interactive iFinder request, as the project pickers (S1b) and the
 * project browser routes (S2 onward) run it: abort on client disconnect, an
 * interactive deadline, one error mapping and the baseline metrics.
 *
 * @module routes/integrations/ifinderRequest
 */
import { interactiveTimeoutMs } from '../../services/integrations/ifinderConfig.js';
import {
  fromFailure,
  isIFinderFailure,
  outcomeOf,
  toServiceError
} from '../../services/integrations/ifinder/IFinderError.js';
import { isTimeoutReason } from '../../telemetry/networkErrors.js';
import { recordIFinderBrowserRequest } from '../../telemetry/metrics.js';
import { interactiveSignal, untilAborted } from '../../utils/requestSignal.js';
import logger from '../../utils/logger.js';

/**
 * How long a request waits, once its signal fired, for its work to fail by
 * itself: an iFinder call listening to the signal fails at once (and has hung
 * up by then); one still waiting for a throttle slot does not, and is not
 * waited for longer.
 */
export const IFINDER_ABORT_GRACE_MS = 250;

/**
 * Run one interactive iFinder request.
 *
 * - `work(signal)` runs with a signal that fires when the client closes the
 *   connection or the interactive deadline (`interactiveTimeoutMs`, at most
 *   10 s) runs out; it returns `{ body, outcome }` (`ok`, `empty`, `fallback`).
 *   The route stops waiting for it at most {@link IFINDER_ABORT_GRACE_MS} after
 *   the signal fired, so the answer comes on time even while the iFinder call
 *   waits in a throttle queue (which then sends nothing once it gets its
 *   slot, see `httpFetch`).
 * - A client that went away gets no answer, the outcome is `aborted`, and
 *   nothing is logged as an error (plan 4.4).
 * - An iFinder failure (`isIFinderFailure`: an `IFinderError`, a wrapper of
 *   one, a `ServiceError`) is mapped once by `toServiceError` (plan 4.4) and
 *   thrown for the error middleware; the outcome comes from `outcomeOf`.
 * - Any other failure is iHub's own fault (a `TypeError`, a failed import):
 *   it is rethrown as it is, so the error middleware answers 500 and logs it,
 *   and the outcome is `other`. It is not answered as iFinder's failure.
 * - `ihub.ifinder.browser.requests` / `.duration` record the operation and the
 *   outcome only: no query, profile, document id or user.
 * - `work` may name a more exact operation once it knows it
 *   (`setOperation`): E4 starts as `facet_values` and becomes
 *   `folder_children` once the facet is known to be a folder facet. Every
 *   outcome recorded after that, and the operation of an `IFinderError`
 *   made for a fired signal, carry the new name.
 *
 * @param {import('express').Response} res
 * @param {string} operation - The `ihub.ifinder.operation`: `profiles`, `profile_config`,
 *   `search`, `metadata`, …
 * @param {{queryPointer?: string, target?: 'profile'|'document'}} mapping - see `toServiceError`.
 * @param {(signal: AbortSignal, context: {setOperation: (name: string) => void}) =>
 *   Promise<{body: Object, outcome?: string}>} work - `setOperation` takes one of
 *   `IFINDER_BROWSER_OPERATIONS`.
 * @param {Object} [options]
 * @param {string} [options.component='ProjectPickers'] - The log component of the caller.
 * @param {(res: import('express').Response, body: Object) => void} [options.send] - Sends the
 *   answer; `res.json(body)` when omitted. A route with an ETag sends its own.
 * @param {'search'|'restore'} [options.searchKind] - E3's `ihub.ifinder.search_kind`;
 *   left out, the metrics carry no such label.
 * @returns {Promise<void>}
 *
 * @example
 * router.get('/profiles', gate, (req, res) =>
 *   runIFinderRequest(res, 'profiles', {}, async signal => ({ body: await list(signal) }))
 * );
 */
export async function runIFinderRequest(
  res,
  initialOperation,
  mapping,
  work,
  { component = 'ProjectPickers', send = (response, body) => response.json(body), searchKind } = {}
) {
  let operation = initialOperation;
  const setOperation = name => {
    operation = name;
  };
  const startedAt = performance.now();
  const seconds = () => (performance.now() - startedAt) / 1000;
  const signal = interactiveSignal(res, interactiveTimeoutMs());
  const clientLeft = () => signal.aborted && !isTimeoutReason(signal.reason);
  let result;
  try {
    result = await untilAborted(
      work(signal, { setOperation }),
      signal,
      fired => fromFailure(operation, fired.reason, fired),
      { graceMs: IFINDER_ABORT_GRACE_MS }
    );
  } catch (error) {
    if (clientLeft()) {
      recordIFinderBrowserRequest({ operation, outcome: 'aborted', searchKind });
      logger.debug('The client left before iFinder answered', { component, operation });
      return;
    }
    if (!isIFinderFailure(error)) {
      recordIFinderBrowserRequest({ operation, outcome: 'other', seconds: seconds(), searchKind });
      throw error;
    }
    // The outcome of the answer the caller gets: a 400 of a query call is
    // `invalid_query` only once the route's mapping (`queryPointer`) applies.
    const answer = toServiceError(error, mapping);
    recordIFinderBrowserRequest({
      operation,
      outcome: outcomeOf(answer),
      seconds: seconds(),
      searchKind
    });
    throw answer;
  }
  if (clientLeft()) {
    recordIFinderBrowserRequest({ operation, outcome: 'aborted', searchKind });
    return;
  }
  recordIFinderBrowserRequest({
    operation,
    outcome: result.outcome || 'ok',
    seconds: seconds(),
    searchKind
  });
  send(res, result.body);
}
