// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { searchIFinderDocuments } from '../../../api/endpoints/ifinderBrowser';
import { browserErrorOf } from '../contract';
import { MAX_RESULTS, PAGE_SIZE, SEARCH_DEBOUNCE_MS, SLOW_AFTER_MS } from '../config';
import {
  groupExcludesOf,
  hasGroupFilter,
  removeChip,
  removeFilterLike,
  setDateFilter,
  setGroupExclude,
  setTreeFilter,
  termGroupMergeFits,
  toggleGroupValue,
  toWireFilters
} from '../filters';

/** No group has a mode of its own (a fresh browser, after Clear all or a profile switch). */
const NO_GROUP_MODES = Object.freeze({});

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

/**
 * What the controls showed when a search was asked for: the query field (as
 * submitted, not trimmed), the filters, the sort and the profile. Cancel puts
 * the controls back to these values.
 *
 * @typedef {Object} SearchInputs
 * @property {string} query
 * @property {import('../filters').BrowserFilter[]} filters
 * @property {string|null} sort
 * @property {string|null} profileId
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
 * - **Group modes.** The exclude toggle of a group's header (plan S13,
 *   decision 2.4-16) sets the group's mode (`excludeModes`, by facet id). With
 *   something ticked it changes the group's filter and searches; with nothing
 *   ticked it only sets the mode, and the next tick (or chosen folder) is
 *   left out. A group with a filter is in its filter's mode; a tick, a chosen
 *   folder or a removed chip keeps the mode the group was in, so unticking the
 *   last value does not flip the toggle. Clear all, a profile switch and
 *   "Switch back" forget every mode, removing an added group forgets its own;
 *   a saved search opened with "Edit search" has none, so each group's mode
 *   comes from its saved filter.
 * - **Remedies** of a search the server refused for a filter or sort the
 *   profile does not offer (`removeSentFilter`, `resetSort`) run at once: the
 *   user asked for them with a button, so there is nothing to wait for.
 *
 * - **Cancel resets the controls.** `cancel()` stops the running search and
 *   puts the query, filters, sort and profile back to those of the list on
 *   screen (the last first page that arrived), or, before any page arrived,
 *   to what the hook opened with. The hits stay. A cancelled "Load more"
 *   resets nothing, and a profile that may no longer be used is not restored.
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
  /**
   * The inputs of the list on screen ({@link SearchInputs}): what "Keep this
   * search" keeps (S7). `null` before the first page arrives.
   */
  const [shown, setShown] = useState(null);
  const [submittedQuery, setSubmittedQuery] = useState(initial.query ?? '');
  /** Each group's mode before anything is ticked in it (`GroupModes` of `filters.js`). */
  const [excludeModes, setExcludeModes] = useState(NO_GROUP_MODES);
  /** The modes as the actions see them between renders. */
  const modesRef = useRef(NO_GROUP_MODES);

  const seqRef = useRef(0);
  /**
   * The inputs the hook opened with ({@link SearchInputs}): what Cancel
   * restores while no first page has arrived. The profile is the one
   * `initProfile` chose when none was given.
   */
  const openedRef = useRef(null);
  if (openedRef.current === null) {
    openedRef.current = {
      query: initial.query ?? '',
      filters: initial.filters ?? [],
      sort: initial.sort ?? null,
      profileId: initialProfileId
    };
  }
  /** The query of the last `submit()`: every first page searches it. */
  const submittedRef = useRef(initial.query ?? '');
  /** The status as the actions see it between renders. */
  const statusRef = useRef('idle');
  const controllerRef = useRef(null);
  const debounceRef = useRef(null);
  const slowRef = useRef(null);
  /**
   * The last first page asked for: `body` as sent (without a cursor), the
   * browser `filters` it was made from and the `inputs` of the controls
   * ({@link SearchInputs}). "Try again" repeats it as it is, and a refused
   * filter is looked up in it. It is set when the request starts; Cancel sets
   * it back to the shown list's.
   */
  const ranBodyRef = useRef(null);
  /**
   * The first page of the shown list, in the same shape: set only when a first
   * page arrives. "Load more" repeats it with the list's cursor, and the
   * restart after an expired cursor repeats it as it is, so neither sends the
   * inputs of a search that was cancelled or is still waiting. Cancel restores
   * the controls from its `inputs`.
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

  /** Replace the group modes (state and ref together). */
  const changeModes = useCallback(next => {
    modesRef.current = next;
    setExcludeModes(next);
  }, []);

  /**
   * Keep a group in the mode it is in now ({@link groupExcludesOf}), before a
   * change of its filter: once its last value or its folder goes, the toggle
   * still shows that mode.
   */
  const keepGroupMode = useCallback(
    facet => {
      const mode = groupExcludesOf(latestRef.current.filters, facet, modesRef.current);
      if ((modesRef.current[facet] === true) === mode) return;
      changeModes({ ...modesRef.current, [facet]: mode });
    },
    [changeModes]
  );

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
      /** The first page's record (`body`, `filters`, `inputs`); unused for 'more'. */
      let record = null;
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
        record = repeated;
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
        record = {
          body,
          filters: ranFilters,
          inputs: {
            query: submittedRef.current,
            filters: input.filters,
            sort: input.sort ?? null,
            profileId: input.profileId ?? null
          }
        };
        ranBodyRef.current = record;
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
            // No profile chosen (the server's default): the shown list's own profile.
            shownBodyRef.current = {
              ...record,
              inputs: { ...record.inputs, profileId: record.inputs.profileId ?? pageProfileId }
            };
            setRan({ q: body.q, profileId: pageProfileId });
            setShown(shownBodyRef.current.inputs);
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

  /** Tick or untick a value of a facet group, in the group's mode (include or exclude). */
  const toggleFilter = useCallback(
    (facet, value, label) => {
      keepGroupMode(facet);
      setFilters(current => toggleGroupValue(current, facet, value, label, modesRef.current));
      schedule();
    },
    [keepGroupMode, schedule]
  );

  /**
   * The exclude toggle of a terms or folder group's header (plan S13,
   * decision 2.4-16). The group's mode becomes `exclude`. With something
   * ticked, the ticked values (or the folder) stay and are now kept or left
   * out, and the search runs after the quiet time, once; with nothing ticked
   * nothing runs, and the next tick takes the mode. A terms group whose
   * including and excluding filters would together hold more values than one
   * filter may (`termGroupMergeFits`) is left as it is, mode included, and
   * nothing runs.
   *
   * @param {string} facet
   * @param {boolean} exclude
   * @returns {boolean} `false` when the group was left as it is (too many values).
   *
   * @example
   * search.setFilterExclude('application.keyword', true); // nothing ticked: no search
   * search.toggleFilter('application.keyword', 'PDF', 'PDF'); // { values: ['PDF'], exclude: true }
   */
  const setFilterExclude = useCallback(
    (facet, exclude) => {
      const current = latestRef.current.filters;
      if (!termGroupMergeFits(current, facet)) return false;
      changeModes({ ...modesRef.current, [facet]: exclude });
      if (!hasGroupFilter(current, facet)) return true;
      setFilters(list => setGroupExclude(list, facet, exclude));
      schedule();
      return true;
    },
    [changeModes, schedule]
  );

  const setDatePreset = useCallback(
    (facet, preset) => {
      setFilters(current => setDateFilter(current, facet, preset));
      schedule();
    },
    [schedule]
  );

  /**
   * Choose the folder of a tree facet (`node`, a list of levels), or none
   * (`null`); the folder replaces the facet's previous one and is kept or left
   * out as the group's mode says. Runs after the quiet time, with or without a
   * query.
   */
  const setTreeNode = useCallback(
    (facet, node) => {
      keepGroupMode(facet);
      setFilters(current =>
        setTreeFilter(current, facet, node, {
          exclude: groupExcludesOf(current, facet, modesRef.current)
        })
      );
      schedule();
    },
    [keepGroupMode, schedule]
  );

  /** Remove one chip; its group keeps the mode it was in. */
  const removeFilter = useCallback(
    chip => {
      keepGroupMode(chip.facet);
      setFilters(current => removeChip(current, chip));
      schedule();
    },
    [keepGroupMode, schedule]
  );

  /**
   * An added group's remove button (plan S14): the group's filters go (the
   * search runs when there were any) and so does its mode, so the group is
   * new when it is added again.
   *
   * @param {string} facet
   */
  const removeGroup = useCallback(
    facet => {
      if (Object.hasOwn(modesRef.current, facet)) {
        changeModes(
          Object.fromEntries(Object.entries(modesRef.current).filter(([id]) => id !== facet))
        );
      }
      if (!latestRef.current.filters.some(filter => filter.facet === facet)) return;
      setFilters(current => removeChip(current, { facet }));
      schedule();
    },
    [changeModes, schedule]
  );

  /** Clear all, and "Reset" of the panel: every filter and every group mode go. */
  const clearFilters = useCallback(() => {
    changeModes(NO_GROUP_MODES);
    setFilters([]);
    schedule();
  }, [changeModes, schedule]);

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
      changeModes(NO_GROUP_MODES);
      if (ranBodyRef.current) run('page', { profileId: nextProfileId, filters: [] });
      return { removed, previousProfileId };
    },
    [run, changeModes]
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
      // The restored filters say each group's mode.
      changeModes(NO_GROUP_MODES);
      if (ranBodyRef.current) run('page', { profileId: backTo, filters: backFilters });
    },
    [run, changeModes]
  );

  /**
   * Choose the first profile without searching (the listing just arrived). It
   * is also the profile the hook opened with, which Cancel restores while no
   * first page has arrived.
   */
  const initProfile = useCallback(id => {
    if (openedRef.current.profileId == null) {
      openedRef.current = { ...openedRef.current, profileId: id };
    }
    setProfileId(current => current ?? id);
  }, []);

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
   * Stop the running search (or the change waiting for its debounce) and put
   * the controls back to the results on screen: the query field, the
   * submitted query, the filters, the sort and the profile become the inputs
   * of the shown list's first page. Before any first page arrived (the first
   * search was cancelled) they become what the hook opened with, and nothing
   * counts as searched: a profile switch then waits for a search again.
   *
   * - **"Load more" resets nothing.** It never read the controls, so a
   *   cancelled page only stops; text typed meanwhile stays.
   * - **A profile the user may no longer search in is not restored**
   *   (`isUsableProfile` says no, e.g. after the fallback from a profile that
   *   was taken away). The profile chosen now stays, with the filters and
   *   sort it opened with when it is the opening profile, else none: the
   *   shown list's filters belong to the other profile. The query comes back.
   *
   * The hits stay, and "Load more" goes on with them. The selection is not
   * this hook's and is not touched. When the profile changes back, the group
   * modes go: they belong to the groups of the profile left.
   *
   * @param {Object} [options]
   * @param {(profileId: string) => boolean} [options.isUsableProfile] - Whether
   *   a profile may still be searched in; every profile when left out.
   * @returns {{inputs: SearchInputs, from: 'shown'|'opened'}|null} What the
   *   controls show now and where it came from (the list on screen, or the
   *   opening state), or `null` when nothing changed: a cancelled "Load more",
   *   or controls that already showed those inputs. The browser announces a
   *   reset and drops the note of a profile switch that never took effect.
   *
   * @example
   * search.toggleFilter('application.keyword', 'PDF', 'PDF'); // slow…
   * search.cancel(); // search.filters is the shown list's again
   */
  const cancel = useCallback(
    ({ isUsableProfile } = {}) => {
      const pageOnly = statusRef.current === 'loadingMore';
      stopTimers();
      invalidate();
      setSlow(false);
      changeStatus(resultRef.current.generation > 0 ? 'ready' : 'idle');
      if (pageOnly) return null;

      const shown = shownBodyRef.current;
      const opened = openedRef.current;
      const current = latestRef.current;
      const target = shown ? shown.inputs : opened;
      const usable = id => id == null || !isUsableProfile || isUsableProfile(id);
      let inputs = target;
      if (!usable(target.profileId)) {
        const own = current.profileId === opened.profileId;
        inputs = {
          query: target.query,
          filters: own ? opened.filters : [],
          sort: own ? opened.sort : null,
          profileId: current.profileId
        };
      }
      ranBodyRef.current = shown;

      const changed =
        inputs.query !== current.query ||
        inputs.query !== submittedRef.current ||
        inputs.sort !== (current.sort ?? null) ||
        inputs.profileId !== current.profileId ||
        JSON.stringify(inputs.filters) !== JSON.stringify(current.filters);
      submittedRef.current = inputs.query;
      setSubmittedQuery(inputs.query);
      setQuery(inputs.query);
      setFilters(inputs.filters);
      setSortOrder(inputs.sort);
      // Back in another profile: the modes are the other profile's groups'; the restored
      // filters say each group's mode, as on "Switch back".
      if (inputs.profileId !== current.profileId) changeModes(NO_GROUP_MODES);
      setProfileId(inputs.profileId);
      return changed ? { inputs, from: shown ? 'shown' : 'opened' } : null;
    },
    [invalidate, changeModes]
  );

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
    /** Each group's mode before anything is ticked in it (`GroupModes`); see `setFilterExclude`. */
    excludeModes,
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
    /** The query, filters, sort and profile of the list on screen (`SearchInputs`). */
    shown,
    /** The query of the last `submit()`: what filters, sort and E4 search. */
    submittedQuery,
    status,
    error,
    slow,
    setQuery,
    submit,
    toggleFilter,
    setFilterExclude,
    setDatePreset,
    setTreeNode,
    removeFilter,
    removeGroup,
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
