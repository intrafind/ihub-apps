// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';

/** The list of files is read with it, in up to ten parts: together well below 300 requests a minute. */
const POLL_MS = 3000;
/** After a failed look the next one waits longer: the server may be restarting. */
const RETRY_MS = 5000;

/**
 * Something on the server, looked at again as long as it changes by itself.
 *
 * @param {(options: { signal: AbortSignal }) => Promise<Object>} fetchIt - A function that stays the
 *   same as long as the same thing is meant.
 * @param {(value: Object) => boolean} isMoving
 * @returns {{ value: Object|null, error: unknown, setValue: (value: Object) => void,
 *   reload: () => void }} `error` only while there is nothing to show, or when it is gone.
 */
export function useServerState(fetchIt, isMoving) {
  const [state, setState] = useState({ value: null, error: null, look: 0 });
  const [asked, setAsked] = useState(0);
  const isMovingRef = useRef(isMoving);
  useEffect(() => {
    isMovingRef.current = isMoving;
  });

  useEffect(() => {
    const abort = new AbortController();
    fetchIt({ signal: abort.signal })
      .then(value => {
        if (!abort.signal.aborted) setState(({ look }) => ({ value, error: null, look: look + 1 }));
      })
      .catch(error => {
        if (abort.signal.aborted) return;
        setState(({ value, look }) => ({ value, error, look: look + 1 }));
      });
    return () => abort.abort();
  }, [fetchIt, asked]);

  const isGone = state.error?.response?.status === 404;
  useEffect(() => {
    if (!state.value || isGone || !isMovingRef.current(state.value)) return undefined;
    const timer = setTimeout(() => setAsked(count => count + 1), state.error ? RETRY_MS : POLL_MS);
    return () => clearTimeout(timer);
  }, [state, isGone]);

  /** The answer of a change is the newest state. */
  const setValue = useCallback(
    value => setState(({ look }) => ({ value, error: null, look: look + 1 })),
    []
  );
  const reload = useCallback(() => setAsked(count => count + 1), []);
  return {
    value: isGone ? null : state.value,
    error: state.value && !isGone ? null : state.error,
    setValue,
    reload
  };
}
