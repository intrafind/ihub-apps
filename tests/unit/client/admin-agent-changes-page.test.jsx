// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Admin → Agents → What it changed: the record, its filters and the export. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mockFetch = jest.fn();
const mockExport = jest.fn();
jest.mock('../../../client/src/api', () => ({
  fetchAgentChanges: (...args) => mockFetch(...args),
  exportAgentChanges: (...args) => mockExport(...args)
}));
jest.mock('react-i18next', () => {
  const en = jest.requireActual('../../../shared/i18n/en.json');
  const t = (key, options = {}) => {
    const values = typeof options === 'object' ? options : {};
    const find = name => name.split('.').reduce((node, part) => node?.[part], en);
    const text =
      find(key) ?? find(`${key}_${values.count === 1 ? 'one' : 'other'}`) ?? options ?? key;
    return String(text).replace(/{{(\w+)}}/g, (_, name) => values[name]);
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

import AdminAgentChangesPage from '../../../client/src/features/admin/pages/AdminAgentChangesPage';

const AGENT = 'agt_3f9c2a0b1d4e5f60718293a4b5c6d7e8';
const entry = (id, extra = {}) => ({
  id,
  ts: '2026-12-22T14:05:00.000Z',
  agentName: 'Triage',
  actsAs: { kind: 'person', name: 'Grace Hopper' },
  integration: { id: 'jira', name: 'Jira' },
  tool: { id: 'jira__x', name: 'Add comment' },
  sideEffect: 'write',
  allowedBy: 'approved',
  result: 'succeeded',
  runId: `run-${id}`,
  origin: 'schedule',
  ...extra
});
const answer = (items, extra = {}) => ({
  items,
  nextCursor: null,
  agent: { id: AGENT, name: 'Triage', deleted: false },
  ...extra
});

const open = (query = '') =>
  render(
    <MemoryRouter initialEntries={[`/admin/agents/${AGENT}/changes${query}`]}>
      <Routes>
        <Route path="/admin/agents/:agentId/changes" element={<AdminAgentChangesPage />} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  mockFetch.mockReset();
  mockExport.mockReset();
});

test('says what ran where, for whom, who allowed it and what came of it', async () => {
  mockFetch.mockResolvedValue(
    answer([
      entry('1'),
      entry('2', { result: 'held', allowedBy: null }),
      entry('3', { actsAs: { kind: 'person', name: null }, result: 'refused', allowedBy: null }),
      entry('4', { actsAs: { kind: 'agent', name: null }, integration: null })
    ])
  );
  open();
  expect(await screen.findByRole('heading', { name: 'What Triage changed' })).toBeTruthy();
  expect(screen.getAllByText('A person approved it')).toHaveLength(2);
  expect(screen.getByText('Nobody yet')).toBeTruthy();
  expect(screen.getByText('Deleted person')).toBeTruthy();
  expect(screen.getByText('The agent itself')).toBeTruthy();
  expect(screen.getByText('iHub')).toBeTruthy();
});

test('a filter goes to the server, and to the export: the days as times of the reader’s zone', async () => {
  const from = new Date(2026, 11, 1).toISOString();
  const to = new Date(2026, 11, 2, 23, 59, 59, 999).toISOString();
  mockFetch.mockResolvedValue(answer([entry('1')]));
  open('?from=2026-12-01&to=2026-12-02');
  await screen.findByText('Add comment');
  fireEvent.change(screen.getByLabelText('Result'), { target: { value: 'failed' } });
  await waitFor(() =>
    expect(mockFetch).toHaveBeenLastCalledWith(AGENT, {
      from,
      to,
      result: 'failed',
      limit: 50
    })
  );
  URL.createObjectURL = jest.fn(() => 'blob:x');
  URL.revokeObjectURL = jest.fn();
  mockExport.mockResolvedValue({ blob: new Blob(['x']), truncated: true });
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  expect(await screen.findByText(/newest 100,000 entries/)).toBeTruthy();
  expect(mockExport).toHaveBeenCalledWith(AGENT, { from, to, result: 'failed' });
});

test('a deleted agent and an empty record', async () => {
  mockFetch.mockResolvedValue(answer([], { agent: { id: AGENT, name: 'Triage', deleted: true } }));
  open();
  expect(await screen.findByText('Deleted')).toBeTruthy();
  expect(screen.getByText('This agent has changed nothing yet.')).toBeTruthy();
});
