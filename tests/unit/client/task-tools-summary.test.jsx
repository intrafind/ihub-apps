// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import TaskToolsSummary from '../../../client/src/features/tasks/components/TaskToolsSummary';
import { fetchScheduledTaskAppTools } from '../../../client/src/api';

/**
 * The tools of a saved task on its page: a summary line and chips, by name,
 * instead of the raw tool ids.
 */

jest.mock('react-i18next', () => {
  const t = (key, fallback, values) => {
    if (typeof fallback !== 'string') return key;
    return fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''));
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => <span aria-hidden="true" />
}));

jest.mock('../../../client/src/api', () => ({
  fetchScheduledTaskAppTools: jest.fn()
}));

const OPTIONS = {
  items: [
    {
      id: 'jira_search',
      name: 'Search tickets',
      toggleable: true,
      integrationId: 'integration:jira'
    },
    { id: 'conf_search', name: 'Search pages', toggleable: true, integrationId: 'integration:conf' }
  ],
  integrations: [
    {
      id: 'integration:jira',
      kind: 'integration',
      name: 'Jira',
      icon: null,
      effects: ['read'],
      connection: null,
      toolIds: ['jira_search'],
      requiresApproval: true
    },
    {
      id: 'integration:conf',
      kind: 'integration',
      name: 'Confluence',
      icon: null,
      effects: ['read'],
      connection: null,
      toolIds: ['conf_search'],
      requiresApproval: false
    }
  ],
  alwaysIncluded: [],
  webSearch: { available: true, enabledByDefault: false, toolIds: ['read_url'] },
  defaults: { source: 'app', enabledTools: [], websearchEnabled: false },
  appDefaults: { enabledTools: ['conf_search'], websearchEnabled: true }
};

async function flush() {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
}

function view(task) {
  return (
    <MemoryRouter>
      <TaskToolsSummary task={{ appId: 'research', ...task }} />
    </MemoryRouter>
  );
}

async function renderSummary(task) {
  const result = render(view(task));
  await flush();
  return result;
}

function setVisibility(state) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

const chips = () =>
  screen.getAllByRole('listitem').map(item => {
    const copy = item.cloneNode(true);
    copy.querySelectorAll('[aria-hidden="true"]').forEach(node => node.remove());
    return copy.textContent;
  });

describe('TaskToolsSummary', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    fetchScheduledTaskAppTools.mockResolvedValue(OPTIONS);
  });

  it('names what is on, and strikes what the app no longer offers', async () => {
    await renderSummary({
      enabledTools: ['jira_search', 'excalidraw_draw'],
      websearchEnabled: false
    });
    expect(fetchScheduledTaskAppTools).toHaveBeenCalledWith('research');
    expect(
      screen.getByText('Web search off · 1 integrations on · 1 ask for approval')
    ).toBeInTheDocument();
    expect(chips()).toEqual(['Jira· asks for approval', 'excalidraw_draw(no longer offered)']);
    expect(screen.getByText('excalidraw_draw')).toHaveClass('line-through');
  });

  it("shows what a task without its own selection runs with: the app's defaults", async () => {
    await renderSummary({ enabledTools: null, websearchEnabled: null });
    expect(screen.getByText("(app's defaults)")).toBeInTheDocument();
    expect(chips()).toEqual(['Web search', 'Confluence']);
  });

  it('does not show the web search tool of an older task as no longer offered', async () => {
    await renderSummary({ enabledTools: ['jira_search', 'read_url'], websearchEnabled: null });
    expect(chips()).toEqual(['Web search', 'Jira· asks for approval']);
    expect(screen.queryByText(/no longer offered/)).not.toBeInTheDocument();
  });

  it("shows another app's options only once they are loaded for that app", async () => {
    const { rerender } = await renderSummary({
      enabledTools: ['jira_search'],
      websearchEnabled: false
    });
    expect(chips()).toEqual(['Jira· asks for approval']);

    let finish;
    fetchScheduledTaskAppTools.mockReturnValue(new Promise(resolve => (finish = resolve)));
    rerender(view({ appId: 'other', enabledTools: ['other_tool'], websearchEnabled: false }));
    await flush();
    // The first app's options do not describe this task: the saved ids show.
    expect(screen.getByText('other_tool')).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();

    await act(async () => finish({ ...OPTIONS, items: [], integrations: [] }));
    await flush();
    expect(chips()).toEqual(['other_tool(no longer offered)']);
  });

  it('loads the options again when the page becomes visible again', async () => {
    await renderSummary({ enabledTools: ['jira_search'], websearchEnabled: false });
    expect(fetchScheduledTaskAppTools).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    expect(fetchScheduledTaskAppTools).toHaveBeenCalledTimes(1);

    fetchScheduledTaskAppTools.mockResolvedValue({
      ...OPTIONS,
      integrations: OPTIONS.integrations.map(row =>
        row.id === 'integration:jira'
          ? { ...row, connection: { mode: 'personal', status: 'not_connected' } }
          : row
      )
    });
    setVisibility('visible');
    await flush();
    expect(fetchScheduledTaskAppTools).toHaveBeenCalledTimes(2);
    expect(chips()).toEqual(['Jira· asks for approvalnot connected']);
  });

  it('shows the saved ids when the options cannot be loaded', async () => {
    fetchScheduledTaskAppTools.mockRejectedValue(new Error('offline'));
    await renderSummary({ enabledTools: ['jira_search'], websearchEnabled: false });
    expect(screen.getByText('jira_search')).toBeInTheDocument();
  });
});
