// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { searchIFinderDocuments } from '../../../api/endpoints/ifinderBrowser';
import { browserErrorOf } from '../contract';
import { MAX_RESULTS, PAGE_SIZE, SEARCH_DEBOUNCE_MS, SLOW_AFTER_MS } from '../config';
import {
  removeChip,
  removeFilterLike,
  setDateFilter,
  toggleTermFilter,
  toWireFilters
} from '../filters';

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
  /** The profile the hits were found in: a tick records this one, not the profile chosen now. */
  profileId: null,
  total: 0,
  nextCursor: null,
  facetBlocks: null,
  truncated: false,
  generation: 0
});

/**
 * The search state machine of the iFinder browser (frontend.md 1.3, plan S6b).
 *
 * - **The submitted query.** Only `submit()` (Enter, the Search button) takes
 *   the typed query. Filters, sort, a profile switch, "Try again" and the
 *   silent restart after an expired cursor search the query submitted last, so
 *   ticking a facet never runs a half-typed query.
 * - **One request at a time.** Every request gets its own `AbortController`;
 *   a newer search aborts the running one, and a new search also aborts a
 *   running "Load more". "Load more" itself runs only on a settled list: never
 *   while a first page loads, a page is being added, or a filter change waits
 *   for its debounce (it returns `false` then). Unmount aborts and drops every
 *   answer still on its way.
 * - **Sequence guard.** Each request takes `seq = ++seqRef.current`; an answer
 *   whose `seq` is no longer current is dropped even when it arrives (axios can
 *   resolve after an abort).
 * - **Debounce.** Filter and sort changes run after {@link SEARCH_DEBOUNCE_MS}
 *   of quiet; they abort the running search at once, so its stale answer never
 *   shows. `submit()` (Enter, the Search button) runs at once.
 * - **Facets on page 1 only.** A first page asks `facets: true`; "Load more"
 *   sends the cursor with `facets: false` and keeps page 1's facet blocks.
 * - **Errors** keep only `browserErrorOf(error)`; an abort sets nothing.
 *   `INVALID_CURSOR` on "Load more" restarts the shown list at page 1 without
 *   a notice.
 * - **Profile switch** keeps the query, drops the filters and returns them, so
 *   the browser can offer "Switch back" (`restoreProfile`).
 * - **Remedies** of a search the server refused for a filter or sort the
 *   profile does not offer (`removeSentFilter`, `resetSort`) run at once: the
 *   user asked for them with a button, so there is nothing to wait for.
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
  const [submittedQuery, setSubmittedQuery] = useState(initial.query ?? '');

  const seqRef = useRef(0);
  /** The query of the last `submit()`: every first page searches it. */
  const submittedRef = useRef(initial.query ?? '');
  /** The status as the actions see it between renders. */
  const statusRef = useRef('idle');
  const controllerRef = useRef(null);
  const debounceRef = useRef(null);
  const slowRef = useRef(null);
  /**
   * The last first page asked for: `body` as sent (without a cursor) and the
   * browser `filters` it was made from. "Try again" repeats it as it is, and a
   * refused filter is looked up in it. It is set when the request starts, so
   * after a cancelled search it no longer belongs to the shown list.
   */
  const ranBodyRef = useRef(null);
  /**
   * The first page of the shown list, in the same shape: set only when a first
   * page arrives. "Load more" repeats it with the list's cursor, and the
   * restart after an expired cursor repeats it as it is, so neither sends the
   * inputs of a search that was cancelled or is still waiting.
   */
  const shownBodyRef = useRef(null);
  /** What `retry()` repeats: `{ kind, overrides }`. */
  const lastRunRef = useRef(null);
  const resultRef = useRef(result);
  resultRef.current = result;
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  /** The latest inputs, read by a debounced run after the render that changed them. */
  const latestRef = useRef(null);
  latestRef.current = { profileId, query, filters, sort: sortOrder, projectId, lang };

  const changeStatus = next => {
    statusRef.current = next;
    setStatus(next);
  };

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

  /**
   * Send one request. `kind` is `'page'` (a first page) or `'more'` (the next
   * page of the shown list). `overrides` change the inputs of a first page
   * (`profileId`, `filters`, `sort`); `{ repeat: 'requested' }` sends the last
   * first page asked for again, `{ repeat: 'shown' }` the first page of the
   * shown list.
   */
  const run = useCallback(
    (kind, overrides = {}) => {
      // Nothing to add to: leave the running request and its state alone.
      if (kind === 'more' && (!shownBodyRef.current || !resultRef.current.nextCursor)) return;
      stopTimers();
      invalidate();
      const seq = seqRef.current;
      const controller = new AbortController();
      controllerRef.current = controller;
      lastRunRef.current = { kind, overrides };

      const repeated = overrides.repeat === 'shown' ? shownBodyRef.current : ranBodyRef.current;
      let body;
      let ranFilters;
      if (kind === 'more') {
        body = {
          ...shownBodyRef.current.body,
          cursor: resultRef.current.nextCursor,
          facets: false
        };
        ranFilters = shownBodyRef.current.filters;
      } else if (overrides.repeat && repeated) {
        body = { ...repeated.body };
        ranFilters = repeated.filters;
        ranBodyRef.current = repeated;
      } else {
        const input = { ...latestRef.current, ...overrides };
        body = {
          profileId: input.profileId || undefined,
          q: submittedRef.current.trim(),
          filters: toWireFilters(input.filters),
          sort: input.sort || undefined,
          limit: PAGE_SIZE,
          facets: true,
          projectId: input.projectId || undefined,
          lang: input.lang || undefined
        };
        ranFilters = input.filters;
        ranBodyRef.current = { body, filters: ranFilters };
      }

      changeStatus(kind === 'more' ? 'loadingMore' : 'loading');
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
          const pageProfileId = page.profileId ?? body.profileId ?? null;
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
            profileId: kind === 'more' ? previous.profileId : pageProfileId,
            total: page.total,
            nextCursor: hits.length >= MAX_RESULTS ? null : page.nextCursor,
            facetBlocks: kind === 'more' ? previous.facetBlocks : page.facets,
            truncated: page.truncated || hits.length >= MAX_RESULTS,
            generation: kind === 'more' ? previous.generation : previous.generation + 1
          };
          resultRef.current = next;
          setResult(next);
          changeStatus('ready');
          setSlow(false);
          if (kind !== 'more') {
            shownBodyRef.current = { body, filters: ranFilters };
            setRan({ q: body.q, profileId: pageProfileId });
          }
          onSettledRef.current?.({
            kind: kind === 'more' ? 'more' : 'page',
            q: body.q,
            profileId: next.profileId,
            filters: ranFilters,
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
            // The list is too old to go on: its first page again, silently.
            run('page', { repeat: 'shown' });
            return;
          }
          setError(failure);
          changeStatus('error');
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
    if (statusRef.current !== 'idle') changeStatus('loading');
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      run('page');
    }, SEARCH_DEBOUNCE_MS);
  }, [invalidate, run]);

  /** Search the typed query now: it becomes the submitted query. */
  const submit = useCallback(() => {
    submittedRef.current = latestRef.current.query;
    setSubmittedQuery(latestRef.current.query);
    run('page');
  }, [run]);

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

  /**
   * "Remove the filter" of a refused search (`FACET_KIND_MISMATCH`, plan
   * 4.4): the filter the server named by its index in the request's
   * `filters` is taken out, with every filter of the same facet and shape
   * (`removeFilterLike`), and the search runs again at once. An index that
   * names no filter of the last request (a body the client cannot place)
   * clears every filter, as a profile switch does.
   *
   * @param {number|null} index - `mismatchedFilterIndexOf(error)`.
   */
  const removeSentFilter = useCallback(
    index => {
      const sent = ranBodyRef.current?.filters ?? [];
      const target = Number.isInteger(index) ? sent[index] : undefined;
      const next = target ? removeFilterLike(latestRef.current.filters, target) : [];
      setFilters(next);
      run('page', { filters: next });
    },
    [run]
  );

  /**
   * "Use the default sort" of a refused search (`INVALID_SORT`, plan 4.4):
   * no `sort` is sent, so the server applies its default (relevance for a
   * query, newest first for a browse), and the search runs again at once.
   */
  const resetSort = useCallback(() => {
    setSortOrder(null);
    run('page', { sort: null });
  }, [run]);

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

  /**
   * The next page of the shown list. Refused (`false`) unless the list has
   * settled: not while a first page loads, a page is being added, or a filter
   * or sort change waits for its debounce. A key held down or a button pressed
   * twice therefore never aborts the page it asked for, and a page of the old
   * list never lands under new filters.
   *
   * @returns {boolean} Whether a page was asked for.
   */
  const loadMore = useCallback(() => {
    const { nextCursor, hits } = resultRef.current;
    if (!nextCursor || hits.length >= MAX_RESULTS || !shownBodyRef.current) return false;
    if (debounceRef.current || controllerRef.current || statusRef.current !== 'ready') {
      return false;
    }
    run('more');
    return true;
  }, [run]);

  /** "Try again": the failed request once more, with the submitted query. */
  const retry = useCallback(() => {
    const last = lastRunRef.current;
    if (!last) return;
    if (last.kind === 'more') run('more');
    else run('page', { repeat: 'requested' });
  }, [run]);

  /**
   * Stop the running search; the previous hits stay, and "Load more" goes on
   * with them (the shown list's own first page, not the cancelled one). The
   * filters, sort and profile chosen for the cancelled search stay chosen:
   * the next change or submit searches with them.
   */
  const cancel = useCallback(() => {
    stopTimers();
    invalidate();
    setSlow(false);
    changeStatus(resultRef.current.generation > 0 ? 'ready' : 'idle');
  }, [invalidate]);

  // Unmount: abort, and make every answer still on its way stale, so a closed
  // browser announces nothing.
  useEffect(
    () => () => {
      stopTimers();
      invalidate();
    },
    [invalidate]
  );

  return {
    profileId,
    query,
    filters,
    sort: sortOrder,
    hits: result.hits,
    /** The profile the shown hits were found in (`null` before the first page). */
    hitsProfileId: result.profileId,
    total: result.total,
    nextCursor: result.nextCursor,
    facetBlocks: result.facetBlocks,
    truncated: result.truncated,
    /** Increases with every first page: a new result list (focus and scroll start over). */
    generation: result.generation,
    hasMore: Boolean(result.nextCursor) && result.hits.length < MAX_RESULTS,
    ran,
    /** The query of the last `submit()`: what filters, sort and E4 search. */
    submittedQuery,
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
    removeSentFilter,
    resetSort,
    setProfile,
    restoreProfile,
    initProfile,
    loadMore,
    retry,
    cancel
  };
}
