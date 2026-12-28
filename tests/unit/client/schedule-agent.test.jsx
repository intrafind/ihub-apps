// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import TaskEditorPage from '../../../client/src/features/tasks/pages/TaskEditorPage';
import AgentScheduledTasks from '../../../client/src/features/agents/components/AgentScheduledTasks';
import { runChatLink } from '../../../client/src/features/tasks/utils/taskFormat';
import {
  createScheduledTask,
  fetchAgents,
  fetchProvidedAgents,
  fetchScheduledTask,
  fetchScheduledTaskAppTools,
  fetchScheduledTasksOfAgent,
  updateScheduledTask
} from '../../../client/src/api';

/**
 * Scheduling an agent: the form of a new task asks what should run, an app or
 * an agent; from an agent's page the agent is chosen already; a saved task
 * keeps its kind. The agent page's Scheduled tab offers it and lists the tasks.
 */

jest.mock('react-i18next', () => {
  const en = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], en);
  const t = (key, fallback, values) => {
    const options = typeof fallback === 'object' ? fallback : values;
    const found = lookup(key);
    const text = typeof found === 'string' ? found : typeof fallback === 'string' ? fallback : key;
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
jest.mock('../../../client/src/shared/hooks/useApps', () => {
  const value = { apps: [{ id: 'chat', name: { en: 'Chat' } }] };
  return { __esModule: true, default: () => value };
});
jest.mock('../../../client/src/features/tasks/components/ScheduleBuilder', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/tasks/components/TaskFilesSection', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/tasks/hooks/useScheduledTasksConfig', () => ({
  useScheduledTaskLimits: () => ({ maxInstructionLength: 8000, memoryEnabled: true })
}));
let mockCanCreate = true;
jest.mock('../../../client/src/features/tasks/hooks/useScheduledTasks', () => ({
  useScheduledTasksAvailable: () => true,
  useCanCreateScheduledTasks: () => mockCanCreate
}));
let mockAgentsOn = true;
jest.mock('../../../client/src/features/agents/hooks/useAgentsAvailable', () => ({
  useAgentsAvailable: () => mockAgentsOn
}));
let mockUser = { id: 'u1', isAdmin: false };
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: mockUser })
}));
jest.mock('../../../client/src/api', () => ({
  browserTimezone: () => 'Europe/Berlin',
  createScheduledTask: jest.fn(),
  fetchAgents: jest.fn(),
  fetchProvidedAgents: jest.fn(),
  fetchIntegrationScopes: jest.fn(async () => ({ items: [] })),
  fetchModels: jest.fn(async () => []),
  fetchScheduledTask: jest.fn(),
  fetchScheduledTaskAppTools: jest.fn(),
  fetchScheduledTasksOfAgent: jest.fn(),
  updateScheduledTask: jest.fn()
}));

const id = n => `agt_${String(n).padStart(32, '0')}`;
const AGENTS = [
  { id: id(1), name: 'Digest agent', access: 'owner' },
  { id: id(2), name: 'Team helper', access: 'use', owner: { name: 'Bob' } },
  { id: id(3), name: 'Paused one', access: 'use', suspended: 'ownerInactive' },
  { id: id(4), name: 'Fixed one', access: 'owner', mode: 'fixed' }
];

async function renderEditor(entry = '/scheduled/new') {
  await act(async () => {
    render(
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/scheduled/new" element={<TaskEditorPage />} />
          <Route path="/scheduled/:taskId/edit" element={<TaskEditorPage />} />
          <Route path="/scheduled/:taskId" element={<p>Task page</p>} />
        </Routes>
      </MemoryRouter>
    );
  });
}

const fill = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = async name =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = { id: 'u1', isAdmin: false };
  mockCanCreate = true;
  mockAgentsOn = true;
  fetchAgents.mockResolvedValue({ items: AGENTS, limits: {}, canShare: false });
  fetchProvidedAgents.mockResolvedValue([]);
  fetchScheduledTaskAppTools.mockResolvedValue({ items: [] });
  createScheduledTask.mockResolvedValue({ id: 'st-1' });
  updateScheduledTask.mockResolvedValue({ id: 'st-1' });
});

describe('a new scheduled task', () => {
  it('runs an agent, saved without the settings of an app', async () => {
    await renderEditor();
    expect(screen.getByRole('radio', { name: 'An app' })).toBeChecked();
    await act(async () => fireEvent.click(screen.getByRole('radio', { name: 'An agent' })));
    expect(screen.queryByLabelText('App')).toBeNull();
    fill('Name', 'Morning digest');
    fill('What the agent should do', 'Write the digest.');

    await click('Create task');
    expect(createScheduledTask).not.toHaveBeenCalled();
    expect(screen.getByText('Choose the agent this task runs.')).toBeInTheDocument();

    await click(/Choose an agent/);
    const options = within(screen.getByRole('listbox'))
      .getAllByRole('option')
      .map(option => option.textContent);
    expect(options).toEqual(['Digest agent', 'Team helperShared by Bob']);
    await act(async () => fireEvent.click(screen.getByRole('option', { name: /Team helper/ })));
    await click('Create task');
    const body = createScheduledTask.mock.calls[0][0];
    expect(body).toMatchObject({ name: 'Morning digest', agentId: id(2) });
    for (const field of ['appId', 'modelId', 'variables', 'enabledTools', 'integrationScopes']) {
      expect(body).not.toHaveProperty(field);
    }
    expect(screen.getByText('Task page')).toBeInTheDocument();
  });

  it('has the agent chosen when it comes from the agent', async () => {
    await renderEditor(`/scheduled/new?agent=${id(1)}`);
    expect(screen.queryByTestId('task-target')).toBeNull();
    expect(screen.getByRole('button', { name: /Digest agent/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back to the agent/ })).toHaveAttribute(
      'href',
      `/agents/${id(1)}?tab=scheduled`
    );
  });

  it("runs the agent when a message of the agent's chat is scheduled", async () => {
    await renderEditor({
      pathname: '/scheduled/new',
      state: {
        draft: { name: 'Digest', instructions: 'Write it.', appId: id(1), enabledTools: [] }
      }
    });
    await click('Create task');
    const body = createScheduledTask.mock.calls[0][0];
    expect(body.agentId).toBe(id(1));
    expect(body).not.toHaveProperty('appId');
  });

  it('does not ask while agents are off', async () => {
    mockAgentsOn = false;
    await renderEditor();
    expect(screen.queryByTestId('task-target')).toBeNull();
    expect(screen.getByLabelText('App')).toBeInTheDocument();
  });

  it('offers agents with their own identity to administrators', async () => {
    mockUser = { id: 'u1', isAdmin: true };
    fetchProvidedAgents.mockResolvedValue([{ id: id(9), name: 'Night watch', runsAs: 'agent' }]);
    await renderEditor(`/scheduled/new?agent=${id(9)}`);
    expect(screen.getByRole('button', { name: /Night watch/ })).toBeInTheDocument();
  });

  it('says when the agents could not be loaded, and loads them again', async () => {
    fetchAgents.mockRejectedValueOnce(new Error('offline'));
    await renderEditor(`/scheduled/new?agent=${id(1)}`);
    expect(screen.getByText('Your agents could not be loaded.')).toBeInTheDocument();
    await click('Retry');
    expect(screen.getByRole('button', { name: /Digest agent/ })).toBeInTheDocument();
  });
});

describe('a saved scheduled task of an agent', () => {
  const TASK = {
    id: 'st-1',
    name: 'Digest',
    instructions: 'Write it.',
    appId: null,
    agentId: id(1),
    notify: 'always',
    schedule: { type: 'manual' }
  };

  it('stays one of an agent and may take another agent', async () => {
    fetchScheduledTask.mockResolvedValue(TASK);
    await renderEditor('/scheduled/st-1/edit');
    expect(screen.queryByTestId('task-target')).toBeNull();
    await click(/Digest agent/);
    await act(async () => fireEvent.click(screen.getByRole('option', { name: /Team helper/ })));
    await click('Save');
    const body = updateScheduledTask.mock.calls[0][1];
    expect(body.agentId).toBe(id(2));
    expect(body).not.toHaveProperty('appId');
    expect(fetchScheduledTaskAppTools).not.toHaveBeenCalled();
  });

  it('says when its agent is gone', async () => {
    fetchScheduledTask.mockResolvedValue({ ...TASK, agentId: id(7) });
    await renderEditor('/scheduled/st-1/edit');
    expect(screen.getByText(/This agent was deleted/)).toBeInTheDocument();
  });
});

describe("the agent page's Scheduled tab", () => {
  const renderTab = async agent => {
    await act(async () => {
      render(
        <MemoryRouter>
          <AgentScheduledTasks agent={agent} />
        </MemoryRouter>
      );
    });
  };

  it('lists the tasks of the agent and offers another one', async () => {
    fetchScheduledTasksOfAgent.mockResolvedValue({
      items: [
        {
          id: 'st-1',
          name: 'Morning digest',
          status: 'active',
          scheduleDescription: 'Every day at 08:00',
          lastRun: { id: 'r1', status: 'succeeded', agentEnd: { endState: 'done' } }
        }
      ]
    });
    await renderTab(AGENTS[0]);
    expect(fetchScheduledTasksOfAgent).toHaveBeenCalledWith(id(1));
    expect(screen.getByRole('link', { name: 'Morning digest' })).toHaveAttribute(
      'href',
      '/scheduled/st-1'
    );
    expect(screen.getByText(/^Last run: /)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Schedule this agent/ })).toHaveAttribute(
      'href',
      `/scheduled/new?agent=${id(1)}`
    );
  });

  it('offers no schedule where the person cannot create one', async () => {
    fetchScheduledTasksOfAgent.mockResolvedValue({ items: [] });
    await renderTab(AGENTS[3]);
    await waitFor(() => expect(screen.getByText(/fixed workflow/)).toBeInTheDocument());
    expect(screen.queryByTestId('schedule-agent')).toBeNull();
    await renderTab({ ...AGENTS[0], hasOwnIdentity: true });
    expect(screen.queryByTestId('schedule-agent')).toBeNull();
    mockCanCreate = false;
    await renderTab(AGENTS[0]);
    expect(screen.queryByTestId('schedule-agent')).toBeNull();
  });
});

describe('the link to a run chat', () => {
  it("opens a run of an agent in the agent's chat", () => {
    expect(runChatLink('chat', 'c1')).toBe('/apps/chat/c/c1');
    expect(runChatLink(id(1), 'c1')).toBe(`/agents/${id(1)}/chats/c1`);
  });
});
