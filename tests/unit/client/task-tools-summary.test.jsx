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
  webSearch: { available: true, enabledByDefault: false },
  defaults: { source: 'app', enabledTools: [], websearchEnabled: false },
  appDefaults: { enabledTools: ['conf_search'], websearchEnabled: true }
};

async function renderSummary(task) {
  render(
    <MemoryRouter>
      <TaskToolsSummary task={{ appId: 'research', ...task }} />
    </MemoryRouter>
  );
  await act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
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

  it('shows the saved ids when the options cannot be loaded', async () => {
    fetchScheduledTaskAppTools.mockRejectedValue(new Error('offline'));
    await renderSummary({ enabledTools: ['jira_search'], websearchEnabled: false });
    expect(screen.getByText('jira_search')).toBeInTheDocument();
  });
});
