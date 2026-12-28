// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import TaskEditorPage, {
  chatToolsToTask
} from '../../../client/src/features/tasks/pages/TaskEditorPage';
import {
  createScheduledTask,
  fetchIntegrationScopes,
  fetchModels,
  fetchScheduledTask,
  fetchScheduledTaskAppTools,
  updateScheduledTask
} from '../../../client/src/api';
import { useScheduledTaskLimits } from '../../../client/src/features/tasks/hooks/useScheduledTasksConfig';

/**
 * The tools of a task in the form. A task always saves an explicit selection
 * (tool ids and the web search switch):
 *
 * - "Schedule this…" hands the form the chat's `enabledTools` (references such
 *   as `ifinder`) and its web search switch; the server resolves the
 *   references (`selected`), and the task keeps exactly what the chat had on.
 * - A new task from scratch starts from the user's own defaults for the app.
 * - A saved task shows its own selection; one saved before tasks kept their
 *   own (`null`) shows the app's defaults and a note, and saving makes them
 *   explicit.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback, values) => {
      if (typeof fallback !== 'string') return key;
      return fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''));
    },
    i18n: { language: 'en' }
  })
}));

jest.mock('../../../client/src/shared/hooks/useApps', () => ({
  __esModule: true,
  default: () => ({
    apps: [
      { id: 'ifinder-search', name: { en: 'iFinder Search' } },
      { id: 'research', name: { en: 'Research' } }
    ]
  })
}));

jest.mock('../../../client/src/features/agents/hooks/useAgentsAvailable', () => ({
  useAgentsAvailable: () => false
}));
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' } })
}));
jest.mock('../../../client/src/features/tasks/components/ScheduleBuilder', () => ({
  __esModule: true,
  default: () => null
}));

jest.mock('../../../client/src/features/tasks/hooks/useScheduledTasksConfig', () => ({
  useScheduledTaskLimits: jest.fn()
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid={`icon-${name}`} />
}));
// The attached-files section of the editor reads and writes through these.
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: {} })
}));
jest.mock('../../../client/src/api', () => ({
  fetchScheduledTaskFiles: jest.fn(async () => ({ items: [] })),
  scheduledTaskFilesApi: {
    list: async () => ({ items: [] }),
    upload: async () => ({ file: { id: 'file_1' } }),
    remove: async () => undefined
  },
  uploadScheduledTaskFile: jest.fn(async () => ({ file: { id: 'file_1' } })),
  deleteScheduledTaskFile: jest.fn(async () => ({ deleted: true })),
  browserTimezone: () => 'Europe/Berlin',
  createScheduledTask: jest.fn(),
  fetchIntegrationScopes: jest.fn(),
  fetchModels: jest.fn(),
  fetchScheduledTask: jest.fn(),
  fetchScheduledTaskAppTools: jest.fn(),
  updateScheduledTask: jest.fn()
}));

const LIMITS = {
  minIntervalMinutes: 15,
  staggerMinutes: 0,
  maxTasksPerUser: 10,
  maxInstructionLength: 8000,
  memoryEnabled: true,
  memoryMaxChars: 8000
};

const IFINDER = {
  id: 'integration:ifinder',
  kind: 'integration',
  name: 'iFinder',
  icon: null,
  effects: ['read'],
  connection: null,
  toolIds: ['iFinder_search', 'iFinder_getContent'],
  requiresApproval: false
};
const DRAWIO = {
  id: 'mcp:drawio',
  kind: 'mcp',
  name: 'draw.io',
  icon: null,
  effects: ['write'],
  connection: null,
  toolIds: ['drawio__create_diagram'],
  requiresApproval: true
};

/**
 * The app's tool options, as the server resolves a chat's `['ifinder']`
 * against them (`selected`).
 */
function options({ selected = {}, ...overrides } = {}) {
  const item = (id, name, integrationId, effect) => ({
    id,
    name,
    toggleable: integrationId !== null,
    integrationId,
    effect,
    requiresApproval: integrationId === 'mcp:drawio',
    ...(id in selected ? { selected: selected[id] } : {})
  });
  return {
    items: [
      item('iFinder_search', 'iFinder search', 'integration:ifinder', 'read'),
      item('iFinder_getContent', 'iFinder content', 'integration:ifinder', 'read'),
      item('drawio__create_diagram', 'Draw a diagram', 'mcp:drawio', 'write'),
      item('sources_project', 'Project knowledge', null, 'read')
    ],
    integrations: [IFINDER, DRAWIO],
    alwaysIncluded: [{ id: 'sources_project', name: 'Project knowledge' }],
    webSearch: { available: true, enabledByDefault: false, toolIds: ['read_url', 'braveSearch'] },
    // Both carry the always-included tools: an explicit list needs them.
    defaults: {
      source: 'user',
      enabledTools: [
        'iFinder_search',
        'iFinder_getContent',
        'drawio__create_diagram',
        'sources_project'
      ],
      websearchEnabled: true
    },
    appDefaults: { enabledTools: ['iFinder_search', 'sources_project'], websearchEnabled: false },
    ...overrides
  };
}

// The server marks the always-included tools a chat runs with as selected too.
const FROM_IFINDER = {
  iFinder_search: true,
  iFinder_getContent: true,
  drawio__create_diagram: false,
  sources_project: true
};

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

function renderAt(entry, path = '/scheduled/new') {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path={path} element={<TaskEditorPage />} />
        <Route path="/scheduled/:taskId" element={<p>Task page</p>} />
      </Routes>
    </MemoryRouter>
  );
}

async function scheduleFromChat(chat) {
  renderAt({
    pathname: '/scheduled/new',
    state: {
      draft: {
        name: 'Contracts digest',
        instructions: 'New contracts?',
        appId: 'ifinder-search',
        ...chat
      }
    }
  });
  await flush();
}

async function openSavedTask(task) {
  fetchScheduledTask.mockResolvedValue({
    id: 'st-1',
    name: 'Digest',
    description: '',
    instructions: 'x',
    appId: 'ifinder-search',
    modelId: null,
    variables: {},
    integrationScopes: {},
    notify: 'always',
    memory: { enabled: false },
    schedule: { type: 'manual' },
    ...task
  });
  renderAt('/scheduled/st-1/edit', '/scheduled/:taskId/edit');
  await flush();
}

async function submit(name = 'Create task') {
  fireEvent.click(screen.getByRole('button', { name }));
  await flush();
}

/** The text of an element as a screen reader gets it (no `aria-hidden` logo letter). */
function spokenText(element) {
  const copy = element.cloneNode(true);
  copy.querySelectorAll('[aria-hidden="true"]').forEach(node => node.remove());
  return copy.textContent;
}

/** The chips of the collapsed tools summary. */
function chipNames() {
  const section = screen.getByRole('region', { name: 'Tools and integrations' });
  return within(section).getAllByRole('listitem').map(spokenText);
}

describe('TaskEditorPage: the tools of a task', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useScheduledTaskLimits.mockReturnValue(LIMITS);
    fetchModels.mockResolvedValue([]);
    fetchIntegrationScopes.mockResolvedValue({ integrations: [] });
    createScheduledTask.mockResolvedValue({ id: 'st-new' });
    updateScheduledTask.mockResolvedValue({ id: 'st-1' });
    fetchScheduledTaskAppTools.mockResolvedValue(options({ selected: FROM_IFINDER }));
  });

  describe('scheduled from a chat', () => {
    it('keeps what the chat had on, web search included, and shows it as a summary', async () => {
      await scheduleFromChat({ enabledTools: ['ifinder'], websearchEnabled: true });

      expect(fetchScheduledTaskAppTools).toHaveBeenCalledWith('ifinder-search', {
        select: ['ifinder']
      });
      expect(
        screen.getByText(
          'Copied from your chat: the instructions, the app, and the tools that were on.'
        )
      ).toBeInTheDocument();
      // Collapsed: chips, no switches, a "Change" button.
      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
      expect(chipNames()).toEqual(['Web search', 'iFinder']);
      expect(screen.getByText('Web search on · 1 of 2 integrations on')).toBeInTheDocument();

      await submit();
      expect(createScheduledTask).toHaveBeenCalledWith(
        expect.objectContaining({
          enabledTools: ['iFinder_search', 'iFinder_getContent', 'sources_project'],
          websearchEnabled: true
        })
      );
    });

    it('saves the explicit ids when the chat had every tool on (never null)', async () => {
      fetchScheduledTaskAppTools.mockResolvedValue(
        options({
          selected: { ...FROM_IFINDER, drawio__create_diagram: true }
        })
      );
      await scheduleFromChat({ enabledTools: ['ifinder', 'drawio'], websearchEnabled: false });

      await submit();
      expect(createScheduledTask).toHaveBeenCalledWith(
        expect.objectContaining({
          enabledTools: [
            'iFinder_search',
            'iFinder_getContent',
            'drawio__create_diagram',
            'sources_project'
          ],
          websearchEnabled: false
        })
      );
    });

    it('keeps every tool off when the chat had them all off', async () => {
      fetchScheduledTaskAppTools.mockResolvedValue(
        options({
          selected: {
            iFinder_search: false,
            iFinder_getContent: false,
            drawio__create_diagram: false,
            sources_project: true
          }
        })
      );
      await scheduleFromChat({ enabledTools: [], websearchEnabled: false });

      expect(fetchScheduledTaskAppTools).toHaveBeenCalledWith('ifinder-search', { select: [] });
      await submit();
      expect(createScheduledTask).toHaveBeenCalledWith(
        expect.objectContaining({ enabledTools: ['sources_project'], websearchEnabled: false })
      );
    });

    it('leaves out an always-included tool the chat did not run with', async () => {
      // An integration's tool without a switch (`iassistant__ask`) that the
      // chat's own list left out: the server marks it not selected.
      fetchScheduledTaskAppTools.mockResolvedValue(
        options({ selected: { ...FROM_IFINDER, sources_project: false } })
      );
      await scheduleFromChat({ enabledTools: ['ifinder'], websearchEnabled: false });

      await submit();
      expect(createScheduledTask).toHaveBeenCalledWith(
        expect.objectContaining({ enabledTools: ['iFinder_search', 'iFinder_getContent'] })
      );
    });

    it("takes the app's defaults when the chat had no list of its own", async () => {
      await scheduleFromChat({});

      expect(fetchScheduledTaskAppTools).toHaveBeenCalledWith('ifinder-search', {});
      await submit();
      expect(createScheduledTask).toHaveBeenCalledWith(
        expect.objectContaining({
          enabledTools: ['iFinder_search', 'sources_project'],
          websearchEnabled: false
        })
      );
    });

    it('opens the full list on "Change" and moves the focus to the first switch', async () => {
      await scheduleFromChat({ enabledTools: ['ifinder'], websearchEnabled: true });

      const change = screen.getByRole('button', { name: 'Change tools and integrations' });
      expect(change).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(change);
      await flush();

      const switches = screen.getAllByRole('switch');
      expect(switches).toHaveLength(3);
      expect(switches[0]).toHaveAccessibleName('Web search');
      expect(switches[0]).toHaveFocus();
      expect(screen.getByRole('switch', { name: 'iFinder' })).toBeChecked();
      expect(screen.getByRole('switch', { name: 'draw.io' })).not.toBeChecked();
    });

    it('warns about an integration that is on but not connected, with a Connect link', async () => {
      fetchScheduledTaskAppTools.mockResolvedValue(
        options({
          selected: FROM_IFINDER,
          integrations: [
            {
              ...IFINDER,
              connection: {
                mode: 'personal',
                status: 'not_connected',
                reason: null,
                connectable: true
              }
            },
            DRAWIO
          ]
        })
      );
      await scheduleFromChat({ enabledTools: ['ifinder'], websearchEnabled: true });

      expect(
        screen.getByText(
          'iFinder is not connected for you. Connect it now, or runs stop before they use it.'
        )
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /Connect iFinder/ })).toHaveAttribute(
        'href',
        '/settings/integrations'
      );
    });
  });

  describe('a new task from scratch', () => {
    it("starts from the user's defaults for the app, with the full list open", async () => {
      fetchScheduledTaskAppTools.mockResolvedValue(options());
      renderAt('/scheduled/new');
      await flush();

      expect(fetchScheduledTaskAppTools).toHaveBeenCalledWith('ifinder-search', {});
      expect(screen.queryByText(/Copied from your chat/)).not.toBeInTheDocument();
      expect(screen.getByRole('switch', { name: 'Web search' })).toBeChecked();
      expect(screen.getByRole('switch', { name: 'iFinder' })).toBeChecked();
      expect(screen.getByRole('switch', { name: 'draw.io' })).toBeChecked();
      expect(screen.getByRole('button', { name: 'Reset to my defaults' })).toBeInTheDocument();
      expect(
        screen.getByText('Always part of the app, so not switchable here: Project knowledge')
      ).toBeInTheDocument();

      fireEvent.click(screen.getByRole('switch', { name: 'Web search' }));
      fireEvent.click(screen.getByRole('switch', { name: 'draw.io' }));
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Digest' } });
      await submit();
      expect(createScheduledTask).toHaveBeenCalledWith(
        expect.objectContaining({
          enabledTools: ['iFinder_search', 'iFinder_getContent', 'sources_project'],
          websearchEnabled: false
        })
      );
    });

    it("starts again from the new app's defaults when another app is picked", async () => {
      fetchScheduledTaskAppTools.mockResolvedValue(options());
      renderAt('/scheduled/new');
      await flush();
      fireEvent.click(screen.getByRole('switch', { name: 'iFinder' }));
      expect(screen.getByRole('switch', { name: 'iFinder' })).not.toBeChecked();

      fetchScheduledTaskAppTools.mockResolvedValue(
        options({
          defaults: {
            source: 'app',
            enabledTools: ['iFinder_search', 'sources_project'],
            websearchEnabled: false
          }
        })
      );
      fireEvent.change(screen.getByLabelText('App'), { target: { value: 'research' } });
      await flush();

      expect(fetchScheduledTaskAppTools).toHaveBeenLastCalledWith('research', {});
      expect(screen.getByRole('switch', { name: 'iFinder' })).toBeChecked();
      expect(screen.getByRole('switch', { name: 'Web search' })).not.toBeChecked();
      expect(screen.getByRole('button', { name: 'Reset to app defaults' })).toBeInTheDocument();
    });

    it('does not create the task while the tools load, nor after they failed; Retry loads them', async () => {
      let finish;
      fetchScheduledTaskAppTools.mockReturnValue(new Promise((_, reject) => (finish = reject)));
      renderAt('/scheduled/new');
      await flush();

      const createButton = screen.getByRole('button', { name: 'Create task' });
      expect(createButton).toBeDisabled();
      expect(createButton).toHaveAccessibleDescription("Loading the app's tools…");

      await act(async () => finish(new Error('offline')));
      await flush();
      expect(createButton).toBeDisabled();
      expect(createButton).toHaveAccessibleDescription(
        "The app's tools could not be loaded. Try again before you create the task."
      );
      fireEvent.submit(createButton.closest('form'));
      await flush();
      expect(createScheduledTask).not.toHaveBeenCalled();

      fetchScheduledTaskAppTools.mockResolvedValue(options());
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await flush();
      expect(fetchScheduledTaskAppTools).toHaveBeenCalledTimes(2);
      expect(createButton).toBeEnabled();
      expect(screen.getByRole('switch', { name: 'iFinder' })).toBeChecked();

      await submit();
      expect(createScheduledTask).toHaveBeenCalledWith(
        expect.objectContaining({
          enabledTools: [
            'iFinder_search',
            'iFinder_getContent',
            'drawio__create_diagram',
            'sources_project'
          ],
          websearchEnabled: true
        })
      );
    });
  });

  describe('a saved task', () => {
    it('shows its own selection, resolves nothing, and saves it as it is', async () => {
      await openSavedTask({ enabledTools: ['iFinder_search'], websearchEnabled: true });

      expect(fetchScheduledTaskAppTools).toHaveBeenCalledTimes(1);
      expect(fetchScheduledTaskAppTools).toHaveBeenCalledWith('ifinder-search', {});
      expect(screen.queryByText(/This task used the app's defaults/)).not.toBeInTheDocument();
      expect(chipNames()).toEqual(['Web search', 'iFinder']);

      fireEvent.click(screen.getByRole('button', { name: 'Change tools and integrations' }));
      // An action the integration gained later is not switched on by itself.
      expect(screen.getByRole('button', { name: 'iFinder: 1 of 2 actions' })).toBeInTheDocument();

      await submit('Save');
      expect(updateScheduledTask).toHaveBeenCalledWith(
        'st-1',
        expect.objectContaining({
          enabledTools: ['iFinder_search'],
          websearchEnabled: true
        })
      );
    });

    it('keeps the tools of a saved task when the options could not be loaded', async () => {
      fetchScheduledTaskAppTools.mockRejectedValue(new Error('offline'));
      await openSavedTask({ enabledTools: ['iFinder_search'], websearchEnabled: true });

      await submit('Save');
      const body = updateScheduledTask.mock.calls[0][1];
      expect(body).not.toHaveProperty('enabledTools');
      expect(body).not.toHaveProperty('websearchEnabled');
    });

    it("is not saved in another app before that app's tools are loaded; Retry loads them", async () => {
      fetchScheduledTaskAppTools.mockResolvedValue(options());
      await openSavedTask({ enabledTools: ['iFinder_search'], websearchEnabled: true });
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();

      fetchScheduledTaskAppTools.mockRejectedValue(new Error('offline'));
      fireEvent.change(screen.getByLabelText('App'), { target: { value: 'research' } });
      await flush();
      const saveButton = screen.getByRole('button', { name: 'Save' });
      expect(saveButton).toBeDisabled();
      // Its saved tools are another app's: the form does not promise to keep them.
      expect(saveButton).toHaveAccessibleDescription(
        "The app's tools could not be loaded. Try again before you save the task."
      );
      fireEvent.submit(saveButton.closest('form'));
      await flush();
      expect(updateScheduledTask).not.toHaveBeenCalled();

      fetchScheduledTaskAppTools.mockResolvedValue(options());
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await flush();
      expect(saveButton).toBeEnabled();
      await submit('Save');
      expect(updateScheduledTask).toHaveBeenCalledWith(
        'st-1',
        expect.objectContaining({ appId: 'research', enabledTools: expect.any(Array) })
      );
    });

    it('starts with web search on for an older task that lists a web search tool', async () => {
      await openSavedTask({ enabledTools: ['iFinder_search', 'read_url'], websearchEnabled: null });

      // The web search tool is web search, not a tool the app no longer offers.
      expect(chipNames()).toEqual(['Web search', 'iFinder']);
      expect(screen.queryByText(/no longer offered/)).not.toBeInTheDocument();

      await submit('Save');
      expect(updateScheduledTask).toHaveBeenCalledWith(
        'st-1',
        expect.objectContaining({
          enabledTools: ['iFinder_search'],
          websearchEnabled: true
        })
      );
    });

    it('drops a tool the app no longer offers when it is saved, and says so', async () => {
      await openSavedTask({
        enabledTools: ['iFinder_search', 'excalidraw_draw'],
        websearchEnabled: false
      });

      expect(chipNames()).toEqual(['iFinder', 'excalidraw_draw(no longer offered)']);
      fireEvent.click(screen.getByRole('button', { name: 'Change tools and integrations' }));
      expect(
        screen.getByText(
          '1 saved tools are no longer offered by the app. They are removed when you save.'
        )
      ).toBeInTheDocument();

      await submit('Save');
      expect(updateScheduledTask).toHaveBeenCalledWith(
        'st-1',
        expect.objectContaining({
          enabledTools: ['iFinder_search'],
          websearchEnabled: false
        })
      );
    });

    it("shows a task that followed the app's defaults with those, and saves them explicitly", async () => {
      await openSavedTask({ enabledTools: null, websearchEnabled: null });

      expect(
        screen.getByText(
          "This task used the app's defaults. When you save, it keeps what is on below and no longer follows later changes to the app."
        )
      ).toBeInTheDocument();
      expect(chipNames()).toEqual(['iFinder']);
      expect(screen.getByText('Web search off · 1 of 2 integrations on')).toBeInTheDocument();

      await submit('Save');
      expect(updateScheduledTask).toHaveBeenCalledWith(
        'st-1',
        expect.objectContaining({
          enabledTools: ['iFinder_search', 'sources_project'],
          websearchEnabled: false
        })
      );
    });
  });
});

describe('chatToolsToTask', () => {
  const items = options({ selected: FROM_IFINDER }).items;
  const appDefaults = { enabledTools: ['iFinder_search', 'sources_project'] };

  it('lists the ids of the tools the server says the chat runs with', () => {
    expect(chatToolsToTask(items, ['ifinder'], appDefaults)).toEqual([
      'iFinder_search',
      'iFinder_getContent',
      'sources_project'
    ]);
  });

  it('lists every selected tool when the chat had all of them on (never null)', () => {
    const all = items.map(tool => ({ ...tool, selected: tool.toggleable }));
    expect(chatToolsToTask(all, ['ifinder', 'drawio'], appDefaults)).toEqual([
      'iFinder_search',
      'iFinder_getContent',
      'drawio__create_diagram'
    ]);
  });

  it('is empty when the chat ran with nothing', () => {
    const none = items.map(tool => ({ ...tool, selected: false }));
    expect(chatToolsToTask(none, [], appDefaults)).toEqual([]);
  });

  it("takes the app's defaults when the chat had no list of its own", () => {
    expect(chatToolsToTask(items, null, appDefaults)).toEqual([
      'iFinder_search',
      'sources_project'
    ]);
    expect(chatToolsToTask(items, undefined, appDefaults)).toEqual([
      'iFinder_search',
      'sources_project'
    ]);
  });

  it("adds no tool of its own: the server's lists decide", () => {
    // The app's defaults leave an always-included tool out (a bound one the
    // app does not switch on by default): the task leaves it out too.
    expect(chatToolsToTask(items, null, { enabledTools: ['iFinder_search'] })).toEqual([
      'iFinder_search'
    ]);
    // A chat with a list of its own: the server decides (`selected`).
    const without = items.map(tool => ({ ...tool, selected: tool.id === 'iFinder_search' }));
    expect(chatToolsToTask(without, ['ifinder'], appDefaults)).toEqual(['iFinder_search']);
  });
});
