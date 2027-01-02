// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Provided agents: people find them apart on the Agents page, labelled
 * "Provided", and open them read-only with their own settings; Admin → Agents
 * lists them with their groups, provides one through the agent form (groups,
 * what people may change, no fixed workflow) and deletes one after saying
 * what it touches.
 */

import '@testing-library/jest-dom';
import { render, screen, act, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const AGENT_ID = 'agt_' + 'c'.repeat(32);

const API_NAMES = [
  'fetchAgents',
  'fetchAgent',
  'fetchAgentTemplates',
  'createAgent',
  'updateAgent',
  'deleteAgent',
  'fetchAgentChats',
  'fetchAgentFeed',
  'fetchAgentMemory',
  'saveAgentMemory',
  'fetchModels',
  'fetchAgentShareTargets',
  'updateAgentShares',
  'fetchAgentSettings',
  'saveAgentSettings',
  'fetchProvidedAgents',
  'fetchProvidedAgent',
  'fetchProvidedAgentGroups',
  'fetchIdentityGroups',
  'createProvidedAgent',
  'updateProvidedAgent',
  'deleteProvidedAgent',
  'pauseAgent',
  'resumeAgent',
  'fetchProvidedAgentMemory',
  'saveProvidedAgentMemory',
  'fetchScheduledTasksOfAgent'
];
const mockApi = Object.fromEntries(API_NAMES.map(name => [name, jest.fn()]));
let mockUser = { id: 'u1', isAdmin: false };
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: mockUser })
}));
jest.mock('../../../client/src/api', () => {
  const api = {};
  for (const name of API_NAMES) api[name] = (...args) => mockApi[name](...args);
  return { __esModule: true, ...api, fetchApps: () => Promise.resolve([]) };
});

jest.mock('../../../client/src/api/userIntegrationsApi', () => ({
  __esModule: true,
  fetchUserIntegrations: () => Promise.resolve([])
}));
const mockSkills = [];
const mockFlags = { workflows: false };
jest.mock('../../../client/src/api/endpoints/skills', () => ({
  __esModule: true,
  fetchSkills: () => Promise.resolve(mockSkills)
}));
jest.mock('../../../client/src/api/endpoints/projects', () => ({
  __esModule: true,
  fetchProjects: () => Promise.resolve([])
}));
const mockFetchUserWorkflows = jest.fn(() => Promise.resolve({ items: [], nextCursor: null }));
jest.mock('../../../client/src/api/endpoints/userWorkflows', () => ({
  __esModule: true,
  fetchUserWorkflows: (...args) => mockFetchUserWorkflows(...args)
}));
jest.mock('../../../client/src/api/endpoints/scheduledTasks', () => ({
  __esModule: true,
  fetchScheduledTasksOfAgent: () => Promise.resolve([])
}));
// One object, like the real hook: a new one on every render would load again and again.
const mockFlagsApi = { isEnabled: (key, fallback) => mockFlags[key] ?? fallback };
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => mockFlagsApi
}));
jest.mock('../../../client/src/pages/error/NotFound', () => ({
  __esModule: true,
  default: () => <div data-testid="not-found" />
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  return { useTranslation: () => ({ t: enT, i18n: { language: 'en' } }) };
});

jest.mock('../../../client/src/api/client', () => ({ __esModule: true, apiClient: {} }));
// The list of agents and workflows, here with the agents only.
jest.mock('../../../client/src/features/agents/hooks/useAgentsAvailable', () => ({
  __esModule: true,
  useAgentsAvailable: () => true
}));

const AgentsPage =
  require('../../../client/src/features/agents-and-workflows/pages/AgentsAndWorkflowsPage').default;
const AgentPage = require('../../../client/src/features/agents/pages/AgentPage').default;
const AdminAgentsPage = require('../../../client/src/features/admin/pages/AdminAgentsPage').default;
const AdminAgentEditorPage =
  require('../../../client/src/features/admin/pages/AdminAgentEditorPage').default;

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}</div>;
}

async function renderAt(path) {
  await act(async () => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/agents/:agentId" element={<AgentPage />} />
          <Route path="/admin/agents" element={<AdminAgentsPage />} />
          <Route path="/admin/agents/new" element={<AdminAgentEditorPage />} />
          <Route path="/admin/agents/:agentId/edit" element={<AdminAgentEditorPage />} />
          <Route path="*" element={<div />} />
        </Routes>
        <Where />
      </MemoryRouter>
    );
  });
}

const PROVIDED = {
  id: AGENT_ID,
  name: 'Sales helper',
  goal: 'Answer questions about our offers',
  description: '',
  instructions: '',
  model: 'house-model',
  tools: {},
  skills: false,
  version: 2,
  access: 'provided',
  provided: true,
  runsAs: 'user',
  canEdit: false,
  canShare: false,
  userSettableFields: ['model'],
  owner: { id: '__provided__', name: 'Provided' },
  activity: { lastActivityAt: null, openItems: 0, needsYou: 0 }
};

beforeEach(() => {
  mockUser = { id: 'u1', isAdmin: false };
  for (const fn of Object.values(mockApi)) fn.mockReset();
  mockApi.fetchIdentityGroups.mockResolvedValue({
    groups: [{ id: 'robots', name: 'Robots' }],
    usageLimitDefaults: { day: 2000000, week: -1, month: 20000000 }
  });
  mockFetchUserWorkflows.mockClear();
  mockApi.fetchModels.mockResolvedValue([
    { id: 'house-model', name: 'House model' },
    { id: 'fast-model', name: 'Fast model' }
  ]);
  mockApi.fetchAgentTemplates.mockResolvedValue([]);
  mockApi.fetchAgentFeed.mockResolvedValue({ items: [], nextCursor: null });
  mockApi.fetchAgentChats.mockResolvedValue({ items: [], nextCursor: null });
  mockApi.fetchAgentSettings.mockResolvedValue({ userSettableFields: ['model'], values: {} });
  mockApi.fetchProvidedAgentGroups.mockResolvedValue([
    { id: 'sales', name: 'Sales' },
    { id: 'users', name: 'Users' }
  ]);
});

describe('the skills of a provided agent', () => {
  afterEach(() => {
    mockSkills.length = 0;
    delete mockFlags.skills;
  });

  it('are offered without the ones only some people have', async () => {
    mockFlags.skills = true;
    mockSkills.push(
      { id: 'brand-voice', name: 'brand-voice', scope: 'global' },
      { id: 'usk_1', name: 'my-notes', scope: 'mine' },
      { id: 'usk_2', name: 'their-notes', scope: 'shared' }
    );
    await renderAt('/admin/agents/new');
    fireEvent.click(screen.getByRole('button', { name: 'Add skill' }));
    const options = within(screen.getByTestId('agent-skills')).getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent('brand-voice');
  });
});

describe('a provided agent for the people who use it', () => {
  it('is listed apart as "Provided" and runs as the person', async () => {
    mockApi.fetchAgents.mockResolvedValue({ items: [PROVIDED], limits: { maxAgentsPerUser: 0 } });
    await renderAt('/agents');
    const region = screen.getByRole('region', { name: 'Provided for you' });
    const card = within(region).getByRole('listitem');
    expect(card).toHaveTextContent('Provided');
    expect(card).toHaveTextContent('Runs as you');
    expect(screen.queryByTestId('workflows-group-yours')).not.toBeInTheDocument();
  });

  it("opens read-only and saves the person's own model", async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...PROVIDED });
    mockApi.saveAgentSettings.mockResolvedValue({
      userSettableFields: ['model'],
      values: { model: 'fast-model' }
    });
    await renderAt(`/agents/${AGENT_ID}`);
    expect(screen.getByTestId('agent-provided')).toHaveTextContent('Provided');
    expect(screen.getByTestId('agent-member-note')).toHaveTextContent(
      'Only an admin can change it'
    );
    expect(screen.queryByRole('link', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();

    const settings = screen.getByTestId('agent-user-settings');
    const select = within(settings).getByLabelText('Model');
    expect(
      within(select).getByRole('option', { name: "The agent's model (House model)" })
    ).toBeInTheDocument();
    await act(async () => fireEvent.change(select, { target: { value: 'fast-model' } }));
    await act(async () =>
      fireEvent.click(within(settings).getByRole('button', { name: 'Save my settings' }))
    );
    expect(mockApi.saveAgentSettings).toHaveBeenCalledWith(AGENT_ID, { model: 'fast-model' });
  });

  it('leaves skills to the agent unless the person changed them', async () => {
    const agent = { ...PROVIDED, userSettableFields: ['model', 'skills'] };
    mockApi.fetchAgent.mockResolvedValue(agent);
    mockApi.fetchAgentSettings.mockResolvedValue({
      userSettableFields: ['model', 'skills'],
      values: {}
    });
    mockApi.saveAgentSettings.mockResolvedValue({ userSettableFields: [], values: {} });
    await renderAt(`/agents/${AGENT_ID}`);
    const settings = screen.getByTestId('agent-user-settings');
    await act(async () =>
      fireEvent.change(within(settings).getByLabelText('Model'), {
        target: { value: 'fast-model' }
      })
    );
    await act(async () =>
      fireEvent.click(within(settings).getByRole('button', { name: 'Save my settings' }))
    );
    expect(mockApi.saveAgentSettings).toHaveBeenLastCalledWith(AGENT_ID, { model: 'fast-model' });
    await act(async () => fireEvent.click(within(settings).getByRole('switch')));
    await act(async () =>
      fireEvent.click(within(settings).getByRole('button', { name: 'Save my settings' }))
    );
    expect(mockApi.saveAgentSettings).toHaveBeenLastCalledWith(AGENT_ID, {
      model: 'fast-model',
      skills: true
    });
  });

  it('shows no settings when the publisher left nothing open', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...PROVIDED, userSettableFields: [] });
    await renderAt(`/agents/${AGENT_ID}`);
    expect(screen.queryByTestId('agent-user-settings')).not.toBeInTheDocument();
  });
});

/** Adds a group in a groups field of the form. */
function addGroup(field, name) {
  fireEvent.click(within(field).getByRole('button', { name: 'Add group' }));
  fireEvent.click(within(field).getByRole('option', { name }));
}

describe('Admin → Agents', () => {
  it('lists provided agents with their groups and what people may change', async () => {
    mockApi.fetchProvidedAgents.mockResolvedValue([
      { ...PROVIDED, access: { groups: [{ id: 'sales', name: 'Sales' }] } }
    ]);
    await renderAt('/admin/agents?tab=provided');
    const row = screen.getByTestId('provided-agent-row');
    expect(row).toHaveTextContent('Sales helper');
    expect(row).toHaveTextContent('For: Sales');
    expect(row).toHaveTextContent('People may change: Model');
    expect(within(row).getByRole('link', { name: 'Edit Sales helper' })).toHaveAttribute(
      'href',
      `/admin/agents/${AGENT_ID}/edit`
    );
  });

  it('invites to provide the first agent', async () => {
    mockApi.fetchProvidedAgents.mockResolvedValue([]);
    await renderAt('/admin/agents?tab=provided');
    expect(screen.getByText('No provided agents yet')).toBeInTheDocument();
  });

  it('says what a delete touches before it deletes', async () => {
    mockApi.fetchProvidedAgents.mockResolvedValue([
      { ...PROVIDED, access: { groups: [{ id: 'sales', name: 'Sales' }] } }
    ]);
    mockApi.fetchProvidedAgent.mockResolvedValue({
      ...PROVIDED,
      counts: { people: 3, chats: 5, tasks: 1 }
    });
    mockApi.deleteProvidedAgent.mockResolvedValue();
    await renderAt('/admin/agents?tab=provided');
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Delete Sales helper' }))
    );
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('The chats of 3 people stay in their chat history.');
    expect(dialog).toHaveTextContent('1 scheduled task of this agent is paused.');
    await act(async () =>
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete agent' }))
    );
    expect(mockApi.deleteProvidedAgent).toHaveBeenCalledWith(AGENT_ID);
    expect(screen.queryByTestId('provided-agent-row')).not.toBeInTheDocument();
  });

  it('pauses an agent only with a reason, and resumes it', async () => {
    mockUser = { id: 'u1', isAdmin: true };
    const paused = {
      pausedAt: '2026-12-23T09:30:00.000Z',
      pausedBy: 'Ada Admin',
      reason: 'Wrong prices'
    };
    mockApi.fetchProvidedAgents.mockResolvedValueOnce([PROVIDED]);
    mockApi.fetchProvidedAgents.mockResolvedValue([{ ...PROVIDED, paused }]);
    mockApi.pauseAgent.mockResolvedValue();
    mockApi.resumeAgent.mockResolvedValue();
    await renderAt('/admin/agents?tab=provided');
    fireEvent.click(screen.getByRole('button', { name: 'Pause Sales helper' }));
    const confirm = screen.getByRole('button', { name: 'Pause agent' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: ' Wrong prices ' } });
    fireEvent.click(screen.getByLabelText(/Also stop what it is doing now/));
    await act(async () => fireEvent.click(confirm));
    expect(mockApi.pauseAgent).toHaveBeenCalledWith(AGENT_ID, {
      reason: 'Wrong prices',
      stopRunningRuns: true
    });
    expect(screen.queryByTestId('pause-agent-dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('agent-pause-reason')).toHaveTextContent('Paused by Ada Admin');
    expect(screen.getByTestId('agent-pause-reason')).toHaveTextContent('Wrong prices');

    fireEvent.click(screen.getByRole('button', { name: 'Resume Sales helper' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Resume agent' })));
    expect(mockApi.resumeAgent).toHaveBeenCalledWith(AGENT_ID);
    expect(screen.queryByTestId('agent-pause-reason')).not.toBeInTheDocument();
  });

  it('offers a publisher who is no admin no stop of running work', async () => {
    mockApi.fetchProvidedAgents.mockResolvedValue([PROVIDED]);
    await renderAt('/admin/agents?tab=provided');
    fireEvent.click(screen.getByRole('button', { name: 'Pause Sales helper' }));
    expect(screen.getByLabelText('Reason')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Also stop/)).not.toBeInTheDocument();
  });

  it('tells the people who use a paused agent why, and starts nothing', async () => {
    const paused = { pausedAt: '2026-12-23T09:30:00.000Z', reason: 'Wrong prices' };
    mockApi.fetchAgent.mockResolvedValue({ ...PROVIDED, paused });
    await renderAt(`/agents/${AGENT_ID}`);
    expect(screen.getByTestId('agent-paused')).toHaveTextContent('Wrong prices');
    const start = screen.getByRole('button', { name: 'New chat' });
    expect(start).toBeDisabled();
    fireEvent.submit(start.closest('form'));
    expect(screen.getByTestId('where')).toHaveTextContent(`/agents/${AGENT_ID}`);
    expect(screen.getByTestId('where')).not.toHaveTextContent('chats');
  });

  it('provides an agent to groups with the fields people may change, and offers no workflow', async () => {
    mockApi.createProvidedAgent.mockResolvedValue({ ...PROVIDED });
    mockApi.fetchProvidedAgents.mockResolvedValue([]);
    await renderAt('/admin/agents/new');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Provide an agent');
    expect(screen.getByText(/Runs as the person who uses it/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Follow a workflow')).not.toBeInTheDocument();
    expect(mockFetchUserWorkflows).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Sales helper' } });
      fireEvent.change(screen.getByLabelText(/^Goal/), {
        target: { value: 'Answer questions about our offers' }
      });
    });
    const groups = screen.getByTestId('provided-agent-groups');
    addGroup(groups, 'Sales');
    const open = screen.getByTestId('provided-agent-open-fields');
    await act(async () => fireEvent.click(within(open).getByRole('switch', { name: 'Model' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    expect(mockApi.createProvidedAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Sales helper',
        access: { groups: ['sales'] },
        userSettableFields: ['model']
      })
    );
    expect(mockApi.createAgent).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent('/admin/agents');
  });
  it('keeps the memory everyone reads under Admin → Agents once it is shared', async () => {
    mockApi.fetchProvidedAgent.mockResolvedValue({ ...PROVIDED, memoryScope: 'shared' });
    mockApi.fetchProvidedAgentGroups.mockResolvedValue([]);
    mockApi.fetchProvidedAgentMemory.mockResolvedValue({
      body: 'Offers are valid for 30 days.',
      version: 1,
      scope: 'shared',
      editable: true
    });
    mockApi.saveProvidedAgentMemory.mockResolvedValue({
      body: 'Offers are valid for 60 days.',
      version: 2,
      scope: 'shared',
      editable: true
    });
    await renderAt(`/admin/agents/${AGENT_ID}/edit`);
    const group = screen.getByRole('group', { name: 'Memory' });
    expect(within(group).getByRole('radio', { name: 'Shared by everyone' })).toBeChecked();
    const memory = screen.getByTestId('provided-agent-memory');
    const box = within(memory).getByRole('textbox', { name: 'Memory' });
    expect(box).toHaveValue('Offers are valid for 30 days.');
    fireEvent.change(box, { target: { value: 'Offers are valid for 60 days.' } });
    await act(async () =>
      fireEvent.click(within(memory).getByRole('button', { name: 'Save memory' }))
    );
    expect(mockApi.saveProvidedAgentMemory).toHaveBeenCalledWith(
      AGENT_ID,
      'Offers are valid for 60 days.',
      1,
      'shared'
    );
    expect(mockApi.saveAgentMemory).not.toHaveBeenCalled();
  });

  it('offers no identity to a publisher who is no admin', async () => {
    mockApi.fetchProvidedAgents.mockResolvedValue([]);
    await renderAt('/admin/agents/new');
    expect(screen.queryByTestId('provided-agent-identity')).not.toBeInTheDocument();
    expect(mockApi.fetchIdentityGroups).not.toHaveBeenCalled();
  });

  it('lets an admin give the agent its own identity, limits and readers', async () => {
    mockUser = { id: 'admin', isAdmin: true };
    mockApi.createProvidedAgent.mockResolvedValue({ ...PROVIDED });
    mockApi.fetchProvidedAgents.mockResolvedValue([]);
    await renderAt('/admin/agents/new');
    const section = screen.getByTestId('provided-agent-identity');
    expect(within(section).queryByTestId('identity-groups')).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Night watch' } });
      fireEvent.change(screen.getByLabelText(/^Goal/), { target: { value: 'Check reports' } });
      fireEvent.click(within(section).getByTestId('identity-own'));
    });
    // No group of its identity yet: the save is refused with the reason.
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    expect(mockApi.createProvidedAgent).not.toHaveBeenCalled();
    expect(within(section).getByText('Choose at least one group.')).toBeInTheDocument();
    expect(within(section).getByPlaceholderText('Default: 2,000,000 tokens')).toBeInTheDocument();

    const groups = within(section).getByTestId('identity-groups');
    const readers = within(section).getByTestId('identity-chat-access');
    await act(async () => {
      fireEvent.change(within(section).getByLabelText('Tokens per day'), {
        target: { value: '5000' }
      });
      fireEvent.change(within(readers).getByLabelText(/^People/), {
        target: { value: 'rita, tim' }
      });
    });
    addGroup(groups, 'Robots');
    addGroup(within(readers).getByTestId('identity-chat-groups'), 'Sales');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    expect(mockApi.createProvidedAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        identity: { mode: 'own', groups: ['robots'], usageLimits: { day: 5000 } },
        chatAccess: { users: ['rita', 'tim'], groups: ['sales'] }
      })
    );
  });

  it('takes the identity away when an admin switches back to the person', async () => {
    mockUser = { id: 'admin', isAdmin: true };
    mockApi.fetchProvidedAgent.mockResolvedValue({
      ...PROVIDED,
      runsAs: 'agent',
      identity: { mode: 'own', groups: ['robots'], usageLimits: {}, ownUsageLimits: {} },
      chatAccess: { users: ['rita'], groups: [] }
    });
    mockApi.updateProvidedAgent.mockResolvedValue({ ...PROVIDED });
    await renderAt(`/admin/agents/${AGENT_ID}/edit`);
    const section = screen.getByTestId('provided-agent-identity');
    expect(within(section).getByLabelText(/^People/)).toHaveValue('rita');
    // The identity's memory, with its notes, is kept here too.
    expect(screen.getByTestId('provided-agent-memory')).toHaveTextContent(
      'Memory of the agent’s own identity'
    );
    await act(async () => fireEvent.click(within(section).getByTestId('identity-user')));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    expect(mockApi.updateProvidedAgent).toHaveBeenCalledWith(
      AGENT_ID,
      expect.objectContaining({ identity: null }),
      PROVIDED.version
    );
  });
});

describe('the chats of an agent with its own identity', () => {
  it('shows a reader the chats labelled, and offers no new chat', async () => {
    mockApi.fetchAgent.mockResolvedValue({
      ...PROVIDED,
      access: 'chatAccess',
      provided: true,
      userSettableFields: [],
      hasOwnIdentity: true
    });
    mockApi.fetchAgentChats.mockResolvedValue({
      items: [
        {
          chatId: 'chat-1',
          title: 'Morning run',
          kind: 'scheduled',
          runsAs: 'agent',
          activityAt: new Date().toISOString(),
          openItems: []
        }
      ],
      nextCursor: null
    });
    await renderAt(`/agents/${AGENT_ID}`);
    expect(screen.getByTestId('agent-own-identity')).toHaveTextContent(
      'Scheduled tasks run as its own identity'
    );
    expect(screen.getByTestId('agent-member-note')).toHaveTextContent(/read the chats/);
    expect(screen.queryByRole('button', { name: /New chat/ })).not.toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: /Chats/ })));
    expect(await screen.findByTestId('agent-chat-runs-as-agent')).toHaveTextContent(
      'Runs as its own identity'
    );
  });
});
