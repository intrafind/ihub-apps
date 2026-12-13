// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { ScheduledTaskProposalCard } from '../../../client/src/features/tasks/components/ScheduledTaskProposalCard';
import { fetchScheduledTasks } from '../../../client/src/api';

/**
 * The confirmation card of a task the assistant proposes in a chat. It shows
 * what will be saved, so whether the task will remember between runs, and the
 * notify mode that only exists with memory, have to be on it before Save.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => {
    const t = (key, fallback, values) => {
      if (typeof fallback !== 'string') return key;
      return fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''));
    };
    return { t, i18n: { language: 'en' } };
  }
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => <span data-testid="icon" />
}));

jest.mock('../../../client/src/features/tasks/hooks/useScheduledTasks', () => ({
  useScheduledTasksAvailable: () => true
}));

jest.mock('../../../client/src/api', () => ({
  createScheduledTask: jest.fn(),
  deleteScheduledTask: jest.fn(),
  fetchScheduledTasks: jest.fn(),
  pauseScheduledTask: jest.fn(),
  resumeScheduledTask: jest.fn(),
  updateScheduledTask: jest.fn()
}));

const SUMMARY = {
  name: 'OpenWebUI changelog',
  appName: 'Chat',
  scheduleDescription: 'Every Monday at 08:00',
  instructions: 'Summarize the latest features.',
  notify: 'always'
};

async function renderCard(proposal) {
  render(
    <MemoryRouter>
      <ScheduledTaskProposalCard
        proposal={{ proposalId: 'p-1', draft: {}, ...proposal }}
        chatId="chat-1"
      />
    </MemoryRouter>
  );
  // A create card looks up whether it was saved already (once per page load); let that settle.
  await act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
}

const rowValue = label => screen.getByText(label, { selector: 'dt' }).nextSibling;

describe('ScheduledTaskProposalCard: memory', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
    fetchScheduledTasks.mockResolvedValue({ items: [] });
  });

  it('says that the task will remember between runs', async () => {
    await renderCard({ action: 'create', summary: { ...SUMMARY, memory: true } });
    expect(rowValue('Remember between runs')).toHaveTextContent('Yes');
  });

  it('says that the task will not remember between runs', async () => {
    await renderCard({ action: 'create', summary: { ...SUMMARY, memory: false } });
    expect(rowValue('Remember between runs')).toHaveTextContent('No');
  });

  it('shows the row on a proposal to change a task as well', async () => {
    await renderCard({
      action: 'update',
      taskId: 'st-1',
      summary: { ...SUMMARY, memory: true }
    });
    expect(rowValue('Remember between runs')).toHaveTextContent('Yes');
  });

  it('shows no row when the summary does not say (an older proposal)', async () => {
    await renderCard({ action: 'create', summary: SUMMARY });
    expect(screen.queryByText('Remember between runs')).not.toBeInTheDocument();
  });

  it('shows no row on a proposal to delete a task', async () => {
    await renderCard({
      action: 'delete',
      taskId: 'st-1',
      summary: { ...SUMMARY, memory: true }
    });
    expect(screen.queryByText('Remember between runs')).not.toBeInTheDocument();
  });

  it('names the notify mode "only when something changed"', async () => {
    await renderCard({
      action: 'create',
      summary: { ...SUMMARY, memory: true, notify: 'changes' }
    });
    expect(rowValue('Notify me')).toHaveTextContent(
      'Only when something changed (and on failures)'
    );
  });

  it('does not add a notify row for the other modes', async () => {
    await renderCard({
      action: 'create',
      summary: { ...SUMMARY, memory: true, notify: 'failure' }
    });
    expect(screen.queryByText('Notify me')).not.toBeInTheDocument();
  });
});

const JIRA = {
  id: 'integration:jira',
  name: 'Jira',
  icon: null,
  effects: ['read', 'write'],
  requiresApproval: true,
  connection: null
};
const CONFLUENCE = {
  id: 'integration:confluence',
  name: 'Confluence',
  icon: null,
  effects: ['read'],
  requiresApproval: false,
  connection: { mode: 'personal', status: 'not_connected', reason: null, connectable: true }
};
const EXCALIDRAW = {
  id: 'mcp:excalidraw',
  name: 'Excalidraw',
  icon: null,
  effects: ['write'],
  requiresApproval: false,
  connection: null
};

/** A cell's text as a screen reader gets it (no `aria-hidden` logo letters). */
function spokenText(element) {
  const copy = element.cloneNode(true);
  copy.querySelectorAll('[aria-hidden="true"]').forEach(node => node.remove());
  return copy.textContent;
}

describe('ScheduledTaskProposalCard: tools', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
    fetchScheduledTasks.mockResolvedValue({ items: [] });
  });

  it('shows web search as in the chat and every integration as a chip', async () => {
    await renderCard({
      action: 'create',
      summary: {
        ...SUMMARY,
        tools: ['Search tickets', 'Search pages'],
        webSearch: { enabled: true, fromChat: true },
        integrations: [JIRA, CONFLUENCE, EXCALIDRAW]
      }
    });
    expect(rowValue('Web search')).toHaveTextContent('On, as in this chat');
    const chips = Array.from(rowValue('Integrations').querySelectorAll('li')).map(spokenText);
    expect(chips).toEqual(['Jira· asks for approval', 'Confluencenot connected', 'Excalidraw']);
    // The names list of older cards is not shown next to the rows.
    expect(screen.queryByText('Tools and integrations')).not.toBeInTheDocument();
  });

  it('warns about an integration that is not connected, with a Connect link', async () => {
    await renderCard({
      action: 'create',
      summary: { ...SUMMARY, webSearch: null, integrations: [CONFLUENCE] }
    });
    expect(
      screen.getByText(
        'Confluence is not connected for you, so runs would stop before they use it.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Connect Confluence/ })).toHaveAttribute(
      'href',
      '/settings/integrations'
    );
    // No web search in the app: no row.
    expect(screen.queryByText('Web search')).not.toBeInTheDocument();
  });

  it('says how to get web search when the chat had it off', async () => {
    await renderCard({
      action: 'create',
      summary: { ...SUMMARY, webSearch: { enabled: false, fromChat: true }, integrations: [] }
    });
    expect(rowValue('Web search')).toHaveTextContent(
      'Off, as in this chat. Switch it on in the form if runs should search the web.'
    );
    expect(rowValue('Integrations')).toHaveTextContent('None');
  });

  it('does not say "as in this chat" for a task of another app', async () => {
    await renderCard({
      action: 'create',
      summary: { ...SUMMARY, webSearch: { enabled: false, fromChat: false }, integrations: [] }
    });
    expect(rowValue('Web search')).toHaveTextContent(/^Off$/);
  });

  it('falls back to the tool names when the server sent no tool summary', async () => {
    await renderCard({ action: 'create', summary: { ...SUMMARY, tools: ['Search tickets'] } });
    expect(screen.queryByText('None')).not.toBeInTheDocument();
    expect(screen.getByText(/Search tickets/)).toBeInTheDocument();
  });

  it('shows what a change adds and removes, and the web search change', async () => {
    await renderCard({
      action: 'update',
      taskId: 'st-1',
      summary: {
        ...SUMMARY,
        webSearch: { enabled: true },
        integrations: [JIRA, CONFLUENCE],
        toolChanges: { added: [JIRA], removed: [EXCALIDRAW], webSearch: 'on' }
      }
    });
    expect(spokenText(rowValue('Adds'))).toContain('Jira· read · write· asks for approval');
    expect(rowValue('Adds')).toHaveTextContent('Only what is on in this chat can be added.');
    expect(spokenText(rowValue('Removes'))).toBe('Excalidraw');
    expect(rowValue('Web search')).toHaveTextContent('Turned on');
    expect(rowValue('Unchanged')).toHaveTextContent('Confluence');
  });

  it('shows an integration whose actions change, with the actions, not as unchanged', async () => {
    const jiraChanged = {
      ...JIRA,
      connection: { mode: 'personal', status: 'not_connected', reason: null, connectable: true },
      addedTools: [{ id: 'jira_create', name: 'Create a ticket', effect: 'write' }],
      removedTools: [{ id: 'jira_comment', name: 'Add a comment' }]
    };
    await renderCard({
      action: 'update',
      taskId: 'st-1',
      summary: {
        ...SUMMARY,
        integrations: [jiraChanged, CONFLUENCE],
        toolChanges: { added: [], removed: [], changed: [jiraChanged], webSearch: null }
      }
    });
    const changes = rowValue('Changes');
    expect(spokenText(changes)).toContain('Jira· read · write· asks for approval');
    expect(changes).toHaveTextContent('Adds actions: Create a ticket (writes)');
    expect(changes).toHaveTextContent('Removes actions: Add a comment');
    expect(rowValue('Unchanged')).toHaveTextContent(/^Confluence$/);
    // A changed integration that is not connected is warned about too.
    expect(
      screen.getByText('Jira is not connected for you, so runs would stop before they use it.')
    ).toBeInTheDocument();
  });

  it('says plain On or Off for a change that leaves the tools alone', async () => {
    await renderCard({
      action: 'update',
      taskId: 'st-1',
      summary: { ...SUMMARY, webSearch: { enabled: false }, integrations: [JIRA] }
    });
    expect(rowValue('Web search')).toHaveTextContent(/^Off$/);
  });

  it('falls back to the tool names of an older proposal', async () => {
    await renderCard({
      action: 'create',
      summary: { ...SUMMARY, tools: ['Search tickets', 'Search pages'] }
    });
    expect(rowValue('Tools and integrations')).toHaveTextContent('Search tickets, Search pages');
  });
});
