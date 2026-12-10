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
    userDefault: async () => userDefault,
    webSearchToolIds: async () => new Set(['read_url'])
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
    assert.deepEqual(options.webSearch, {
      available: true,
      enabledByDefault: false,
      toolIds: ['read_url']
    });
    const jira = options.items.find(item => item.id === 'jira_createTicket');
    assert.equal(jira.integrationId, 'integration:jira');
    assert.equal(jira.effect, 'write');
    assert.equal(jira.toggleable, true);
  });

  it('starts a new task from the app defaults when the user saved none', async () => {
    const options = await taskToolOptions({ app: APP, user: USER, deps: deps() });
    assert.deepEqual(options.defaults, {
      source: 'app',
      enabledTools: ['iFinder_search', 'iFinder_getContent', 'project_knowledge'],
      websearchEnabled: false
    });
    assert.deepEqual(options.appDefaults, {
      enabledTools: ['iFinder_search', 'iFinder_getContent', 'project_knowledge'],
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
      enabledTools: ['jira_searchTickets', 'jira_createTicket', 'project_knowledge'],
      websearchEnabled: true
    });
  });

  it('marks what a chat with these references runs with', async () => {
    const options = await taskToolOptions({
      app: APP,
      user: USER,
      select: ['jira'],
      deps: deps()
    });
    // A tool no integration binds is in every chat of the app.
    assert.deepEqual(
      options.items.filter(item => item.selected).map(item => item.id),
      ['jira_searchTickets', 'jira_createTicket', 'project_knowledge']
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
      enabledTools: ['jira_searchTickets', 'jira_createTicket', 'project_knowledge'],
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
    assert.deepEqual(selection.enabledTools, ['jira_searchTickets', 'project_knowledge']);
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
    assert.deepEqual(selection.enabledTools, ['iFinder_search', 'project_knowledge']);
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
    assert.deepEqual(selection.enabledTools, [
      'jira_searchTickets',
      'jira_createTicket',
      'project_knowledge'
    ]);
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
    assert.deepEqual(selection.enabledTools, [
      'iFinder_search',
      'iFinder_getContent',
      'project_knowledge'
    ]);
    assert.equal(selection.websearchEnabled, false);
  });
  describe('an integration tool without a switch (iassistant__ask)', () => {
    const ASK = {
      id: 'iassistant__ask',
      name: 'Ask iAssistant',
      sideEffect: 'read',
      _integration: { instanceId: 'iassistant', action: 'ask' }
    };
    // The app binds iAssistant with its `ask` action, on by default.
    const APP_ASK = {
      ...APP,
      integrations: { ...APP.integrations, iassistant: { actions: ['ask'] } }
    };
    const withAsk = () => ({ ...deps(), offeredToolsOf: async () => [...TOOLS, ASK] });
    const fromChat = chat =>
      proposedTaskSelection({ app: APP_ASK, user: USER, chat, fromChat: true, deps: withAsk() });

    it('is kept for a chat without a list of its own (it ran with the app defaults)', async () => {
      assert.deepEqual((await fromChat(null)).enabledTools, [
        'iFinder_search',
        'iFinder_getContent',
        'project_knowledge',
        'iassistant__ask'
      ]);
    });

    it('stays out for a chat whose own list left it out, an empty one included', async () => {
      assert.deepEqual((await fromChat({ enabledTools: [] })).enabledTools, ['project_knowledge']);
      assert.deepEqual((await fromChat({ enabledTools: ['jira'] })).enabledTools, [
        'jira_searchTickets',
        'jira_createTicket',
        'project_knowledge'
      ]);
    });

    it('is kept for a chat whose list selects it', async () => {
      assert.deepEqual((await fromChat({ enabledTools: ['iassistant'] })).enabledTools, [
        'project_knowledge',
        'iassistant__ask'
      ]);
    });

    it('is part of a task that does not start from a chat', async () => {
      const selection = await proposedTaskSelection({ app: APP_ASK, user: USER, deps: withAsk() });
      assert.ok(selection.enabledTools.includes('iassistant__ask'));
    });

    describe('bound off by default (`enabledByDefault: false`)', () => {
      const APP_ASK_OFF = {
        ...APP,
        integrations: {
          ...APP.integrations,
          iassistant: { actions: ['ask'], enabledByDefault: false }
        }
      };

      it('stays out of a task from a chat without a list of its own', async () => {
        const selection = await proposedTaskSelection({
          app: APP_ASK_OFF,
          user: USER,
          chat: null,
          fromChat: true,
          deps: withAsk()
        });
        assert.deepEqual(selection.enabledTools, [
          'iFinder_search',
          'iFinder_getContent',
          'project_knowledge'
        ]);
      });

      it('stays out of a task from the app defaults, and of the form defaults', async () => {
        const selection = await proposedTaskSelection({
          app: APP_ASK_OFF,
          user: USER,
          deps: withAsk()
        });
        assert.equal(selection.enabledTools.includes('iassistant__ask'), false);
        const options = await taskToolOptions({ app: APP_ASK_OFF, user: USER, deps: withAsk() });
        assert.equal(options.defaults.enabledTools.includes('iassistant__ask'), false);
        assert.equal(options.appDefaults.enabledTools.includes('iassistant__ask'), false);
        // Still listed: it has no switch, and a chat that turned it on has it.
        assert.ok(options.alwaysIncluded.some(tool => tool.id === 'iassistant__ask'));
      });

      it("follows the user's default for the app", async () => {
        const withDefault = list => ({
          ...withAsk(),
          userDefault: async () => ({ enabledTools: list, websearchEnabled: false })
        });
        const on = await taskToolOptions({
          app: APP_ASK_OFF,
          user: USER,
          deps: withDefault(['ifinder', 'iassistant'])
        });
        assert.ok(on.defaults.enabledTools.includes('iassistant__ask'));
        const off = await taskToolOptions({
          app: APP_ASK_OFF,
          user: USER,
          deps: withDefault(['ifinder'])
        });
        assert.equal(off.defaults.enabledTools.includes('iassistant__ask'), false);
      });
    });

    it("is selected in the options only when the chat's references have it", async () => {
      const selectedOf = async select =>
        Object.fromEntries(
          (await taskToolOptions({ app: APP_ASK, user: USER, select, deps: withAsk() })).items
            .filter(item => !item.toggleable)
            .map(item => [item.id, item.selected])
        );
      assert.deepEqual(await selectedOf([]), {
        project_knowledge: true,
        iassistant__ask: false
      });
      assert.deepEqual(await selectedOf(['iassistant']), {
        project_knowledge: true,
        iassistant__ask: true
      });
    });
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

describe('review fixes', () => {
  it('gives each installation of a shared definition its own row', async () => {
    const tools = [
      { id: 'storeA_search', name: 'Search A' },
      { id: 'storeB_search', name: 'Search B' }
    ];
    const rows = [
      {
        id: 'integration:storeA',
        kind: 'integration',
        name: 'Store A',
        refs: ['storeA'],
        coveredBy: ['store']
      },
      {
        id: 'integration:storeB',
        kind: 'integration',
        name: 'Store B',
        refs: ['storeB'],
        coveredBy: ['store']
      }
    ];
    // The shared binding key `store` selects both installations' tools.
    const selects = (_app, tool, refs) =>
      refs.some(ref =>
        ref === 'store' ? tool.id.startsWith('store') : tool.id.startsWith(`${ref}_`)
      );
    const options = await taskToolOptions({
      app: { id: 'a', integrations: {} },
      user: USER,
      deps: {
        offeredToolsOf: async () => tools,
        pickerRowsForApp: async () => rows,
        isBoundToolEnabled: selects,
        userDefault: async () => null,
        webSearchToolIds: async () => new Set()
      }
    });
    assert.deepEqual(
      options.integrations.map(row => [row.id, row.toolIds]),
      [
        ['integration:storeA', ['storeA_search']],
        ['integration:storeB', ['storeB_search']]
      ]
    );
  });

  it('shows the actions a change adds to an integration that stays on', async () => {
    const summary = await taskToolSummary({
      app: APP,
      user: USER,
      task: { enabledTools: ['jira_searchTickets', 'jira_createTicket'], websearchEnabled: false },
      before: { enabledTools: ['jira_searchTickets'], websearchEnabled: false },
      deps: deps()
    });
    assert.deepEqual(summary.toolChanges.added, []);
    assert.deepEqual(summary.toolChanges.removed, []);
    assert.equal(summary.toolChanges.changed.length, 1);
    assert.equal(summary.toolChanges.changed[0].id, 'integration:jira');
    assert.deepEqual(summary.toolChanges.changed[0].addedTools, [
      { id: 'jira_createTicket', name: 'Create ticket', effect: 'write' }
    ]);
    assert.deepEqual(summary.toolChanges.changed[0].removedTools, []);
  });

  it('shows web search on for a task from before it was a setting that lists its tool', async () => {
    const summary = await taskToolSummary({
      app: APP,
      user: USER,
      task: { enabledTools: ['iFinder_search', 'read_url'], websearchEnabled: null },
      deps: deps()
    });
    assert.deepEqual(summary.webSearch, { enabled: true });
  });

  it('keeps an explicit web search off over a listed web search tool', async () => {
    const summary = await taskToolSummary({
      app: APP,
      user: USER,
      task: { enabledTools: ['read_url'], websearchEnabled: false },
      deps: deps()
    });
    assert.deepEqual(summary.webSearch, { enabled: false });
  });

  it('notes a reset to the app defaults in the audit entry', () => {
    assert.equal(
      toolChangeNote(
        { enabledTools: ['a'], websearchEnabled: true },
        { enabledTools: null, websearchEnabled: null }
      ),
      '; tools reset to the app defaults, web search reset to the app default'
    );
  });
});
