// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import * as authContext from '../../../shared/contexts/AuthContext';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';

export { useScheduledTaskLimits, useScheduledTasksEnabled } from './useScheduledTasksConfig';

/**
 * The auth state, or `{}` outside an AuthProvider. Falls back to `useAuth`
 * where only that is provided (module mocks in tests).
 */
function useViewerAuth() {
  if (typeof authContext.useOptionalAuth === 'function') return authContext.useOptionalAuth() || {};
  return authContext.useAuth?.() || {};
}

/**
 * Whether scheduled tasks are available to the current viewer: the server
 * says the feature is on (flag, durable chats and platform switch agree) and
 * the viewer is signed in.
 *
 * @returns {boolean}
 */
export function useScheduledTasksAvailable() {
  const { platformConfig, isLoading } = usePlatformConfig() || {};
  const { isAuthenticated } = useViewerAuth();
  return !isLoading && platformConfig?.scheduledTasks?.enabled === true && isAuthenticated === true;
}

/**
 * Whether the viewer may create (and run) tasks — the `scheduledTasks` group
 * permission. A user without it can still see, pause and delete tasks they
 * already own.
 *
 * @returns {boolean}
 */
export function useCanCreateScheduledTasks() {
  const { user } = useViewerAuth();
  return user?.permissions?.scheduledTasks === true;
}

/**
 * What the `/scheduled` routes render: wait until both the platform config and the
 * auth status landed, so a signed-in user is not shown a 404 first.
 *
 * @returns {'loading'|'unavailable'|'ready'}
 */
export function useScheduledTasksRouteState() {
  const { isLoading: platformLoading } = usePlatformConfig() || {};
  const { isLoading: authLoading } = useViewerAuth();
  const available = useScheduledTasksAvailable();
  if (platformLoading || authLoading) return 'loading';
  return available ? 'ready' : 'unavailable';
}

/**
 * Re-render on an interval (for "in 5 minutes" labels).
 *
 * @param {number} [ms=30000]
 * @returns {number} now
 */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
