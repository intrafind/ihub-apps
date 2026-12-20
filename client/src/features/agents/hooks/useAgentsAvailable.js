// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import * as authContext from '../../../shared/contexts/AuthContext';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';

/**
 * The auth state, or `{}` outside an AuthProvider. Falls back to `useAuth`
 * where only that is provided (module mocks in tests).
 */
function useViewerAuth() {
  if (typeof authContext.useOptionalAuth === 'function') return authContext.useOptionalAuth() || {};
  return authContext.useAuth?.() || {};
}

/**
 * Whether the viewer may use agents: the feature `agents` is on and the
 * viewer holds the group permission `agents`. The server checks both again on
 * every call; this only decides what the UI shows.
 *
 * @returns {boolean}
 */
export function useAgentsAvailable() {
  const featureFlags = useFeatureFlags();
  const { user } = useViewerAuth();
  return featureFlags.isEnabled('agents', false) && user?.permissions?.agents === true;
}

/**
 * What the `/agents` routes render: wait until the auth status landed, so a
 * signed-in user is not shown a 404 first.
 *
 * @returns {'loading'|'unavailable'|'ready'}
 */
export function useAgentsRouteState() {
  const { isLoading } = useViewerAuth();
  const available = useAgentsAvailable();
  if (isLoading) return 'loading';
  return available ? 'ready' : 'unavailable';
}

export default useAgentsAvailable;
