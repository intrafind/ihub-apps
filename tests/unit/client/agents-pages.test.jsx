// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Agents pages (feature `agents`): the list says of each agent that it
 * runs as the person, when it last worked, what is open and what waits; the
 * form requires a name and a goal and sends a change against the version it
 * was made on; the page of an agent keeps its tab in the address, shows what
 * needs the person, starts a chat with a task, and deletes only after the
 * name was typed. Agents shared with the person are listed apart and open
 * read-only; the owner shares from the agent's page.
 */

import '@testing-library/jest-dom';
import { render, screen, act, fireEvent, within, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const AGENT_ID = 'agt_' + 'b'.repeat(32);

const mockApi = {
  fetchAgents: jest.fn(),
  fetchAgentTemplates: jest.fn(() => Promise.resolve([])),
  fetchAgent: jest.fn(),
  createAgent: jest.fn(),
  updateAgent: jest.fn(),
  deleteAgent: jest.fn(),
  fetchAgentChats: jest.fn(),
  fetchAgentFeed: jest.fn(),
  fetchAgentMemory: jest.fn(),
  saveAgentMemory: jest.fn(),
  saveAgentNotes: jest.fn(),
  approveAgentNotes: jest.fn(),
  rejectAgentNotes: jest.fn(),
  fetchModels: jest.fn(),
  fetchAgentShareTargets: jest.fn(),
  updateAgentShares: jest.fn(),
  handOverAgent: jest.fn()
};
let mockUser = { id: 'u1', isAdmin: false };
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: mockUser })
}));
jest.mock('../../../client/src/api', () => {
  const api = {};
  for (const name of [
    'fetchAgents',
    'fetchAgentTemplates',
    'fetchAgent',
    'handOverAgent',
    'createAgent',
    'updateAgent',
    'deleteAgent',
    'fetchAgentChats',
    'fetchAgentFeed',
    'fetchAgentMemory',
    'saveAgentMemory',
    'saveAgentNotes',
    'approveAgentNotes',
    'rejectAgentNotes',
    'fetchModels',
    'fetchAgentShareTargets',
    'updateAgentShares'
  ]) {
    api[name] = (...args) => mockApi[name](...args);
  }
  return { __esModule: true, ...api, fetchApps: () => Promise.resolve([]) };
});

const mockFetchUserIntegrations = jest.fn(() => Promise.resolve([]));
jest.mock('../../../client/src/api/userIntegrationsApi', () => ({
  __esModule: true,
  fetchUserIntegrations: (...args) => mockFetchUserIntegrations(...args)
}));
const mockFetchProjects = jest.fn(() => Promise.resolve([]));
jest.mock('../../../client/src/api/endpoints/projects', () => ({
  __esModule: true,
  fetchProjects: (...args) => mockFetchProjects(...args)
}));

const mockFetchSkills = jest.fn(() => Promise.resolve([]));
jest.mock('../../../client/src/api/endpoints/skills', () => ({
  __esModule: true,
  fetchSkills: (...args) => mockFetchSkills(...args)
}));

const mockFetchUserWorkflows = jest.fn();
jest.mock('../../../client/src/api/endpoints/userWorkflows', () => ({
  __esModule: true,
  fetchUserWorkflows: (...args) => mockFetchUserWorkflows(...args)
}));

// The flags the pages read; a test turns one on.
const mockFlags = {};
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

const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  AnnouncerProvider: ({ children }) => children,
  useAnnounce: () => mockAnnounce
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
const AgentEditorPage =
  require('../../../client/src/features/agents/pages/AgentEditorPage').default;
const { afterLessonApplied } = require('../../../client/src/features/agents/pages/AgentEditorPage');
const AgentPage = require('../../../client/src/features/agents/pages/AgentPage').default;

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname + location.search}</div>;
}

async function renderAt(path) {
  await act(async () => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/agents/new" element={<AgentEditorPage />} />
          <Route path="/agents/:agentId" element={<AgentPage />} />
          <Route path="/agents/:agentId/edit" element={<AgentEditorPage />} />
          <Route path="*" element={<div />} />
        </Routes>
        <Where />
      </MemoryRouter>
    );
  });
}

/** Opens the searchable list behind a button of the form and returns its panel. */
function openPicker(name) {
  fireEvent.click(screen.getByRole('button', { name }));
  return screen.getByRole('listbox').parentElement;
}

const AGENT = {
  id: AGENT_ID,
  name: 'Weekly report',
  goal: 'Summarise my week every Friday',
  description: 'My Friday report',
  instructions: '',
  model: null,
  tools: { integrations: [{ id: 'jira' }] },
  version: 3,
  runsAs: 'owner',
  counts: { chats: 2, scheduledRuns: 0, memory: 1 }
};

beforeEach(() => {
  for (const key of Object.keys(mockFlags)) delete mockFlags[key];
  for (const fn of Object.values(mockApi)) fn.mockReset();
  mockFlags.workflows = false;
  mockFlags.subAgents = false;
  mockApi.fetchModels.mockResolvedValue([{ id: 'house-model', name: 'House model' }]);
  mockApi.fetchAgentTemplates.mockResolvedValue([]);
  mockApi.fetchAgentFeed.mockResolvedValue({ items: [], nextCursor: null });
  mockApi.fetchAgentChats.mockResolvedValue({ items: [], nextCursor: null });
  mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
  mockFetchUserIntegrations.mockReset();
  mockFetchUserIntegrations.mockResolvedValue([]);
  mockFetchProjects.mockReset();
  mockFetchProjects.mockResolvedValue([]);
  mockFetchUserWorkflows.mockReset();
  mockFetchUserWorkflows.mockResolvedValue({
    items: [
      {
        id: 'uwf_aaaaaaaaaaaaaaaaaaaaaaaa',
        name: { en: 'Ticket digest' },
        revision: 4,
        permissions: { canRun: true }
      }
    ],
    nextCursor: null
  });
});

describe('the list of agents', () => {
  it('shows each agent with "Runs as you", its last work, open items and what waits', async () => {
    mockApi.fetchAgents.mockResolvedValue({
      items: [
        {
          ...AGENT,
          activity: { lastActivityAt: new Date().toISOString(), openItems: 3, needsYou: 1 }
        }
      ],
      limits: { maxAgentsPerUser: 0 }
    });
    await renderAt('/agents');
    const card = within(screen.getByTestId('workflows-group-yours')).getByRole('listitem');
    expect(within(card).getByRole('link', { name: 'Weekly report' })).toHaveAttribute(
      'href',
      `/agents/${AGENT_ID}`
    );
    expect(card).toHaveTextContent('Runs as you');
    expect(card).toHaveTextContent('3 open items');
    expect(card).toHaveTextContent('1 chat needs you');
    expect(screen.getByRole('link', { name: 'New agent' })).toHaveAttribute('href', '/agents/new');
    // The cards' headings sit under a level-2 heading, not straight under the page title.
    expect(screen.getByRole('heading', { level: 2, name: 'Yours' })).toBeInTheDocument();
  });

  it('invites to create the first agent when there is none', async () => {
    mockApi.fetchAgents.mockResolvedValue({ items: [], limits: { maxAgentsPerUser: 0 } });
    await renderAt('/agents');
    expect(screen.getByRole('heading', { name: 'No agents yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New agent' })).toBeInTheDocument();
  });

  it('offers the planning assistant on the empty list when planned mode is on', async () => {
    mockFlags.agentPlannedMode = true;
    mockApi.fetchAgents.mockResolvedValue({ items: [], limits: { maxAgentsPerUser: 0 } });
    await renderAt('/agents');
    expect(
      screen.getByRole('link', { name: /start from the template .Planning assistant/ })
    ).toHaveAttribute('href', '/agents/new?template=planning-assistant');
  });

  it('says when the limit is reached and does not offer a new agent', async () => {
    mockApi.fetchAgents.mockResolvedValue({
      items: [{ ...AGENT, activity: { lastActivityAt: null, openItems: 0, needsYou: 0 } }],
      limits: { maxAgentsPerUser: 1 }
    });
    await renderAt('/agents');
    expect(screen.queryByRole('link', { name: 'New agent' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New agent' })).toBeDisabled();
    expect(screen.getAllByText(/the most you can have/).length).toBeGreaterThan(0);
  });

  it('shows a load failure with a way to try again', async () => {
    mockApi.fetchAgents.mockRejectedValue(new Error('down'));
    await renderAt('/agents');
    expect(screen.getByText('down', { exact: false })).toBeInTheDocument();
    mockApi.fetchAgents.mockResolvedValue({ items: [], limits: { maxAgentsPerUser: 0 } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
    expect(screen.getByRole('heading', { name: 'No agents yet' })).toBeInTheDocument();
  });
});

describe('AgentEditorPage', () => {
  it('requires a name and a goal and says that the agent runs as the person', async () => {
    await renderAt('/agents/new');
    expect(screen.getByText('Runs as you, with your connections.')).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    expect(screen.getByLabelText(/^Name/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/^Goal/)).toHaveAttribute('aria-invalid', 'true');
    expect(mockApi.createAgent).not.toHaveBeenCalled();
  });

  it('creates the agent and opens its page', async () => {
    mockApi.createAgent.mockResolvedValue({ ...AGENT });
    await renderAt('/agents/new');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: ' Weekly report ' } });
    fireEvent.change(screen.getByLabelText(/^Goal/), { target: { value: 'Summarise my week' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Web search' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    expect(mockApi.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Weekly report',
        goal: 'Summarise my week',
        model: null,
        tools: { webSearch: true, upload: false, integrations: [], projects: [], skills: [] },
        skills: false
      })
    );
    expect(screen.getByTestId('where')).toHaveTextContent(`/agents/${AGENT_ID}`);
  });

  it('sends a change against the version it was made on and keeps the other tools', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
    mockApi.updateAgent.mockResolvedValue({ ...AGENT, version: 4 });
    await renderAt(`/agents/${AGENT_ID}/edit`);
    expect(screen.getByLabelText(/^Name/)).toHaveValue('Weekly report');
    fireEvent.change(screen.getByLabelText(/^Goal/), { target: { value: 'A new goal' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    const [id, content, version] = mockApi.updateAgent.mock.calls[0];
    expect(id).toBe(AGENT_ID);
    expect(version).toBe(3);
    expect(content.goal).toBe('A new goal');
    expect(content.tools.integrations).toEqual([{ id: 'jira' }]);
  });

  it('keeps one memory per person unless the owner shares it with everyone', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
    mockApi.updateAgent.mockResolvedValue({ ...AGENT, version: 4, memoryScope: 'shared' });
    await renderAt(`/agents/${AGENT_ID}/edit`);
    const group = screen.getByRole('group', { name: 'Memory' });
    expect(within(group).getByRole('radio', { name: 'One per person' })).toBeChecked();
    fireEvent.click(within(group).getByRole('radio', { name: 'Shared by everyone' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    expect(mockApi.updateAgent.mock.calls[0][1].memoryScope).toBe('shared');
  });

  it('keeps the level of sub-agents an agent has, and offers the field while the feature is on', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT, delegation: 'extensive' });
    mockApi.updateAgent.mockResolvedValue({ ...AGENT, version: 4 });
    await renderAt(`/agents/${AGENT_ID}/edit`);
    expect(screen.queryByLabelText('Sub-agents')).not.toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    expect(mockApi.updateAgent.mock.calls[0][1].delegation).toBe('extensive');
  });

  it('sets the level of sub-agents in the form', async () => {
    mockFlags.subAgents = true;
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
    mockApi.updateAgent.mockResolvedValue({ ...AGENT, version: 4 });
    await renderAt(`/agents/${AGENT_ID}/edit`);
    const level = screen.getByLabelText('Sub-agents');
    expect(level).toHaveValue('normal');
    fireEvent.change(level, { target: { value: 'off' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    expect(mockApi.updateAgent.mock.calls[0][1].delegation).toBe('off');
  });

  it("shows a shared memory of someone else's agent to read, not to change", async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
    mockApi.fetchAgentMemory.mockResolvedValue({
      body: 'Reports use the house template.',
      version: 2,
      scope: 'shared',
      editable: false
    });
    await renderAt(`/agents/${AGENT_ID}?tab=memory`);
    const shared = screen.getByTestId('agent-memory-shared');
    expect(shared).toHaveTextContent('Reports use the house template.');
    expect(shared).toHaveTextContent('Only the people who manage the agent change it.');
    expect(screen.queryByRole('textbox', { name: 'Memory' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save memory' })).toBeNull();
  });

  it('lets the owner switch on notes the agent keeps itself', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
    mockApi.updateAgent.mockResolvedValue({ ...AGENT, version: 4, ownNotes: true });
    await renderAt(`/agents/${AGENT_ID}/edit`);
    const notes = screen.getByRole('switch', { name: 'Agent keeps its own notes' });
    expect(notes).not.toBeChecked();
    fireEvent.click(notes);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    expect(mockApi.updateAgent.mock.calls[0][1].ownNotes).toBe(true);
  });

  it("shows the agent's notes beside the owner's memory, and approves an edited proposal", async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT, ownNotes: true });
    const memory = {
      body: 'Reports use the house template.',
      version: 2,
      scope: 'personal',
      editable: true,
      notes: { body: '- Sent the March report.', version: 3, updatedAt: null },
      proposals: [
        {
          id: 'prp_0123456789abcdef',
          body: '- The tender closes on 30 May.',
          reason: 'untrusted',
          proposedAt: '2026-12-20T10:00:00.000Z',
          chatId: 'chat-1',
          by: { id: 'u1', name: 'Ada' }
        }
      ]
    };
    mockApi.fetchAgentMemory.mockResolvedValue(memory);
    mockApi.approveAgentNotes.mockResolvedValue({
      ...memory,
      notes: { body: '- The tender closes on 31 May.', version: 4, updatedAt: null },
      proposals: []
    });
    await renderAt(`/agents/${AGENT_ID}?tab=memory`);
    const notes = screen.getByTestId('agent-notes');
    expect(within(notes).getByRole('textbox', { name: 'Agent’s notes' })).toHaveValue(
      '- Sent the March report.'
    );
    const proposal = within(notes).getByTestId('agent-notes-proposal');
    expect(proposal).toHaveTextContent('Proposed in a chat that read content from outside.');
    const text = within(proposal).getByRole('textbox', { name: 'Proposed notes' });
    fireEvent.change(text, { target: { value: '- The tender closes on 31 May.' } });
    await act(async () =>
      fireEvent.click(within(proposal).getByRole('button', { name: 'Approve' }))
    );
    expect(mockApi.approveAgentNotes).toHaveBeenCalledWith(
      AGENT_ID,
      'prp_0123456789abcdef',
      '- The tender closes on 31 May.'
    );
    expect(within(screen.getByTestId('agent-notes')).getByRole('textbox')).toHaveValue(
      '- The tender closes on 31 May.'
    );
    expect(screen.queryByTestId('agent-notes-proposal')).toBeNull();
  });

  it("shows the agent's newer notes when a save of the notes meets a conflict", async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT, ownNotes: true });
    const base = { body: '', version: 1, scope: 'personal', editable: true, proposals: [] };
    mockApi.fetchAgentMemory
      .mockResolvedValueOnce({ ...base, notes: { body: '- Old.', version: 1, updatedAt: null } })
      .mockResolvedValueOnce({ ...base, notes: { body: '- Newer.', version: 2, updatedAt: null } });
    mockApi.saveAgentNotes.mockRejectedValue(
      Object.assign(new Error('conflict'), { code: 'VERSION_CONFLICT' })
    );
    await renderAt(`/agents/${AGENT_ID}?tab=memory`);
    const box = within(screen.getByTestId('agent-notes')).getByRole('textbox');
    fireEvent.change(box, { target: { value: '- Mine.' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save notes' })));
    expect(mockApi.saveAgentNotes).toHaveBeenCalledWith(AGENT_ID, '- Mine.', 1);
    expect(within(screen.getByTestId('agent-notes')).getByRole('textbox')).toHaveValue('- Newer.');
    expect(screen.getByTestId('agent-notes')).toHaveTextContent(
      'The agent changed its notes in the meantime.'
    );
  });

  it('switches the search in earlier chats off, and is on for an agent saved without it', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
    mockApi.updateAgent.mockResolvedValue({ ...AGENT, version: 4 });
    await renderAt(`/agents/${AGENT_ID}/edit`);
    const earlier = screen.getByRole('switch', { name: 'Earlier chats' });
    expect(earlier).toBeChecked();
    fireEvent.click(earlier);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    expect(mockApi.updateAgent.mock.calls[0][1].tools.earlierChats).toBe(false);
  });

  it('binds a connected system with the actions switched on, and links a project', async () => {
    mockFetchUserIntegrations.mockResolvedValue([
      {
        id: 'jira',
        name: 'Atlassian Jira',
        actions: [
          { name: 'searchTickets', title: 'Search issues' },
          { name: 'createTicket', title: 'Create issue' }
        ]
      },
      { id: 'brave', name: 'Brave', type: 'web-search', actions: [{ name: 'search' }] },
      { id: 'ihub', name: 'iHub', actions: [{ name: 'ask_user' }] },
      { id: 'down', name: 'Down', actions: [{ name: 'x' }], connection: { status: 'unavailable' } }
    ]);
    mockFetchProjects.mockResolvedValue([{ id: 'prj_1', name: 'Handbook' }]);
    mockFlags.skills = true;
    mockApi.createAgent.mockResolvedValue({ ...AGENT });
    await renderAt('/agents/new');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Tickets' } });
    fireEvent.change(screen.getByLabelText(/^Goal/), { target: { value: 'Triage tickets' } });
    // Nothing is listed until its list is opened.
    expect(screen.queryByText('Atlassian Jira')).not.toBeInTheDocument();
    expect(screen.queryByText('Handbook')).not.toBeInTheDocument();
    const systems = openPicker('Add system');
    // Only systems with actions the agent can call; web search has its own switch.
    expect(within(systems).getAllByRole('option')).toHaveLength(1);
    fireEvent.click(within(systems).getByRole('option', { name: /Atlassian Jira/ }));
    fireEvent.keyDown(within(systems).getByRole('combobox'), { key: 'Escape' });
    expect(screen.getByTestId('agent-system-jira')).toHaveTextContent('2 of 2 actions on');
    fireEvent.click(screen.getByRole('button', { name: 'Choose the actions of Atlassian Jira' }));
    const dialog = screen.getByRole('dialog', { name: 'Actions of Atlassian Jira' });
    // A system needs an action.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Switch all off' }));
    expect(within(dialog).getByRole('button', { name: 'Apply' })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Search issues' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('agent-system-jira')).toHaveTextContent('1 of 2 actions on');
    const projects = openPicker('Add project');
    fireEvent.click(within(projects).getByRole('option', { name: 'Handbook' }));
    fireEvent.keyDown(within(projects).getByRole('combobox'), { key: 'Escape' });
    fireEvent.click(screen.getByRole('switch', { name: 'All skills' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    expect(mockApi.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: expect.objectContaining({
          integrations: [{ id: 'jira', actions: ['searchTickets'] }],
          projects: [{ id: 'prj_1' }]
        }),
        skills: true
      })
    );
  });

  it('takes at most 30 actions of a system that offers more', async () => {
    const actions = Array.from({ length: 32 }, (_, index) => ({ name: `a${index + 1}` }));
    mockFetchUserIntegrations.mockResolvedValue([{ id: 'big', name: 'Big system', actions }]);
    mockApi.createAgent.mockResolvedValue({ ...AGENT });
    await renderAt('/agents/new');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Big' } });
    fireEvent.change(screen.getByLabelText(/^Goal/), { target: { value: 'Use it' } });
    const systems = openPicker('Add system');
    fireEvent.click(within(systems).getByRole('option', { name: /Big system/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose the actions of Big system' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('checkbox', { name: 'a31' })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'a1' }));
    expect(within(dialog).getByRole('checkbox', { name: 'a31' })).toBeEnabled();
    // The search narrows the list.
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Search actions' }), {
      target: { value: 'a32' }
    });
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    const { tools } = mockApi.createAgent.mock.calls[0][0];
    expect(tools.integrations[0].actions).toHaveLength(29);
  });

  it('says that a bound system is unavailable, not that the access is gone', async () => {
    mockFetchUserIntegrations.mockResolvedValue([
      { id: 'jira', name: 'Atlassian Jira', actions: [], connection: { status: 'unavailable' } },
      {
        id: 'other',
        name: 'Other',
        actions: [{ name: 'x' }],
        connection: { status: 'unavailable' }
      }
    ]);
    mockApi.fetchAgent.mockResolvedValue({
      ...AGENT,
      tools: { ...AGENT.tools, integrations: [{ id: 'jira' }, { id: 'lost' }] }
    });
    await renderAt(`/agents/${AGENT_ID}/edit`);
    const down = screen.getByTestId('agent-system-jira');
    expect(down).toHaveTextContent('Atlassian Jira');
    expect(down).toHaveTextContent('not available right now');
    expect(down).not.toHaveTextContent('no longer use');
    expect(screen.getByTestId('agent-system-lost')).toHaveTextContent('no longer use');
    // A system that is not available is not offered.
    expect(within(openPicker('Add system')).queryByRole('option')).not.toBeInTheDocument();
  });

  it('takes at most 3 projects, and a chip takes one out again', async () => {
    mockFetchProjects.mockResolvedValue(
      ['One', 'Two', 'Three', 'Four'].map(name => ({ id: `prj_${name}`, name }))
    );
    await renderAt('/agents/new');
    const panel = openPicker('Add project');
    for (const name of ['One', 'Two', 'Three']) {
      fireEvent.click(within(panel).getByRole('option', { name }));
    }
    expect(within(panel).getByRole('option', { name: 'Four' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(panel).toHaveTextContent('An agent can use at most 3 projects.');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Two' }));
    expect(screen.getByRole('button', { name: 'Add project' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Remove Two' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Three' })).toBeInTheDocument();
  });

  it('picks skills from a searchable list, and drops those of a system that is taken out', async () => {
    mockFlags.skills = true;
    mockFetchUserIntegrations.mockResolvedValue([
      { id: 'billing', name: 'Billing', actions: [{ name: 'x' }] }
    ]);
    const base = [
      { id: 'brand-voice', name: 'brand-voice', description: 'Our tone', scope: 'global' },
      { id: 'usk_1', name: 'weekly-report', description: 'My report', scope: 'mine' }
    ];
    const deploy = {
      id: 'billing:deploy',
      name: 'deploy',
      scope: 'server',
      server: { id: 'billing', name: 'Billing' }
    };
    mockFetchSkills.mockImplementation((_language, { integrationIds }) =>
      Promise.resolve(integrationIds.includes('billing') ? [...base, deploy] : base)
    );
    mockApi.createAgent.mockResolvedValue({ ...AGENT });
    await renderAt('/agents/new');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Writer' } });
    fireEvent.change(screen.getByLabelText(/^Goal/), { target: { value: 'Write' } });
    const systems = openPicker('Add system');
    await act(async () =>
      fireEvent.click(within(systems).getByRole('option', { name: /Billing/ }))
    );
    fireEvent.keyDown(within(systems).getByRole('combobox'), { key: 'Escape' });
    const panel = openPicker('Add skill');
    expect(within(panel).getAllByRole('option')).toHaveLength(3);
    fireEvent.click(within(panel).getByRole('option', { name: /deploy/ }));
    fireEvent.change(within(panel).getByRole('combobox'), { target: { value: 'report' } });
    expect(within(panel).getAllByRole('option')).toHaveLength(1);
    fireEvent.click(within(panel).getByRole('option', { name: /weekly-report/ }));
    fireEvent.keyDown(within(panel).getByRole('combobox'), { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Remove deploy' })).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove Billing' })));
    expect(screen.queryByRole('button', { name: 'Remove deploy' })).not.toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    const content = mockApi.createAgent.mock.calls[0][0];
    expect(content.skills).toBe(false);
    expect(content.tools.skills).toEqual([{ id: 'usk_1' }]);
  });

  it('offers no skill of a system taken out while the list loads again', async () => {
    mockFlags.skills = true;
    mockFetchUserIntegrations.mockResolvedValue([
      { id: 'billing', name: 'Billing', actions: [{ name: 'x' }] }
    ]);
    const deploy = { id: 'billing:deploy', name: 'deploy', scope: 'server' };
    mockFetchSkills.mockImplementation((_language, { integrationIds }) =>
      integrationIds.includes('billing')
        ? Promise.resolve([
            { id: 'brand-voice', name: 'brand-voice', scope: 'global' },
            { ...deploy, server: { id: 'billing', name: 'Billing' } }
          ])
        : new Promise(() => {})
    );
    mockApi.fetchAgent.mockResolvedValue({
      ...AGENT,
      tools: { ...AGENT.tools, integrations: [{ id: 'billing', actions: ['x'] }] }
    });
    await renderAt(`/agents/${AGENT.id}/edit`);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Billing' }));
    const panel = openPicker('Add skill');
    expect(within(panel).getAllByRole('option')).toHaveLength(1);
    expect(within(panel).queryByRole('option', { name: /deploy/ })).not.toBeInTheDocument();
  });

  it('hides the skill list while the agent uses all skills, and names one that is gone', async () => {
    mockFlags.skills = true;
    mockFetchSkills.mockImplementation(() => Promise.resolve([]));
    mockApi.fetchAgent.mockResolvedValue({
      ...AGENT,
      tools: { ...AGENT.tools, skills: [{ id: 'usk_gone' }] }
    });
    await renderAt(`/agents/${AGENT_ID}/edit`);
    expect(screen.getByTestId('agent-skills')).toHaveTextContent('A skill you can no longer use');
    fireEvent.click(screen.getByRole('switch', { name: 'All skills' }));
    expect(screen.queryByTestId('agent-skills')).not.toBeInTheDocument();
  });

  it('chooses a model from a searchable list', async () => {
    mockApi.fetchModels.mockResolvedValue([
      { id: 'house-model', name: 'House model' },
      { id: 'fast-model', name: 'Fast model', description: { en: 'For short answers' } }
    ]);
    mockApi.createAgent.mockResolvedValue({ ...AGENT });
    await renderAt('/agents/new');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Quick' } });
    fireEvent.change(screen.getByLabelText(/^Goal/), { target: { value: 'Answer fast' } });
    const panel = openPicker('Model Default model');
    fireEvent.change(within(panel).getByRole('combobox'), { target: { value: 'short' } });
    expect(within(panel).getAllByRole('option')).toHaveLength(1);
    fireEvent.click(within(panel).getByRole('option', { name: /Fast model/ }));
    expect(screen.getByRole('button', { name: 'Model Fast model' })).toHaveFocus();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    expect(mockApi.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'fast-model' })
    );
  });

  it('warns when the chosen model cannot call the tools the agent uses', async () => {
    mockApi.fetchModels.mockResolvedValue([
      { id: 'plain', name: 'Plain model', supportsTools: 'none' },
      { id: 'able', name: 'Able model', supportsTools: 'auto' }
    ]);
    await renderAt('/agents/new');
    fireEvent.click(
      within(openPicker('Model Default model')).getByRole('option', { name: 'Plain model' })
    );
    expect(screen.queryByTestId('agent-model-warning')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Web search' }));
    expect(screen.getByTestId('agent-model-warning')).toHaveTextContent('cannot call tools');
    fireEvent.click(
      within(openPicker('Model Plain model')).getByRole('option', { name: 'Able model' })
    );
    expect(screen.queryByTestId('agent-model-warning')).not.toBeInTheDocument();
  });

  it('says when the models could not be loaded, and loads them again', async () => {
    mockApi.fetchModels.mockRejectedValueOnce(new Error('down'));
    await renderAt('/agents/new');
    expect(screen.getByText('The models could not be loaded.')).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
    expect(screen.queryByText('The models could not be loaded.')).not.toBeInTheDocument();
    const panel = openPicker('Model Default model');
    expect(within(panel).getByRole('option', { name: 'House model' })).toBeInTheDocument();
  });

  it('tells a screen reader about every failed try, not only the first', async () => {
    const said = text => mockAnnounce.mock.calls.filter(([value]) => value === text).length;
    mockAnnounce.mockClear();
    mockApi.fetchModels.mockRejectedValueOnce(new Error('down'));
    mockApi.fetchModels.mockRejectedValueOnce(new Error('down'));
    await renderAt('/agents/new');
    expect(said('The models could not be loaded.')).toBe(1);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
    expect(said('The models could not be loaded.')).toBe(2);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));

    mockFetchProjects.mockRejectedValueOnce(new Error('down'));
    mockFetchProjects.mockRejectedValueOnce(new Error('down'));
    cleanup();
    await renderAt('/agents/new');
    expect(said('Your projects could not be loaded.')).toBe(1);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
    expect(said('Your projects could not be loaded.')).toBe(2);
  });

  it('says when the projects could not be loaded, and loads them again', async () => {
    mockFetchProjects.mockRejectedValueOnce(new Error('down'));
    await renderAt('/agents/new');
    expect(screen.getByText('Your projects could not be loaded.')).toBeInTheDocument();
    mockFetchProjects.mockResolvedValue([{ id: 'prj_1', name: 'Handbook' }]);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
    expect(screen.queryByText('Your projects could not be loaded.')).not.toBeInTheDocument();
    expect(within(openPicker('Add project')).getByRole('option')).toHaveTextContent('Handbook');
  });

  it('follows a workflow at its current version in fixed mode, and asks for one', async () => {
    mockApi.createAgent.mockResolvedValue({ ...AGENT });
    await renderAt('/agents/new');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Digest' } });
    fireEvent.change(screen.getByLabelText(/^Goal/), { target: { value: 'Summarise tickets' } });
    fireEvent.click(screen.getByRole('radio', { name: /Fixed procedure/ }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    expect(mockApi.createAgent).not.toHaveBeenCalled();
    // The focus goes to the field that is missing, which says why.
    const field = screen.getByRole('button', { name: /^Workflow/ });
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription('Choose the workflow the agent follows.');
    const panel = openPicker(/^Workflow/);
    fireEvent.click(within(panel).getByRole('option', { name: 'Ticket digest' }));
    expect(screen.getByText(/Uses version 4/)).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    expect(mockApi.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'fixed',
        procedure: { workflowId: 'uwf_aaaaaaaaaaaaaaaaaaaaaaaa', revision: 4 }
      })
    );
  });

  it('does not offer planned mode while its flag is off', async () => {
    await renderAt('/agents/new');
    expect(screen.queryByRole('radio', { name: /With a plan/ })).not.toBeInTheDocument();
  });

  it('asks for plan approval in planned mode and warns that scheduled runs wait', async () => {
    mockFlags.agentPlannedMode = true;
    mockApi.createAgent.mockResolvedValue({ ...AGENT });
    await renderAt('/agents/new');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Planner' } });
    fireEvent.change(screen.getByLabelText(/^Goal/), { target: { value: 'Plan my week' } });
    fireEvent.click(screen.getByRole('radio', { name: /With a plan/ }));
    expect(screen.queryByTestId('agent-plan-approval-warning')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: /approve each plan/ }));
    expect(screen.getByTestId('agent-plan-approval-warning')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: /also covers changes/ }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    expect(mockApi.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'planned',
        planApproval: { required: true, coversLaterChanges: false }
      })
    );
  });

  it('offers the planning assistant only with planned mode on, and fills the form from it', async () => {
    await renderAt('/agents/new');
    expect(screen.queryByTestId('agent-templates')).not.toBeInTheDocument();
    cleanup();

    mockFlags.agentPlannedMode = true;
    mockApi.createAgent.mockResolvedValue({ ...AGENT });
    await renderAt('/agents/new');
    const offer = screen.getByTestId('agent-templates');
    expect(offer).toHaveTextContent('Planning assistant');
    fireEvent.click(within(offer).getByRole('button', { name: 'Use this template' }));
    expect(screen.queryByTestId('agent-templates')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Name/)).toHaveValue('Planning assistant');
    // Focus moves from the vanished button to the filled form.
    await waitFor(() => expect(screen.getByLabelText(/^Name/)).toHaveFocus());
    expect(screen.getByRole('radio', { name: /With a plan/ })).toBeChecked();
    // A template only fills the form: the person can change it before saving.
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'My planner' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    expect(mockApi.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'My planner',
        goal: expect.stringContaining('from start to finish'),
        instructions: expect.stringContaining('write a plan first'),
        mode: 'planned',
        planApproval: { required: false, coversLaterChanges: true },
        tools: { webSearch: true, upload: true, integrations: [], projects: [], skills: [] }
      })
    );
  });

  it('offers an agent from the marketplace, says what is missing, and fills the form', async () => {
    mockApi.fetchAgentTemplates.mockResolvedValue([
      {
        id: 'mail-assistant',
        icon: 'mail',
        name: 'Mail assistant',
        description: 'Sorts your inbox',
        goal: 'Keep my inbox sorted',
        instructions: 'Read, then sort.',
        mode: 'free',
        tools: {
          webSearch: false,
          upload: false,
          integrations: [{ id: 'outlook-mail', actions: ['list_messages'] }]
        },
        missingIntegrations: ['Calendar']
      }
    ]);
    mockApi.createAgent.mockResolvedValue({ ...AGENT });
    await renderAt('/agents/new');
    const offer = await screen.findByTestId('agent-templates');
    expect(offer).toHaveTextContent('Mail assistant');
    expect(within(offer).getByTestId('agent-template-missing')).toHaveTextContent('Calendar');
    fireEvent.click(within(offer).getByRole('button', { name: 'Use this template' }));
    expect(screen.getByLabelText(/^Name/)).toHaveValue('Mail assistant');
    expect(screen.getByTestId('agent-template-missing')).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create agent' })));
    expect(mockApi.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        goal: 'Keep my inbox sorted',
        instructions: 'Read, then sort.',
        mode: 'free',
        tools: expect.objectContaining({
          integrations: [{ id: 'outlook-mail', actions: ['list_messages'] }]
        })
      })
    );
    cleanup();

    // The link of the agents page names it; it fills the form once it is loaded.
    await renderAt('/agents/new?template=mail-assistant');
    await waitFor(() => expect(screen.getByLabelText(/^Name/)).toHaveValue('Mail assistant'));
    mockApi.fetchAgentTemplates.mockResolvedValue([]);
  });

  it('stops offering a template once the person started typing', async () => {
    mockFlags.agentPlannedMode = true;
    await renderAt('/agents/new');
    expect(screen.getByTestId('agent-templates')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Mine' } });
    expect(screen.queryByTestId('agent-templates')).not.toBeInTheDocument();
  });

  it('starts from the template the address names, and ignores an unknown one', async () => {
    mockFlags.agentPlannedMode = true;
    await renderAt('/agents/new?template=planning-assistant');
    expect(screen.getByLabelText(/^Name/)).toHaveValue('Planning assistant');
    expect(screen.queryByTestId('agent-templates')).not.toBeInTheDocument();
    cleanup();
    await renderAt('/agents/new?template=nope');
    expect(screen.getByLabelText(/^Name/)).toHaveValue('');
    expect(screen.getByTestId('agent-templates')).toBeInTheDocument();
  });

  it('keeps planned mode for a planned agent when the flag is off', async () => {
    mockApi.fetchAgent.mockResolvedValue({
      ...AGENT,
      mode: 'planned',
      planApproval: { required: false, coversLaterChanges: true }
    });
    await renderAt(`/agents/${AGENT_ID}/edit`);
    expect(screen.getByRole('radio', { name: /With a plan/ })).toBeChecked();
    // Picking another mode in this edit keeps the way back.
    fireEvent.click(screen.getByRole('radio', { name: /^Free/ }));
    expect(screen.getByRole('radio', { name: /With a plan/ })).toBeInTheDocument();
  });

  it('keeps the pinned version and offers a newer one', async () => {
    mockApi.fetchAgent.mockResolvedValue({
      ...AGENT,
      mode: 'fixed',
      procedure: { workflowId: 'uwf_aaaaaaaaaaaaaaaaaaaaaaaa', revision: 2 }
    });
    mockApi.updateAgent.mockResolvedValue({ ...AGENT, version: 4 });
    await renderAt(`/agents/${AGENT_ID}/edit`);
    expect(screen.getByText(/Uses version 2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use version 4' }));
    expect(screen.getByText(/Uses version 4/)).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    expect(mockApi.updateAgent.mock.calls[0][1].procedure).toEqual({
      workflowId: 'uwf_aaaaaaaaaaaaaaaaaaaaaaaa',
      revision: 4
    });
  });

  it('keeps the pinned version when the same workflow is picked again', async () => {
    mockApi.fetchAgent.mockResolvedValue({
      ...AGENT,
      mode: 'fixed',
      procedure: { workflowId: 'uwf_aaaaaaaaaaaaaaaaaaaaaaaa', revision: 2 }
    });
    await renderAt(`/agents/${AGENT_ID}/edit`);
    const panel = openPicker(/^Workflow/);
    fireEvent.click(within(panel).getByRole('option', { name: 'Ticket digest' }));
    expect(screen.getByText(/Uses version 2/)).toBeInTheDocument();
  });

  it('says so when the agent was changed elsewhere', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
    mockApi.updateAgent.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'VERSION_CONFLICT' })
    );
    await renderAt(`/agents/${AGENT_ID}/edit`);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    expect(screen.getByText('changed somewhere else', { exact: false })).toBeInTheDocument();
  });
});

describe('AgentPage', () => {
  it('shows what needs the person and keeps the tab in the address', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
    mockApi.fetchAgentFeed.mockResolvedValue({
      items: [
        {
          chatId: 'chat-1',
          title: 'Friday',
          kind: 'conversation',
          endState: 'blocked',
          reason: 'missing_access',
          action: 'Connect Jira.',
          openItems: ['Send the report'],
          activityAt: new Date().toISOString()
        }
      ],
      nextCursor: null
    });
    await renderAt(`/agents/${AGENT_ID}`);
    const region = screen.getByRole('region', { name: '1 chat needs you' });
    expect(within(region).getByRole('link', { name: 'Friday' })).toHaveAttribute(
      'href',
      `/agents/${AGENT_ID}/chats/chat-1`
    );
    expect(region).toHaveTextContent('It is missing access. Connect Jira.');
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Memory' })));
    expect(screen.getByTestId('where')).toHaveTextContent(`/agents/${AGENT_ID}?tab=memory`);
  });

  it('opens on the chats, each with its end and what it needs, also from an old activity link', async () => {
    const activityAt = new Date().toISOString();
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
    mockApi.fetchAgentChats.mockResolvedValue({
      items: [
        {
          chatId: 'chat-1',
          title: 'Friday',
          kind: 'conversation',
          endState: 'blocked',
          result: 'The report is written, not sent.',
          reason: 'missing_access',
          action: 'Connect Jira.',
          openItems: ['Send the report'],
          activityAt
        },
        { chatId: 'chat-2', title: 'Just opened', kind: 'conversation', openItems: [], activityAt }
      ],
      nextCursor: null
    });
    await renderAt(`/agents/${AGENT_ID}?tab=activity`);
    expect(screen.queryByRole('tab', { name: 'Activity' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Chats' })).toHaveAttribute('aria-selected', 'true');
    expect(mockApi.fetchAgentChats).toHaveBeenCalledWith(AGENT_ID, { limit: 50 });
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveTextContent('The report is written, not sent.');
    expect(panel).toHaveTextContent('It is missing access. Connect Jira.');
    expect(panel).toHaveTextContent('Send the report');
    expect(within(panel).getByRole('link', { name: 'Just opened' })).toBeInTheDocument();
  });

  it('opens on the tab the address names', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
    mockApi.fetchAgentMemory.mockResolvedValue({ body: 'Report goes to Grace', version: 2 });
    await renderAt(`/agents/${AGENT_ID}?tab=memory`);
    expect(screen.getByRole('tab', { name: 'Memory' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('textbox', { name: 'Memory' })).toHaveValue('Report goes to Grace');
  });

  it('starts a chat with the task', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
    await renderAt(`/agents/${AGENT_ID}`);
    fireEvent.change(screen.getByLabelText('Give the agent a task'), {
      target: { value: 'Write the report' }
    });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start' })));
    expect(screen.getByTestId('where')).toHaveTextContent(
      `/agents/${AGENT_ID}/chats/new?prefill=Write+the+report&send=true`
    );
  });

  it('offers to work until done for a free agent and not for a fixed one', async () => {
    mockFlags.goalRuns = true;
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT, mode: 'free' });
    await renderAt(`/agents/${AGENT_ID}`);
    expect(screen.getByRole('checkbox', { name: /Work until done/ })).toBeInTheDocument();
    cleanup();

    mockApi.fetchAgent.mockResolvedValue({ ...AGENT, mode: 'fixed' });
    await renderAt(`/agents/${AGENT_ID}`);
    expect(screen.queryByRole('checkbox', { name: /Work until done/ })).not.toBeInTheDocument();
  });

  it('does not list a chat whose goal goes on by itself as needing the person', async () => {
    mockApi.fetchAgentFeed.mockResolvedValue({
      items: [
        {
          chatId: 'chat-2',
          title: 'Suppliers',
          kind: 'conversation',
          endState: 'needs_attention',
          reason: 'budget_rounds',
          continues: true,
          openItems: [],
          activityAt: new Date().toISOString()
        }
      ],
      nextCursor: null
    });
    await renderAt(`/agents/${AGENT_ID}`);
    expect(screen.queryByRole('region', { name: /needs you/ })).not.toBeInTheDocument();
  });

  it('deletes only after the name was typed, and lists what goes', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT });
    mockApi.deleteAgent.mockResolvedValue();
    await renderAt(`/agents/${AGENT_ID}`);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Delete' })));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('2 chats');
    expect(dialog).toHaveTextContent('Its memory');
    const confirm = within(dialog).getByRole('button', { name: 'Delete agent' });
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Weekly report' } });
    await act(async () => fireEvent.click(confirm));
    expect(mockApi.deleteAgent).toHaveBeenCalledWith(AGENT_ID);
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/agents$/);
  });

  it('shows the not-found page for an agent the server does not answer', async () => {
    mockApi.fetchAgent.mockRejectedValue(Object.assign(new Error('x'), { status: 404 }));
    await renderAt(`/agents/${AGENT_ID}`);
    expect(screen.getByTestId('not-found')).toBeInTheDocument();
  });

  it('shows an error with a way to try again when the agent fails to load for another reason', async () => {
    mockApi.fetchAgent
      .mockRejectedValueOnce(Object.assign(new Error('x'), { status: 503 }))
      .mockResolvedValueOnce({ ...AGENT });
    mockApi.fetchAgentFeed.mockResolvedValue({ items: [], nextCursor: null });
    await renderAt(`/agents/${AGENT_ID}`);
    expect(screen.queryByTestId('not-found')).not.toBeInTheDocument();
    expect(screen.getByText('The agent could not be loaded.')).toBeInTheDocument();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try again' })));
    expect(mockApi.fetchAgent).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('The agent could not be loaded.')).not.toBeInTheDocument();
  });

  it('shows the same error on the edit page instead of not-found', async () => {
    mockApi.fetchAgent.mockRejectedValue(Object.assign(new Error('x'), { status: 500 }));
    await renderAt(`/agents/${AGENT_ID}/edit`);
    expect(screen.queryByTestId('not-found')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('Agent sharing', () => {
  const SHARED = {
    ...AGENT,
    id: 'agt_' + 'c'.repeat(32),
    name: 'Team digest',
    access: 'use',
    runsAs: 'user',
    owner: { id: 'user-ada', name: 'Ada Lovelace' },
    canEdit: false,
    canShare: false,
    counts: undefined,
    activity: { lastActivityAt: null, openItems: 0, needsYou: 0 }
  };

  it('lists agents shared with the person apart, with who shared them, outside the limit', async () => {
    mockApi.fetchAgents.mockResolvedValue({
      items: [
        {
          ...AGENT,
          access: 'owner',
          shares: [{ type: 'group', id: 'research', name: 'Research' }],
          activity: { lastActivityAt: null, openItems: 0, needsYou: 0 }
        },
        SHARED
      ],
      limits: { maxAgentsPerUser: 2 }
    });
    await renderAt('/agents');
    const own = within(screen.getByTestId('workflows-group-yours')).getByRole('listitem');
    expect(own).toHaveTextContent('Shared with 1');
    const shared = screen.getByRole('region', { name: 'Shared with you' });
    const card = within(shared).getByRole('listitem');
    expect(card).toHaveTextContent('Shared by Ada Lovelace');
    expect(card).toHaveTextContent('Runs as you');
    expect(screen.getByRole('link', { name: 'New agent' })).toBeInTheDocument();
  });

  it('opens a shared agent read-only, and says so', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...SHARED });
    await renderAt(`/agents/${SHARED.id}`);
    expect(screen.getByTestId('agent-shared-by')).toHaveTextContent('Shared by Ada Lovelace');
    expect(screen.getByTestId('agent-member-note')).toHaveTextContent(
      'You chat with it as yourself'
    );
    expect(screen.queryByRole('link', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
  });

  it('cannot start a chat while the share is paused', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...SHARED, suspended: 'ownerMayNotShare' });
    await renderAt(`/agents/${SHARED.id}`);
    expect(screen.getByTestId('agent-member-note')).toHaveTextContent('can no longer share it');
    expect(screen.getByRole('button', { name: 'New chat' })).toBeDisabled();
    const where = screen.getByTestId('where').textContent;
    const field = screen.getByLabelText('Give the agent a task');
    fireEvent.change(field, { target: { value: 'Write the report' } });
    await act(async () => fireEvent.keyDown(field, { key: 'Enter' }));
    expect(screen.getByTestId('where')).toHaveTextContent(where);
    expect(screen.getByTestId('where')).not.toHaveTextContent('/chats/new');
  });

  it('says that an agent has no owner any more, and until when', async () => {
    mockApi.fetchAgent.mockResolvedValue({
      ...SHARED,
      owner: { id: null, name: '' },
      suspended: 'ownerInactive',
      paused: {
        pausedAt: '2026-12-02T08:00:00.000Z',
        reason: '',
        noOwner: true,
        deletesAt: '2027-01-01T08:00:00.000Z'
      }
    });
    await renderAt(`/agents/${SHARED.id}`);
    const notice = screen.getByTestId('agent-paused');
    expect(notice).toHaveTextContent('The account of its owner was deleted');
    expect(notice).toHaveTextContent('2027');
    expect(screen.queryByTestId('agent-shared-by')).not.toBeInTheDocument();
    expect(screen.queryByTestId('agent-member-note')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New chat' })).toBeDisabled();
  });

  it('is handed over by its owner after a confirmation', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT, access: 'owner', canShare: true, shares: [] });
    mockApi.fetchAgentShareTargets.mockResolvedValue({
      allowed: { user: true, group: true, everyone: false },
      users: [{ id: 'grace', name: 'Grace Hopper' }],
      groups: []
    });
    mockApi.handOverAgent.mockResolvedValue(undefined);
    mockApi.fetchAgents.mockResolvedValue({ items: [], limits: { maxAgentsPerUser: 0 } });
    await renderAt(`/agents/${AGENT_ID}`);
    expect(screen.queryByRole('button', { name: 'Hand over' })).not.toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Hand over' })));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search people' }), {
      target: { value: 'Gra' }
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Grace Hopper' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hand over to Grace Hopper' }));
    expect(screen.getByText(/You keep your chats and your memory/)).toBeInTheDocument();
    expect(mockApi.handOverAgent).not.toHaveBeenCalled();
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Hand over to Grace Hopper' }))
    );
    expect(mockApi.handOverAgent).toHaveBeenCalledWith(AGENT_ID, 'grace');
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/agents$/);
  });

  it('lets the owner share with a group, as "Can use" only', async () => {
    mockApi.fetchAgent.mockResolvedValue({ ...AGENT, access: 'owner', canShare: true, shares: [] });
    mockApi.fetchAgentShareTargets.mockResolvedValue({
      allowed: { user: true, group: true, everyone: false },
      users: [],
      groups: [{ id: 'research', name: 'Research' }]
    });
    mockApi.updateAgentShares.mockResolvedValue({
      ...AGENT,
      shares: [{ type: 'group', id: 'research', name: 'Research' }]
    });
    await renderAt(`/agents/${AGENT_ID}`);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Share' })));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Only you — this agent is private')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Share with everyone' })).toBeNull();
    await act(async () => {
      fireEvent.change(within(dialog).getByPlaceholderText('Add people or groups'), {
        target: { value: 'res' }
      });
      await new Promise(resolve => setTimeout(resolve, 300));
    });
    await act(async () =>
      fireEvent.click(within(dialog).getByRole('button', { name: /Research/ }))
    );
    expect(within(dialog).queryByRole('combobox')).toBeNull();
    expect(within(dialog).getByText('Can use')).toBeInTheDocument();
    // Leaving for the hand-over would drop the unsaved share.
    expect(within(dialog).getByRole('button', { name: 'Hand over' })).toBeDisabled();
    expect(dialog).toHaveTextContent('Save or undo your changes above');
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })));
    expect(mockApi.updateAgentShares).toHaveBeenCalledWith(AGENT_ID, [
      { type: 'group', id: 'research', permission: 'use' }
    ]);
    expect(screen.getByTestId('agent-shared-with')).toHaveTextContent('Shared with 1');
  });
});

describe('afterLessonApplied', () => {
  const agent = { id: 'agt_1', version: 3, name: 'Writer', instructions: 'Write short.' };
  const fresh = { ...agent, version: 4, instructions: 'Write short.\nAsk for the quarter.' };

  it('takes the new instructions and version, and keeps other unsaved edits', () => {
    const form = { name: 'Renamed', instructions: 'Write short.' };
    const next = afterLessonApplied(form, agent, fresh);
    expect(next.agent).toBe(fresh);
    expect(next.form).toEqual({ name: 'Renamed', instructions: fresh.instructions });
  });

  it('keeps the old version when the instructions hold unsaved edits, so saving conflicts', () => {
    const form = { name: 'Writer', instructions: 'Write very short.' };
    const next = afterLessonApplied(form, agent, fresh);
    expect(next.agent).toBe(agent);
    expect(next.form).toBe(form);
  });
});
