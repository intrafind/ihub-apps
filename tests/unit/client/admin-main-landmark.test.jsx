// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

/**
 * The admin's `<main id="admin-main-content">` is on every admin screen: the
 * shell's "Skip to main content" link and the F6 cycle lead there on admin
 * routes, so the loading screen, the access screen and "page not found" need
 * it as much as the pages do.
 */

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({
    t: (key, fallback) => (typeof fallback === 'string' ? fallback : key),
    i18n: { language: 'en' }
  })
}));

let mockAdminAuth = { isAuthenticated: true, authRequired: true, isLoading: false };
jest.mock('../../../client/src/features/admin/hooks/useAdminAuth', () => ({
  __esModule: true,
  useAdminAuth: () => mockAdminAuth
}));
let mockUserAuthenticated = true;
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  __esModule: true,
  useAuth: () => ({ isAuthenticated: mockUserAuthenticated, user: { id: 'u1', isAdmin: true } })
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  __esModule: true,
  usePlatformConfig: () => ({ platformConfig: {} })
}));
jest.mock('../../../client/src/shared/contexts/UIConfigContext', () => ({
  __esModule: true,
  useUIConfig: () => ({ uiConfig: {} })
}));
jest.mock('../../../client/src/hooks/useDarkMode', () => ({ __esModule: true, default: () => {} }));
jest.mock('../../../client/src/shared/hooks/useSurface', () => ({
  __esModule: true,
  default: () => {}
}));
jest.mock('../../../client/src/features/admin/hooks/useAdminKeyboardShortcuts', () => ({
  __esModule: true,
  useAdminKeyboardShortcuts: () => ({ showCheatsheet: false, setShowCheatsheet: () => {} })
}));
for (const component of [
  'AdminCommandPalette',
  'AdminSecretRevealHost',
  'AdminShortcutsModal',
  'AdminStorageAlert',
  'AdminDemoAccountsAlert',
  'AdminConfigConflictNotice'
]) {
  jest.mock(`../../../client/src/features/admin/components/${component}`, () => ({
    __esModule: true,
    default: () => null
  }));
}
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildPath: path => path
}));

const AdminLayout = require('../../../client/src/features/admin/components/AdminLayout').default;
const NotFound = require('../../../client/src/pages/error/NotFound').default;

/** The admin's routes as App.jsx nests them: pages and the catch-all inside AdminLayout. */
function renderAdmin(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin" element={<AdminLayout />}>
          <Route path="models" element={<h1>Models</h1>} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

const adminMain = () => document.getElementById('admin-main-content');

beforeEach(() => {
  mockAdminAuth = { isAuthenticated: true, authRequired: true, isLoading: false };
  mockUserAuthenticated = true;
});

describe("the admin's main landmark", () => {
  test('holds an admin page, and is a focusable F6 region', () => {
    renderAdmin('/admin/models');
    const main = adminMain();
    expect(main.tagName).toBe('MAIN');
    expect(main).toHaveAttribute('tabindex', '-1');
    expect(main).toHaveAttribute('data-f6-region', 'main');
    expect(main).toContainElement(screen.getByRole('heading', { name: 'Models' }));
  });

  test('holds the loading screen while the admin check runs', () => {
    mockAdminAuth = { ...mockAdminAuth, isLoading: true };
    renderAdmin('/admin/models');
    expect(adminMain()).toContainElement(screen.getByText('Checking authentication...'));
  });

  test('holds the access screen for a viewer without admin rights', () => {
    mockAdminAuth = { ...mockAdminAuth, isAuthenticated: false };
    renderAdmin('/admin/models');
    expect(adminMain()).toContainElement(
      screen.getByRole('heading', { name: 'Admin Access Required' })
    );
  });

  test('holds "page not found" for an unknown or switched-off admin page', () => {
    renderAdmin('/admin/does-not-exist');
    expect(adminMain()).toContainElement(screen.getByRole('heading', { name: '404' }));
  });
});
