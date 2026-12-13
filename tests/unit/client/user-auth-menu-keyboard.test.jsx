// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';

/**
 * Enter on an item of the account menu activates that item. The navigation
 * hook counts every focusable element (the "+N more" groups button too), so
 * pressing by index once activated the item below: Enter on an item above
 * Sign Out could sign the user out.
 */

const mockLogout = jest.fn();

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) })
}));
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u1', name: 'Ada', groups: ['a', 'b', 'c', 'd'], isAdmin: true },
    isAuthenticated: true,
    logout: mockLogout,
    authConfig: { authMode: 'local', authMethods: { local: { enabled: true } } }
  })
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: {} })
}));
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  useFeatureFlags: () => ({ isEnabled: () => false })
}));
jest.mock('../../../client/src/shared/components/MyUsagePanel', () => () => null);
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildPath: path => path,
  buildAssetUrl: path => path,
  buildUploadUrl: path => path,
  buildApiUrl: path => path
}));

// jsdom has no layout: report every element as visible, so the navigation hook sees them.
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get() {
      return this.parentNode;
    }
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 10
  });
});

beforeEach(() => {
  localStorage.clear();
  mockLogout.mockClear();
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
});

test('Enter on Admin Panel opens it and does not sign out', async () => {
  const UserAuthMenu = require('../../../client/src/features/auth/components/UserAuthMenu').default;
  render(
    <MemoryRouter>
      <UserAuthMenu variant="sidebar" />
    </MemoryRouter>
  );
  fireEvent.click(screen.getByRole('button', { name: /User menu/ }));
  const item = screen.getByRole('menuitem', { name: /Admin Panel/ });
  act(() => item.focus());
  fireEvent.keyDown(item, { key: 'Enter' });
  expect(mockLogout).not.toHaveBeenCalled();
  // The item's own click handler ran: it closes the menu.
  expect(screen.queryByRole('menuitem', { name: /Admin Panel/ })).not.toBeInTheDocument();
});
