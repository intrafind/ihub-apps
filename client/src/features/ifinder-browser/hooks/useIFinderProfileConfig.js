// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { fetchIFinderProfileConfig } from '../../../api/endpoints/ifinderBrowser';
import { browserErrorOf } from '../contract';

/**
 * The facets and sort options of one search profile (E2), kept for the life
 * of the browser (one dialog): switching back to a profile seen before asks
 * nothing (frontend.md 1.6). The server's `ETag` / `Cache-Control: private`
 * lets the HTTP cache answer a reopened dialog.
 *
 * A failure gives `config: null` and the error; the facet panel then shows no
 * facets, and the search still works without filters.
 *
 * @param {string|null} profileId - `null` while no profile is chosen yet.
 * @param {Object} [options]
 * @param {string} [options.lang]
 * @returns {{
 *   config: import('../contract').IFinderProfileConfig|null,
 *   status: 'idle'|'loading'|'ready'|'error',
 *   error: import('../contract').IFinderBrowserError|null
 * }}
 */
export function useIFinderProfileConfig(profileId, { lang } = {}) {
  const cacheRef = useRef(new Map());
  const cacheKey = profileId ? `${profileId}\u0000${lang ?? ''}` : null;
  const cached = cacheKey ? cacheRef.current.get(cacheKey) : undefined;
  const [state, setState] = useState({ key: null, status: 'idle', error: null });

  useEffect(() => {
    if (!cacheKey || cacheRef.current.has(cacheKey)) return undefined;
    const controller = new AbortController();
    setState({ key: cacheKey, status: 'loading', error: null });
    fetchIFinderProfileConfig({ profileId, lang, signal: controller.signal }).then(
      config => {
        if (controller.signal.aborted) return;
        cacheRef.current.set(cacheKey, config);
        setState({ key: cacheKey, status: 'ready', error: null });
      },
      caught => {
        const error = browserErrorOf(caught);
        if (!error || controller.signal.aborted) return;
        setState({ key: cacheKey, status: 'error', error });
      }
    );
    return () => controller.abort();
  }, [cacheKey, profileId, lang]);

  if (!cacheKey) return { config: null, status: 'idle', error: null };
  if (cached) return { config: cached, status: 'ready', error: null };
  if (state.key !== cacheKey) return { config: null, status: 'loading', error: null };
  return { config: null, status: state.status, error: state.error };
}
