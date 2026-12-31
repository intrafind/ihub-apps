// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { errorCodeOf, saveReview } from '../api';

const SAVE_AFTER_MS = 1000;

/**
 * Reviews that could not be saved before their page was left, by case. In memory only: text of a
 * case is not written to the browser's storage.
 */
const left = new Map();

/** The saves under way, by case: one goes on after its page was left. */
const saving = new Map();

/** Wait for a save of an earlier visit to the case, so that no two visits save the same review. */
export const reviewSaved = id => saving.get(id) || Promise.resolve();

/** Cases whose last changes the server refused, because the review was changed somewhere else. */
const refused = new Set();

/**
 * Whether changes to the case were lost since this was last asked, also after its page was left:
 * refused by the server, or written for an older review than the one it has now.
 */
export const changesLost = (id, revision) => {
  const isOutdated = left.has(id) && left.get(id).revision !== revision;
  if (isOutdated) left.delete(id);
  return refused.delete(id) || isOutdated;
};

const takeLeft = (id, { revision }) => {
  const kept = left.get(id);
  return kept?.revision === revision ? kept.review : null;
};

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
  const [kept] = useState(() => takeLeft(id, loaded));
  const [review, setReview] = useState(kept || loaded.review);
  const [state, setState] = useState(kept ? 'saving' : 'saved');
  const [error, setError] = useState(null);
  const revisionRef = useRef(loaded.revision);
  // What the server does not have yet.
  const unsavedRef = useRef(kept);
  const runningRef = useRef(null);
  const timerRef = useRef(null);
  const openRef = useRef(true);
  const conflictRef = useRef(onConflict);
  conflictRef.current = onConflict;

  const saveAll = useCallback(async () => {
    while (unsavedRef.current) {
      const sent = unsavedRef.current;
      try {
        const stored = await saveReview(id, { revision: revisionRef.current, review: sent });
        revisionRef.current = stored.revision;
        if (unsavedRef.current === sent) {
          unsavedRef.current = null;
          left.delete(id);
        } else if (left.has(id)) {
          left.set(id, { revision: stored.revision, review: unsavedRef.current });
        }
      } catch (failure) {
        if (errorCodeOf(failure) === 'INVESTIGATION_REVIEW_CONFLICT') {
          unsavedRef.current = null;
          left.delete(id);
          refused.add(id);
          // After the page was left, the next visit says it.
          if (openRef.current) conflictRef.current();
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
      const run = saveAll().finally(() => {
        runningRef.current = null;
        if (saving.get(id) === run) saving.delete(id);
      });
      runningRef.current = run;
      saving.set(id, run);
    }
    return runningRef.current;
  }, [saveAll, id]);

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
    openRef.current = true;
    // Written before this page was last left, and not on the server yet.
    if (unsavedRef.current) flush();
    const warn = event => {
      if (unsavedRef.current) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      openRef.current = false;
      window.removeEventListener('beforeunload', warn);
      if (!unsavedRef.current) return;
      left.set(id, { revision: revisionRef.current, review: unsavedRef.current });
      flush();
    };
  }, [flush, id]);

  return { review, change, flush, state, error };
}
