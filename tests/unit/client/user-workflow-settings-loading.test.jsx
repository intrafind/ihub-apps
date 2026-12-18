// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { renderHook, waitFor } from '@testing-library/react';
import { useUserWorkflowSettings } from '../../../client/src/features/workflows/hooks/useUserWorkflows';

/**
 * A direct load of /workflows/mine: the settings say "loading" until the
 * sign-in and the platform config have loaded, so the page does not send the
 * person away before it knows whether they may hold personal workflows.
 */

const mockState = { auth: {}, platform: {} };
const mockFlags = { isEnabled: id => id === 'workflows' || id === 'userWorkflows' };

jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  __esModule: true,
  useAuth: () => mockState.auth
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  __esModule: true,
  usePlatformConfig: () => mockState.platform
}));
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => mockFlags
}));
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchUserWorkflowSettings: () => Promise.resolve({ canCreate: true }),
  fetchUserWorkflows: () => Promise.resolve({ items: [] })
}));

describe('the personal workflow settings on a direct load', () => {
  it('are loading while the sign-in or the platform config loads', () => {
    mockState.auth = { isAuthenticated: false, isLoading: true };
    mockState.platform = { platformConfig: null, isLoading: false };
    expect(renderHook(() => useUserWorkflowSettings()).result.current.loading).toBe(true);
    mockState.auth = { isAuthenticated: false, isLoading: false };
    mockState.platform = { platformConfig: null, isLoading: true };
    expect(renderHook(() => useUserWorkflowSettings()).result.current.loading).toBe(true);
  });

  it('are none, not loading, once a sign-in without personal workflows has loaded', () => {
    mockState.auth = { isAuthenticated: false, isLoading: false };
    mockState.platform = { platformConfig: {}, isLoading: false };
    expect(renderHook(() => useUserWorkflowSettings()).result.current).toEqual({
      settings: null,
      loading: false
    });
  });

  it('are the server’s once signed in', async () => {
    mockState.auth = { isAuthenticated: true, isLoading: false };
    mockState.platform = { platformConfig: {}, isLoading: false };
    const { result } = renderHook(() => useUserWorkflowSettings());
    await waitFor(() => expect(result.current.settings).toEqual({ canCreate: true }));
  });
});
