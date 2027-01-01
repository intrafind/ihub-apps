// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import {
  catalogEntries,
  catalogSections
} from '../../../client/src/features/agents-and-workflows/utils/catalog';

/**
 * The page that lists agents and workflows together: its sections, the filter
 * and its address, what "New" offers, and what is left when one is off.
 */

const mockFlags = {};
const mockFlagsApi = { isEnabled: (key, fallback) => mockFlags[key] ?? fallback };
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => mockFlagsApi
}));
let mockUser;
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  __esModule: true,
  useAuth: () => ({ user: mockUser, isAuthenticated: true, isLoading: false })
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  __esModule: true,
  usePlatformConfig: () => ({ platformConfig: {}, isLoading: false })
}));
const mockApi = {
  fetchApps: jest.fn(),
  fetchAgents: jest.fn(),
  fetchAgentTemplates: jest.fn(),
  fetchUserWorkflowSettings: jest.fn(),
  fetchUserWorkflows: jest.fn(),
  fetchUserWorkflow: jest.fn(),
  duplicateUserWorkflow: jest.fn(),
  deleteUserWorkflow: jest.fn()
};
jest.mock('../../../client/src/api', () => {
  const api = {};
  for (const name of [
    'fetchApps',
    'fetchAgents',
    'fetchAgentTemplates',
    'fetchUserWorkflowSettings',
    'fetchUserWorkflows',
    'fetchUserWorkflow',
    'duplicateUserWorkflow',
    'deleteUserWorkflow'
  ]) {
    api[name] = (...args) => mockApi[name](...args);
  }
  return { __esModule: true, ...api };
});
const mockGet = jest.fn();
jest.mock('../../../client/src/api/client', () => ({
  __esModule: true,
  apiClient: { get: (...args) => mockGet(...args), post: jest.fn() }
}));
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => mockAnnounce
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
for (const path of [
  'components/StartWorkflowModal',
  'components/UserWorkflowShareDialog',
  'pages/MyExecutionsTab'
]) {
  jest.doMock(`../../../client/src/features/workflows/${path}`, () => ({
    __esModule: true,
    default: ({ workflow, isOpen = true, onStarted }) =>
      isOpen ? (
        <div data-testid={path} onClick={() => onStarted?.({ inputs: { topic: 'Rivers' } })}>
          {workflow?.id}
        </div>
      ) : null
  }));
}
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const value = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => value };
});

const { readChatId } = require('../../../client/src/utils/chatId');
const { consumePendingChatStart } = require('../../../client/src/features/chat/startChatHandoff');
const Page =
  require('../../../client/src/features/agents-and-workflows/pages/AgentsAndWorkflowsPage').default;

const agent = (id, name, extra = {}) => ({
  id,
  name,
  goal: `Goal of ${name}`,
  access: 'owner',
  runsAs: 'owner',
  shares: [],
  activity: { lastActivityAt: null, openItems: 0, needsYou: 0 },
  ...extra
});
const personal = (id, name, extra = {}) => ({
  id,
  name: { en: name },
  scope: 'mine',
  stepCount: 3,
  shares: [],
  permissions: { canView: true, canRun: true, canEdit: true, canDelete: true, canDuplicate: true },
  ...extra
});
const provided = (id, name) => ({
  id,
  name: { en: name },
  description: { en: `About ${name}` },
  steps: [{ id: 'start', kind: 'start', inputs: {} }]
});

let agents;
let personals;
let workflows;

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname + location.search}</div>;
}

async function renderAt(path) {
  await act(async () => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/agents" element={<Page />} />
          <Route path="/workflows" element={<Page />} />
          <Route path="/workflows/runs" element={<Page />} />
          <Route path="*" element={<div />} />
        </Routes>
        <Where />
      </MemoryRouter>
    );
  });
}

const group = id => screen.queryByTestId(`workflows-group-${id}`);
const cardsOf = id =>
  [...group(id).querySelectorAll('.app-card-name')].map(name => name.textContent);

beforeEach(() => {
  localStorage.clear();
  mockUser = { id: 'u1', permissions: { agents: true } };
  for (const key of Object.keys(mockFlags)) delete mockFlags[key];
  Object.assign(mockFlags, { agents: true, workflows: true, userWorkflows: true });
  for (const fn of Object.values(mockApi)) fn.mockReset();
  mockAnnounce.mockReset();
  agents = [
    agent('agt_1', 'Weekly report'),
    agent('agt_2', 'Contract watcher', {
      access: 'use',
      ownerName: 'Carol',
      activity: { lastActivityAt: null, openItems: 0, needsYou: 0 }
    })
  ];
  personals = [personal('uwf_1', 'My digest')];
  workflows = [provided('brief', 'Team brief')];
  mockApi.fetchApps.mockResolvedValue([]);
  mockApi.fetchAgents.mockImplementation(async () => ({
    items: agents,
    limits: { maxAgentsPerUser: 0 }
  }));
  mockApi.fetchAgentTemplates.mockResolvedValue([]);
  mockApi.fetchUserWorkflowSettings.mockResolvedValue({ canCreate: true });
  mockApi.fetchUserWorkflows.mockImplementation(async () => ({
    items: personals,
    nextCursor: null
  }));
  mockApi.fetchUserWorkflow.mockImplementation(async id => ({ workflow: { id } }));
  mockGet.mockReset();
  mockGet.mockImplementation(async url => ({
    data: { items: url === '/workflows' ? workflows : [{ status: 'running' }] }
  }));
});

describe('the sections', () => {
  const list = () => catalogEntries({ agents, personal: personals, workflows }, 'en');
  const sections = options =>
    catalogSections(list(), {
      show: 'all',
      query: '',
      favorites: [],
      recentIds: [],
      language: 'en',
      ...options
    }).map(section => [section.id, section.entries.map(entry => entry.id)]);

  it('sort by whose it is', () => {
    expect(sections()).toEqual([
      ['yours', ['uwf_1', 'agt_1']],
      ['shared', ['agt_2']],
      ['provided', ['brief']]
    ]);
  });

  it('put favorites, then recently used that are no favorite, on top', () => {
    expect(
      sections({ favorites: ['brief'], recentIds: ['brief', 'agt_1', 'gone'] }).slice(0, 2)
    ).toEqual([
      ['favorites', ['brief']],
      ['recent', ['agt_1']]
    ]);
  });

  it('start with the agents that need the person', () => {
    agents[0].activity.needsYou = 1;
    expect(sections()[0]).toEqual(['yours', ['agt_1', 'uwf_1']]);
  });

  it('become the matches while searching: every word, any case, also with none', () => {
    expect(sections({ query: 'GOAL report' })).toEqual([['matches', ['agt_1']]]);
    expect(sections({ query: 'nothing' })).toEqual([['matches', []]]);
  });

  it('hold only what the filter shows', () => {
    expect(sections({ show: 'agents' })).toEqual([
      ['yours', ['agt_1']],
      ['shared', ['agt_2']]
    ]);
  });

  it('count agents the organization provides, and own ones of an own identity, as provided', () => {
    agents = [agent('a', 'A', { access: 'provided' }), agent('b', 'B', { access: 'chatAccess' })];
    expect(sections({ show: 'agents' })).toEqual([['provided', ['a', 'b']]]);
  });
});

describe('the page', () => {
  it('lists agents and workflows together and says which is which', async () => {
    await renderAt('/workflows');
    expect(
      screen.getByRole('heading', { level: 1, name: 'Agents and workflows' })
    ).toBeInTheDocument();
    expect(cardsOf('yours')).toEqual(['My digest', 'Weekly report']);
    expect(cardsOf('shared')).toEqual(['Contract watcher']);
    expect(cardsOf('provided')).toEqual(['Team brief']);
    expect(within(group('shared')).getByText(/^Agent/)).toBeInTheDocument();
    expect(within(group('provided')).getByText('Workflow')).toBeInTheDocument();
  });

  it('keeps the filter in the address, and /agents starts on the agents', async () => {
    await renderAt('/agents');
    expect(screen.getByRole('button', { name: 'Agents' })).toHaveAttribute('aria-pressed', 'true');
    expect(group('provided')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/agents?show=all');
    expect(group('provided')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Agents' }));
    expect(screen.getByTestId('where').textContent).toBe('/agents');
  });

  it('opens on the filter of the address and ignores one it does not know', async () => {
    await renderAt('/workflows?show=workflows');
    expect(group('shared')).toBeNull();
    expect(screen.getByRole('button', { name: 'Workflows' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('says how many match a search', async () => {
    jest.useFakeTimers();
    try {
      await renderAt('/workflows');
      fireEvent.change(screen.getByTestId('workflows-search'), { target: { value: 'brief' } });
      expect(cardsOf('matches')).toEqual(['Team brief']);
      act(() => jest.advanceTimersByTime(700));
      expect(mockAnnounce).toHaveBeenCalledWith('1 found');
    } finally {
      jest.useRealTimers();
    }
  });

  it('runs a personal workflow and starts a provided one from their cards', async () => {
    await renderAt('/workflows');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'My digest' })));
    expect(screen.getByTestId('components/StartWorkflowModal')).toHaveTextContent('uwf_1');
  });

  it('opens a new chat with the form, not the chat this tab holds for the app', async () => {
    mockApi.fetchApps.mockResolvedValue([{ id: 'legal', name: 'Legal', workflows: ['x'] }]);
    sessionStorage.setItem('ai_hub_chat_id_legal', 'chat-old');
    await renderAt('/workflows');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'My digest' })));
    await act(async () => fireEvent.click(screen.getByTestId('components/StartWorkflowModal')));
    expect(screen.getByTestId('where')).toHaveTextContent('/apps/legal');
    expect(readChatId('legal')).not.toBe('chat-old');
    expect(consumePendingChatStart('legal').workflow).toBeTruthy();
  });

  it('remembers an opened agent as recently used', async () => {
    await renderAt('/workflows');
    fireEvent.click(screen.getByRole('link', { name: 'Weekly report' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/agents/agt_1');
    expect(JSON.stringify({ ...localStorage })).toContain('agt_1');
  });

  it('shows the runs on their own tab, with the number still running', async () => {
    await renderAt('/workflows/runs');
    expect(screen.getByTestId('pages/MyExecutionsTab')).toBeInTheDocument();
    const tab = screen.getByRole('link', { name: /Workflow runs/ });
    expect(tab).toHaveAttribute('aria-current', 'page');
    expect(tab).toHaveTextContent('1');
    expect(mockApi.fetchUserWorkflows).not.toHaveBeenCalled();
  });

  it('names the part that failed to load and keeps the rest', async () => {
    mockApi.fetchAgents.mockRejectedValue(new Error('down'));
    await renderAt('/workflows');
    expect(screen.getByText(/down/)).toBeInTheDocument();
    expect(cardsOf('provided')).toEqual(['Team brief']);
    mockApi.fetchAgents.mockResolvedValue({ items: agents, limits: { maxAgentsPerUser: 0 } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
    await waitFor(() => expect(cardsOf('shared')).toEqual(['Contract watcher']));
  });
});

describe('what "New" offers', () => {
  it('an agent and a workflow, for an admin also one for the organization', async () => {
    mockUser.permissions.adminAccess = true;
    await renderAt('/workflows');
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'New agent',
      'New workflow',
      'New workflow for your organization'
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'New workflow' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/workflows/mine/new');
  });

  it('one link when there is only one thing to create, none without a right', async () => {
    mockFlags.agents = false;
    await renderAt('/workflows');
    expect(screen.getByRole('link', { name: 'New workflow' })).toHaveAttribute(
      'href',
      '/workflows/mine/new'
    );
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull();
  });
});

describe('with one of the two off', () => {
  it('workflows only: no agents are asked for, no filter, the title says Workflows', async () => {
    mockFlags.agents = false;
    await renderAt('/workflows');
    expect(screen.getByRole('heading', { level: 1, name: 'Workflows' })).toBeInTheDocument();
    expect(mockApi.fetchAgents).not.toHaveBeenCalled();
    expect(screen.queryByTestId('show-all')).toBeNull();
    // Nothing to tell apart, so the cards do not repeat the word.
    expect(within(group('provided')).queryByText('Workflow')).toBeNull();
  });

  it('agents only: no workflows are asked for, no tabs, the title says Agents', async () => {
    mockFlags.workflows = false;
    await renderAt('/agents');
    expect(screen.getByRole('heading', { level: 1, name: 'Agents' })).toBeInTheDocument();
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockApi.fetchUserWorkflowSettings).not.toHaveBeenCalled();
    expect(screen.queryByTestId('workflows-tab-runs')).toBeNull();
  });
});

describe('with nothing to show', () => {
  beforeEach(() => {
    agents = [];
    personals = [];
    workflows = [];
  });

  it('explains both and offers to create', async () => {
    await renderAt('/workflows');
    expect(
      screen.getByRole('heading', { name: 'No agents or workflows of your own yet' })
    ).toBeInTheDocument();
  });

  it('tells someone who may create nothing whom to ask', async () => {
    mockFlags.agents = false;
    mockApi.fetchUserWorkflowSettings.mockRejectedValue(new Error('403'));
    await renderAt('/workflows');
    expect(screen.getByRole('heading', { name: 'No workflows available yet' })).toBeInTheDocument();
  });
});
