// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a scheduled task of an app may use, and what it starts with.
 *
 * A task stores the ids of the tools it may call (`enabledTools`) and whether
 * it searches the web (`websearchEnabled`). Web search is never a tool id of a
 * task: an app offers it through `app.websearch`, and a run switches it on or
 * off like a chat does. The task form shows the tools as one row per
 * integration — the rows of the chat's integrations picker — with the tools of
 * that integration as its actions.
 *
 * @module services/scheduler/tasks/taskTools
 */
import configCache from '../../../configCache.js';
import { getLocalizedString } from '../../../utils/localize.js';
import logger from '../../../utils/logger.js';
import { isInteractiveTool } from '../../../utils/toolSelection.js';
import {
  appDefaultEnabledTools,
  appIntegrationDefaults
} from '../../integrations/appIntegrationRefs.js';
import { isWebSearchEngineTool } from '../../search/webSearchEngines.js';
import { SCHEDULING_TOOLS } from './toolGate.js';
import { requiresApproval } from './runSeams.js';
import { withoutAdminRights } from '../../run/principalResolver.js';

/** The page reader that comes with web search (`webSearchResolver.js`). */
const READ_URL_TOOL_ID = 'read_url';

const COMPONENT = 'TaskTools';

function localizedName(value, language) {
  if (typeof value === 'string') return value;
  return getLocalizedString(value, language, configCache.getPlatform()?.defaultLanguage || 'en');
}

/**
 * Whether a loaded tool is part of web search: the engine's search action or
 * the page reader that comes with it.
 *
 * @param {Object} tool
 * @returns {boolean}
 */
export function isWebSearchTool(tool) {
  return Boolean(tool) && (tool.id === READ_URL_TOOL_ID || isWebSearchEngineTool(tool));
}

/**
 * The principal a scheduled run of this owner acts as, for what its tools
 * are: on the run service, the owner without admin rights (nobody is there,
 * `principalResolver.scheduledRunContext`), so the task editor offers and a
 * save accepts exactly the tools a run gets. With the kill switch
 * `platform.runs.chatOnRunService` off, the owner as they are.
 *
 * @param {Object} user
 * @returns {Promise<Object>}
 */
export async function scheduledRunPrincipalOf(user) {
  const { chatOnRunService } = await import('../../run/RunService.js');
  return chatOnRunService() && user ? withoutAdminRights(user) : user;
}

/**
 * The tools an app offers a scheduled run of the user, as a run loads them
 * (with their `_mcp`, `_integration`, … internals), without the scheduling
 * tools and without web search, which a task switches with `websearchEnabled`.
 *
 * @param {Object} app
 * @param {Object} user - the owner, or with `asRunPrincipal` a run's principal
 * @param {string} language
 * @param {Object} [options]
 * @param {boolean} [options.websearchEnabled=false] - Include the web search tools
 * @param {boolean} [options.asRunPrincipal=false] - `user` is the principal a
 *   run already acts as (`taskExecution.runPrincipalOf`): used as it is, so the
 *   run's tools are checked with the rights it runs with, whatever the kill
 *   switch reads now
 * @returns {Promise<Object[]>}
 */
export async function offeredToolsOf(
  app,
  user,
  language,
  { websearchEnabled = false, asRunPrincipal = false } = {}
) {
  const { getToolsForApp } = await import('../../tools/appTools.js');
  const runPrincipal = asRunPrincipal ? user : await scheduledRunPrincipalOf(user);
  const tools = await getToolsForApp(app, language, {
    user: runPrincipal,
    language,
    websearchEnabled
  });
  const seen = new Set();
  const out = [];
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (!tool?.id || seen.has(tool.id) || SCHEDULING_TOOLS.has(tool.id)) continue;
    seen.add(tool.id);
    out.push(tool);
  }
  return out;
}

/**
 * The ids of the web search tools an app would give a run of this user with
 * web search on. Tasks saved before web search was a setting of its own may
 * hold them in `enabledTools`.
 *
 * @param {Object} app
 * @param {Object} user
 * @param {string} language
 * @param {Object} [options]
 * @param {boolean} [options.asRunPrincipal=false] - As in {@link offeredToolsOf}
 * @returns {Promise<Set<string>>}
 */
export async function webSearchToolIds(app, user, language, { asRunPrincipal = false } = {}) {
  if (!app?.websearch?.enabled) return new Set();
  const tools = await offeredToolsOf(app, user, language, {
    websearchEnabled: true,
    asRunPrincipal
  });
  return new Set(tools.filter(isWebSearchTool).map(tool => tool.id));
}

/**
 * Resolve tool references to the ids of the offered tools they select. A
 * chat's `enabledTools` holds references, not tool ids: an installation id or
 * app binding key (`ifinder` selects `iFinder_search`, `iFinder_getContent`,
 * …), an MCP server id, a base id (`jira`). A task stores the tool ids, which
 * is what its form toggles and what a run checks. A tool id selects itself, so
 * resolving a task's own ids returns them unchanged.
 *
 * @param {Object} app
 * @param {Object[]} tools - From {@link offeredToolsOf}
 * @param {string[]} refs
 * @param {(app: Object, tool: Object, refs: string[]) => boolean} isSelected -
 *   `isBoundToolEnabled` (integrationTools.js)
 * @returns {{ids: string[], unknown: string[]}} `ids` in the app's tool order;
 *   `unknown`: the references that select none of the tools
 */
export function resolveTaskToolRefs(app, tools, refs, isSelected) {
  const list = [
    ...new Set((Array.isArray(refs) ? refs : []).filter(ref => typeof ref === 'string' && ref))
  ];
  const ids = tools.filter(tool => isSelected(app, tool, list)).map(tool => tool.id);
  const unknown = list.filter(ref => !tools.some(tool => isSelected(app, tool, [ref])));
  return { ids, unknown };
}

/** `isBoundToolEnabled` (integrationTools.js), loaded when first needed. */
export async function loadToolSelector() {
  const { isBoundToolEnabled } = await import('../../integrations/integrationTools.js');
  return isBoundToolEnabled;
}

function isSignedIn(user) {
  return Boolean(user?.id) && user.id !== 'anonymous';
}

/**
 * The user's own default for new chats of the app ("Use as default for new
 * chats"), or null when they saved none.
 *
 * @returns {Promise<{enabledTools: string[], websearchEnabled: boolean}|null>}
 */
async function storedUserDefault(app, user, appDefaults) {
  if (!isSignedIn(user)) return null;
  try {
    const { getIntegrationPreferencesRepository, effectivePreferences } =
      await import('../../integrations/IntegrationPreferencesRepository.js');
    const repository = getIntegrationPreferencesRepository();
    if (!repository.isAvailable()) return null;
    const stored = await repository.get(String(user.id), app.id);
    if (!stored) return null;
    return effectivePreferences(stored, appDefaults);
  } catch (error) {
    logger.warn('Could not read the user default for a task', {
      component: COMPONENT,
      error: error.message
    });
    return null;
  }
}

/**
 * The selection a chat of the app runs with when it names no tools (an API
 * call, a task saved before tasks kept their own selection): the app's
 * defaults, as `RequestBuilder` applies them.
 *
 * @param {Object} app
 * @returns {{enabledTools: string[], websearchEnabled: boolean}} References, not tool ids
 */
export function appDefaultSelection(app) {
  const defaults = appIntegrationDefaults(app);
  return {
    enabledTools: defaults.enabledTools,
    websearchEnabled: app?.websearch?.enabled === true && defaults.websearchEnabled === true
  };
}

/**
 * What the chat this call comes from has switched on, as tool references and a
 * web search flag; a chat that names no tools runs with the app's defaults.
 *
 * @param {Object} app
 * @param {{enabledTools?: string[]|null, websearchEnabled?: boolean|null}|null|undefined} chat
 * @returns {{enabledTools: string[], websearchEnabled: boolean}}
 */
export function chatSelectionOf(app, chat) {
  const defaults = appDefaultSelection(app);
  return {
    enabledTools: Array.isArray(chat?.enabledTools) ? chat.enabledTools : defaults.enabledTools,
    websearchEnabled:
      app?.websearch?.enabled === true && typeof chat?.websearchEnabled === 'boolean'
        ? chat.websearchEnabled
        : defaults.websearchEnabled
  };
}

/**
 * Turn references into the ids of the tools they select, among `tools`.
 *
 * @param {Object} app
 * @param {Object[]} tools
 * @param {string[]} refs
 * @returns {Promise<string[]>}
 */
export async function toolIdsForRefs(app, tools, refs) {
  return resolveTaskToolRefs(app, tools, refs, await loadToolSelector()).ids;
}

/**
 * An app's task tools and the integration rows they belong to.
 *
 * @returns {Promise<{tools: Object[], rows: Object[], rowOf: Map<string, string>,
 *   isSelected: Function, alwaysIncludedIds: string[]}>}
 */
async function toolLayout({ app, user, language, deps }) {
  const loadTools = deps.offeredToolsOf || offeredToolsOf;
  const isSelected = deps.isBoundToolEnabled || (await loadToolSelector());
  const pickerRowsForApp =
    deps.pickerRowsForApp ||
    (await import('../../integrations/integrationPicker.js')).pickerRowsForApp;

  const tools = await loadTools(app, user, language);
  let rows = [];
  try {
    // The rows come from the same tools: a second load could miss an
    // integration whose discovery failed once, and its tools would then have
    // no switch and be always part of the task.
    rows = await pickerRowsForApp({ app, user, language, tools });
  } catch (error) {
    logger.warn('Could not build the integration rows for a task', {
      component: COMPONENT,
      appId: app?.id,
      error: error.message
    });
  }

  // Each tool belongs to the row of its own installation (`refs`); only a
  // tool no row names that way goes to the first row whose shared binding
  // key (`coveredBy`) selects it. Two installations of one definition share
  // that key, so matching it first would give both one row.
  const rowOf = new Map();
  for (const tool of tools) {
    const row =
      rows.find(candidate => isSelected(app, tool, candidate.refs || [])) ||
      rows.find(candidate => isSelected(app, tool, candidate.coveredBy || []));
    if (row) rowOf.set(tool.id, row.id);
  }
  // Tools without a row (no switch in the form) are always part of a task:
  // a run with an explicit tool list drops every integration tool the list
  // does not name, so the list has to name them.
  const alwaysIncludedIds = tools
    .filter(tool => !rowOf.has(tool.id) && !isInteractiveTool(tool))
    .map(tool => tool.id);
  return { tools, rows, rowOf, isSelected, alwaysIncludedIds };
}

/**
 * The always-included tools a chat runs with: a tool no integration binds is
 * always there; a bound one (`iassistant__ask`) only when the chat's list
 * selects it, as `getToolsForApp` decides. A chat without a list of its own
 * runs with the app's defaults (`appDefaultEnabledTools`), which leave out a
 * binding the app does not switch on by default; without such a binding the
 * chat is not narrowed and has them all.
 *
 * @param {Object} app
 * @param {{tools: Object[], isSelected: Function, alwaysIncludedIds: string[]}} layout
 * @param {string[]|null|undefined} [chatRefs] - The chat's `enabledTools`
 * @returns {string[]}
 */
function alwaysIncludedInChat(app, { tools, isSelected, alwaysIncludedIds }, chatRefs) {
  const refs = Array.isArray(chatRefs) ? chatRefs : appDefaultEnabledTools(app);
  if (!Array.isArray(refs)) return alwaysIncludedIds;
  return alwaysIncludedIds.filter(id => {
    const tool = tools.find(candidate => candidate.id === id);
    return !tool?._integration || isSelected(app, tool, refs);
  });
}

/** `ids` plus the always-included tools, in the app's tool order. */
function withAlwaysIncluded(tools, ids, alwaysIncludedIds) {
  const on = new Set([...ids, ...alwaysIncludedIds]);
  return tools.filter(tool => on.has(tool.id)).map(tool => tool.id);
}

/**
 * Whether a task searches the web: its own setting, else, for a task saved
 * before it had one, on when its tool list names a web search tool (as the run
 * decides), else the app's default.
 */
function effectiveWebSearch(fields, webSearch, appDefault) {
  if (!webSearch.available) return false;
  if (typeof fields?.websearchEnabled === 'boolean') return fields.websearchEnabled;
  const listed = Array.isArray(fields?.enabledTools) ? fields.enabledTools : [];
  if (listed.some(id => webSearch.toolIds.includes(id))) return true;
  return appDefault;
}

/**
 * Everything the task form needs to show and switch an app's tools: the tools,
 * one row per integration, web search, and the selection a new task starts
 * with (the user's default for the app, else the app's) and the one a task
 * saved before tasks kept their own selection runs with (the app's).
 *
 * @param {Object} params
 * @param {Object} params.app
 * @param {Object} params.user
 * @param {string} [params.language='en']
 * @param {string[]} [params.select] - A chat's references: each tool says whether they select it
 * @param {Object} [params.deps] - Test seams: `offeredToolsOf`, `pickerRowsForApp`,
 *   `isBoundToolEnabled`, `userDefault`, `webSearchToolIds`
 * @returns {Promise<Object>} See `GET /api/schedules/_apps/{appId}/tools`
 */
export async function taskToolOptions({ app, user, language = 'en', select, deps = {} }) {
  const layout = await toolLayout({ app, user, language, deps });
  const { tools, rows, rowOf, isSelected } = layout;

  // With a chat's references, `selected` says whether that chat runs with the
  // tool: the tools they select, plus the always-included ones it has.
  const selected = Array.isArray(select)
    ? new Set([
        ...resolveTaskToolRefs(app, tools, select, isSelected).ids,
        ...alwaysIncludedInChat(app, layout, select)
      ])
    : null;

  const items = tools
    .filter(tool => !isInteractiveTool(tool))
    .map(tool => ({
      id: tool.id,
      name: localizedName(tool.name, language) || tool.id,
      requiresApproval: requiresApproval(tool),
      toggleable: rowOf.has(tool.id),
      integrationId: rowOf.get(tool.id) || null,
      effect: tool.sideEffect || 'unknown',
      ...(selected ? { selected: selected.has(tool.id) } : {})
    }));

  const integrations = rows
    .map(row => {
      const own = items.filter(item => item.integrationId === row.id);
      return {
        id: row.id,
        kind: row.kind,
        name: row.name,
        icon: row.icon || null,
        effects: row.effects || [],
        connection: row.connection || null,
        toolIds: own.map(item => item.id),
        requiresApproval: own.some(item => item.requiresApproval)
      };
    })
    .filter(row => row.toolIds.length > 0);

  const switchable = tools.filter(tool => rowOf.has(tool.id));
  const appDefaults = appDefaultSelection(app);
  const userDefault = deps.userDefault
    ? await deps.userDefault(app, user, appDefaults)
    : await storedUserDefault(app, user, appIntegrationDefaults(app));
  const startWith = userDefault || appDefaults;
  const webSearchAvailable = app?.websearch?.enabled === true;
  const webToolIds = webSearchAvailable
    ? [...(await (deps.webSearchToolIds || webSearchToolIds)(app, user, language))]
    : [];

  return {
    items,
    integrations,
    alwaysIncluded: items
      .filter(item => !item.toggleable)
      .map(item => ({ id: item.id, name: item.name })),
    webSearch: {
      available: webSearchAvailable,
      enabledByDefault: webSearchAvailable && app.websearch.enabledByDefault === true,
      // The web search tools a task saved before web search was a setting of
      // its own may list: such a task runs with web search on.
      toolIds: webToolIds
    },
    defaults: {
      source: userDefault ? 'user' : 'app',
      enabledTools: withAlwaysIncluded(
        tools,
        resolveTaskToolRefs(app, switchable, startWith.enabledTools, isSelected).ids,
        alwaysIncludedInChat(app, layout, userDefault?.enabledTools)
      ),
      websearchEnabled: webSearchAvailable && startWith.websearchEnabled === true
    },
    appDefaults: {
      enabledTools: withAlwaysIncluded(
        tools,
        resolveTaskToolRefs(app, switchable, appDefaults.enabledTools, isSelected).ids,
        alwaysIncludedInChat(app, layout)
      ),
      websearchEnabled: appDefaults.websearchEnabled
    }
  };
}

/**
 * The tools and web search a task proposed from a chat (`schedule_task`)
 * starts with. A task for the chat's own app copies what the chat has
 * switched on; a task for another app starts from the user's default for that
 * app, else the app's. `narrowTo` (the model's `tools`) may only remove from
 * that start: a reference that selects anything outside it is left out and
 * reported, so content the model read can never switch an integration on.
 *
 * @param {Object} params
 * @param {Object} params.app - The task's app
 * @param {Object} params.user
 * @param {string} [params.language='en']
 * @param {{enabledTools?: string[]|null, websearchEnabled?: boolean|null}|null} [params.chat] -
 *   The chat's selection, as `RequestBuilder` passes it (`chatToolSelection`)
 * @param {boolean} [params.fromChat=false] - The task is for the chat's own app
 * @param {string[]} [params.narrowTo] - Tool ids or references the model named
 * @param {Object} [params.deps] - Test seams, as for {@link taskToolOptions}
 * @returns {Promise<{enabledTools: string[], websearchEnabled: boolean, leftOut: string[]}>}
 *   The tools without a switch in the form are always in `enabledTools`.
 */
export async function proposedTaskSelection({
  app,
  user,
  language = 'en',
  chat = null,
  fromChat = false,
  narrowTo,
  deps = {}
}) {
  const layout = await toolLayout({ app, user, language, deps });
  const { tools, isSelected } = layout;
  let start;
  // The list a chat with that start runs with: the chat's own, the user's
  // default, or none (the app's defaults).
  let runRefs;
  if (fromChat) {
    start = chatSelectionOf(app, chat);
    runRefs = chat?.enabledTools;
  } else {
    const appDefaults = appDefaultSelection(app);
    const userDefault = deps.userDefault
      ? await deps.userDefault(app, user, appDefaults)
      : await storedUserDefault(app, user, appIntegrationDefaults(app));
    start = userDefault || appDefaults;
    runRefs = userDefault?.enabledTools;
  }
  let ids = resolveTaskToolRefs(app, tools, start.enabledTools, isSelected).ids;
  const leftOut = [];
  if (Array.isArray(narrowTo)) {
    const on = new Set(ids);
    const kept = new Set();
    for (const ref of new Set(narrowTo.filter(item => typeof item === 'string' && item))) {
      const selected = resolveTaskToolRefs(app, tools, [ref], isSelected).ids;
      if (selected.length === 0 || selected.some(id => !on.has(id))) {
        leftOut.push(ref);
        continue;
      }
      for (const id of selected) kept.add(id);
    }
    ids = ids.filter(id => kept.has(id));
  }
  // Only the always-included tools a chat with that start has: a bound one
  // its list, or the app's defaults, leave out stays out of the task.
  return {
    enabledTools: withAlwaysIncluded(tools, ids, alwaysIncludedInChat(app, layout, runRefs)),
    websearchEnabled: app?.websearch?.enabled === true && start.websearchEnabled === true,
    leftOut
  };
}

/**
 * What a card shows about a task's tools: web search, the integrations it has
 * switched on and, for a change, which of them it adds or removes. A task
 * that names no tools (saved before tasks kept their own selection) runs with
 * the app's defaults, and is shown with them.
 *
 * @param {Object} params
 * @param {Object} params.app
 * @param {Object} params.user
 * @param {string} [params.language='en']
 * @param {{enabledTools?: string[]|null, websearchEnabled?: boolean|null}} params.task
 * @param {{enabledTools?: string[]|null, websearchEnabled?: boolean|null}} [params.before] -
 *   The task before a change: adds `toolChanges`
 * @param {Object} [params.deps] - Test seams, as for {@link taskToolOptions}
 * @returns {Promise<{webSearch: {enabled: boolean}|null, integrations: Object[], toolChanges?: Object}>}
 *   `toolChanges`: `added` and `removed` integrations, `changed` ones that stay
 *   on with `addedTools` / `removedTools`, and `webSearch` ('on', 'off' or null)
 */
export async function taskToolSummary({ app, user, language = 'en', task, before, deps = {} }) {
  const options = await taskToolOptions({ app, user, language, deps });
  const effective = fields => ({
    ids: new Set(
      Array.isArray(fields?.enabledTools) ? fields.enabledTools : options.appDefaults.enabledTools
    ),
    web: effectiveWebSearch(fields, options.webSearch, options.appDefaults.websearchEnabled)
  });
  const toolView = id => {
    const item = options.items.find(candidate => candidate.id === id);
    return { id, name: item?.name || id, effect: item?.effect || 'unknown' };
  };
  const rowsOn = selection =>
    options.integrations.filter(row => row.toolIds.some(id => selection.ids.has(id)));
  const view = row => ({
    id: row.id,
    name: row.name,
    icon: row.icon,
    effects: row.effects,
    requiresApproval: row.requiresApproval,
    connection: row.connection
  });

  const now = effective(task);
  const onNow = rowsOn(now);
  const out = {
    webSearch: options.webSearch.available ? { enabled: now.web } : null,
    integrations: onNow.map(view)
  };
  if (before) {
    const was = effective(before);
    const onBefore = new Set(rowsOn(was).map(row => row.id));
    const onAfter = new Set(onNow.map(row => row.id));
    // An integration that stays on can still gain or lose actions (a write
    // action next to a search): the card shows those too.
    const changed = onNow
      .filter(row => onBefore.has(row.id))
      .map(row => ({
        ...view(row),
        addedTools: row.toolIds.filter(id => now.ids.has(id) && !was.ids.has(id)).map(toolView),
        removedTools: row.toolIds.filter(id => was.ids.has(id) && !now.ids.has(id)).map(toolView)
      }))
      .filter(row => row.addedTools.length > 0 || row.removedTools.length > 0);
    out.toolChanges = {
      added: onNow.filter(row => !onBefore.has(row.id)).map(view),
      changed,
      removed: options.integrations
        .filter(row => onBefore.has(row.id) && !onAfter.has(row.id))
        .map(view),
      webSearch: was.web === now.web ? null : now.web ? 'on' : 'off'
    };
  }
  return out;
}
