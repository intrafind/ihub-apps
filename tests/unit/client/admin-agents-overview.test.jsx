// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Admin → Agents → Overview, and the page of one agent. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mockApi = {
  fetchAllAgents: jest.fn(),
  fetchAgentOverview: jest.fn(),
  fetchAgentHealth: jest.fn(),
  fetchModelOutages: jest.fn(),
  restartModelOutage: jest.fn(),
  withdrawAgentConsent: jest.fn(),
  resumeAgent: jest.fn(),
  fetchAgentChanges: jest.fn(),
  fetchProvidedAgents: jest.fn()
};
jest.mock('../../../client/src/api', () => new Proxy({}, { get: (_, name) => mockApi[name] }));
let mockUser = { id: 'root', isAdmin: true, permissions: { adminAccess: true } };
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: mockUser })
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

import AdminAgentsPage from '../../../client/src/features/admin/pages/AdminAgentsPage';
import AdminAgentPage from '../../../client/src/features/admin/pages/AdminAgentPage';

const ID = 'agt_3f9c2a0b1d4e5f60718293a4b5c6d7e8';
const agent = (extra = {}) => ({
  id: ID,
  name: 'Ticket helper',
  kind: 'shared',
  owner: { id: 'ada', name: 'Ada Lovelace', state: 'active' },
  paused: null,
  model: { id: 'm', name: 'Main model', available: true },
  reach: {
    effect: 'write',
    canChange: true,
    outside: true,
    systems: [{ id: 'jira', name: 'Jira', available: true, effect: 'write', outside: true }],
    webSearch: false,
    projects: 2,
    subAgents: true,
    ownIdentity: false,
    withoutAsking: true
  },
  sharedWith: { people: 1, groups: 2 },
  version: 3,
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-02T08:00:00.000Z',
  ...extra
});
const page = (extra = {}) => ({
  ...agent(),
  starts: { activeTasks: 1, pausedTasks: 0, webhooks: 0, nextRunAt: null },
  consent: { givenAt: '2026-12-02T08:00:00.000Z', givenBy: 'Ada Lovelace', current: true },
  problems: [],
  versions: [{ version: 3, savedAt: '2026-12-02T08:00:00.000Z', savedBy: 'Ada', restoredFrom: 1 }],
  ...extra
});
const COUNTS = {
  matching: 2,
  total: 2,
  canChange: 1,
  withoutAsking: 1,
  withoutAskingOutside: 1,
  paused: 0,
  noOwner: 1
};

const FIGURES = {
  needAttention: 0,
  privateWithProblem: 0,
  running: 7,
  waiting: 1,
  withoutAsking: 1
};
const problem = (extra = {}) => ({
  kind: 'failing',
  cause: 'model',
  since: '2026-12-02T08:00:00.000Z',
  count: 3,
  runId: 'run-1',
  solver: 'owner',
  adminsToldAt: null,
  ...extra
});

const open = async path => {
  await act(async () =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/admin/agents" element={<AdminAgentsPage />} />
          <Route path="/admin/agents/:agentId" element={<AdminAgentPage />} />
        </Routes>
      </MemoryRouter>
    )
  );
};

beforeEach(() => {
  for (const mock of Object.values(mockApi)) mock.mockReset();
  mockUser = { id: 'root', isAdmin: true, permissions: { adminAccess: true } };
  mockApi.fetchAgentChanges.mockResolvedValue({ items: [], nextCursor: null });
  mockApi.fetchProvidedAgents.mockResolvedValue([]);
  mockApi.fetchAgentHealth.mockResolvedValue({ items: [], nextCursor: null, figures: FIGURES });
  mockApi.fetchModelOutages.mockResolvedValue({ items: [], nextCursor: null });
});

test('lists every agent with its owner, state and reach', async () => {
  mockApi.fetchAllAgents.mockResolvedValue({
    items: [
      agent({
        id: `${ID}a`,
        name: 'Left behind',
        owner: { id: 'x', name: 'Greta', state: 'gone' }
      }),
      agent()
    ],
    nextCursor: null,
    counts: COUNTS
  });
  await open('/admin/agents');
  expect(screen.getByText('No agent needs attention')).toBeTruthy();
  const rows = screen.getAllByRole('row').filter(row => !row.closest('section'));
  expect(within(rows[1]).getByText('No owner')).toBeTruthy();
  expect(within(rows[2]).getByText('Shared with 1 person, 2 groups')).toBeTruthy();
  expect(within(rows[2]).getByText('Can change data · reads content from outside')).toBeTruthy();
  expect(within(rows[2]).getByText('Acts without asking')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Ticket helper' }).getAttribute('href')).toBe(
    `/admin/agents/${ID}`
  );

  await act(async () => fireEvent.click(screen.getByTestId('agents-card-withoutAsking')));
  expect(mockApi.fetchAllAgents).toHaveBeenLastCalledWith(
    expect.objectContaining({ filter: 'withoutAsking' })
  );
  expect(screen.getByTestId('agents-card-withoutAsking').getAttribute('aria-pressed')).toBe('true');
});

test('somebody who only provides agents sees no list of all agents', async () => {
  mockUser = { id: 'pat', permissions: { publishAgents: true } };
  await open('/admin/agents');
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(screen.getByText('No provided agents yet')).toBeTruthy();
  expect(mockApi.fetchAllAgents).not.toHaveBeenCalled();
});

test('withdraws the permission to act without asking after a confirmation', async () => {
  mockApi.fetchAgentOverview
    .mockResolvedValueOnce(page())
    .mockResolvedValue(page({ consent: null }));
  mockApi.withdrawAgentConsent.mockResolvedValue();
  await open(`/admin/agents/${ID}`);
  expect(screen.getByText(/Acts without asking, allowed by Ada Lovelace/)).toBeTruthy();
  fireEvent.click(screen.getByTestId('withdraw-consent'));
  expect(screen.getByText('Only its owner can allow it again.')).toBeTruthy();
  expect(mockApi.withdrawAgentConsent).not.toHaveBeenCalled();
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw permission' }))
  );
  expect(mockApi.withdrawAgentConsent).toHaveBeenCalledWith(ID);
  await waitFor(() => expect(screen.getByText(/^Asks a person before a step/)).toBeTruthy());
});

test('says so when the state after a change could not be read, and reads it again', async () => {
  mockApi.fetchAgentOverview
    .mockResolvedValueOnce(page())
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(page({ consent: null }));
  mockApi.withdrawAgentConsent.mockResolvedValue();
  await open(`/admin/agents/${ID}`);
  fireEvent.click(screen.getByTestId('withdraw-consent'));
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw permission' }))
  );
  expect(await screen.findByText('The page may show an older state.')).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
  expect(screen.getByText(/^Asks a person before a step/)).toBeTruthy();
  expect(screen.queryByText('The page may show an older state.')).toBeNull();
});

test('shows no figure of its own while the counts are missing', async () => {
  mockApi.fetchAllAgents.mockRejectedValue(new Error('offline'));
  await open('/admin/agents');
  expect(screen.getByTestId('agents-card-withoutAsking').textContent).toBe(
    '–May act without asking'
  );
});

test('shows no use of a private agent, and offers no edit', async () => {
  mockApi.fetchAgentOverview.mockResolvedValue(page({ kind: 'private', consent: null }));
  await open(`/admin/agents/${ID}`);
  expect(screen.getByText('Not shown for private agents')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Runs of this agent' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Pause agent' })).toBeTruthy();
});

test('says which agents need attention, why, and who can solve it', async () => {
  mockApi.fetchAllAgents.mockResolvedValue({ items: [], nextCursor: null, counts: COUNTS });
  const { id, name, kind, owner } = agent();
  mockApi.fetchAgentHealth.mockResolvedValue({
    items: [
      { agent: { id, name, kind }, owner, ...problem() },
      {
        agent: { id, name, kind },
        owner,
        ...problem({ kind: 'waiting', cause: 'person', solver: 'asked' })
      }
    ],
    nextCursor: null,
    figures: { ...FIGURES, needAttention: 1, privateWithProblem: 2 }
  });
  await open('/admin/agents');
  const list = within(screen.getByTestId('agents-attention'));
  expect(list.getByText('Failing repeatedly')).toBeTruthy();
  expect(list.getByText('3 failed runs in a row. The model or its provider failed.')).toBeTruthy();
  expect(list.getByText('Owner: Ada Lovelace')).toBeTruthy();
  expect(list.getByText('The person who was asked')).toBeTruthy();
  expect(
    list.getByText(
      '7 runs in progress · 1 run waits for a person · 2 private agents have a problem, and their owners were told'
    )
  ).toBeTruthy();
});

test('the page of an agent starts with its problems', async () => {
  mockApi.fetchAgentOverview.mockResolvedValue(page({ problems: [problem()] }));
  await open(`/admin/agents/${ID}`);
  const list = within(screen.getByTestId('agent-problems'));
  expect(list.getByText('Failing repeatedly')).toBeTruthy();
  expect(list.getByText(/Who can solve it: The owner/)).toBeTruthy();
});

test('shows a model outage and starts its runs again after a confirmation', async () => {
  mockApi.fetchAllAgents.mockResolvedValue({ items: [], nextCursor: null, counts: COUNTS });
  const outage = {
    id: 'out-1',
    modelId: 'm',
    modelName: 'Main model',
    startedAt: '2026-12-02T08:00:00.000Z',
    lastFailureAt: '2026-12-02T09:00:00.000Z',
    failed: 4,
    waiting: 1,
    restartable: 2,
    leftOut: { may_have_changed: 1, newer_run: 1 }
  };
  mockApi.fetchModelOutages.mockResolvedValue({ items: [outage], nextCursor: null });
  mockApi.restartModelOutage.mockResolvedValue({ started: 2, leftOut: {} });
  await open('/admin/agents');
  const panel = screen.getByTestId('model-outages');
  expect(within(panel).getByText('4 runs failed · 1 run waits and starts by itself')).toBeTruthy();
  expect(within(panel).getByText('1 may have changed something. Its owner decides.')).toBeTruthy();
  await act(async () => fireEvent.click(within(panel).getByText('Start 2 runs again')));
  expect(mockApi.restartModelOutage).not.toHaveBeenCalled();
  expect(screen.getByText('Start 2 runs on Main model again?')).toBeTruthy();
  mockApi.fetchModelOutages.mockResolvedValue({
    items: [{ ...outage, restartable: 0, leftOut: { already_restarted: 2 } }],
    nextCursor: null
  });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start again' })));
  expect(mockApi.restartModelOutage).toHaveBeenCalledWith('out-1');
  expect(within(panel).getByText('2 runs start when the model answers.')).toBeTruthy();
  expect(within(panel).getByText('Nothing to start')).toBeTruthy();
});

test('says nothing about outages when there was none', async () => {
  mockApi.fetchAllAgents.mockResolvedValue({ items: [], nextCursor: null, counts: COUNTS });
  await open('/admin/agents');
  expect(screen.queryByTestId('model-outages')).toBeNull();
});
