// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { searchIFinderFacetValues } from '../../../api/endpoints/ifinderBrowser';
import { browserErrorOf } from '../contract';
import { facetValuesBodyOf } from './useIFinderFacetValues';

/** The code of E4's answer when iFinder cannot list folders at all (plan 4.4). */
const FACET_UNAVAILABLE = 'IFINDER_FACET_UNAVAILABLE';

/** The empty level: no children known yet. */
const NO_ITEMS = Object.freeze([]);

/**
 * How many folder lists the tree keeps (`cache` and `lastShown` each): enough
 * for a long session of searches and open folders, small enough that a browser
 * left open all day does not grow without end.
 */
export const TREE_CACHE_LIMIT = 200;

/**
 * A copy of `map` with `key` set to `value` as its newest entry, trimmed to
 * `limit` entries by dropping the oldest ones first (insertion order) — except
 * the ones `isKept` names, which stay even past the limit.
 *
 * @template K, V
 * @param {Map<K, V>} map - Not changed.
 * @param {K} key
 * @param {V} value
 * @param {number} limit
 * @param {(key: K) => boolean} [isKept] - Entries that must not be dropped (the current
 *   search's folders: dropping one would ask for it again, and again).
 * @returns {Map<K, V>}
 *
 * @example
 * withCappedEntry(new Map([['a', 1], ['b', 2]]), 'c', 3, 2); // Map { 'b' => 2, 'c' => 3 }
 */
export function withCappedEntry(map, key, value, limit, isKept = () => false) {
  const next = new Map(map);
  // Set again, the key moves to the end: it is the newest.
  next.delete(key);
  next.set(key, value);
  for (const oldKey of next.keys()) {
    if (next.size <= limit) break;
    if (oldKey !== key && !isKept(oldKey)) next.delete(oldKey);
  }
  return next;
}

/**
 * The cache key of a folder path. A key inside the browser only: the server
 * always gets the path as a list of levels (`node`).
 *
 * @param {string[]} path
 * @returns {string}
 */
export function pathKeyOf(path) {
  return JSON.stringify(path);
}

/**
 * What the tree knows, kept for the browser's session. Keys are
 * `${search}\0${pathKey}` unless said otherwise.
 *
 * - `cache`: the children of a folder for a search (the newest {@link TREE_CACHE_LIMIT};
 *   the current search's are never dropped).
 * - `errors`: the failure of a folder's request for a search (until the next `expand`).
 * - `loading`: the requests running now.
 * - `lastShown`: by `${scope}\0${pathKey}`, the children last loaded for that folder, in any
 *   search (shown while a new search's load); the newest {@link TREE_CACHE_LIMIT}.
 * - `unavailable`: the scopes (`profileId\0facetId`) whose folders iFinder cannot list.
 */
const EMPTY_STORE = Object.freeze({
  cache: new Map(),
  errors: new Map(),
  loading: new Set(),
  lastShown: new Map(),
  unavailable: new Set()
});

/** A copy of `set` without `key`. */
function without(set, key) {
  const next = new Set(set);
  next.delete(key);
  return next;
}

/**
 * The tree's store after one event: a request `started`, `loaded`, `failed` or
 * `stopped` (aborted), or a folder's error dropped for a `retry`.
 *
 * @param {typeof EMPTY_STORE} store
 * @param {{type: string, key: string, search?: string, shownKey?: string, items?: Array,
 *   error?: Object, unavailableScope?: string|null}} event - `search` with `loaded`: the
 *   search the children belong to (its entries are kept when the cache is trimmed).
 * @returns {typeof EMPTY_STORE}
 */
function storeReducer(store, event) {
  switch (event.type) {
    case 'started':
      return { ...store, loading: new Set(store.loading).add(event.key) };
    case 'loaded': {
      const ofSearch = `${event.search}\u0000`;
      return {
        ...store,
        cache: withCappedEntry(store.cache, event.key, event.items, TREE_CACHE_LIMIT, key =>
          key.startsWith(ofSearch)
        ),
        lastShown: withCappedEntry(store.lastShown, event.shownKey, event.items, TREE_CACHE_LIMIT),
        loading: without(store.loading, event.key)
      };
    }
    case 'failed':
      return {
        ...store,
        errors: new Map(store.errors).set(event.key, event.error),
        loading: without(store.loading, event.key),
        unavailable: event.unavailableScope
          ? new Set(store.unavailable).add(event.unavailableScope)
          : store.unavailable
      };
    case 'stopped':
      return store.loading.has(event.key)
        ? { ...store, loading: without(store.loading, event.key) }
        : store;
    case 'retry': {
      if (!store.errors.has(event.key)) return store;
      const errors = new Map(store.errors);
      errors.delete(event.key);
      return { ...store, errors };
    }
    default:
      return store;
  }
}

/**
 * @typedef {Object} FolderLevel
 * @property {'idle'|'loading'|'ready'|'error'} status - Of the current search's children.
 * @property {import('../contract').IFinderFacetValue[]} items - The children to show: the
 *   current search's, else (while they load) the ones last shown for this folder.
 * @property {boolean} stale - `items` are an earlier search's, shown while the current load.
 * @property {import('../contract').IFinderBrowserError|null} error
 */

/**
 * The folder tree of a profile's tree facet (plan S8; frontend.md 1.6):
 * the children of each folder, loaded with E4 `node` when the folder is first
 * opened, and kept for the browser's session.
 *
 * - **Lazy, once per folder, only on screen.** Nothing is asked while the
 *   tree is not on screen: between `activate()` (the Folder group is open in a
 *   mounted panel) and `deactivate()` (the group folds, the panel or the
 *   phone's filter sheet goes), the top level and the open folders are asked.
 *   Activation belongs to the profile and facet: after a switch to another
 *   one and back, the tree asks again once its group is on screen. Each
 *   folder's children are asked once per search (profile, query, the other
 *   facets' filters, language) and kept for the browser's session (the newest
 *   {@link TREE_CACHE_LIMIT} lists): collapsing and opening a folder again,
 *   closing and reopening the phone's filter sheet in the same search, or
 *   choosing a folder (the tree facet's own filter is not part of its request)
 *   asks nothing.
 * - **A new search** (another query or filter) asks the open folders again
 *   for its counts, when the tree is (back) on screen; until they arrive, the
 *   last children shown stay (`stale`), so the tree does not jump.
 * - **Abort** of every running request on unmount and when the search they
 *   belong to is no longer the current one; an aborted request shows nothing.
 * - **Failure.** `IFINDER_FACET_UNAVAILABLE` (iFinder cannot list folders:
 *   unsupported, forbidden, unreadable) hides the tree for the profile for the
 *   rest of the session. Any other failure of the top level hides the tree for
 *   this search (README 3.8: the Folder facet is hidden, the other facets keep
 *   working) until a search starts again (`searchRunning` turns `true`: the
 *   same search run again asks the top level once more); a failed subfolder
 *   closes that folder again with its error, and the next `expand` asks once
 *   more.
 * - **Which folders open.** iFinder does not say whether a folder has
 *   subfolders: the server leaves `hasChildren` out, and sends `false` only for
 *   a folder at `MAX_TREE_DEPTH` (the contract's normaliser forces it there
 *   too). Any other folder may be opened; when its children come back empty,
 *   it is no longer open and is a leaf for that search (`levelOf` is `ready`
 *   with no items; the tree shows no chevron), so it is not asked again.
 * - **Paths stay lists** (`childNodeOf`); a folder at `MAX_TREE_DEPTH` is
 *   never opened, so it is never asked.
 *
 * The expanded folders, and whether the Folder group is open (`groupOpen`,
 * `null` until the user opens or closes it), belong to the profile and facet:
 * another profile or tree facet starts closed.
 *
 * @param {Object} options
 * @param {string|null} options.profileId
 * @param {string|null} options.facetId - The tree facet's id; `null` when the profile has none
 *   (nothing is ever asked then).
 * @param {string} options.q - The query of the shown results (`''` browses).
 * @param {import('../filters').BrowserFilter[]} options.filters - The browser's filters; the
 *   tree facet's own are left out of every request.
 * @param {string} [options.lang]
 * @param {boolean} [options.searchRunning=false] - A first page of the results is being
 *   searched. Each time it turns `true`, a failed top level (other than
 *   `IFINDER_FACET_UNAVAILABLE`) of the current search is asked again.
 * @returns {{
 *   hidden: boolean,
 *   groupOpen: boolean|null,
 *   setGroupOpen: (open: boolean) => void,
 *   rootStatus: 'idle'|'loading'|'ready'|'error',
 *   activate: () => void,
 *   deactivate: () => void,
 *   levelOf: (path: string[]) => FolderLevel,
 *   isExpanded: (path: string[]) => boolean,
 *   expand: (path: string[]) => void,
 *   collapse: (path: string[]) => void
 * }}
 *
 * @example
 * const tree = useIFinderFolderTree({ profileId, facetId: 'navigationTree', q: '', filters });
 * tree.activate();                 // the tree is on screen: asks E4 with node: []
 * tree.expand(['SharePoint']);     // asks node: ['SharePoint'], once
 * tree.levelOf(['SharePoint']);    // { status: 'ready', items: [...], stale: false, error: null }
 */
export function useIFinderFolderTree({
  profileId,
  facetId,
  q,
  filters,
  lang,
  searchRunning = false
}) {
  /** The scope (`profileId\0facetId`) whose tree is on screen now; `null` when none is. */
  const [activeScope, setActiveScope] = useState(null);
  /** Path keys of the open folders. */
  const [expanded, setExpanded] = useState(() => new Set());
  /** Whether the Folder group is open; `null` until the user opens or closes it. */
  const [groupOpen, setGroupOpen] = useState(null);
  const [store, dispatch] = useReducer(storeReducer, EMPTY_STORE);
  /** `${search}\0${pathKey}` → the running request's controller and search. */
  const runningRef = useRef(new Map());

  const scope = `${profileId ?? ''}\u0000${facetId ?? ''}`;
  const enabled = Boolean(profileId && facetId);
  // Per scope: the tree of another profile being on screen says nothing about this one's.
  const active = activeScope === scope;
  const bodyOf = useCallback(
    node => facetValuesBodyOf({ profileId, facetId, q, filters, node, lang }),
    [profileId, facetId, q, filters, lang]
  );
  // The search the counts belong to: the body without `node`.
  const search = useMemo(() => JSON.stringify([facetId, bodyOf(undefined)]), [facetId, bodyOf]);
  const keyOf = useCallback(path => `${search}\u0000${pathKeyOf(path)}`, [search]);

  // Another profile or tree facet: its tree starts closed. (Whether it is on
  // screen is the panel's to say: `activate` changes with the scope.)
  const [seenScope, setSeenScope] = useState(scope);
  if (seenScope !== scope) {
    setSeenScope(scope);
    setExpanded(new Set());
    setGroupOpen(null);
  }

  /** Close a folder (drop it from the open ones). */
  const closeFolder = useCallback(path => {
    setExpanded(current => {
      const key = pathKeyOf(path);
      if (!current.has(key)) return current;
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  }, []);

  const unavailable = store.unavailable.has(scope);
  const hidden = !enabled || unavailable || store.errors.has(keyOf([]));

  /**
   * The folders whose children the tree needs now: the top level once the
   * tree is on screen, and every open folder whose parents are all open.
   */
  const wanted = useMemo(() => {
    if (!enabled || !active) return [];
    const paths = [[]];
    for (const key of expanded) {
      const path = JSON.parse(key);
      const parentsOpen = path
        .slice(0, -1)
        .every((_, index) => expanded.has(pathKeyOf(path.slice(0, index + 1))));
      if (parentsOpen) paths.push(path);
    }
    return paths;
  }, [enabled, active, expanded]);

  useEffect(() => {
    if (unavailable) return;
    for (const path of wanted) {
      const key = keyOf(path);
      // `store.loading` as well as `runningRef`: a request can settle (and leave
      // `runningRef`) after the render that marked it `started` was committed but
      // before that render's effects ran; this run still sees the `store` of that
      // render, without the answer, and would ask the folder again.
      if (
        store.cache.has(key) ||
        store.errors.has(key) ||
        store.loading.has(key) ||
        runningRef.current.has(key)
      ) {
        continue;
      }
      const controller = new AbortController();
      runningRef.current.set(key, { controller, search });
      dispatch({ type: 'started', key });
      const shownKey = `${scope}\u0000${pathKeyOf(path)}`;
      searchIFinderFacetValues({ facetId, ...bodyOf(path), signal: controller.signal }).then(
        page => {
          runningRef.current.delete(key);
          if (controller.signal.aborted) return;
          dispatch({ type: 'loaded', key, search, shownKey, items: page.items });
          // No subfolders after all: the folder is a leaf for this search, not an open folder
          // (a new search does not ask it again).
          if (path.length > 0 && page.items.length === 0) closeFolder(path);
        },
        caught => {
          runningRef.current.delete(key);
          const error = browserErrorOf(caught);
          if (!error || controller.signal.aborted) {
            dispatch({ type: 'stopped', key });
            return;
          }
          dispatch({
            type: 'failed',
            key,
            error,
            unavailableScope: error.code === FACET_UNAVAILABLE ? scope : null
          });
          // A subfolder that failed closes again; the next → asks once more.
          if (path.length > 0) closeFolder(path);
        }
      );
    }
  }, [wanted, keyOf, bodyOf, search, scope, facetId, unavailable, store, closeFolder]);

  // A request of an earlier search is no longer needed: abort it.
  useEffect(() => {
    for (const [key, running] of runningRef.current) {
      if (running.search !== search) {
        running.controller.abort();
        runningRef.current.delete(key);
        dispatch({ type: 'stopped', key });
      }
    }
  }, [search]);

  // A search starts (again): a top level that failed for it, other than
  // "iFinder cannot list folders" (`unavailable`, kept for the profile), is
  // asked once more. A new search has a new key and is asked anyway.
  const searchRunningBeforeRef = useRef(searchRunning);
  useEffect(() => {
    const started = searchRunning && !searchRunningBeforeRef.current;
    searchRunningBeforeRef.current = searchRunning;
    if (started) dispatch({ type: 'retry', key: keyOf([]) });
  }, [searchRunning, keyOf]);

  // Unmount (the browser closes): abort everything still running.
  useEffect(() => {
    const running = runningRef.current;
    return () => {
      for (const entry of running.values()) entry.controller.abort();
      running.clear();
    };
  }, []);

  const activate = useCallback(() => setActiveScope(scope), [scope]);
  // Only this scope's activation ends: a panel of the previous profile that
  // goes after the next one's came must not switch the new one off.
  const deactivate = useCallback(
    () => setActiveScope(current => (current === scope ? null : current)),
    [scope]
  );

  const levelOf = useCallback(
    path => {
      const key = keyOf(path);
      const cached = store.cache.get(key);
      if (cached) return { status: 'ready', items: cached, stale: false, error: null };
      const error = store.errors.get(key) ?? null;
      if (error) return { status: 'error', items: NO_ITEMS, stale: false, error };
      const last = store.lastShown.get(`${scope}\u0000${pathKeyOf(path)}`);
      const status = store.loading.has(key) ? 'loading' : 'idle';
      return last
        ? { status, items: last, stale: true, error: null }
        : { status, items: NO_ITEMS, stale: false, error: null };
    },
    [keyOf, scope, store]
  );

  const isExpanded = useCallback(path => expanded.has(pathKeyOf(path)), [expanded]);

  const expand = useCallback(
    path => {
      // A folder that failed before is asked once more.
      dispatch({ type: 'retry', key: keyOf(path) });
      setExpanded(current => {
        const key = pathKeyOf(path);
        if (current.has(key)) return current;
        const next = new Set(current);
        next.add(key);
        return next;
      });
    },
    [keyOf]
  );

  return {
    hidden,
    groupOpen,
    setGroupOpen,
    rootStatus: levelOf([]).status,
    activate,
    deactivate,
    levelOf,
    isExpanded,
    expand,
    collapse: closeFolder
  };
}
