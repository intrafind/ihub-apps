// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Usage → Storage and the start page's "Uploaded files" card: server
 * totals, users heaviest first, guests and unlinked files, and nothing shown
 * where the server stores no files.
 */
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';

const mockFetch = jest.fn();
jest.mock('../../../client/src/api/usageLimitsAdminApi', () => ({
  fetchStorageOverview: (...a) => mockFetch(...a)
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  getAdminApiErrorMessage: () => 'error'
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

const StorageOverviewPanel =
  require('../../../client/src/features/admin/components/StorageOverviewPanel').default;
const FileStorageCard =
  require('../../../client/src/features/admin/components/FileStorageCard').default;

const MB = 1024 * 1024;
const OVERVIEW = {
  available: true,
  totalBytes: 300 * MB,
  fileCount: 42,
  userCount: 2,
  serverLimit: 1024 * MB,
  guests: { usedBytes: 10 * MB, fileCount: 3 },
  other: { usedBytes: 20 * MB, fileCount: 4 },
  items: [
    {
      userKey: 'bob',
      name: 'Bob',
      groups: ['users'],
      usedBytes: 200 * MB,
      fileCount: 30,
      limit: null
    },
    {
      userKey: 'alice',
      name: 'Alice',
      email: 'alice@example.com',
      groups: ['users'],
      usedBytes: 70 * MB,
      fileCount: 5,
      limit: 100 * MB
    }
  ],
  nextCursor: null,
  total: 2
};

beforeEach(() => mockFetch.mockReset());

test('the Storage tab shows totals, the users heaviest first, guests and unlinked files', async () => {
  mockFetch.mockResolvedValue(OVERVIEW);
  render(<StorageOverviewPanel />);
  expect(await screen.findByText('300 MB')).toBeInTheDocument();
  expect(screen.getByText('42')).toBeInTheDocument();
  // (300 − 10 − 20) MB over two users.
  expect(screen.getByText('135 MB')).toBeInTheDocument();
  const rows = screen.getAllByRole('row').slice(1);
  expect(rows[0]).toHaveTextContent('Bob');
  expect(rows[0]).toHaveTextContent('200 MB');
  expect(rows[0]).toHaveTextContent('66.7%');
  expect(rows[1]).toHaveTextContent('Alice');
  expect(rows[1]).toHaveTextContent('70.0 MB of 100 MB');
  expect(screen.getByText('Guests: 10.0 MB in 3 files')).toBeInTheDocument();
  expect(screen.getByText(/Not linked to a current user/)).toHaveTextContent('20.0 MB in 4 files');
  expect(mockFetch).toHaveBeenCalledWith({ search: '', cursor: null, limit: 25 });
});

test('the Storage tab says so where the server stores no files', async () => {
  mockFetch.mockResolvedValue({ ...OVERVIEW, available: false, items: [] });
  render(<StorageOverviewPanel />);
  expect(await screen.findByText(/File storage is not available/)).toBeInTheDocument();
});

test('the start page card shows the total and the top users, and links to the tab', async () => {
  mockFetch.mockResolvedValue(OVERVIEW);
  render(
    <MemoryRouter>
      <FileStorageCard />
    </MemoryRouter>
  );
  expect(await screen.findByText('300 MB')).toBeInTheDocument();
  expect(screen.getByText('42 files · 2 users')).toBeInTheDocument();
  expect(screen.getByText('Bob')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /Storage by user/ })).toHaveAttribute(
    'href',
    '/admin/usage?tab=storage'
  );
  expect(mockFetch).toHaveBeenCalledWith({ limit: 3 });
});

test('the start page card stays hidden on an error and without file storage', async () => {
  mockFetch.mockRejectedValue(new Error('403'));
  const { container, rerender } = render(
    <MemoryRouter>
      <FileStorageCard key="a" />
    </MemoryRouter>
  );
  await waitFor(() => expect(mockFetch).toHaveBeenCalled());
  expect(container).toBeEmptyDOMElement();
  mockFetch.mockResolvedValue({ ...OVERVIEW, available: false });
  rerender(
    <MemoryRouter>
      <FileStorageCard key="b" />
    </MemoryRouter>
  );
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
  expect(container).toBeEmptyDOMElement();
});
