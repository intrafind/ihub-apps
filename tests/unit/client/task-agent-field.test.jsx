// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import TaskAgentField from '../../../client/src/features/tasks/components/TaskAgentField';
import AgentScheduledTasks from '../../../client/src/features/agents/components/AgentScheduledTasks';
import { runChatLink } from '../../../client/src/features/tasks/utils/taskFormat';
import {
  fetchAgents,
  fetchScheduledTasksOfAgent,
  updateScheduledTask
} from '../../../client/src/api';

/**
 * A scheduled task that runs as an agent: the task's Agent field attaches one
 * of the viewer's agents (or one shared with them) and detaches it after a
 * question; the agent page's Scheduled tab lists the tasks that run as it.
 */

jest.mock('react-i18next', () => {
  const en = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], en);
  const t = (key, fallback, values) => {
    const options = typeof fallback === 'object' ? fallback : values;
    const plural =
      options && typeof options.count === 'number'
        ? lookup(`${key}_${options.count === 1 ? 'one' : 'other'}`)
        : null;
    const found = plural || lookup(key);
    const text = typeof found === 'string' ? found : typeof fallback === 'string' ? fallback : key;
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => <span data-testid="icon" />
}));

jest.mock('../../../client/src/shared/components/Modal', () => ({
  __esModule: true,
  default: ({ isOpen, children }) => (isOpen ? <div role="dialog">{children}</div> : null)
}));

let mockUser = { id: 'u1', isAdmin: false };
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: mockUser })
}));
jest.mock('../../../client/src/api', () => ({
  fetchAgents: jest.fn(),
  fetchScheduledTasksOfAgent: jest.fn(),
  updateScheduledTask: jest.fn()
}));

const AGENTS = [
  { id: 'agt_00000000000000000000000000000001', name: 'Digest agent', access: 'owner' },
  {
    id: 'agt_00000000000000000000000000000002',
    name: 'Team helper',
    access: 'use',
    owner: { name: 'Bob' }
  },
  {
    id: 'agt_00000000000000000000000000000003',
    name: 'Paused one',
    access: 'use',
    suspended: 'ownerInactive'
  },
  {
    id: 'agt_00000000000000000000000000000004',
    name: 'Fixed one',
    access: 'owner',
    mode: 'fixed'
  }
];

const TASK = { id: 'st-1', name: 'Morning digest', appId: 'chat', agentId: null };

async function renderField(task, onChanged = jest.fn(), props = {}) {
  await act(async () => {
    render(
      <MemoryRouter>
        <TaskAgentField task={task} appName="Chat" onChanged={onChanged} {...props} />
      </MemoryRouter>
    );
  });
  return onChanged;
}

beforeEach(() => {
  jest.clearAllMocks();
  fetchAgents.mockResolvedValue({ items: AGENTS, limits: {}, canShare: false });
});

describe('the Agent field of a scheduled task', () => {
  it('attaches one of the usable agents, shared ones named with their owner', async () => {
    const saved = { ...TASK, agentId: AGENTS[1].id };
    updateScheduledTask.mockResolvedValue(saved);
    const onChanged = await renderField(TASK);
    expect(screen.getByText('None')).toBeInTheDocument();
    expect(screen.getByText('The task runs with the app Chat.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run as an agent' }));
    const select = screen.getByLabelText('Agent');
    const options = Array.from(select.options).map(option => option.textContent);
    expect(options).toEqual(['Digest agent', 'Team helper (shared by Bob)']);
    fireEvent.change(select, { target: { value: AGENTS[1].id } });
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Run as this agent' }))
    );
    expect(updateScheduledTask).toHaveBeenCalledWith('st-1', { agentId: AGENTS[1].id });
    expect(onChanged).toHaveBeenCalledWith(saved);
  });

  it('names the agent with a link and detaches only after the question', async () => {
    updateScheduledTask.mockResolvedValue({ ...TASK, agentId: null });
    const onChanged = await renderField({ ...TASK, agentId: AGENTS[0].id });
    expect(screen.getByRole('link', { name: 'Digest agent' })).toHaveAttribute(
      'href',
      `/agents/${AGENTS[0].id}`
    );
    fireEvent.click(screen.getByRole('button', { name: 'Detach' }));
    expect(
      screen.getByText(
        'The next runs use the app Chat again. Earlier run chats stay with the agent.'
      )
    ).toBeInTheDocument();
    expect(updateScheduledTask).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    await act(async () => fireEvent.click(Array.from(dialog.querySelectorAll('button')).at(-1)));
    expect(updateScheduledTask).toHaveBeenCalledWith('st-1', { agentId: null });
    expect(onChanged).toHaveBeenCalled();
  });

  it('keeps Detach while agents are off, and offers no new agent then', async () => {
    await renderField({ ...TASK, agentId: AGENTS[0].id }, jest.fn(), { canAttach: false });
    expect(screen.getByRole('button', { name: 'Detach' })).toBeInTheDocument();
    cleanup();
    await renderField(TASK, jest.fn(), { canAttach: false });
    expect(screen.queryByRole('button', { name: 'Run as an agent' })).toBeNull();
  });

  it('shows the server error in the dialog', async () => {
    updateScheduledTask.mockRejectedValue({
      response: { data: { detail: 'The agent cannot be used now' } }
    });
    await renderField(TASK);
    fireEvent.click(screen.getByRole('button', { name: 'Run as an agent' }));
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Run as this agent' }))
    );
    expect(screen.getByText('The agent cannot be used now')).toBeInTheDocument();
  });
});

describe("the agent page's Scheduled tab", () => {
  it('lists the tasks that run as the agent with how their last run ended', async () => {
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
    await act(async () => {
      render(
        <MemoryRouter>
          <AgentScheduledTasks agentId={AGENTS[0].id} />
        </MemoryRouter>
      );
    });
    expect(fetchScheduledTasksOfAgent).toHaveBeenCalledWith(AGENTS[0].id);
    expect(screen.getByRole('link', { name: 'Morning digest' })).toHaveAttribute(
      'href',
      '/scheduled/st-1'
    );
    expect(screen.getByText('Every day at 08:00')).toBeInTheDocument();
    expect(screen.getByText(/^Last run: /)).toBeInTheDocument();
  });

  it('says how to attach a task when none runs as the agent', async () => {
    fetchScheduledTasksOfAgent.mockResolvedValue({ items: [] });
    await act(async () => {
      render(
        <MemoryRouter>
          <AgentScheduledTasks agentId={AGENTS[0].id} />
        </MemoryRouter>
      );
    });
    expect(screen.getByTestId('agent-scheduled-empty')).toHaveTextContent('Run as an agent');
    expect(screen.getByRole('link', { name: 'Open Scheduled' })).toHaveAttribute(
      'href',
      '/scheduled'
    );
  });
});

describe('the link to a run chat', () => {
  it("opens a run as an agent in the agent's chat", () => {
    expect(runChatLink('chat', 'c1')).toBe('/apps/chat/c/c1');
    expect(runChatLink(AGENTS[0].id, 'c1')).toBe(`/agents/${AGENTS[0].id}/chats/c1`);
  });
});
