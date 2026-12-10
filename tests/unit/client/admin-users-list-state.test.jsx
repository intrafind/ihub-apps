// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Users keeps the admin's place in the list (#4170):
 *
 * - The Group filter offers "No groups": users without an assigned group.
 * - Opening a user carries the list's URL query (filters, sort), and the user
 *   pages go back to it after Save, Back or the breadcrumb.
 */
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import '@testing-library/jest-dom';

jest.mock('react-i18next', () => {
  const translate = (key, defaultValue, opts) => {
    let str = typeof defaultValue === 'string' ? defaultValue : key;
    if (opts && typeof str === 'string') {
      for (const [k, v] of Object.entries(opts)) {
        str = str.replace(new RegExp(`{{${k}}}`, 'g'), v);
      }
    }
    return str;
  };
  const i18n = { language: 'en' };
  return { useTranslation: () => ({ t: translate, i18n }) };
});

jest.mock('../../../client/src/shared/components/Icon', () => {
  return function Icon({ name }) {
    return <span data-testid={`icon-${name}`} />;
  };
});

const mockMakeAdminApiCall = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: (...args) => mockMakeAdminApiCall(...args),
  getAdminApiErrorMessage: err => err?.message || 'failed',
  fetchAdminUsageLimitUser: jest.fn(() => Promise.resolve({ buckets: [] })),
  resetAdminUsageLimitUser: jest.fn(() => Promise.resolve({ buckets: [] }))
}));

jest.mock('../../../client/src/utils/schemaService', () => ({
  getSchemaByType: jest.fn(() => Promise.resolve(null))
}));

jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'admin', isAdmin: true } })
}));

jest.mock('../../../client/src/shared/components/DualModeEditor', () => {
  return function DualModeEditor({ value, onChange, formComponent: Form, formProps }) {
    return <Form value={value} onChange={onChange} {...formProps} />;
  };
});

jest.mock('../../../client/src/features/admin/components/UsageLimitsEditor', () => {
  const actual = jest.requireActual(
    '../../../client/src/features/admin/components/UsageLimitsEditor'
  );
  return { __esModule: true, ...actual, default: () => null };
});

import AdminUsersPage, {
  NO_GROUP_FILTER
} from '../../../client/src/features/admin/pages/AdminUsersPage';
import AdminUserEditPage from '../../../client/src/features/admin/pages/AdminUserEditPage';
import { useListReturn } from '../../../client/src/features/admin/hooks/useListReturn';

const USERS = {
  u1: { id: 'u1', username: 'alice', name: 'Alice', internalGroups: ['users'], active: true },
  u2: { id: 'u2', username: 'bob', name: 'Bob', internalGroups: [], active: true },
  u3: { id: 'u3', username: 'carol', name: 'Carol', active: true }
};

function mockUsers() {
  mockMakeAdminApiCall.mockImplementation((url, options = {}) => {
    if (options.method) return Promise.resolve({ data: {} });
    if (url === '/admin/auth/users') return Promise.resolve({ data: { users: USERS } });
    return Promise.resolve({ data: { groups: {} } });
  });
}

function LocationProbe() {
  const location = useLocation();
  return (
    <div data-testid="location">
      {location.pathname}
      {location.search}|{location.state?.returnTo ?? ''}
    </div>
  );
}

beforeEach(() => {
  mockMakeAdminApiCall.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  mockUsers();
});

describe('AdminUsersPage group filter', () => {
  it('"No groups" shows only users without an assigned group', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/users']}>
        <Routes>
          <Route path="/admin/users" element={<AdminUsersPage />} />
        </Routes>
      </MemoryRouter>
    );
    await screen.findByText('Alice');

    const groupSelect = screen.getByRole('combobox', { name: 'Group' });
    expect(within(groupSelect).getByRole('option', { name: 'No groups' })).toHaveValue(
      NO_GROUP_FILTER
    );
    fireEvent.change(groupSelect, { target: { value: NO_GROUP_FILTER } });

    expect(screen.queryByText('Alice')).not.toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('Carol')).toBeInTheDocument();
  });
});

describe('Returning to the users list', () => {
  it('opens a user with the list query in the router state', async () => {
    render(
      <MemoryRouter initialEntries={[`/admin/users?group=${NO_GROUP_FILTER}`]}>
        <Routes>
          <Route path="/admin/users" element={<AdminUsersPage />} />
          <Route path="/admin/users/:userId" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    );
    await screen.findByText('Bob');

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit user' })[0]);

    expect(screen.getByTestId('location')).toHaveTextContent(
      `|/admin/users?group=${NO_GROUP_FILTER}`
    );
  });

  it('goes back to that list after saving a user', async () => {
    render(
      <MemoryRouter
        initialEntries={[
          { pathname: '/admin/users/u1', state: { returnTo: '/admin/users?group=users&q=al' } }
        ]}
      >
        <Routes>
          <Route path="/admin/users/:userId" element={<AdminUserEditPage />} />
          <Route path="/admin/users" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.change(await screen.findByPlaceholderText('Enter email address'), {
      target: { value: 'alice@example.com' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(await screen.findByTestId('location')).toHaveTextContent(
      '/admin/users?group=users&q=al|'
    );
  });
});

describe('useListReturn', () => {
  function Probe() {
    const { returnTo } = useListReturn('/admin/users');
    return <div data-testid="returnTo">{returnTo}</div>;
  }

  const renderWithState = state =>
    render(
      <MemoryRouter initialEntries={[{ pathname: '/admin/users/u1', state }]}>
        <Probe />
      </MemoryRouter>
    );

  it('returns to the list it came from', () => {
    renderWithState({ returnTo: '/admin/users?status=inactive' });
    expect(screen.getByTestId('returnTo')).toHaveTextContent('/admin/users?status=inactive');
  });

  it('falls back to the plain list without state or for another page', () => {
    renderWithState(undefined);
    expect(screen.getByTestId('returnTo')).toHaveTextContent(/^\/admin\/users$/);
  });

  it('does not follow a location outside the list', () => {
    renderWithState({ returnTo: '/admin/users-evil' });
    expect(screen.getByTestId('returnTo')).toHaveTextContent(/^\/admin\/users$/);
  });
});
