// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchIFinderProfiles } from '../../../api/endpoints/ifinderBrowser';
import { browserErrorOf } from '../contract';

/**
 * The search profiles the signed-in user may search in (E1), loaded when the
 * browser opens and again on `reload()` (after `INTEGRATION_SCOPE_NOT_ALLOWED`:
 * a profile was taken away while the dialog was open).
 *
 * Replaces the `useIFinderProfiles` of `projects/components/item-dialog/ItemPickers.jsx`
 * for the browser; the old pickers keep theirs until S6c / S7 remove them.
 *
 * A failure keeps only `browserErrorOf(error)`; an abort (unmount, reload)
 * sets nothing.
 *
 * @param {Object} [options]
 * @param {string} [options.lang] - Language of the profile names.
 * @returns {{
 *   listing: import('../contract').IFinderProfileListing|null,
 *   status: 'loading'|'ready'|'error',
 *   error: import('../contract').IFinderBrowserError|null,
 *   reload: () => Promise<import('../contract').IFinderProfileListing|null>
 * }}
 */
export function useIFinderProfiles({ lang } = {}) {
  const [state, setState] = useState({ listing: null, status: 'loading', error: null });
  const controllerRef = useRef(null);

  const load = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState(previous => ({ ...previous, status: 'loading', error: null }));
    try {
      const listing = await fetchIFinderProfiles({ lang, signal: controller.signal });
      if (controller.signal.aborted) return null;
      setState({ listing, status: 'ready', error: null });
      return listing;
    } catch (caught) {
      const error = browserErrorOf(caught);
      if (!error || controller.signal.aborted) return null;
      setState(previous => ({ listing: previous.listing, status: 'error', error }));
      return null;
    }
  }, [lang]);

  useEffect(() => {
    load();
    return () => controllerRef.current?.abort();
  }, [load]);

  return { ...state, reload: load };
}

/**
 * The profile the browser searches in first: the listing's default when the
 * user may use it, else the first listed one. Never empty while the user has
 * a profile.
 *
 * @param {import('../contract').IFinderProfileListing|null} listing
 * @returns {string|null}
 */
export function initialProfileOf(listing) {
  if (!listing || listing.items.length === 0) return null;
  const ids = listing.items.map(item => item.id);
  if (listing.defaultProfile && ids.includes(listing.defaultProfile)) {
    return listing.defaultProfile;
  }
  return listing.items.find(item => item.isDefault)?.id ?? ids[0];
}
