// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which tools and web search a scheduled task gets:
 *
 * - the task form starts a new task with the user's own default for the app
 *   ("Use as default for new chats"), else the app's (`taskToolOptions`);
 * - "Schedule this…" and the assistant's `schedule_task` start with what the
 *   chat has switched on, and the model may only leave tools out
 *   (`proposedTaskSelection`);
 * - a card shows the integrations a task has on and what a change adds or
 *   removes (`taskToolSummary`);
 * - an edit's audit entry says whether the tools or web search changed
 *   (`toolChangeNote`).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  appDefaultSelection,
  chatSelectionOf,
  isWebSearchTool,
  proposedTaskSelection,
  taskToolOptions,
  taskToolSummary
} from '../services/scheduler/tasks/taskTools.js';
import { toolChangeNote } from '../services/scheduler/tasks/taskService.js';

/** iFinder is on by default, Jira only available; web search off by default. */
const APP = {
  id: 'research',
  integrations: { ifinder: {}, jira: { enabledByDefault: false } },
  websearch: { enabled: true, enabledByDefault: false }
};

const TOOLS = [
  { id: 'iFinder_search', name: 'Search documents', sideEffect: 'read' },
  { id: 'iFinder_getContent', name: 'Read a document', sideEffect: 'read' },
  { id: 'jira_searchTickets', name: 'Search tickets', sideEffect: 'read' },
  { id: 'jira_createTicket', name: 'Create ticket', sideEffect: 'write', requiresApproval: true },
  { id: 'project_knowledge', name: 'Project knowledge', sideEffect: 'read' }
];

const ROWS = [
  { id: 'integration:ifinder', kind: 'integration', name: 'iFinder', refs: ['ifinder'] },
  {
    id: 'integration:jira',
    kind: 'integration',
    name: 'Jira',
    refs: ['jira'],
    effects: ['read', 'write'],
    connection: { mode: 'personal', status: 'not_connected', connectable: true }
  }
];

/** A reference selects a tool by its id or by the integration it belongs to. */
function isBoundToolEnabled(_app, tool, refs) {
  return refs.some(
    ref => ref === tool.id || tool.id.toLowerCase().startsWith(`${ref.toLowerCase()}_`)
  );
}

function deps(userDefault = null) {
  return {
    offeredToolsOf: async () => TOOLS,
    pickerRowsForApp: async () => ROWS,
    isBoundToolEnabled,
    userDefault: async () => userDefault
  };
}

const USER = { id: 'u1' };

describe('isWebSearchTool', () => {
  it('knows the page reader and leaves other tools alone', () => {
    assert.equal(isWebSearchTool({ id: 'read_url' }), true);
    assert.equal(isWebSearchTool({ id: 'jira_searchTickets' }), false);
    assert.equal(isWebSearchTool(null), false);
  });
});

describe('appDefaultSelection and chatSelectionOf', () => {
  it('leaves an available-only integration and web search off by default', () => {
    assert.deepEqual(appDefaultSelection(APP), {
      enabledTools: ['ifinder'],
      websearchEnabled: false
    });
  });

  it('takes what the chat switched on, web search included', () => {
    assert.deepEqual(chatSelectionOf(APP, { enabledTools: ['jira'], websearchEnabled: true }), {
      enabledTools: ['jira'],
      websearchEnabled: true
    });
  });

  it('falls back to the app defaults for a chat that names nothing', () => {
    assert.deepEqual(chatSelectionOf(APP, null), appDefaultSelection(APP));
    assert.deepEqual(chatSelectionOf(APP, { enabledTools: null, websearchEnabled: null }), {
      enabledTools: ['ifinder'],
      websearchEnabled: false
    });
  });

  it('never turns web search on for an app without it', () => {
    const app = { ...APP, websearch: { enabled: false } };
    assert.equal(chatSelectionOf(app, { websearchEnabled: true }).websearchEnabled, false);
  });
});

describe('taskToolOptions', () => {
  it('groups the tools by integration and lists the rest as always included', async () => {
    const options = await taskToolOptions({ app: APP, user: USER, deps: deps() });
    assert.deepEqual(
      options.integrations.map(row => [row.id, row.toolIds, row.requiresApproval]),
      [
        ['integration:ifinder', ['iFinder_search', 'iFinder_getContent'], false],
        ['integration:jira', ['jira_searchTickets', 'jira_createTicket'], true]
      ]
    );
    assert.deepEqual(options.alwaysIncluded, [
      { id: 'project_knowledge', name: 'Project knowledge' }
    ]);
    assert.deepEqual(options.webSearch, { available: true, enabledByDefault: false });
    const jira = options.items.find(item => item.id === 'jira_createTicket');
    assert.equal(jira.integrationId, 'integration:jira');
    assert.equal(jira.effect, 'write');
    assert.equal(jira.toggleable, true);
  });

  it('starts a new task from the app defaults when the user saved none', async () => {
    const options = await taskToolOptions({ app: APP, user: USER, deps: deps() });
    assert.deepEqual(options.defaults, {
      source: 'app',
      enabledTools: ['iFinder_search', 'iFinder_getContent'],
      websearchEnabled: false
    });
    assert.deepEqual(options.appDefaults, {
      enabledTools: ['iFinder_search', 'iFinder_getContent'],
      websearchEnabled: false
    });
  });

  it('starts a new task from the user’s own default, web search included', async () => {
    const options = await taskToolOptions({
      app: APP,
      user: USER,
      deps: deps({ enabledTools: ['jira'], websearchEnabled: true })
    });
    assert.deepEqual(options.defaults, {
      source: 'user',
      enabledTools: ['jira_searchTickets', 'jira_createTicket'],
      websearchEnabled: true
    });
  });

  it('marks what a chat’s references select', async () => {
    const options = await taskToolOptions({
      app: APP,
      user: USER,
      select: ['jira'],
      deps: deps()
    });
    assert.deepEqual(
      options.items.filter(item => item.selected).map(item => item.id),
      ['jira_searchTickets', 'jira_createTicket']
    );
  });
});

describe('proposedTaskSelection', () => {
  it('copies the chat’s tools and web search for a task of the same app', async () => {
    const selection = await proposedTaskSelection({
      app: APP,
      user: USER,
      chat: { enabledTools: ['jira'], websearchEnabled: true },
      fromChat: true,
      deps: deps()
    });
    assert.deepEqual(selection, {
      enabledTools: ['jira_searchTickets', 'jira_createTicket'],
      websearchEnabled: true,
      leftOut: []
    });
  });

  it('lets the model leave tools out', async () => {
    const selection = await proposedTaskSelection({
      app: APP,
      user: USER,
      chat: { enabledTools: ['jira', 'ifinder'], websearchEnabled: false },
      fromChat: true,
      narrowTo: ['jira_searchTickets'],
      deps: deps()
    });
    assert.deepEqual(selection.enabledTools, ['jira_searchTickets']);
    assert.deepEqual(selection.leftOut, []);
  });

  it('never lets the model add a tool the chat has off', async () => {
    const selection = await proposedTaskSelection({
      app: APP,
      user: USER,
      chat: { enabledTools: ['ifinder'] },
      fromChat: true,
      narrowTo: ['iFinder_search', 'jira', 'unknown_tool'],
      deps: deps()
    });
    assert.deepEqual(selection.enabledTools, ['iFinder_search']);
    assert.deepEqual(selection.leftOut, ['jira', 'unknown_tool']);
    assert.equal(selection.websearchEnabled, false);
  });

  it('starts a task for another app from the user’s default for it', async () => {
    const selection = await proposedTaskSelection({
      app: APP,
      user: USER,
      chat: { enabledTools: ['ifinder'], websearchEnabled: false },
      fromChat: false,
      deps: deps({ enabledTools: ['jira'], websearchEnabled: true })
    });
    assert.deepEqual(selection.enabledTools, ['jira_searchTickets', 'jira_createTicket']);
    assert.equal(selection.websearchEnabled, true);
  });

  it('starts a task for another app from the app defaults when the user saved none', async () => {
    const selection = await proposedTaskSelection({
      app: APP,
      user: USER,
      chat: { enabledTools: ['jira'], websearchEnabled: true },
      fromChat: false,
      deps: deps()
    });
    assert.deepEqual(selection.enabledTools, ['iFinder_search', 'iFinder_getContent']);
    assert.equal(selection.websearchEnabled, false);
  });
});

describe('taskToolSummary', () => {
  it('shows the integrations on and web search', async () => {
    const summary = await taskToolSummary({
      app: APP,
      user: USER,
      task: { enabledTools: ['jira_searchTickets'], websearchEnabled: true },
      deps: deps()
    });
    assert.deepEqual(summary.webSearch, { enabled: true });
    assert.deepEqual(
      summary.integrations.map(row => row.id),
      ['integration:jira']
    );
    assert.equal(summary.integrations[0].connection.status, 'not_connected');
    assert.equal(summary.toolChanges, undefined);
  });

  it('shows a task that names no tools with the app defaults', async () => {
    const summary = await taskToolSummary({
      app: APP,
      user: USER,
      task: { enabledTools: null, websearchEnabled: null },
      deps: deps()
    });
    assert.deepEqual(summary.webSearch, { enabled: false });
    assert.deepEqual(
      summary.integrations.map(row => row.id),
      ['integration:ifinder']
    );
  });

  it('says which integrations a change adds and removes', async () => {
    const summary = await taskToolSummary({
      app: APP,
      user: USER,
      task: { enabledTools: ['jira_searchTickets'], websearchEnabled: false },
      before: { enabledTools: ['iFinder_search'], websearchEnabled: true },
      deps: deps()
    });
    assert.deepEqual(
      summary.toolChanges.added.map(row => row.id),
      ['integration:jira']
    );
    assert.deepEqual(
      summary.toolChanges.removed.map(row => row.id),
      ['integration:ifinder']
    );
    assert.equal(summary.toolChanges.webSearch, 'off');
  });

  it('has no web search for an app without it', async () => {
    const summary = await taskToolSummary({
      app: { ...APP, websearch: { enabled: false } },
      user: USER,
      task: { enabledTools: [], websearchEnabled: true },
      deps: deps()
    });
    assert.equal(summary.webSearch, null);
    assert.deepEqual(summary.integrations, []);
  });
});

describe('toolChangeNote', () => {
  it('is empty when neither the tools nor web search changed', () => {
    assert.equal(
      toolChangeNote(
        { enabledTools: ['a'], websearchEnabled: true },
        { enabledTools: ['a'], websearchEnabled: true }
      ),
      ''
    );
  });

  it('counts the tools added and removed, and names no tool', () => {
    const note = toolChangeNote(
      { enabledTools: ['a', 'b'], websearchEnabled: false },
      { enabledTools: ['a', 'c', 'd'], websearchEnabled: true }
    );
    assert.equal(note, '; tools +2 -1, web search on');
  });

  it('notes when a task that followed the app defaults saves its own tools', () => {
    assert.equal(
      toolChangeNote({ enabledTools: null }, { enabledTools: ['a'] }),
      '; tools saved (1)'
    );
  });
});
