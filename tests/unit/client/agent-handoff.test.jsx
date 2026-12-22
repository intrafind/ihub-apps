// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Handing a chat over to an agent: the chat menu offers it, the dialog lists
 * only the agents the person may use, hands the chat over and opens the
 * agent's new chat with the person's task as its first message; the agent
 * chat says where the conversation came from and that the agent reads it as
 * information. The menu entry is in `chat-page-header.test.jsx`.
 */

import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const AGENT_ID = 'agt_' + 'a'.repeat(32);
const OTHER_ID = 'agt_' + 'b'.repeat(32);
const mockApi = {
  fetchAgents: jest.fn(),
  handOverChat: jest.fn()
};
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchAgents: (...args) => mockApi.fetchAgents(...args),
  handOverChat: (...args) => mockApi.handOverChat(...args)
}));

const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  return { useTranslation: () => ({ t: enT, i18n: { language: 'en' } }) };
});

const { enT: t } = require('./helpers/i18nMock');
const HandoffDialog = require('../../../client/src/features/agents/components/HandoffDialog');
const AgentChatLine =
  require('../../../client/src/features/agents/components/AgentChatLine').default;

beforeEach(() => {
  mockApi.fetchAgents.mockReset();
  mockApi.handOverChat.mockReset();
  mockNavigate.mockReset();
});

function renderDialog(onClose = jest.fn(), props = {}) {
  render(
    <MemoryRouter>
      <HandoffDialog.default chatId="chat-1" onClose={onClose} {...props} />
    </MemoryRouter>
  );
  return onClose;
}

describe('handoffTargets', () => {
  it('leaves out agents whose chats the person may only read, suspended shares and fixed workflows', () => {
    const targets = HandoffDialog.handoffTargets([
      { id: 'own', access: 'owner' },
      { id: 'shared', access: 'use' },
      { id: 'provided', access: 'provided' },
      { id: 'reader', access: 'chatAccess' },
      { id: 'paused', access: 'use', suspended: 'ownerLeft' },
      { id: 'fixed', access: 'owner', mode: 'fixed' }
    ]);
    expect(targets.map(agent => agent.id)).toEqual(['own', 'shared', 'provided']);
  });
});

describe('HandoffDialog', () => {
  it('hands the chat over and opens the agent chat with the task as its first message', async () => {
    mockApi.fetchAgents.mockResolvedValue({
      items: [
        { id: AGENT_ID, name: 'Trip planner', goal: 'Plan trips', access: 'owner' },
        { id: OTHER_ID, name: 'Reader only', access: 'chatAccess' }
      ]
    });
    mockApi.handOverChat.mockResolvedValue({ chatId: 'agent-chat-9', kind: 'handoff' });
    const onClose = renderDialog();

    const choice = await screen.findByRole('radio', { name: /Trip planner/ });
    expect(choice).toBeChecked();
    expect(screen.queryByRole('radio', { name: /Reader only/ })).not.toBeInTheDocument();
    const task = screen.getByLabelText(t('agents.handoff.taskLabel'));
    expect(task).toHaveValue(t('agents.handoff.defaultTask'));
    fireEvent.change(task, { target: { value: 'Book the cheapest flight' } });
    fireEvent.click(screen.getByRole('button', { name: t('agents.handoff.submit') }));

    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    expect(mockApi.handOverChat).toHaveBeenCalledWith(AGENT_ID, 'chat-1');
    expect(onClose).toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith(
      `/agents/${AGENT_ID}/chats/agent-chat-9?prefill=Book+the+cheapest+flight&send=true`
    );
  });

  it('says why a handoff failed and stays open', async () => {
    mockApi.fetchAgents.mockResolvedValue({
      items: [{ id: AGENT_ID, name: 'Trip planner', access: 'owner' }]
    });
    mockApi.handOverChat.mockRejectedValue({
      originalError: { response: { data: { detail: 'This chat has nothing to hand over yet.' } } }
    });
    const onClose = renderDialog();
    await screen.findByRole('radio', { name: /Trip planner/ });
    fireEvent.click(screen.getByRole('button', { name: t('agents.handoff.submit') }));
    expect(await screen.findByText('This chat has nothing to hand over yet.')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('starts from the agent and the task typed with @agent', async () => {
    mockApi.fetchAgents.mockResolvedValue({
      items: [
        { id: AGENT_ID, name: 'Trip planner', access: 'owner' },
        { id: OTHER_ID, name: 'Report writer', access: 'use' }
      ]
    });
    renderDialog(jest.fn(), { initialAgentId: OTHER_ID, initialTask: '  Write it up  ' });
    expect(await screen.findByRole('radio', { name: /Report writer/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Trip planner/ })).not.toBeChecked();
    expect(screen.getByLabelText(t('agents.handoff.taskLabel'))).toHaveValue('Write it up');
  });

  it('closes without a discard question when the task typed with @agent is unchanged', async () => {
    mockApi.fetchAgents.mockResolvedValue({
      items: [{ id: AGENT_ID, name: 'Trip planner', access: 'owner' }]
    });
    const onClose = renderDialog(jest.fn(), {
      initialAgentId: AGENT_ID,
      initialTask: 'Book the flight'
    });
    await screen.findByRole('radio', { name: /Trip planner/ });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByText(t('common.discardDialog.title'))).not.toBeInTheDocument();
  });

  it('asks before discarding a task changed in the dialog', async () => {
    mockApi.fetchAgents.mockResolvedValue({
      items: [{ id: AGENT_ID, name: 'Trip planner', access: 'owner' }]
    });
    const onClose = renderDialog(jest.fn(), {
      initialAgentId: AGENT_ID,
      initialTask: 'Book the flight'
    });
    await screen.findByRole('radio', { name: /Trip planner/ });
    fireEvent.change(screen.getByLabelText(t('agents.handoff.taskLabel')), {
      target: { value: 'Book the flight and the hotel' }
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByText(t('common.discardDialog.title'))).toBeInTheDocument();
  });

  it('chooses nothing for an agent the chat cannot go to, and keeps the default task', async () => {
    mockApi.fetchAgents.mockResolvedValue({
      items: [
        { id: AGENT_ID, name: 'Trip planner', access: 'owner' },
        { id: OTHER_ID, name: 'Reader only', access: 'chatAccess' },
        { id: 'agt_' + 'c'.repeat(32), name: 'Report writer', access: 'use' }
      ]
    });
    renderDialog(jest.fn(), { initialAgentId: OTHER_ID, initialTask: '' });
    await screen.findByRole('radio', { name: /Trip planner/ });
    expect(screen.queryByRole('radio', { checked: true })).not.toBeInTheDocument();
    expect(screen.getByLabelText(t('agents.handoff.taskLabel'))).toHaveValue(
      t('agents.handoff.defaultTask')
    );
  });

  it('points to creating an agent when the person has none', async () => {
    mockApi.fetchAgents.mockResolvedValue({ items: [] });
    renderDialog();
    expect(await screen.findByTestId('handoff-no-agents')).toHaveTextContent(
      t('agents.handoff.noAgents')
    );
    expect(screen.getByRole('link', { name: t('agents.handoff.createAgent') })).toHaveAttribute(
      'href',
      '/agents/new'
    );
    expect(screen.getByRole('button', { name: t('agents.handoff.submit') })).toBeDisabled();
  });
});

describe('the agent chat of a handoff', () => {
  const app = { id: AGENT_ID, name: { en: 'Trip planner' }, agent: { id: AGENT_ID, version: 1 } };

  it('says it was handed over, from where, and that the copy is information', () => {
    render(
      <MemoryRouter>
        <AgentChatLine
          app={app}
          handoff={{
            sourceChatId: 'chat-1',
            sourceAppId: 'chat',
            sourceTitle: 'Lisbon in May',
            messageCount: 3,
            handedOverAt: '2026-12-21T08:00:00.000Z'
          }}
        />
      </MemoryRouter>
    );
    const line = screen.getByTestId('agent-chat-line');
    expect(line).toHaveTextContent(t('agents.chat.kind.handoff'));
    const note = screen.getByTestId('handoff-note');
    expect(note).toHaveTextContent('Handed over with 3 messages from');
    expect(note).toHaveTextContent(t('agents.handoff.noteData'));
    expect(note).not.toHaveTextContent('copied with it');
    expect(screen.getByRole('link', { name: 'Lisbon in May' })).toHaveAttribute(
      'href',
      '/apps/chat/c/chat-1'
    );
  });

  it('says how many files were copied and how many were left out', () => {
    render(
      <MemoryRouter>
        <AgentChatLine
          app={app}
          handoff={{
            sourceChatId: 'chat-1',
            sourceAppId: 'chat',
            sourceTitle: 'Lisbon in May',
            messageCount: 3,
            fileCount: 2,
            filesSkipped: 1,
            handedOverAt: '2026-12-21T08:00:00.000Z'
          }}
        />
      </MemoryRouter>
    );
    const note = screen.getByTestId('handoff-note');
    expect(note).toHaveTextContent('2 files were copied with it.');
    expect(note).toHaveTextContent('1 file did not fit and was left out.');
  });

  it('shows no note in a chat that was not handed over', () => {
    render(
      <MemoryRouter>
        <AgentChatLine app={app} />
      </MemoryRouter>
    );
    expect(screen.queryByTestId('handoff-note')).not.toBeInTheDocument();
    expect(screen.getByTestId('agent-chat-line')).toHaveTextContent(
      t('agents.chat.kind.conversation')
    );
  });
});
