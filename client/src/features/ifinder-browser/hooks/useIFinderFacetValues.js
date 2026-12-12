// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { searchIFinderFacetValues } from '../../../api/endpoints/ifinderBrowser';
import { browserErrorOf } from '../contract';
import { FACET_PREFIX_DEBOUNCE_MS } from '../config';
import { toWireFilters } from '../filters';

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
 * Folder children (`node`) are S8's tree; this hook asks terms values only.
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

  const body = {
    profileId,
    q,
    filters: toWireFilters(filters, facetId),
    prefix: effectivePrefix || undefined,
    lang
  };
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
