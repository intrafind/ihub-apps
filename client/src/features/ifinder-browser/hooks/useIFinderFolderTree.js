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
 * - `cache`: the children of a folder for a search.
 * - `errors`: the failure of a folder's request for a search (until the next `expand`).
 * - `loading`: the requests running now.
 * - `lastShown`: by `${scope}\0${pathKey}`, the children last loaded for that folder, in any
 *   search (shown while a new search's load).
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
 * @param {{type: string, key: string, shownKey?: string, items?: Array, error?: Object,
 *   unavailableScope?: string|null}} event
 * @returns {typeof EMPTY_STORE}
 */
function storeReducer(store, event) {
  switch (event.type) {
    case 'started':
      return { ...store, loading: new Set(store.loading).add(event.key) };
    case 'loaded':
      return {
        ...store,
        cache: new Map(store.cache).set(event.key, event.items),
        lastShown: new Map(store.lastShown).set(event.shownKey, event.items),
        loading: without(store.loading, event.key)
      };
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
 * - **Lazy, once per folder.** Nothing is asked before `activate()` (the tree
 *   is on screen) or `expand(path)`. Each folder's children are asked once
 *   per search (profile, query, the other facets' filters, language) and kept
 *   for as long as the browser is open: collapsing and opening a folder again,
 *   closing the phone's filter sheet, or choosing a folder (the tree facet's
 *   own filter is not part of its request) asks nothing.
 * - **A new search** (another query or filter) asks the open folders again
 *   for its counts; until they arrive, the last children shown stay, so the
 *   tree does not jump.
 * - **Abort** of every running request on unmount and when the search they
 *   belong to is no longer the current one; an aborted request shows nothing.
 * - **Failure.** `IFINDER_FACET_UNAVAILABLE` (iFinder cannot list folders:
 *   unsupported, forbidden, unreadable) hides the tree for the profile for the
 *   rest of the session. Any other failure of the top level hides the tree for
 *   this search (README 3.8: the Folder facet is hidden, the other facets keep
 *   working); a failed subfolder closes that folder again with its error, and
 *   the next `expand` asks once more.
 * - **Paths stay lists** (`childNodeOf`); a folder at `MAX_TREE_DEPTH` never
 *   has `hasChildren: true` (the contract's normaliser), so it is never asked.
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
 * @returns {{
 *   hidden: boolean,
 *   groupOpen: boolean|null,
 *   setGroupOpen: (open: boolean) => void,
 *   rootStatus: 'idle'|'loading'|'ready'|'error',
 *   activate: () => void,
 *   levelOf: (path: string[]) => FolderLevel,
 *   isExpanded: (path: string[]) => boolean,
 *   expand: (path: string[]) => void,
 *   collapse: (path: string[]) => void
 * }}
 *
 * @example
 * const tree = useIFinderFolderTree({ profileId, facetId: 'navigationTree', q: '', filters });
 * tree.activate();                 // asks E4 with node: []
 * tree.expand(['SharePoint']);     // asks node: ['SharePoint'], once
 * tree.levelOf(['SharePoint']);    // { status: 'ready', items: [...], stale: false, error: null }
 */
export function useIFinderFolderTree({ profileId, facetId, q, filters, lang }) {
  /** Whether the tree has been on screen for this profile and facet. */
  const [active, setActive] = useState(false);
  /** Path keys of the open folders. */
  const [expanded, setExpanded] = useState(() => new Set());
  /** Whether the Folder group is open; `null` until the user opens or closes it. */
  const [groupOpen, setGroupOpen] = useState(null);
  const [store, dispatch] = useReducer(storeReducer, EMPTY_STORE);
  /** `${search}\0${pathKey}` → the running request's controller and search. */
  const runningRef = useRef(new Map());

  const scope = `${profileId ?? ''}\u0000${facetId ?? ''}`;
  const enabled = Boolean(profileId && facetId);
  const bodyOf = useCallback(
    node => facetValuesBodyOf({ profileId, facetId, q, filters, node, lang }),
    [profileId, facetId, q, filters, lang]
  );
  // The search the counts belong to: the body without `node`.
  const search = useMemo(() => JSON.stringify([facetId, bodyOf(undefined)]), [facetId, bodyOf]);
  const keyOf = useCallback(path => `${search}\u0000${pathKeyOf(path)}`, [search]);

  // Another profile or tree facet: its tree starts closed and is not on screen yet.
  const [seenScope, setSeenScope] = useState(scope);
  if (seenScope !== scope) {
    setSeenScope(scope);
    setActive(false);
    setExpanded(new Set());
    setGroupOpen(null);
  }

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
      if (store.cache.has(key) || store.errors.has(key) || runningRef.current.has(key)) continue;
      const controller = new AbortController();
      runningRef.current.set(key, { controller, search });
      dispatch({ type: 'started', key });
      const shownKey = `${scope}\u0000${pathKeyOf(path)}`;
      searchIFinderFacetValues({ facetId, ...bodyOf(path), signal: controller.signal }).then(
        page => {
          runningRef.current.delete(key);
          if (controller.signal.aborted) return;
          dispatch({ type: 'loaded', key, shownKey, items: page.items });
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
          if (path.length > 0) {
            setExpanded(current => {
              const next = new Set(current);
              next.delete(pathKeyOf(path));
              return next;
            });
          }
        }
      );
    }
  }, [wanted, keyOf, bodyOf, search, scope, facetId, unavailable, store]);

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

  // Unmount (the browser closes): abort everything still running.
  useEffect(() => {
    const running = runningRef.current;
    return () => {
      for (const entry of running.values()) entry.controller.abort();
      running.clear();
    };
  }, []);

  const activate = useCallback(() => setActive(true), []);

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

  const collapse = useCallback(path => {
    setExpanded(current => {
      const key = pathKeyOf(path);
      if (!current.has(key)) return current;
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  }, []);

  return {
    hidden,
    groupOpen,
    setGroupOpen,
    rootStatus: levelOf([]).status,
    activate,
    levelOf,
    isExpanded,
    expand,
    collapse
  };
}
