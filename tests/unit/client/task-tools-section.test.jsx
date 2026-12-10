// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import TaskToolsSection from '../../../client/src/features/tasks/components/TaskToolsSection';
import {
  initialToolSelection,
  normalizeToolOptions,
  selectionToTask,
  setIntegrationOn,
  setToolOn,
  summarizeSelection,
  toolsNoLongerOffered
} from '../../../client/src/features/tasks/utils/taskTools';
import { AnnouncerProvider } from '../../../client/src/shared/announce/AnnouncerProvider';

/**
 * "Tools and integrations" of the task form: one row per integration (web
 * search first), a switch per row, the actions of a row behind a disclosure,
 * "Reset to my defaults" with Undo, and a filter for long lists.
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
  default: ({ name }) => <span aria-hidden="true" data-testid={`icon-${name}`} />
}));

const row = (id, name, toolIds, extra = {}) => ({
  id: `integration:${id}`,
  kind: 'integration',
  name,
  icon: null,
  effects: ['read'],
  connection: null,
  toolIds,
  requiresApproval: false,
  ...extra
});
const tool = (id, name, integrationId, effect = 'read') => ({
  id,
  name,
  toggleable: true,
  integrationId,
  effect
});

const JIRA = row('jira', 'Jira', ['jira_search', 'jira_read', 'jira_create'], {
  effects: ['read', 'write'],
  requiresApproval: true
});
const CONFLUENCE = row('confluence', 'Confluence', ['conf_search'], {
  connection: { mode: 'personal', status: 'not_connected', reason: null, connectable: true }
});

function makeOptions(overrides = {}) {
  return normalizeToolOptions({
    items: [
      tool('jira_search', 'Search tickets', 'integration:jira'),
      tool('jira_read', 'Read a ticket', 'integration:jira'),
      tool('jira_create', 'Create a ticket', 'integration:jira', 'write'),
      tool('conf_search', 'Search pages', 'integration:confluence'),
      { id: 'sources', name: 'Project knowledge', toggleable: false, integrationId: null }
    ],
    integrations: [JIRA, CONFLUENCE],
    alwaysIncluded: [{ id: 'sources', name: 'Project knowledge' }],
    webSearch: { available: true, enabledByDefault: false, toolIds: ['read_url'] },
    defaults: {
      source: 'user',
      enabledTools: ['jira_search', 'jira_read', 'jira_create', 'sources'],
      websearchEnabled: true
    },
    appDefaults: { enabledTools: ['jira_search', 'sources'], websearchEnabled: false },
    ...overrides
  });
}

/** The section with its selection kept in state, as the form keeps it. */
function Harness({ options, initial, onSelection, ...props }) {
  const [selection, setSelection] = useState(initial);
  return (
    <TaskToolsSection
      options={options}
      selection={selection}
      onChange={next => {
        setSelection(next);
        onSelection?.(next);
      }}
      {...props}
    />
  );
}

function renderSection({
  options = makeOptions(),
  initial = { enabledTools: [], websearchEnabled: false },
  ...props
} = {}) {
  const changes = [];
  render(
    <MemoryRouter>
      <AnnouncerProvider>
        <Harness
          options={options}
          initial={initial}
          onSelection={next => changes.push(next)}
          {...props}
        />
      </AnnouncerProvider>
    </MemoryRouter>
  );
  return { changes, last: () => changes[changes.length - 1] };
}

describe('TaskToolsSection: rows', () => {
  it('lists web search first, then one row per integration, never one per action', () => {
    renderSection();
    const switches = screen.getAllByRole('switch');
    expect(switches.map(element => element.getAttribute('aria-labelledby'))).toHaveLength(3);
    expect(switches[0]).toHaveAccessibleName('Web search');
    expect(switches[1]).toHaveAccessibleName('Jira');
    expect(switches[2]).toHaveAccessibleName('Confluence');
    expect(screen.queryByRole('checkbox', { name: 'Search tickets' })).not.toBeInTheDocument();
  });

  it('describes a switch by its badges and effects, and names the actions disclosure', () => {
    renderSection({ initial: { enabledTools: ['jira_search'], websearchEnabled: false } });
    const jira = screen.getByRole('switch', { name: 'Jira' });
    expect(jira).toHaveAccessibleDescription(
      'Asks for approval read · write Runs pause and ask you before they write.'
    );
    const disclosure = screen.getByRole('button', { name: 'Jira: 1 of 3 actions' });
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById(disclosure.getAttribute('aria-controls'))).not.toBeVisible();
  });

  it('shows "Not connected" with a hint and a Connect link once the row is on', () => {
    renderSection({ initial: { enabledTools: ['conf_search'], websearchEnabled: false } });
    const confluence = screen.getByRole('switch', { name: 'Confluence' });
    expect(confluence).toHaveAccessibleDescription(
      'Not connected read Not connected for you. Runs stop before they use it.'
    );
    expect(screen.getByRole('link', { name: /Connect Confluence/ })).toHaveAttribute(
      'href',
      '/settings/integrations'
    );
  });

  it('shows the summary line and the always-included note', () => {
    renderSection({
      initial: { enabledTools: ['jira_search', 'conf_search', 'sources'], websearchEnabled: true }
    });
    expect(
      screen.getByText('Web search on · 2 of 2 integrations on · 1 ask for approval')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Always part of the app, so not switchable here: Project knowledge')
    ).toBeInTheDocument();
  });

  it('names only the always-included tools the task has', () => {
    renderSection({ initial: { enabledTools: ['jira_search'], websearchEnabled: false } });
    expect(screen.queryByText(/Always part of the app/)).not.toBeInTheDocument();
  });

  it('has no web search row when the app has no web search, and leaves it out of the summary', () => {
    renderSection({ options: makeOptions({ webSearch: { available: false } }) });
    expect(screen.queryByRole('switch', { name: 'Web search' })).not.toBeInTheDocument();
    expect(screen.getByText('0 of 2 integrations on')).toBeInTheDocument();
  });

  it('switches web search on its own', () => {
    const { last } = renderSection();
    fireEvent.click(screen.getByRole('switch', { name: 'Web search' }));
    expect(last()).toEqual({ enabledTools: [], websearchEnabled: true });
  });
});

describe('TaskToolsSection: actions of a row', () => {
  function openJira() {
    fireEvent.click(screen.getByRole('button', { name: /^Jira: / }));
    return within(screen.getByRole('group', { name: 'Actions this task may use' }));
  }

  it('switches a row on with all its actions', () => {
    const { last } = renderSection();
    fireEvent.click(screen.getByRole('switch', { name: 'Jira' }));
    expect(last().enabledTools).toEqual(['jira_search', 'jira_read', 'jira_create']);
    expect(screen.getByRole('button', { name: 'Jira: 3 actions' })).toBeInTheDocument();
  });

  it('marks writing actions and switches the row off when the last one is unticked', () => {
    renderSection({ initial: { enabledTools: ['jira_search'], websearchEnabled: false } });
    const panel = openJira();
    expect(screen.getByRole('button', { name: 'Jira: 1 of 3 actions' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(panel.getByText('(writes)')).toBeInTheDocument();
    expect(panel.getByRole('checkbox', { name: 'Search tickets' })).toBeChecked();
    expect(panel.getByRole('checkbox', { name: /Create a ticket/ })).not.toBeChecked();

    fireEvent.click(panel.getByRole('checkbox', { name: 'Search tickets' }));
    expect(screen.getByRole('switch', { name: 'Jira' })).not.toBeChecked();

    // Switched on again with nothing left to restore: all actions.
    fireEvent.click(screen.getByRole('switch', { name: 'Jira' }));
    expect(screen.getByRole('button', { name: 'Jira: 3 actions' })).toBeInTheDocument();
  });

  it('keeps a subset of actions when the row is switched off and on again', () => {
    const { last } = renderSection({
      initial: { enabledTools: ['jira_search', 'jira_read'], websearchEnabled: false }
    });
    const jira = screen.getByRole('switch', { name: 'Jira' });
    fireEvent.click(jira);
    expect(last().enabledTools).toEqual([]);
    fireEvent.click(jira);
    expect(last().enabledTools).toEqual(['jira_search', 'jira_read']);
    expect(screen.getByRole('button', { name: 'Jira: 2 of 3 actions' })).toBeInTheDocument();
  });

  it('switches an off row on with the one action ticked', () => {
    const { last } = renderSection();
    const panel = openJira();
    fireEvent.click(panel.getByRole('checkbox', { name: 'Read a ticket' }));
    expect(last().enabledTools).toEqual(['jira_read']);
    expect(screen.getByRole('switch', { name: 'Jira' })).toBeChecked();
  });
});

describe('TaskToolsSection: reset to the defaults', () => {
  it("applies the user's defaults, says what it did, and Undo brings the choice back", () => {
    const before = { enabledTools: ['conf_search'], websearchEnabled: false };
    const { last } = renderSection({ initial: before });

    fireEvent.click(screen.getByRole('button', { name: 'Reset to my defaults' }));
    expect(last()).toEqual({
      enabledTools: ['jira_search', 'jira_read', 'jira_create', 'sources'],
      websearchEnabled: true
    });
    expect(
      screen.getAllByText(
        'Reset to your defaults for this app: 1 integrations on, web search on.'
      )[0]
    ).toBeVisible();
    // Said once through the page's live region as well.
    expect(screen.getByTestId('announcer')).toHaveTextContent(
      'Reset to your defaults for this app: 1 integrations on, web search on.'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(last()).toEqual(before);
    expect(screen.getByText('Your choice is back.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('says "app defaults" when the user saved no defaults of their own', () => {
    renderSection({
      options: makeOptions({
        defaults: { source: 'app', enabledTools: ['jira_search'], websearchEnabled: false }
      })
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reset to app defaults' }));
    expect(
      screen.getAllByText("Reset to the app's defaults: 1 integrations on, web search off.")[0]
    ).toBeVisible();
  });
});

describe('TaskToolsSection: collapsed summary and legacy note', () => {
  it('starts as chips with a Change button, and opens the list with the focus on the first switch', () => {
    renderSection({
      startCollapsed: true,
      initial: { enabledTools: ['conf_search'], websearchEnabled: true }
    });
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Confluence is not connected for you. Connect it now, or runs stop before they use it.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('not connected')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Change tools and integrations' }));
    expect(screen.getByRole('switch', { name: 'Web search' })).toHaveFocus();
    // In the list, the row's hint says it; the panel is not repeated.
    expect(
      screen.queryByText(
        'Confluence is not connected for you. Connect it now, or runs stop before they use it.'
      )
    ).not.toBeInTheDocument();
  });

  it("explains that a task that followed the app's defaults keeps what is on", () => {
    renderSection({ legacy: true });
    expect(
      screen.getByText(
        "This task used the app's defaults. When you save, it keeps what is on below and no longer follows later changes to the app."
      )
    ).toBeInTheDocument();
  });
});

describe('TaskToolsSection: tools no longer offered', () => {
  it('stays visible when the app offers nothing but the task lists tools that will be removed', () => {
    renderSection({
      options: makeOptions({
        items: [],
        integrations: [],
        alwaysIncluded: [],
        webSearch: { available: false, toolIds: ['read_url'] }
      }),
      initial: { enabledTools: ['gone_tool', 'read_url'], websearchEnabled: false }
    });
    expect(screen.getByRole('region', { name: 'Tools and integrations' })).toBeInTheDocument();
    // The web search tool does not count.
    expect(
      screen.getByText(
        '1 saved tools are no longer offered by the app. They are removed when you save.'
      )
    ).toBeInTheDocument();
  });

  it('renders nothing when the app offers nothing and nothing is lost', () => {
    renderSection({
      options: makeOptions({
        items: [],
        integrations: [],
        alwaysIncluded: [],
        webSearch: { available: false, toolIds: ['read_url'] }
      }),
      initial: { enabledTools: ['read_url'], websearchEnabled: false }
    });
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });
});

describe('TaskToolsSection: filter', () => {
  const many = Array.from({ length: 9 }, (_, index) =>
    row(`i${index}`, `Integration ${index}`, [`t${index}`])
  );
  const manyOptions = makeOptions({
    items: many.map(entry => tool(entry.toolIds[0], `Tool ${entry.name}`, entry.id)),
    integrations: many
  });

  it('is not shown for a short list', () => {
    renderSection();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('filters by name and says when nothing matches', () => {
    renderSection({ options: manyOptions });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter integrations' }), {
      target: { value: 'Integration 3' }
    });
    expect(screen.getAllByRole('switch')).toHaveLength(1);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter integrations' }), {
      target: { value: 'nothing like it' }
    });
    expect(screen.getByText('No integrations match.')).toBeInTheDocument();
  });

  it('keeps a row switched under "On" visible until the filter changes, and says how many it shows', () => {
    jest.useFakeTimers();
    try {
      renderSection({
        options: manyOptions,
        initial: { enabledTools: ['t1', 't2'], websearchEnabled: false }
      });
      const on = screen.getByRole('button', { name: 'On 2' });
      fireEvent.click(on);
      expect(on).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getAllByRole('switch')).toHaveLength(2);
      act(() => {
        jest.advanceTimersByTime(1000);
      });
      expect(screen.getByTestId('announcer')).toHaveTextContent('2 shown');

      fireEvent.click(screen.getByRole('switch', { name: 'Integration 1' }));
      expect(screen.getAllByRole('switch')).toHaveLength(2);

      fireEvent.click(screen.getByRole('button', { name: 'On 1' }));
      expect(screen.getAllByRole('switch')).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('taskTools: the selection a task starts from and saves', () => {
  const options = makeOptions();

  it("starts a new task from the user's defaults", () => {
    expect(initialToolSelection(options, { kind: 'new' })).toEqual({
      enabledTools: ['jira_search', 'jira_read', 'jira_create', 'sources'],
      websearchEnabled: true,
      legacy: false
    });
  });

  it("shows a task without its own selection with the app's defaults, marked legacy", () => {
    expect(
      initialToolSelection(options, { kind: 'task', enabledTools: null, websearchEnabled: null })
    ).toEqual({ enabledTools: ['jira_search', 'sources'], websearchEnabled: false, legacy: true });
    // A task's own list stays as it is, without the always-included tools it
    // does not have.
    expect(
      initialToolSelection(options, { kind: 'task', enabledTools: [], websearchEnabled: true })
    ).toEqual({ enabledTools: [], websearchEnabled: true, legacy: false });
  });

  it('starts an older task that lists a web search tool with web search on', () => {
    expect(
      initialToolSelection(options, {
        kind: 'task',
        enabledTools: ['jira_search', 'read_url'],
        websearchEnabled: null
      })
    ).toMatchObject({ websearchEnabled: true, legacy: false });
    // An explicit switch decides.
    expect(
      initialToolSelection(options, {
        kind: 'task',
        enabledTools: ['jira_search', 'read_url'],
        websearchEnabled: false
      })
    ).toMatchObject({ websearchEnabled: false, legacy: false });
    // Without a web search tool: the app's default.
    expect(
      initialToolSelection(options, {
        kind: 'task',
        enabledTools: ['jira_search'],
        websearchEnabled: null
      })
    ).toMatchObject({ websearchEnabled: false });
  });

  it('does not count web search tools as no longer offered', () => {
    expect(toolsNoLongerOffered(['jira_search', 'read_url', 'gone'], options)).toEqual(['gone']);
  });

  it('saves the selection as a list, without tools the app no longer offers', () => {
    expect(
      selectionToTask(options, {
        enabledTools: ['jira_read', 'gone', 'read_url', 'sources'],
        websearchEnabled: true
      })
    ).toEqual({ enabledTools: ['jira_read', 'sources'], websearchEnabled: true });
    expect(
      selectionToTask(makeOptions({ webSearch: { available: false } }), {
        enabledTools: [],
        websearchEnabled: true
      })
    ).toEqual({ enabledTools: [] });
    expect(
      selectionToTask(options, { enabledTools: ['sources', 'jira_read'], websearchEnabled: false })
        .enabledTools
    ).toEqual(['sources', 'jira_read']);
  });

  it('saves an unchanged task with exactly the tools it had', () => {
    for (const enabledTools of [['jira_read'], ['jira_read', 'sources']]) {
      const start = initialToolSelection(options, { kind: 'task', enabledTools });
      expect(selectionToTask(options, start).enabledTools).toEqual(enabledTools);
    }
  });

  it('starts a new task with the always-included tools, so saving keeps them', () => {
    const start = initialToolSelection(options, { kind: 'new' });
    expect(selectionToTask(options, start).enabledTools).toContain('sources');
  });

  it('does not count always-included tools as integrations', () => {
    expect(
      summarizeSelection(options, { enabledTools: ['sources'], websearchEnabled: false })
    ).toMatchObject({ onRows: [], total: 2, approval: 0 });
  });

  it('switches a row on with what it had, or all its actions', () => {
    expect(setIntegrationOn(['x'], JIRA, options.items, true)).toEqual([
      'x',
      'jira_search',
      'jira_read',
      'jira_create'
    ]);
    expect(setIntegrationOn(['x'], JIRA, options.items, true, ['jira_read'])).toEqual([
      'x',
      'jira_read'
    ]);
    expect(setIntegrationOn(['x', 'jira_read'], JIRA, options.items, false)).toEqual(['x']);
    expect(setToolOn(['jira_read'], 'jira_read', false)).toEqual([]);
  });
});
