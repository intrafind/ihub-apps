// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../../shared/contexts/AuthContext';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import { fetchUserWorkflowSettings, fetchUserWorkflows } from '../../../api';
import { userWorkflowErrorMessage } from '../utils/userWorkflowErrors';

/**
 * Whether personal workflows are on here for a signed-in user: both the
 * `workflows` and the `userWorkflows` feature. The server still decides
 * whether this user may hold any (`/api/user-workflows/settings`).
 *
 * @returns {boolean}
 */
export function usePersonalWorkflowsOn() {
  const { isAuthenticated } = useAuth();
  const featureFlags = useFeatureFlags();
  return (
    isAuthenticated === true &&
    featureFlags.isEnabled('workflows', true) &&
    featureFlags.isEnabled('userWorkflows', false)
  );
}

/**
 * The caller's personal workflow settings (`canCreate`, `canShare`, limits),
 * or null while loading, when the feature is off or when the caller may not
 * hold personal workflows (the server answers 403). Loading too while the
 * sign-in or the platform config is still loading: a direct load of the page
 * must not decide before then.
 *
 * @returns {{settings: Object|null, loading: boolean}}
 */
export function useUserWorkflowSettings() {
  const on = usePersonalWorkflowsOn();
  const { isLoading: authLoading } = useAuth();
  const { isLoading: platformLoading } = usePlatformConfig() || {};
  const [state, setState] = useState({ settings: null, loading: true });

  useEffect(() => {
    if (!on) return undefined;
    let active = true;
    fetchUserWorkflowSettings()
      .then(settings => active && setState({ settings, loading: false }))
      .catch(() => active && setState({ settings: null, loading: false }));
    return () => {
      active = false;
    };
  }, [on]);

  if (on) return state;
  return { settings: null, loading: Boolean(authLoading || platformLoading) };
}

/**
 * The personal workflows the caller may see: their own and those shared with them.
 *
 * @param {Function} t - i18next `t`, for error messages.
 * @param {boolean} [enabled=true] - Off for a caller who may hold none: nothing is fetched.
 * @returns {{workflows: Object[], loading: boolean, error: string|null, refetch: Function}}
 */
export function useUserWorkflowList(t, enabled = true) {
  const [workflows, setWorkflows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const refetch = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchUserWorkflows('all');
      setWorkflows(data?.items ?? []);
    } catch (err) {
      setError(userWorkflowErrorMessage(err, t));
      setWorkflows([]);
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (enabled) void refetch();
  }, [enabled, refetch]);

  return { workflows, loading: enabled && loading, error, refetch };
}
