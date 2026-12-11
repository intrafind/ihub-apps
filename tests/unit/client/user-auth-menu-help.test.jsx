// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

/**
 * The account menu offers Help (the documentation, Admin → Documentation) to
 * full admins only: the documentation is behind the full admin check, so a
 * content admin or a regular user would get a 403.
 */

let mockUser;

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) })
}));
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: mockUser,
    isAuthenticated: true,
    logout: jest.fn(),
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
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
});

const openMenu = () => {
  const UserAuthMenu = require('../../../client/src/features/auth/components/UserAuthMenu').default;
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<UserAuthMenu variant="sidebar" />} />
        <Route path="/admin/docs" element={<p>Documentation page</p>} />
      </Routes>
    </MemoryRouter>
  );
  fireEvent.click(screen.getByRole('button', { name: /User menu/ }));
};

test('a full admin gets Help, which links to the documentation', () => {
  mockUser = { id: 'u1', name: 'Ada', groups: ['admins'], isAdmin: true };
  openMenu();
  const help = screen.getByRole('menuitem', { name: 'Help' });
  expect(help).toHaveAttribute('href', '/admin/docs');
});

test('Enter on Help opens the documentation and closes the menu', () => {
  mockUser = { id: 'u1', name: 'Ada', groups: ['admins'], isAdmin: true };
  openMenu();
  const help = screen.getByRole('menuitem', { name: 'Help' });
  act(() => help.focus());
  fireEvent.keyDown(help, { key: 'Enter' });
  expect(screen.getByText('Documentation page')).toBeInTheDocument();
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

test('a content admin does not get Help', () => {
  mockUser = {
    id: 'u2',
    name: 'Ben',
    groups: ['content'],
    isAdmin: false,
    permissions: { contentAdmin: true }
  };
  openMenu();
  expect(screen.getByRole('menuitem', { name: /Admin Panel/ })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Help' })).not.toBeInTheDocument();
});

test('a regular user does not get Help', () => {
  mockUser = { id: 'u3', name: 'Cy', groups: ['users'], isAdmin: false };
  openMenu();
  expect(screen.getByRole('menuitem', { name: /Sign Out/ })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Help' })).not.toBeInTheDocument();
});
