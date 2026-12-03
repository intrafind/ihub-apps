// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { searchIFinderDocuments } from '../../../api/endpoints/ifinderBrowser';
import { browserErrorOf } from '../contract';
import { MAX_RESULTS, PAGE_SIZE, SEARCH_DEBOUNCE_MS, SLOW_AFTER_MS } from '../config';
import { removeChip, setDateFilter, toggleTermFilter, toWireFilters } from '../filters';

/**
 * @typedef {Object} SearchSettled
 * @property {'page'|'more'} kind - A first page, or a page added by "Load more".
 * @property {string} q - The query that ran (`''` browses).
 * @property {string|null} profileId - The profile that ran.
 * @property {import('../filters').BrowserFilter[]} filters
 * @property {number} total
 * @property {number} from - 1-based position of the page's first hit (0 without hits).
 * @property {number} to - 1-based position of the page's last hit.
 */

const EMPTY_RESULT = Object.freeze({
  hits: [],
  total: 0,
  nextCursor: null,
  facetBlocks: null,
  truncated: false,
  generation: 0
});

/**
 * The search state machine of the iFinder browser (frontend.md 1.3, plan S6b).
 *
 * - **One request at a time.** Every request gets its own `AbortController`;
 *   a newer search aborts the running one, and a new search also aborts a
 *   running "Load more". Unmount aborts.
 * - **Sequence guard.** Each request takes `seq = ++seqRef.current`; an answer
 *   whose `seq` is no longer current is dropped even when it arrives (axios can
 *   resolve after an abort).
 * - **Debounce.** Filter and sort changes run after {@link SEARCH_DEBOUNCE_MS}
 *   of quiet; they abort the running search at once, so its stale answer never
 *   shows. `submit()` (Enter, the Search button) runs at once.
 * - **Facets on page 1 only.** A first page asks `facets: true`; "Load more"
 *   sends the cursor with `facets: false` and keeps page 1's facet blocks.
 * - **Errors** keep only `browserErrorOf(error)`; an abort sets nothing.
 *   `INVALID_CURSOR` on "Load more" restarts at page 1 without a notice.
 * - **Profile switch** keeps the query, drops the filters and returns them, so
 *   the browser can offer "Switch back" (`restoreProfile`).
 *
 * While a search runs, the previous hits stay (the list is `aria-busy`); after
 * {@link SLOW_AFTER_MS} `slow` turns true and `cancel()` is worth offering.
 * Nothing runs before the first `submit()` or filter change: the browser does
 * not search on open.
 *
 * @param {Object} options
 * @param {string|null} [options.initialProfileId]
 * @param {string|null} [options.projectId] - Marks hits already in that project (`inProject`).
 * @param {string} [options.lang]
 * @param {{query?: string, filters?: import('../filters').BrowserFilter[], sort?: string}} [options.initial]
 * @param {(settled: SearchSettled) => void} [options.onSettled] - Called when a page arrived;
 *   the browser announces it.
 * @returns {Object} State and actions; see the members below.
 *
 * @example
 * const search = useIFinderSearch({ projectId, lang, onSettled: announceResults });
 * search.setQuery('rahmenvertrag');
 * search.submit();                          // one request: limit 20, facets true
 * search.toggleFilter('application.keyword', 'PDF', 'PDF'); // runs 300 ms later
 * search.loadMore();                        // cursor, facets false
 */
export function useIFinderSearch({
  initialProfileId = null,
  projectId = null,
  lang,
  initial = {},
  onSettled
} = {}) {
  const [profileId, setProfileId] = useState(initialProfileId);
  const [query, setQuery] = useState(initial.query ?? '');
  const [filters, setFilters] = useState(initial.filters ?? []);
  const [sortOrder, setSortOrder] = useState(initial.sort ?? null);
  const [result, setResult] = useState(EMPTY_RESULT);
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState(null);
  const [slow, setSlow] = useState(false);
  /** The query and profile of the last first page, for headers and announcements. */
  const [ran, setRan] = useState(null);

  const seqRef = useRef(0);
  const controllerRef = useRef(null);
  const debounceRef = useRef(null);
  const slowRef = useRef(null);
  /** The body of the last first page: "Load more" repeats it with the cursor. */
  const ranBodyRef = useRef(null);
  /** What `retry()` repeats: `{ kind, overrides }`. */
  const lastRunRef = useRef(null);
  const resultRef = useRef(result);
  resultRef.current = result;
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  /** The latest inputs, read by a debounced run after the render that changed them. */
  const latestRef = useRef(null);
  latestRef.current = { profileId, query, filters, sort: sortOrder, projectId, lang };

  const stopTimers = () => {
    clearTimeout(debounceRef.current);
    clearTimeout(slowRef.current);
    debounceRef.current = null;
  };

  /** Abort the running request and make every answer still on its way stale. */
  const invalidate = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    seqRef.current += 1;
  }, []);

  const run = useCallback(
    (kind, overrides = {}) => {
      stopTimers();
      invalidate();
      const seq = seqRef.current;
      const controller = new AbortController();
      controllerRef.current = controller;
      lastRunRef.current = { kind, overrides };

      let body;
      if (kind === 'more') {
        const cursor = resultRef.current.nextCursor;
        if (!ranBodyRef.current || !cursor) return;
        body = { ...ranBodyRef.current, cursor, facets: false };
      } else {
        const input = { ...latestRef.current, ...overrides };
        body = {
          profileId: input.profileId || undefined,
          q: input.query.trim(),
          filters: toWireFilters(input.filters),
          sort: input.sort || undefined,
          limit: PAGE_SIZE,
          facets: true,
          projectId: input.projectId || undefined,
          lang: input.lang || undefined
        };
        ranBodyRef.current = body;
      }
      const ranInput = { ...latestRef.current, ...overrides };

      setStatus(kind === 'more' ? 'loadingMore' : 'loading');
      setError(null);
      setSlow(false);
      slowRef.current = setTimeout(() => {
        if (seq === seqRef.current) setSlow(true);
      }, SLOW_AFTER_MS);

      searchIFinderDocuments({ ...body, signal: controller.signal }).then(
        page => {
          if (seq !== seqRef.current) return;
          clearTimeout(slowRef.current);
          controllerRef.current = null;
          const previous = resultRef.current;
          let hits = page.items;
          let from = page.items.length > 0 ? 1 : 0;
          if (kind === 'more') {
            const known = new Set(previous.hits.map(hit => hit.documentId));
            const added = page.items.filter(hit => !known.has(hit.documentId));
            hits = [...previous.hits, ...added].slice(0, MAX_RESULTS);
            from = added.length > 0 ? previous.hits.length + 1 : 0;
          }
          const next = {
            hits,
            total: page.total,
            nextCursor: hits.length >= MAX_RESULTS ? null : page.nextCursor,
            facetBlocks: kind === 'more' ? previous.facetBlocks : page.facets,
            truncated: page.truncated || hits.length >= MAX_RESULTS,
            generation: kind === 'more' ? previous.generation : previous.generation + 1
          };
          resultRef.current = next;
          setResult(next);
          setStatus('ready');
          setSlow(false);
          if (kind !== 'more') {
            setRan({ q: body.q, profileId: page.profileId ?? body.profileId ?? null });
          }
          onSettledRef.current?.({
            kind: kind === 'more' ? 'more' : 'page',
            q: body.q,
            profileId: page.profileId ?? body.profileId ?? null,
            filters: kind === 'more' ? latestRef.current.filters : ranInput.filters,
            total: page.total,
            from,
            to: from === 0 ? 0 : hits.length
          });
        },
        caught => {
          if (seq !== seqRef.current) return;
          clearTimeout(slowRef.current);
          controllerRef.current = null;
          const failure = browserErrorOf(caught);
          if (!failure) return;
          if (kind === 'more' && failure.code === 'INVALID_CURSOR') {
            run('page');
            return;
          }
          setError(failure);
          setStatus('error');
          setSlow(false);
        }
      );
    },
    [invalidate]
  );

  /** Abort what runs now and run a first page after the quiet time. */
  const schedule = useCallback(() => {
    invalidate();
    clearTimeout(debounceRef.current);
    setStatus(current => (current === 'idle' ? 'idle' : 'loading'));
    debounceRef.current = setTimeout(() => run('page'), SEARCH_DEBOUNCE_MS);
  }, [invalidate, run]);

  const submit = useCallback(() => run('page'), [run]);

  const toggleFilter = useCallback(
    (facet, value, label) => {
      setFilters(current => toggleTermFilter(current, facet, value, label));
      schedule();
    },
    [schedule]
  );

  const setDatePreset = useCallback(
    (facet, preset) => {
      setFilters(current => setDateFilter(current, facet, preset));
      schedule();
    },
    [schedule]
  );

  const removeFilter = useCallback(
    chip => {
      setFilters(current => removeChip(current, chip));
      schedule();
    },
    [schedule]
  );

  const clearFilters = useCallback(() => {
    setFilters([]);
    schedule();
  }, [schedule]);

  const setSort = useCallback(
    next => {
      setSortOrder(next);
      schedule();
    },
    [schedule]
  );

  /**
   * Search in another profile: the query stays, the filters go (they belong to
   * the old profile's facets). Runs at once when a search has run before.
   *
   * @param {string} nextProfileId
   * @returns {{removed: import('../filters').BrowserFilter[], previousProfileId: string|null}}
   */
  const setProfile = useCallback(
    nextProfileId => {
      const { profileId: previousProfileId, filters: removed } = latestRef.current;
      if (nextProfileId === previousProfileId) return { removed: [], previousProfileId };
      setProfileId(nextProfileId);
      setFilters([]);
      if (ranBodyRef.current) run('page', { profileId: nextProfileId, filters: [] });
      return { removed, previousProfileId };
    },
    [run]
  );

  /** "Switch back": the profile and the filters of before a switch, searched at once. */
  const restoreProfile = useCallback(
    ({ profileId: backTo, filters: backFilters }) => {
      setProfileId(backTo);
      setFilters(backFilters);
      if (ranBodyRef.current) run('page', { profileId: backTo, filters: backFilters });
    },
    [run]
  );

  /** Choose the first profile without searching (the listing just arrived). */
  const initProfile = useCallback(id => setProfileId(current => current ?? id), []);

  const loadMore = useCallback(() => {
    const { nextCursor, hits } = resultRef.current;
    if (!nextCursor || hits.length >= MAX_RESULTS) return false;
    run('more');
    return true;
  }, [run]);

  const retry = useCallback(() => {
    const last = lastRunRef.current;
    if (last) run(last.kind, last.overrides);
  }, [run]);

  /** Stop the running search; the previous hits stay. */
  const cancel = useCallback(() => {
    stopTimers();
    invalidate();
    setSlow(false);
    setStatus(resultRef.current.generation > 0 ? 'ready' : 'idle');
  }, [invalidate]);

  useEffect(
    () => () => {
      stopTimers();
      controllerRef.current?.abort();
    },
    []
  );

  return {
    profileId,
    query,
    filters,
    sort: sortOrder,
    hits: result.hits,
    total: result.total,
    nextCursor: result.nextCursor,
    facetBlocks: result.facetBlocks,
    truncated: result.truncated,
    /** Increases with every first page: a new result list (focus and scroll start over). */
    generation: result.generation,
    hasMore: Boolean(result.nextCursor) && result.hits.length < MAX_RESULTS,
    ran,
    status,
    error,
    slow,
    setQuery,
    submit,
    toggleFilter,
    setDatePreset,
    removeFilter,
    clearFilters,
    setSort,
    setProfile,
    restoreProfile,
    initProfile,
    loadMore,
    retry,
    cancel
  };
}
