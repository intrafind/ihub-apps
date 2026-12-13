// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useOptionalAuth } from '../../shared/contexts/authContextValue';

/**
 * Whether the iFinder search page is offered to the viewer: the admin turned
 * it on and the viewer's groups grant iFinder (`ifinderSearch.enabled` in the
 * auth status, kept in the auth context so it follows every sign-in and
 * sign-out), and the viewer is signed in, since iFinder needs a real user.
 *
 * @returns {{loading: boolean, enabled: boolean}}
 */
export function useIFinderSearchAvailability() {
  const auth = useOptionalAuth() || {};
  const userId = auth.user?.id ? String(auth.user.id) : null;
  const signedIn = auth.isAuthenticated === true && Boolean(userId) && userId !== 'anonymous';
  const loading = auth.isLoading === true;
  return {
    loading,
    enabled: !loading && signedIn && auth.authConfig?.ifinderSearch?.enabled === true
  };
}

/**
 * What the `/search` route renders: wait for the auth status, so a signed-in
 * user is not shown a 404 first.
 *
 * @returns {'loading'|'unavailable'|'ready'}
 */
export function useIFinderSearchRouteState() {
  const { loading, enabled } = useIFinderSearchAvailability();
  if (loading) return 'loading';
  return enabled ? 'ready' : 'unavailable';
}
