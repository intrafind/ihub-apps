// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useOptionalAuth } from '../../shared/contexts/authContextValue';
import { usePlatformConfig } from '../../shared/contexts/PlatformConfigContext';

/**
 * Whether the iFinder search page is offered to the viewer: the admin turned
 * it on and the viewer's groups grant iFinder (`platformConfig.ifinderSearch.enabled`,
 * from the auth status), and the viewer is signed in, since iFinder needs a
 * real user to sign in.
 *
 * @returns {{loading: boolean, enabled: boolean}}
 */
export function useIFinderSearchAvailability() {
  const { platformConfig, isLoading } = usePlatformConfig() || {};
  const auth = useOptionalAuth() || {};
  const userId = auth.user?.id ? String(auth.user.id) : null;
  const signedIn = auth.isAuthenticated === true && Boolean(userId) && userId !== 'anonymous';
  const loading = isLoading === true || auth.isLoading === true;
  return {
    loading,
    enabled: !loading && signedIn && platformConfig?.ifinderSearch?.enabled === true
  };
}

/**
 * What the `/search` route renders: wait for the platform config and the auth
 * status, so a signed-in user is not shown a 404 first.
 *
 * @returns {'loading'|'unavailable'|'ready'}
 */
export function useIFinderSearchRouteState() {
  const { loading, enabled } = useIFinderSearchAvailability();
  if (loading) return 'loading';
  return enabled ? 'ready' : 'unavailable';
}
