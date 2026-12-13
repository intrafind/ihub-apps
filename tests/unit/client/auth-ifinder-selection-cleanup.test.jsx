// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../client/src/api', () => ({
  fetchAuthStatus: jest.fn(),
  invalidateAuthStatusCache: jest.fn()
}));
jest.mock('../../../client/src/api/client.js', () => ({
  apiClient: { get: jest.fn(), post: jest.fn() }
}));
jest.mock('../../../client/src/api/utils/cache', () => ({
  clearApiCache: jest.fn()
}));
// runtimeBasePath uses `import.meta`, which the Jest transform cannot parse.
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildPath: path => path,
  buildApiUrl: path => path,
  getApiBaseUrlOverride: () => null
}));

import { fetchAuthStatus } from '../../../client/src/api';
import { AuthProvider, useAuth } from '../../../client/src/shared/contexts/AuthContext';
import { SELECTION_KEY_PREFIX } from '../../../client/src/features/ifinder-browser/config';
import { selectionKey } from '../../../client/src/features/ifinder-browser/selectionStorage';

/**
 * The iFinder browser stores a user's ticked documents in sessionStorage
 * (security review I1). AuthContext removes them when the signed-in user goes
 * away (an expired session, a logout) or another user takes over the tab, so
 * the next person in this tab is never offered them.
 */

const ANONYMOUS = {
  success: true,
  authenticated: false,
  authMode: 'local',
  anonymousAuth: { enabled: true },
  authMethods: { local: { enabled: true } }
};
const SIGNED_IN = { ...ANONYMOUS, authenticated: true, user: { id: 'admin', name: 'Admin' } };
const OTHER_KEY = 'ihub.someOtherFeature.state';

function Probe() {
  const { user, isLoading } = useAuth();
  return (
    <div>
      <span data-testid="loading">{String(isLoading)}</span>
      <span data-testid="user">{user?.id || 'none'}</span>
    </div>
  );
}

async function renderProbe() {
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>
  );
  await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));
}

function storeSelections() {
  sessionStorage.setItem(selectionKey('admin', 'project:prj_1'), '{"v":1}');
  sessionStorage.setItem(selectionKey('admin', 'chat:abc'), '{"v":1}');
  sessionStorage.setItem(OTHER_KEY, 'kept');
}

const selectionKeys = () =>
  Object.keys(sessionStorage).filter(key => key.startsWith(SELECTION_KEY_PREFIX));

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  console.log.mockRestore();
});

test('Given the prefix AuthContext spells out, then it is the prefix of every stored selection key', () => {
  expect(SELECTION_KEY_PREFIX.startsWith('ihub.ifinderBrowser.selection.')).toBe(true);
  expect(selectionKey('admin', 'project:prj_1').startsWith('ihub.ifinderBrowser.selection.')).toBe(
    true
  );
});

test("Given a signed-in user with stored selections, when the session expires, then the user's selection keys are removed and other keys stay", async () => {
  fetchAuthStatus.mockResolvedValueOnce(SIGNED_IN).mockResolvedValueOnce(ANONYMOUS);
  await renderProbe();
  storeSelections();

  await act(async () => {
    window.dispatchEvent(new CustomEvent('authTokenExpired'));
  });

  await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('none'));
  expect(selectionKeys()).toEqual([]);
  expect(sessionStorage.getItem(OTHER_KEY)).toBe('kept');
});

test('Given another user takes over the tab, when the auth status changes to that user, then the stored selections are removed', async () => {
  fetchAuthStatus
    .mockResolvedValueOnce(SIGNED_IN)
    .mockResolvedValueOnce({ ...SIGNED_IN, user: { id: 'someone-else', name: 'B' } });
  await renderProbe();
  storeSelections();

  await act(async () => {
    window.dispatchEvent(new CustomEvent('authGateSuccess'));
  });

  await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('someone-else'));
  expect(selectionKeys()).toEqual([]);
});

test('Given stored selections when the page loads, when the user is signed in, then they are kept (a reload of the same session)', async () => {
  storeSelections();
  fetchAuthStatus.mockResolvedValueOnce(SIGNED_IN);

  await renderProbe();

  expect(screen.getByTestId('user')).toHaveTextContent('admin');
  expect(selectionKeys()).toHaveLength(2);
});
