// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { searchIFinderFacetValues } from '../../../api/endpoints/ifinderBrowser';
import { browserErrorOf } from '../contract';
import { FACET_PREFIX_DEBOUNCE_MS } from '../config';
import { toWireFilters } from '../filters';

/**
 * The body of an E4 request (plan 4.2) for one facet: the query and the
 * filters of the shown results **without the facet's own filters** (a facet
 * counts "what else is there": OR within a facet, and a chosen folder does not
 * change the folder tree's counts), plus a terms facet's `prefix` or a tree
 * facet's `node`. Members without a value are left out, so the JSON of the
 * body is a stable cache key.
 *
 * @param {Object} request
 * @param {string|null} request.profileId
 * @param {string} request.facetId
 * @param {string} request.q - The query of the shown results (`''` browses).
 * @param {import('../filters').BrowserFilter[]} request.filters
 * @param {string} [request.prefix] - Terms facets only.
 * @param {string[]} [request.node] - Tree facets only: the folder whose children are asked
 *   (`[]` for the root), sent as a list of levels.
 * @param {string} [request.lang]
 * @returns {import('../contract').IFinderFacetValuesRequest}
 *
 * @example
 * facetValuesBodyOf({ profileId: 'contracts', facetId: 'navigationTree', q: '', filters, node: [] });
 * // { profileId: 'contracts', q: '', filters: [...without navigationTree], node: [] }
 */
export function facetValuesBodyOf({ profileId, facetId, q, filters, prefix, node, lang }) {
  return {
    profileId,
    q,
    filters: toWireFilters(filters, facetId),
    ...(prefix ? { prefix } : {}),
    ...(Array.isArray(node) ? { node: [...node] } : {}),
    ...(lang ? { lang } : {})
  };
}

/**
 * The values of one facet beyond the few page 1 shows (E4): the list behind
 * "Show more", narrowed by a typed prefix (frontend.md 1.6).
 *
 * - **Lazy.** Nothing is asked until `load()` (the "Show more" button).
 * - **Abort + sequence guard** like the search: a newer request aborts the
 *   running one and a stale answer is dropped.
 * - **Counts without the facet's own filter**, so ticking a second value of
 *   the same facet (OR) does not empty the list. The cache key is the request
 *   without that filter; a key seen before answers from memory.
 * - `setPrefix` waits {@link FACET_PREFIX_DEBOUNCE_MS} of quiet typing.
 *
 * Folder children (`node`) are asked by `useIFinderFolderTree`, which keeps
 * one list per folder for the browser's session; this hook asks terms values
 * only. Both build their request with {@link facetValuesBodyOf}.
 *
 * @param {Object} options
 * @param {string|null} options.profileId
 * @param {string} options.facetId
 * @param {string} options.q - The query of the shown results.
 * @param {import('../filters').BrowserFilter[]} options.filters
 * @param {string} [options.lang]
 * @returns {{
 *   items: import('../contract').IFinderFacetValue[],
 *   complete: boolean,
 *   status: 'idle'|'loading'|'ready'|'error',
 *   error: import('../contract').IFinderBrowserError|null,
 *   prefix: string,
 *   load: () => void,
 *   setPrefix: (prefix: string) => void
 * }}
 */
export function useIFinderFacetValues({ profileId, facetId, q, filters, lang }) {
  const [state, setState] = useState({ items: [], complete: true, status: 'idle', error: null });
  const [typedPrefix, setTypedPrefix] = useState('');
  const [requested, setRequested] = useState(false);
  const cacheRef = useRef(new Map());
  const seqRef = useRef(0);
  const debounceRef = useRef(null);
  const [effectivePrefix, setEffectivePrefix] = useState('');

  const body = facetValuesBodyOf({
    profileId,
    facetId,
    q,
    filters,
    prefix: effectivePrefix || undefined,
    lang
  });
  const key = JSON.stringify([facetId, body]);

  useEffect(() => {
    if (!requested || !profileId) return undefined;
    const cached = cacheRef.current.get(key);
    if (cached) {
      setState({ ...cached, status: 'ready', error: null });
      return undefined;
    }
    const seq = ++seqRef.current;
    const controller = new AbortController();
    setState(previous => ({ ...previous, status: 'loading', error: null }));
    searchIFinderFacetValues({ facetId, ...JSON.parse(key)[1], signal: controller.signal }).then(
      page => {
        if (seq !== seqRef.current) return;
        const value = { items: page.items, complete: page.complete };
        cacheRef.current.set(key, value);
        setState({ ...value, status: 'ready', error: null });
      },
      caught => {
        const error = browserErrorOf(caught);
        if (seq !== seqRef.current || !error) return;
        setState(previous => ({ ...previous, status: 'error', error }));
      }
    );
    return () => controller.abort();
  }, [requested, key, facetId, profileId]);

  useEffect(() => () => clearTimeout(debounceRef.current), []);

  const load = useCallback(() => setRequested(true), []);

  const setPrefix = useCallback(next => {
    setTypedPrefix(next);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(
      () => setEffectivePrefix(next.trim()),
      FACET_PREFIX_DEBOUNCE_MS
    );
  }, []);

  return { ...state, prefix: typedPrefix, load, setPrefix };
}
