// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { fetchIFinderAddableFields } from '../../../api/endpoints/ifinderBrowser';
import { browserErrorOf } from '../contract';

/** The list while nothing is known: no field to add, so "+ Add filter" is not shown. */
const NO_FIELDS = Object.freeze([]);

/**
 * The fields "+ Add filter" offers for one search profile (E8, plan S14),
 * kept for the life of the browser (one dialog), like the profile config:
 * switching back to a profile seen before asks nothing. The server's `ETag`
 * and `Cache-Control: private` let the HTTP cache answer a reopened dialog.
 *
 * A failure reads as an empty list (`status: 'error'`): the panel then shows
 * no "+ Add filter", and the profile's own filters work as before. Unlike the
 * profile config, a failure is not kept: the next mount of the hook asks again.
 * Neither is an empty list: E8 answers `200` with no items (and `no-cache`)
 * while iFinder's field catalog cannot be read, so a profile seen again asks
 * again, and "+ Add filter" comes back once iFinder answers.
 *
 * @param {string|null} profileId - `null` while no profile is chosen yet.
 * @param {Object} [options]
 * @param {string} [options.lang]
 * @returns {{
 *   items: import('../contract').IFinderAddableField[],
 *   status: 'idle'|'loading'|'ready'|'error'
 * }}
 *
 * @example
 * const addable = useIFinderAddableFields(search.profileId, { lang });
 * // addable.items: [{ id: 'creators.keyword', label: 'Author', kind: 'terms' }, …]
 */
export function useIFinderAddableFields(profileId, { lang } = {}) {
  const cacheRef = useRef(new Map());
  const cacheKey = profileId ? `${profileId}\u0000${lang ?? ''}` : null;
  const cached = cacheKey ? cacheRef.current.get(cacheKey) : undefined;
  const [state, setState] = useState({ key: null, status: 'idle' });

  useEffect(() => {
    if (!cacheKey || cacheRef.current.has(cacheKey)) return undefined;
    const controller = new AbortController();
    setState({ key: cacheKey, status: 'loading' });
    fetchIFinderAddableFields({ profileId, lang, signal: controller.signal }).then(
      fields => {
        if (controller.signal.aborted) return;
        // An empty list may be a catalog iFinder could not read just now: not kept.
        if (fields.items.length > 0) cacheRef.current.set(cacheKey, fields.items);
        setState({ key: cacheKey, status: 'ready' });
      },
      caught => {
        if (!browserErrorOf(caught) || controller.signal.aborted) return;
        setState({ key: cacheKey, status: 'error' });
      }
    );
    return () => controller.abort();
  }, [cacheKey, profileId, lang]);

  if (!cacheKey) return { items: NO_FIELDS, status: 'idle' };
  if (cached) return { items: cached, status: 'ready' };
  if (state.key !== cacheKey) return { items: NO_FIELDS, status: 'loading' };
  return { items: NO_FIELDS, status: state.status };
}
