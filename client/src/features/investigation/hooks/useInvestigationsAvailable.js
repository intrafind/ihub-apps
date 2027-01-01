// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useAuth } from '../../../shared/contexts/AuthContext';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';

/** Whether the viewer can work on cases: the preview `investigations` is on and they are signed in. */
export function useInvestigationsAvailable() {
  const featureFlags = useFeatureFlags();
  const { isAuthenticated } = useAuth() || {};
  return featureFlags.isEnabled('investigations', false) && isAuthenticated === true;
}

/**
 * What `/investigations` renders: wait for the config and the auth status.
 *
 * @returns {'loading'|'unavailable'|'ready'}
 */
export function useInvestigationsRouteState() {
  const { isLoading: platformLoading } = usePlatformConfig() || {};
  const { isLoading: authLoading } = useAuth() || {};
  const available = useInvestigationsAvailable();
  if (platformLoading || authLoading) return 'loading';
  return available ? 'ready' : 'unavailable';
}
