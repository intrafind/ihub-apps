// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { errorCodeOf, saveReview } from '../api';

const SAVE_AFTER_MS = 1000;

/**
 * Holds the review of a case and saves all of it a moment after the last change. One save runs at a
 * time, each with the revision the one before returned.
 *
 * @param {string} id
 * @param {{ revision: number, review: Object }} loaded
 * @param {Object} on
 * @param {() => void} on.onConflict - The server has a newer review: load it.
 * @returns {{ review: Object, change: (review: Object) => void, flush: () => Promise<boolean>,
 *   state: 'saved'|'saving'|'failed', error: Object|null }} `flush` saves at once and says whether
 *   the server has everything.
 */
export function useReview(id, loaded, { onConflict }) {
  const [review, setReview] = useState(loaded.review);
  const [state, setState] = useState('saved');
  const [error, setError] = useState(null);
  const revisionRef = useRef(loaded.revision);
  // What the server does not have yet.
  const unsavedRef = useRef(null);
  const runningRef = useRef(null);
  const timerRef = useRef(null);
  const conflictRef = useRef(onConflict);
  conflictRef.current = onConflict;

  const saveAll = useCallback(async () => {
    while (unsavedRef.current) {
      const sent = unsavedRef.current;
      try {
        const stored = await saveReview(id, { revision: revisionRef.current, review: sent });
        revisionRef.current = stored.revision;
        if (unsavedRef.current === sent) unsavedRef.current = null;
      } catch (failure) {
        if (errorCodeOf(failure) === 'INVESTIGATION_REVIEW_CONFLICT') {
          unsavedRef.current = null;
          conflictRef.current();
          return false;
        }
        setError(failure);
        setState('failed');
        return false;
      }
    }
    setError(null);
    setState('saved');
    return true;
  }, [id]);

  const flush = useCallback(() => {
    clearTimeout(timerRef.current);
    if (!runningRef.current) {
      runningRef.current = saveAll().finally(() => {
        runningRef.current = null;
      });
    }
    return runningRef.current;
  }, [saveAll]);

  const change = useCallback(
    next => {
      unsavedRef.current = next;
      setReview(next);
      setState('saving');
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(flush, SAVE_AFTER_MS);
    },
    [flush]
  );

  useEffect(() => {
    const warn = event => {
      if (unsavedRef.current) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      if (unsavedRef.current) flush();
    };
  }, [flush]);

  return { review, change, flush, state, error };
}
