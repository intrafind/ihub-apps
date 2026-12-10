// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tool selection of a scheduled task, on top of the server's tool options
 * (`GET /api/scheduled-tasks/_apps/:appId/tools`):
 *
 * - `items`: every tool a task of the app may use, each with the integration
 *   row it belongs to (`integrationId`, null when always included);
 * - `integrations`: one row per integration, in the app's order;
 * - `webSearch`, `defaults` (what a new task starts with) and `appDefaults`
 *   (what a task without its own list runs with).
 *
 * A task stores what is on as tool ids (`enabledTools`) plus a web search
 * switch (`websearchEnabled`). An integration is on when at least one of its
 * tools is on. Nothing here decides what a tool or an integration is: the
 * server sends the rows, their names, effects, approval and connection.
 */

import { needsConnect } from '../../integrations/picker/pickerState';

/**
 * @typedef {Object} TaskToolItem
 * @property {string} id
 * @property {string} name
 * @property {boolean} [requiresApproval]
 * @property {boolean} toggleable
 * @property {string|null} integrationId
 * @property {'read'|'write'|'destructive'|'unknown'} [effect]
 * @property {boolean} [selected] - Only when the chat's references were sent along.
 */

/**
 * @typedef {Object} TaskToolRow
 * @property {string} id
 * @property {string} kind
 * @property {string} name
 * @property {string|null} icon
 * @property {string[]} effects
 * @property {Object|null} connection
 * @property {string[]} toolIds
 * @property {boolean} requiresApproval
 */

/**
 * @typedef {Object} TaskToolOptions
 * @property {TaskToolItem[]} items
 * @property {TaskToolRow[]} integrations
 * @property {Array<{id: string, name: string}>} alwaysIncluded
 * @property {{available: boolean, enabledByDefault: boolean, toolIds: string[]}} webSearch
 *   `toolIds`: the web search tools (the engine's search, the page reader). A
 *   task saved before web search was a setting of its own may list them in
 *   `enabledTools`; they are never shown as tools of the task.
 * @property {{source: 'user'|'app', enabledTools: string[], websearchEnabled: boolean}} defaults
 * @property {{enabledTools: string[], websearchEnabled: boolean}} appDefaults
 */

/**
 * @typedef {Object} TaskToolSelection
 * @property {string[]} enabledTools - Tool ids that are on.
 * @property {boolean} websearchEnabled - Whether runs may search the web.
 */

/** Tool options of an app that offers nothing, so callers never check for null. */
export const EMPTY_TOOL_OPTIONS = Object.freeze({
  items: [],
  integrations: [],
  alwaysIncluded: [],
  webSearch: { available: false, enabledByDefault: false, toolIds: [] },
  defaults: { source: 'app', enabledTools: [], websearchEnabled: false },
  appDefaults: { enabledTools: [], websearchEnabled: false }
});

const list = value => (Array.isArray(value) ? value : []);

/**
 * The server's answer with every field present, so the form can read it
 * without guarding each one.
 *
 * @param {Object|null|undefined} response - The body of the tool options endpoint
 * @returns {TaskToolOptions}
 */
export function normalizeToolOptions(response) {
  const body = response && typeof response === 'object' ? response : {};
  const webSearch = body.webSearch || {};
  const defaults = body.defaults || {};
  const appDefaults = body.appDefaults || {};
  return {
    items: list(body.items),
    integrations: list(body.integrations),
    alwaysIncluded: list(body.alwaysIncluded),
    webSearch: {
      available: webSearch.available === true,
      enabledByDefault: webSearch.enabledByDefault === true,
      toolIds: list(webSearch.toolIds)
    },
    defaults: {
      source: defaults.source === 'user' ? 'user' : 'app',
      enabledTools: list(defaults.enabledTools),
      websearchEnabled: defaults.websearchEnabled === true
    },
    appDefaults: {
      enabledTools: list(appDefaults.enabledTools),
      websearchEnabled: appDefaults.websearchEnabled === true
    }
  };
}

/**
 * The tools (actions) of one integration row, in the server's order. Taken
 * from `items` by `integrationId`; the row's own `toolIds` when no item names
 * the row.
 *
 * @param {TaskToolRow} row
 * @param {TaskToolItem[]} items
 * @returns {TaskToolItem[]}
 */
export function toolsOfRow(row, items) {
  const own = list(items).filter(item => item.integrationId === row.id);
  if (own.length > 0) return own;
  const byId = new Map(list(items).map(item => [item.id, item]));
  return list(row.toolIds).map(id => byId.get(id) || { id, name: id, integrationId: row.id });
}

/**
 * The tool ids of a row that are on.
 *
 * @param {TaskToolRow} row
 * @param {TaskToolItem[]} items
 * @param {string[]} enabledTools
 * @returns {string[]}
 */
export function enabledToolsOfRow(row, items, enabledTools) {
  const on = new Set(list(enabledTools));
  return toolsOfRow(row, items)
    .map(tool => tool.id)
    .filter(id => on.has(id));
}

/**
 * Whether an integration row is on: at least one of its tools is.
 *
 * @param {TaskToolRow} row
 * @param {TaskToolItem[]} items
 * @param {string[]} enabledTools
 * @returns {boolean}
 */
export function isIntegrationOn(row, items, enabledTools) {
  return enabledToolsOfRow(row, items, enabledTools).length > 0;
}

/**
 * The selection with one integration row switched on or off.
 *
 * Switching on restores `remembered` (the actions the row had when it was
 * switched off in this form) when there is one, otherwise every action of the
 * row. Switching off removes all of the row's actions.
 *
 * @param {string[]} enabledTools
 * @param {TaskToolRow} row
 * @param {TaskToolItem[]} items
 * @param {boolean} on
 * @param {string[]} [remembered]
 * @returns {string[]}
 */
export function setIntegrationOn(enabledTools, row, items, on, remembered = []) {
  const rowIds = toolsOfRow(row, items).map(tool => tool.id);
  const without = list(enabledTools).filter(id => !rowIds.includes(id));
  if (!on) return without;
  const restore = list(remembered).filter(id => rowIds.includes(id));
  return [...without, ...(restore.length > 0 ? restore : rowIds)];
}

/**
 * The selection with one action (tool) ticked or unticked. Unticking the last
 * action of a row leaves the row off; ticking an action of a row that is off
 * switches the row on with that action only.
 *
 * @param {string[]} enabledTools
 * @param {string} toolId
 * @param {boolean} on
 * @returns {string[]}
 */
export function setToolOn(enabledTools, toolId, on) {
  const current = list(enabledTools);
  if (on) return current.includes(toolId) ? current : [...current, toolId];
  return current.filter(id => id !== toolId);
}

/**
 * The ids of the tools that are always part of the app (project knowledge,
 * workflows, …). They are not switchable, but an explicit list has to name
 * them: a run with a list of its own drops every tool the list leaves out.
 *
 * @param {TaskToolOptions} options
 * @returns {string[]}
 */
export function alwaysIncludedIds(options) {
  return list(options?.alwaysIncluded)
    .map(entry => entry?.id)
    .filter(id => typeof id === 'string');
}

/**
 * The list with the always-included tools added (each once, at the end).
 *
 * @param {string[]} enabledTools
 * @param {TaskToolOptions} options
 * @returns {string[]}
 */
export function withAlwaysIncluded(enabledTools, options) {
  const current = list(enabledTools);
  return [...current, ...alwaysIncludedIds(options).filter(id => !current.includes(id))];
}

/**
 * Tool ids of the selection that the app does not offer any more. The web
 * search tools an older task lists are not among them: web search is its own
 * setting now (`websearchEnabled`).
 *
 * @param {string[]} enabledTools
 * @param {TaskToolOptions} options
 * @returns {string[]}
 */
export function toolsNoLongerOffered(enabledTools, options) {
  const known = new Set([
    ...list(options?.items).map(item => item.id),
    ...list(options?.webSearch?.toolIds)
  ]);
  return list(enabledTools).filter(id => !known.has(id));
}

/**
 * Whether a saved task searches the web. An explicit `websearchEnabled`
 * decides. Without one (a task saved before web search was a setting of its
 * own), a list that names a web search tool means on, as the run treats it;
 * otherwise the app's default.
 *
 * @param {TaskToolOptions} options
 * @param {string[]|null} enabledTools - The task's saved list
 * @param {boolean|null|undefined} websearchEnabled - The task's saved switch
 * @returns {boolean}
 */
export function savedWebSearchOf(options, enabledTools, websearchEnabled) {
  if (typeof websearchEnabled === 'boolean') return websearchEnabled;
  const webIds = new Set(list(options.webSearch?.toolIds));
  if (list(enabledTools).some(id => webIds.has(id))) return true;
  return options.appDefaults.websearchEnabled;
}

/**
 * Where a task's tool selection starts from when the form loads the options
 * of its app:
 *
 * - `{ kind: 'task', enabledTools, websearchEnabled }`: a saved task. `null`
 *   in either field (a task saved before tasks kept their own selection)
 *   takes what the run uses for that part; no tool list marks the selection
 *   `legacy` (it followed the app's defaults).
 * - `{ kind: 'draft', enabledTools, websearchEnabled }`: a draft handed over
 *   by "Schedule this…" or "Edit in form". `enabledTools` is a list of the
 *   chat's references, resolved by the server into `selected` on each item
 *   (see {@link chatToolsToTask}); anything missing takes the app's defaults,
 *   as the chat had them.
 * - `{ kind: 'new' }`: a new task, or another app picked in the form: the
 *   user's own defaults for the app (`defaults`).
 *
 * @param {TaskToolOptions} options
 * @param {{kind: 'task'|'draft'|'new', enabledTools?: string[]|null, websearchEnabled?: boolean|null}} source
 * @returns {TaskToolSelection & {legacy: boolean}}
 */
export function initialToolSelection(options, source) {
  const { defaults, appDefaults, items } = options;
  if (source?.kind === 'task') {
    const toolsLegacy = !Array.isArray(source.enabledTools);
    return {
      // A task's own list stays as it is: one copied from a chat that left an
      // integration's tool without a switch out does not gain it on a save.
      enabledTools: toolsLegacy
        ? withAlwaysIncluded(appDefaults.enabledTools, options)
        : [...source.enabledTools],
      websearchEnabled: savedWebSearchOf(options, source.enabledTools, source.websearchEnabled),
      // "The app's defaults" only when the task has no tool list: one with a
      // list of its own but no web search setting (saved before it was one)
      // has its own integrations, and its web search shows what it runs with.
      legacy: toolsLegacy
    };
  }
  if (source?.kind === 'draft') {
    return {
      enabledTools: chatToolsToTask(
        items,
        source.enabledTools,
        appDefaults,
        alwaysIncludedIds(options)
      ),
      websearchEnabled:
        typeof source.websearchEnabled === 'boolean'
          ? source.websearchEnabled
          : appDefaults.websearchEnabled,
      legacy: false
    };
  }
  return {
    enabledTools: withAlwaysIncluded(defaults.enabledTools, options),
    websearchEnabled: defaults.websearchEnabled,
    legacy: false
  };
}

/**
 * The task tools for a chat's `enabledTools`, always as an explicit list. For
 * a chat with a list of its own, the tools the server says that chat runs
 * with (`selected`, always-included ones among them). A chat without one ran
 * with the app's defaults, so the task gets those and the always-included
 * tools: an explicit list drops whatever it does not name.
 *
 * @param {TaskToolItem[]} items - The app's tools, resolved against the references
 * @param {string[]|null|undefined} refs - The chat's `enabledTools`
 * @param {{enabledTools: string[]}} [appDefaults]
 * @param {string[]} [alwaysIncluded] - Ids of the always-included tools
 * @returns {string[]}
 */
export function chatToolsToTask(items, refs, appDefaults, alwaysIncluded = []) {
  if (Array.isArray(refs)) {
    return list(items)
      .filter(tool => tool.selected === true)
      .map(tool => tool.id);
  }
  const ids = [...list(appDefaults?.enabledTools)];
  return [...ids, ...list(alwaysIncluded).filter(id => !ids.includes(id))];
}

/**
 * What the task saves: the tools that are on and that the app still offers,
 * and the web search switch when the app has web search. The always-included
 * tools come with the start selection ({@link initialToolSelection}, the
 * reset): every one for a new task, what a chat or a saved task has otherwise,
 * so nothing adds them here. Web search tools an older task listed are dropped:
 * `websearchEnabled` carries them.
 *
 * @param {TaskToolOptions} options
 * @param {TaskToolSelection} selection
 * @returns {{enabledTools: string[], websearchEnabled?: boolean}}
 */
export function selectionToTask(options, selection) {
  const offered = new Set(options.items.map(item => item.id));
  return {
    enabledTools: list(selection.enabledTools).filter(id => offered.has(id)),
    ...(options.webSearch.available
      ? { websearchEnabled: selection.websearchEnabled === true }
      : {})
  };
}

/**
 * Whether a row needs the owner to act before runs can use it: not connected,
 * or the connection has to be renewed (the picker's `needsConnect`, plus an
 * expired personal connection).
 *
 * @param {TaskToolRow} row
 * @returns {'notConnected'|'reconnect'|null}
 */
export function connectionProblemOf(row) {
  const connection = row?.connection;
  const expired = connection?.mode === 'personal' && connection.status === 'expired';
  if (!needsConnect(row) && !expired) return null;
  return connection.status === 'not_connected' ? 'notConnected' : 'reconnect';
}

/**
 * Counts for the summary line ("Web search on · 3 of 9 integrations on ·
 * 1 asks for approval") and the rows that are on.
 *
 * @param {TaskToolOptions} options
 * @param {TaskToolSelection} selection
 * @returns {{webSearch: boolean|null, onRows: TaskToolRow[], total: number, approval: number}}
 */
export function summarizeSelection(options, selection) {
  const onRows = options.integrations.filter(row =>
    isIntegrationOn(row, options.items, selection.enabledTools)
  );
  return {
    webSearch: options.webSearch.available ? selection.websearchEnabled === true : null,
    onRows,
    total: options.integrations.length,
    approval: onRows.filter(row => row.requiresApproval === true).length
  };
}
