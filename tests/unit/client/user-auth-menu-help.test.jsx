// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

/**
 * The account menu offers Help (`/help`, the user guide) to everyone who sees
 * the menu — regular users, content admins, admins and anonymous visitors —
 * while the `help` feature is on (Admin → Features → Help), and to nobody when
 * it is off.
 */

let mockUser;
let mockAuthenticated;
let mockFeatures;

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) })
}));
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: mockUser,
    isAuthenticated: mockAuthenticated,
    logout: jest.fn(),
    authConfig: { authMode: 'local', authMethods: { local: { enabled: true } } }
  })
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: {} })
}));
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  useFeatureFlags: () => ({
    isEnabled: (id, fallback) => (id in mockFeatures ? mockFeatures[id] : fallback)
  })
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
  mockAuthenticated = true;
  mockFeatures = {};
  localStorage.clear();
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
});

const openMenu = (variant = 'sidebar') => {
  const UserAuthMenu = require('../../../client/src/features/auth/components/UserAuthMenu').default;
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<UserAuthMenu variant={variant} />} />
        <Route path="/help" element={<p>Help page</p>} />
      </Routes>
    </MemoryRouter>
  );
  fireEvent.click(screen.getByRole('button', { name: /User menu/ }));
};

test('a regular user gets Help, which opens /help', () => {
  mockUser = { id: 'u3', name: 'Cy', groups: ['users'], isAdmin: false };
  openMenu();
  expect(screen.queryByRole('menuitem', { name: /Admin Panel/ })).not.toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'Help' })).toHaveAttribute('href', '/help');
});

test('a full admin gets the same Help, not Admin → Documentation', () => {
  mockUser = { id: 'u1', name: 'Ada', groups: ['admins'], isAdmin: true };
  openMenu();
  expect(screen.getByRole('menuitem', { name: 'Help' })).toHaveAttribute('href', '/help');
});

test('a content admin gets Help', () => {
  mockUser = {
    id: 'u2',
    name: 'Ben',
    groups: ['content'],
    isAdmin: false,
    permissions: { contentAdmin: true }
  };
  openMenu();
  expect(screen.getByRole('menuitem', { name: /Admin Panel/ })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'Help' })).toBeInTheDocument();
});

test('an anonymous visitor who sees the account menu gets Help next to Sign In', () => {
  mockAuthenticated = false;
  mockUser = { id: 'anonymous', groups: ['anonymous'] };
  render(
    <MemoryRouter>
      {(() => {
        const UserAuthMenu =
          require('../../../client/src/features/auth/components/UserAuthMenu').default;
        return <UserAuthMenu variant="header" />;
      })()}
    </MemoryRouter>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Login' }));
  expect(screen.getByRole('menuitem', { name: /Sign In/ })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'Help' })).toHaveAttribute('href', '/help');
});

test('Enter on Help opens Help and closes the menu', () => {
  mockUser = { id: 'u3', name: 'Cy', groups: ['users'], isAdmin: false };
  openMenu();
  const help = screen.getByRole('menuitem', { name: 'Help' });
  act(() => help.focus());
  fireEvent.keyDown(help, { key: 'Enter' });
  expect(screen.getByText('Help page')).toBeInTheDocument();
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

test('nobody gets Help when the feature is off', () => {
  mockFeatures = { help: false };
  mockUser = { id: 'u1', name: 'Ada', groups: ['admins'], isAdmin: true };
  openMenu();
  expect(screen.getByRole('menuitem', { name: /Sign Out/ })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Help' })).not.toBeInTheDocument();
});
