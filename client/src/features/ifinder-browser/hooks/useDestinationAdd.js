// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { browserErrorOf } from '../contract';
import { mergeOutcomes, outcomeOf } from '../review/outcome';

/**
 * @typedef {'done'|'partial'|'error'|'cancelled'|'busy'} AddResult
 * - `done`: every document is in the destination now; `onAdded` was called.
 * - `partial`: some could not be added; `outcome` says which and why.
 * - `error`: the whole batch failed (iFinder down, no room at all); `error` holds it.
 * - `cancelled`: the request was aborted (the browser closed); nothing to show.
 * - `busy`: another add is still running; nothing was sent.
 */

/**
 * Adds the selection to a destination and keeps what the review step shows
 * about it (plan S6c, UX 4.11):
 *
 * - The documents that are in the destination afterwards (added, or already a
 *   member) leave the selection at once.
 * - When all are in, the stored selection is removed and `onAdded(outcome)`
 *   is called: the dialog closes and the project page shows the Undo banner.
 * - When some failed, `outcome` holds them with their reason, and
 *   `retryFailed()` sends exactly those again; the outcome of the retry is
 *   merged ("11 of 12 added").
 * - When the whole request failed, `error` holds it and the selection stays.
 * - When the review is left after a partial add without "Done" (Escape, "Back
 *   to search", another tab of the dialog), `leave()` or the unmount reports
 *   what was added with `onAdded(outcome, { leaving: true })`: the page then
 *   reloads and offers Undo, but the dialog stays open. Nothing added, nothing
 *   reported.
 *
 * While a request runs, `onBusyChange(true)` keeps the dialog from closing.
 *
 * @param {Object} options
 * @param {{add: (entries: Object[], options: {signal: AbortSignal}) => Promise<Object>}} options.destination
 * @param {{entries: Object[], removeMany: (ids: string[]) => number, reset: () => void}} options.selection
 * @param {(outcome: import('../review/outcome').AddOutcome, details?: {leaving?: boolean}) => void} [options.onAdded] -
 *   `leaving: true` when the review was left after a partial add: report it, do not close.
 * @param {(busy: boolean) => void} [options.onBusyChange]
 * @returns {{busy: boolean, outcome: import('../review/outcome').AddOutcome|null,
 *   error: import('../contract').IFinderBrowserError|null,
 *   add: (entries: Object[]) => Promise<AddResult>, retryFailed: () => Promise<AddResult>,
 *   retry: () => Promise<AddResult>, finish: (options?: {dropFailed?: boolean}) => void,
 *   leave: () => void, clear: () => void}}
 */
export function useDestinationAdd({ destination, selection, onAdded, onBusyChange }) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const [error, setError] = useState(null);
  const controllerRef = useRef(null);
  const busyRef = useRef(false);
  /** The outcome so far, read by a retry right after the previous answer. */
  const outcomeRef = useRef(null);
  /** The entries of the last request, for "Try again" after a whole-batch failure. */
  const lastSentRef = useRef([]);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const callbacksRef = useRef({ onAdded, onBusyChange });
  callbacksRef.current = { onAdded, onBusyChange };

  useEffect(
    () => () => {
      controllerRef.current?.abort();
      // A closing browser must not leave the dialog locked.
      if (busyRef.current) callbacksRef.current.onBusyChange?.(false);
      // A partial add that was never finished still added documents: report them.
      const unreported = outcomeRef.current;
      outcomeRef.current = null;
      if (unreported?.added.length > 0) {
        callbacksRef.current.onAdded?.(unreported, { leaving: true });
      }
    },
    []
  );

  const setBusyBoth = useCallback(value => {
    busyRef.current = value;
    setBusy(value);
    callbacksRef.current.onBusyChange?.(value);
  }, []);

  /**
   * Send one batch. `retry: true` merges the answer into the outcome so far.
   *
   * @param {Object[]} entries
   * @param {{retry?: boolean}} [options]
   * @returns {Promise<AddResult>}
   */
  const send = useCallback(
    async (entries, { retry = false } = {}) => {
      if (busyRef.current) return 'busy';
      if (!entries || entries.length === 0) return 'cancelled';
      const controller = new AbortController();
      controllerRef.current = controller;
      lastSentRef.current = entries;
      setError(null);
      setBusyBoth(true);
      try {
        const response = await destination.add(entries, { signal: controller.signal });
        if (controller.signal.aborted) return 'cancelled';
        const result = outcomeOf(response, entries);
        const merged = mergeOutcomes(retry ? outcomeRef.current : null, result);
        selectionRef.current.removeMany(result.succeeded);
        if (merged.failed.length === 0) {
          outcomeRef.current = null;
          setOutcome(null);
          selectionRef.current.reset();
          callbacksRef.current.onAdded?.(merged);
          return 'done';
        }
        outcomeRef.current = merged;
        setOutcome(merged);
        return 'partial';
      } catch (caught) {
        if (controller.signal.aborted) return 'cancelled';
        const browserError = browserErrorOf(caught);
        if (!browserError) return 'cancelled';
        setError(browserError);
        return 'error';
      } finally {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
          setBusyBoth(false);
        }
      }
    },
    [destination, setBusyBoth]
  );

  /** A new add of these entries: an earlier outcome no longer applies. */
  const add = useCallback(
    entries => {
      if (busyRef.current) return Promise.resolve('busy');
      outcomeRef.current = null;
      setOutcome(null);
      return send(entries);
    },
    [send]
  );

  /** "Retry failed (n)": exactly the failed documents that are still selected. */
  const retryFailed = useCallback(() => {
    const failed = new Set((outcomeRef.current?.failed ?? []).map(entry => entry.documentId));
    const entries = selectionRef.current.entries.filter(entry => failed.has(entry.documentId));
    return send(entries, { retry: true });
  }, [send]);

  /** "Try again" after a whole-batch failure: the same documents once more. */
  const retry = useCallback(
    () => send(lastSentRef.current, { retry: outcomeRef.current !== null }),
    [send]
  );

  /**
   * "Done" (the failed stay selected, and stored, for later) or "Remove failed
   * from selection" (`dropFailed: true`): the review ends with what was added.
   */
  const finish = useCallback(({ dropFailed = false } = {}) => {
    const current = outcomeRef.current;
    if (!current) return;
    if (dropFailed) {
      selectionRef.current.removeMany(current.failed.map(entry => entry.documentId));
    }
    outcomeRef.current = null;
    setOutcome(null);
    callbacksRef.current.onAdded?.(current);
  }, []);

  /**
   * The review is left after a partial add without "Done": report what was
   * added (`leaving: true`, the dialog stays open) and forget the outcome. The
   * failed documents stay selected.
   */
  const leave = useCallback(() => {
    const current = outcomeRef.current;
    outcomeRef.current = null;
    setOutcome(null);
    setError(null);
    if (current?.added.length > 0) callbacksRef.current.onAdded?.(current, { leaving: true });
  }, []);

  /** Forget the outcome and the error (the review was left). */
  const clear = useCallback(() => {
    outcomeRef.current = null;
    setOutcome(null);
    setError(null);
  }, []);

  return { busy, outcome, error, add, retryFailed, retry, finish, leave, clear };
}

export default useDestinationAdd;
