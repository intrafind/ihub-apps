// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import '@testing-library/jest-dom';

/**
 * Creating a user over plain HTTP by host name (http://intranet-host:3001).
 *
 * The browser has no `crypto.randomUUID` there (secure contexts only), and the
 * new-user page used it to make up an id, so it crashed before it rendered. The
 * server assigns the id on create: the page neither makes one up nor sends one.
 */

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
  getAdminApiErrorMessage: err => err?.response?.data?.detail || err?.message || 'failed',
  fetchAdminUsageLimitUser: jest.fn(() => Promise.resolve({ buckets: [] })),
  resetAdminUsageLimitUser: jest.fn(() => Promise.resolve({ buckets: [] }))
}));

jest.mock('../../../client/src/utils/schemaService', () => ({
  getSchemaByType: jest.fn(() => Promise.resolve(null))
}));

let mockCurrentUserId = 'admin';
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: mockCurrentUserId, isAdmin: true } })
}));

// The JSON mode is not under test: render the form the page hands over.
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

import AdminUserEditPage from '../../../client/src/features/admin/pages/AdminUserEditPage';

const writes = () => mockMakeAdminApiCall.mock.calls.filter(([, options]) => options?.method);

let originalRandomUUID;
beforeEach(() => {
  mockMakeAdminApiCall.mockReset();
  mockMakeAdminApiCall.mockImplementation((url, options = {}) => {
    if (options.method) return Promise.resolve({ data: {} });
    if (url === '/admin/auth/users') return Promise.resolve({ data: { users: {} } });
    return Promise.resolve({ data: { groups: {} } });
  });
  // What an insecure context gives the page: crypto without randomUUID.
  originalRandomUUID = globalThis.crypto?.randomUUID;
  if (globalThis.crypto) globalThis.crypto.randomUUID = undefined;
});

afterEach(() => {
  if (globalThis.crypto) globalThis.crypto.randomUUID = originalRandomUUID;
});

test('the new-user page renders and creates the user without crypto.randomUUID', async () => {
  render(
    <MemoryRouter initialEntries={['/admin/users/new']}>
      <Routes>
        <Route path="/admin/users/:userId" element={<AdminUserEditPage />} />
        <Route path="/admin/users" element={<div>Users list</div>} />
      </Routes>
    </MemoryRouter>
  );

  fireEvent.change(await screen.findByPlaceholderText('Enter username'), {
    target: { value: 'nora' }
  });
  fireEvent.change(screen.getByPlaceholderText('Enter password'), {
    target: { value: 'secret123' }
  });
  fireEvent.change(screen.getByPlaceholderText('Confirm Password'), {
    target: { value: 'secret123' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));

  expect(await screen.findByText('Users list')).toBeInTheDocument();
  const [url, options] = writes()[0];
  expect(url).toBe('/admin/auth/users');
  expect(options.method).toBe('POST');
  expect(options.body.username).toBe('nora');
  // The server assigns the id.
  expect(options.body).not.toHaveProperty('id');
});
