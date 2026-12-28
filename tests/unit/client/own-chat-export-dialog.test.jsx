// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** A person exports the chats of their own from the page with their chats. */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildApiUrl: path => `/api${path}`
}));
jest.mock('../../../client/src/api/adminApi', () => ({ makeAdminApiCall: jest.fn() }));

const mockApi = { fetch: jest.fn(), start: jest.fn(), remove: jest.fn() };
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  OWN_CHAT_EXPORTS_PATH: '/chat-exports',
  fetchOwnChatExports: () => mockApi.fetch(),
  startOwnChatExport: period => mockApi.start(period),
  deleteOwnChatExport: id => mockApi.remove(id)
}));

const OwnChatExportDialog =
  require('../../../client/src/features/chat/components/OwnChatExportDialog').default;

const RUNNING = {
  id: 'cex_1',
  scope: 'own',
  person: { id: 'u1', name: 'Ada' },
  from: null,
  to: null,
  status: 'running',
  error: null,
  progress: { done: 1, total: 4 },
  counts: null,
  files: [],
  startedBy: { id: 'u1', name: 'Ada' },
  isOwn: true,
  createdAt: '2026-12-27T10:00:00Z',
  finishedAt: null,
  expiresAt: null
};
const DONE = {
  ...RUNNING,
  status: 'done',
  counts: { chats: 4, messages: 20, files: 2, missingFiles: 0, leftOutChats: 3 },
  files: [{ bytes: 2048 }],
  expiresAt: '2026-12-28T10:05:00Z'
};

let items;
const onClose = jest.fn();
const open = () => act(async () => render(<OwnChatExportDialog onClose={onClose} />));
const click = name => act(async () => fireEvent.click(screen.getByRole('button', { name })));

beforeEach(() => {
  jest.useFakeTimers();
  items = [];
  jest.clearAllMocks();
  mockApi.fetch.mockImplementation(async () => items);
  mockApi.start.mockImplementation(async () => {
    items = [RUNNING];
  });
  mockApi.remove.mockImplementation(async () => {
    items = [];
  });
});
afterEach(() => jest.useRealTimers());

test('starts an export of a period, follows it and offers its file', async () => {
  await open();
  fireEvent.change(screen.getByLabelText('From (optional)'), { target: { value: '2026-01-31' } });
  await click('Start export');
  expect(mockApi.start).toHaveBeenCalledWith({ from: '2026-01-31' });
  expect(screen.getByText('1 of 4 chats')).toBeInTheDocument();
  // One at a time.
  expect(screen.queryByRole('button', { name: 'Start export' })).toBeNull();

  items = [DONE];
  await act(async () => jest.advanceTimersByTimeAsync(3000));
  expect(screen.getByRole('link')).toHaveAttribute('href', '/api/chat-exports/cex_1/files/1');
  expect(screen.getByText(/do not allow exports: 3 chats/)).toBeInTheDocument();
  expect(screen.getByText('A new export replaces the last one.')).toBeInTheDocument();
  expect(screen.queryByText(/password once/)).toBeNull();
});

test('deletes an export', async () => {
  items = [DONE];
  await open();
  await click('Delete the export: Your chats');
  expect(mockApi.remove).toHaveBeenCalledWith('cex_1');
  expect(screen.queryByRole('link')).toBeNull();
});

test('refuses a wrong period and says why an export failed or did not start', async () => {
  items = [{ ...RUNNING, status: 'failed', error: { code: 'EXPORT_RIGHT_LOST' } }];
  await open();
  expect(screen.getByText(/exports of your own chats are switched off/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('From (optional)'), { target: { value: '2026-02-01' } });
  fireEvent.change(screen.getByLabelText('To (optional)'), { target: { value: '2026-01-01' } });
  await click('Start export');
  expect(screen.getByText('The first day must not be after the last day.')).toBeInTheDocument();
  expect(mockApi.start).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('To (optional)'), { target: { value: '' } });
  mockApi.start.mockRejectedValue(new Error('offline'));
  await click('Start export');
  expect(screen.getByText(/offline|could not be started/)).toBeInTheDocument();
});
