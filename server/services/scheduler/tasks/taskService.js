// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Scheduled tasks — what the routes and the scheduling tools do with them.
 *
 * Every operation that acts for a user resolves the user's principal id (the
 * id their chats are owned by) and only ever touches tasks with that owner;
 * an id that belongs to someone else reads as not found. Validation lives
 * here too, so a task created from the form, from a confirmation card or by
 * an admin is held to the same rules.
 *
 * Nothing here runs a task. A run is requested by storing it (`queued`) and
 * announcing the change; the scheduler owner picks it up and executes it.
 *
 * @module services/scheduler/tasks/taskService
 */
import configCache from '../../../configCache.js';
import { canUserAccessResource, isAdmin } from '../../../utils/authorization.js';
import { findByIdCaseInsensitive } from '../../../utils/resourceLookup.js';
import { getLocalizedString } from '../../../utils/localize.js';
import logger from '../../../utils/logger.js';
import runLog from '../../loop/RunLog.js';
import { resolvePrincipal } from '../../loop/runIdentity.js';
import interactionService from '../../loop/InteractionService.js';
import { getChatRepository, normalizeChatVariables } from '../../chat/ChatRepository.js';
import { deleteChatWithCascade } from '../../chat/chatDeletion.js';
import { abortChatRequest } from '../../../sse.js';
import { abortCause, userAbortCause } from '../../chat/abortCause.js';
import { getWorkflowStateRepository } from '../../workflow/WorkflowStateRepository.js';
import {
  describeSchedule,
  formatZonedIso,
  nextSlots,
  previewSchedule,
  staggerOffsetMs,
  isValidTimezone
} from '../schedule.js';
import {
  getScheduledTaskRepository,
  isRunId,
  isTaskId,
  MAX_RUN_PAGE,
  newTaskId
} from './ScheduledTaskRepository.js';
import { TaskMemoryError, getTaskMemoryRepository } from './TaskMemoryRepository.js';
import {
  clearTaskMemory,
  readTaskMemory,
  taskMemoryMetadata,
  writeTaskMemory
} from './taskMemory.js';
import {
  NOTIFY_MODES,
  applyRunOutcome,
  attachQueuedRun,
  holdTask,
  isFinalRunStatus,
  newRunDocument,
  newTaskDocument,
  jobRunIdOf,
  reasonOf,
  resumeTask,
  taskAppId,
  computeNextRun
} from './taskModel.js';
import { isOwnerSnapshotStale, taskOwnerSnapshot } from './ownerPrincipal.js';
import { runLimitSettings } from '../../run/limits.js';
import { chatOnRunService } from '../../run/RunService.js';
import {
  checkTaskPrincipal,
  isScheduledTasksConfigured,
  scheduledTaskSettings
} from './taskPolicy.js';
import { announceTaskChanged } from './taskEvents.js';
import { effectiveRetention, parseRetention, selectRunsToPrune } from './runRetention.js';
import { validateTaskScopes } from './taskScopes.js';
import { validateTaskProjects } from './taskProjects.js';
import { copyTaskFiles, deleteTaskFiles, taskFileScope } from '../../chatFiles/taskFiles.js';
import { requiresApproval } from './runSeams.js';
import {
  loadToolSelector,
  offeredToolsOf,
  proposedTaskSelection,
  resolveTaskToolRefs,
  taskToolOptions,
  taskToolSummary,
  webSearchToolIds
} from './taskTools.js';

export {
  proposedTaskSelection,
  resolveTaskToolRefs,
  taskToolOptions,
  taskToolSummary,
  webSearchToolIds
};

/**
 * What an audit entry adds when an edit changed a task's tools or web search:
 * how many tools were added and removed, and the web search setting. Empty
 * when neither changed. Names no tool: the entry says that it changed, the
 * task says what it is now.
 *
 * @param {Object|null} before - The task before the edit
 * @param {Object} after - The task after it
 * @returns {string}
 */
export function toolChangeNote(before, after) {
  const notes = [];
  const was = Array.isArray(before?.enabledTools) ? before.enabledTools : null;
  const now = Array.isArray(after?.enabledTools) ? after.enabledTools : null;
  if (was === null && now !== null) {
    notes.push(`tools saved (${now.length})`);
  } else if (was !== null && now === null) {
    notes.push('tools reset to the app defaults');
  } else if (was !== null && now !== null) {
    const added = now.filter(id => !was.includes(id)).length;
    const removed = was.filter(id => !now.includes(id)).length;
    if (added || removed) notes.push(`tools +${added} -${removed}`);
  }
  const webBefore = before?.websearchEnabled ?? null;
  const webAfter = after?.websearchEnabled ?? null;
  if (webBefore !== webAfter) {
    notes.push(
      webAfter === null
        ? 'web search reset to the app default'
        : `web search ${webAfter ? 'on' : 'off'}`
    );
  }
  return notes.length > 0 ? `; ${notes.join(', ')}` : '';
}
import { ServiceError } from '../../../utils/ServiceError.js';
import tokenStorageService from '../../TokenStorageService.js';
import {
  getWebhookNonceStore,
  isWebhookId,
  newWebhookId,
  newWebhookSecret,
  nonceHashOf,
  publicWebhook,
  readWebhookHeaders,
  verifyWebhookSignature,
  webhookRunId,
  webhookRunInput,
  withoutWebhookBody
} from './taskWebhooks.js';
import { getRunExecutor, SHUTTING_DOWN } from '../../run/jobs/RunExecutor.js';
import { scheduledActsAs } from '../../agents/runAgent.js';
import { AGENT_PAUSED, pauseRefusalOf } from '../../agents/agentPause.js';
import { scheduledRunSpec } from '../../run/jobs/recipes.js';
import { WAITING_FOR_MODEL } from './modelWait.js';
import { refreshTaskOwners } from '../../run/principalRefresh.js';
import { isParkedApproval } from '../../run/seams/taintGate.js';

const COMPONENT = 'ScheduledTaskService';

export const MAX_NAME_LENGTH = 120;
export const MAX_DESCRIPTION_LENGTH = 1000;
// Tasks always save an explicit list: an app with large MCP integrations can
// offer a few hundred tools.
const MAX_TOOLS = 1000;

const notFound = () => new ServiceError('TASK_NOT_FOUND', 'Scheduled task not found');

/** The live settings and gates. */
export function currentPolicy() {
  const platform = configCache.getPlatform() || {};
  const features = configCache.getFeatures() || {};
  return {
    platform,
    features,
    settings: scheduledTaskSettings(platform),
    configured: isScheduledTasksConfigured(features, platform)
  };
}

/**
 * Throw unless the feature is on and storage is up.
 *
 * @returns {ReturnType<typeof currentPolicy>}
 */
export function assertAvailable() {
  const policy = currentPolicy();
  if (!policy.configured) {
    throw new ServiceError(
      'SCHEDULED_TASKS_UNAVAILABLE',
      'Scheduled tasks are not available on this installation'
    );
  }
  if (!getScheduledTaskRepository().isAvailable()) {
    throw new ServiceError('STORAGE_UNAVAILABLE', 'Task storage is not available');
  }
  return policy;
}

/**
 * Throw unless `user` may own scheduled tasks.
 *
 * @param {Object} user
 */
export function assertPrincipal(user) {
  const check = checkTaskPrincipal(user);
  if (check.ok) return;
  if (check.code === 'AUTHENTICATION_REQUIRED') {
    throw new ServiceError('AUTH_REQUIRED', 'Sign in to use scheduled tasks');
  }
  throw new ServiceError(check.code, 'You are not allowed to use scheduled tasks');
}

/**
 * The principal id and identity mode `user`'s tasks (and their chats) are owned under.
 *
 * @param {Object} user
 * @returns {Promise<{id: string, mode: string}>}
 */
export async function ownerIdentity(user) {
  const mode = runLog.identityMode();
  const principal = await resolvePrincipal(user, { mode });
  return { id: principal.id, mode: principal.mode || mode };
}

/**
 * The scope of a task's files, for its owner: the file routes' gate.
 *
 * @param {Object} user
 * @param {string} taskId
 * @returns {Promise<{task: Object, ownerId: string, scope: {type: 'task', id: string}}>}
 * @throws {ServiceError} 404 for an unknown task or one that is not the caller's.
 */
export async function authorizeTaskFiles(user, taskId) {
  assertAvailable();
  const { task, ownerId } = await loadOwnedTask(user, taskId);
  return { task, ownerId, scope: taskFileScope(task.id) };
}

async function loadOwnedTask(user, taskId) {
  if (!isTaskId(taskId)) throw notFound();
  const { id: ownerId } = await ownerIdentity(user);
  const task = await getScheduledTaskRepository().getTask(taskId);
  if (!task || task.ownerId !== ownerId) throw notFound();
  return { task, ownerId };
}

// ── validation ─────────────────────────────────────────────────────────────

function localizedName(value, language) {
  if (typeof value === 'string') return value;
  return getLocalizedString(value, language, configCache.getPlatform()?.defaultLanguage || 'en');
}

/**
 * The tool ids an app offers a user — what a task may narrow its tools to.
 * `selectedByApp` tells the tools the app binds itself (which a task can
 * switch off) from the ones it gets injected. With `select` (a chat's
 * `enabledTools`), each tool also says whether those references select it
 * (`selected`), which is how "Schedule this…" ticks the chat's tools.
 *
 * @param {Object} app
 * @param {Object} user
 * @param {string} language
 * @param {Object} [options]
 * @param {string[]} [options.select] - Tool references to resolve
 * @returns {Promise<Array<{id: string, name: string, selectedByApp: boolean, selected?: boolean}>>}
 */
/**
 * The ids of the tools of an app that tool ids or references select, in the
 * app's tool order (web search excluded). A reference that selects nothing is
 * dropped.
 *
 * @param {Object} app
 * @param {Object} user
 * @param {string} language
 * @param {string[]} refs
 * @returns {Promise<string[]>}
 */
export async function resolveToolIds(app, user, language, refs) {
  const tools = await offeredToolsOf(app, user, language);
  return resolveTaskToolRefs(app, tools, refs, await loadToolSelector()).ids;
}

export async function toolsOfferedByApp(app, user, language = 'en', { select } = {}) {
  const tools = await offeredToolsOf(app, user, language);
  const selected = Array.isArray(select)
    ? new Set(resolveTaskToolRefs(app, tools, select, await loadToolSelector()).ids)
    : null;
  return tools.map(tool => ({
    id: tool.id,
    name: localizedName(tool.name, language) || tool.id,
    // An installed integration's tool is here only because the app binds it
    // (`app.integrations`), so a task can narrow exactly these.
    selectedByApp: Boolean(tool._integration),
    // Whether a run pauses for the owner's approval before calling it: the
    // policy `getToolsForApp` stamped on the tool (#2945).
    requiresApproval: requiresApproval(tool),
    ...(selected ? { selected: selected.has(tool.id) } : {})
  }));
}

function fieldError(field, code, message) {
  return { field, code, message };
}

function trimmedString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Whether a task may run this agent: agents are on, and the owner owns the
 * agent or it is shared with them and usable now.
 *
 * @param {string} agentId
 * @param {Object} user - Expanded owner principal.
 * @returns {Promise<{agentId?: string, error?: {code: string, message: string}}>}
 */
async function checkTaskAgent(agentId, user) {
  const missing = { error: { code: 'AGENT_NOT_FOUND', message: 'The agent does not exist' } };
  const [{ isAgentId }, { mayUseAgents }, { getAgentRepository }, { agentAccessFor }] =
    await Promise.all([
      import('../../../../shared/agentDefinition.js'),
      import('../../agents/agentAccess.js'),
      import('../../agents/AgentRepository.js'),
      import('../../agents/agentResolution.js')
    ]);
  if (!isAgentId(agentId)) return missing;
  if (!mayUseAgents(user)) {
    return { error: { code: 'AGENTS_NOT_ALLOWED', message: 'You may not use agents' } };
  }
  const repository = getAgentRepository();
  if (!repository.isAvailable()) {
    return { error: { code: 'AGENTS_UNAVAILABLE', message: 'Agents cannot be read right now' } };
  }
  const agent = await repository.get(agentId).catch(() => null);
  if (!agent) return missing;
  // An agent with its own identity runs as itself, with the groups an admin
  // gave it: only an admin lets a task run as it.
  const { hasOwnIdentity } = await import('../../agents/agentIdentity.js');
  if (hasOwnIdentity(agent)) {
    const { isAdmin } = await import('../../../utils/authorization.js');
    if (isAdmin(user)) return { agentId: agent.id };
    return {
      error: {
        code: 'AGENT_IDENTITY_ADMIN_ONLY',
        message: 'Only an administrator can schedule an agent with its own identity'
      }
    };
  }
  const { permissions } = agentAccessFor(agent, user);
  if (!permissions.canView) return missing;
  if (!permissions.canUse) {
    return {
      error: { code: 'AGENT_SHARE_SUSPENDED', message: 'The agent cannot be used now' }
    };
  }
  // A fixed agent's run is its workflow, which a scheduled run does not start.
  if (agent.content?.mode === 'fixed') {
    return {
      error: {
        code: 'AGENT_PROCEDURE_NOT_AVAILABLE',
        message: 'An agent that follows a fixed workflow cannot run a scheduled task'
      }
    };
  }
  return { agentId: agent.id };
}

/**
 * How many tasks run an agent, for the dialog that deletes it.
 *
 * @param {string} agentId
 * @returns {Promise<number>}
 */
export async function countTasksOfAgent(agentId) {
  const repository = getScheduledTaskRepository();
  if (!repository.isAvailable()) return 0;
  let count = 0;
  for await (const task of repository.scanTasks()) if (task.agentId === agentId) count += 1;
  return count;
}

/**
 * Pause the tasks of a deleted agent. They keep the agent's id, so their owner
 * sees why they stopped and can pick another agent.
 *
 * @param {string} agentId
 * @param {Object} [options]
 * @param {number} [options.now]
 * @returns {Promise<number>} How many tasks ran the agent.
 */
export async function pauseTasksOfDeletedAgent(agentId, { now = Date.now() } = {}) {
  const repository = getScheduledTaskRepository();
  if (!repository.isAvailable()) return 0;
  const ids = [];
  for await (const task of repository.scanTasks()) if (task.agentId === agentId) ids.push(task.id);
  for (const id of ids) {
    await repository.mutateTask(id, stored => {
      if (stored.agentId !== agentId) return null;
      delete stored.webhook;
      if (stored.status === 'active') {
        holdTask(
          stored,
          'paused',
          reasonOf('AGENT_DELETED', 'The agent of this task was deleted', now)
        );
      }
      stored.updatedAt = new Date(now).toISOString();
      return stored;
    });
    announceTaskChanged(id);
  }
  return ids.length;
}

/** Why a task paused that has no agent it can run. */
const LOST_AGENT_REASONS = new Set([
  'AGENT_DELETED',
  'AGENT_NOT_AVAILABLE',
  'AGENT_PROCEDURE_NOT_AVAILABLE',
  'AGENT_IDENTITY_ADMIN_ONLY'
]);

/** The fields that say how an app runs. An agent brings its own. */
const APP_ONLY_FIELDS = Object.freeze([
  'appId',
  'modelId',
  'variables',
  'enabledTools',
  'integrationScopes',
  'websearchEnabled'
]);

/** Whether a request gives a field a value: null, '' and an empty object do not. */
function isSet(value) {
  if (value === null || value === undefined || value === '') return false;
  return typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 0;
}

function findApp(appId) {
  const { data: apps = [] } = configCache.getApps() || {};
  return appId ? findByIdCaseInsensitive(apps, appId) : null;
}

/**
 * The agent a request gives a task (feature `agents`): one of the owner's, or
 * one shared with them. Only an agent the request adds is checked, and an edit
 * that names none returns no `agentId`: it then keeps what is stored when it is
 * applied, not what was read before. Every run checks the agent again.
 *
 * @param {Object} body
 * @param {{user: Object, previous?: Object|null}} options
 * @returns {Promise<{runsAgent: boolean, agentId?: string|null,
 *   error?: {code: string, message: string}}>} `runsAgent`: the task runs an agent, not an app.
 */
async function validateTaskAgent(body, { user, previous }) {
  const ranAgent = Boolean(previous?.agentId);
  if (body.agentId === undefined) return { runsAgent: ranAgent };
  if (body.agentId !== null && typeof body.agentId !== 'string') {
    return {
      runsAgent: true,
      error: { code: 'AGENT_NOT_FOUND', message: 'The agent does not exist' }
    };
  }
  const agentId = trimmedString(body.agentId) || null;
  if (previous && Boolean(agentId) !== ranAgent) {
    return {
      runsAgent: ranAgent,
      error: {
        code: 'TARGET_FIXED',
        message: ranAgent
          ? 'This task runs an agent. Create a new task to run an app instead.'
          : 'This task runs an app. Create a new task to run an agent instead.'
      }
    };
  }
  if (!agentId) return { runsAgent: false };
  if (agentId === previous?.agentId) return { runsAgent: true, agentId };
  const checked = await checkTaskAgent(agentId, user);
  return checked.error
    ? { runsAgent: true, error: checked.error }
    : { runsAgent: true, agentId: checked.agentId };
}

/**
 * Validate what only a task that runs an app has: the app, its model,
 * variables, tools, integration scopes and web search.
 *
 * @param {Object} body
 * @param {Object} context - `out` and `errors` are filled.
 */
async function validateAppFields(body, { out, errors, user, previous, language }) {
  const has = key => body[key] !== undefined;
  // App
  const appId = has('appId') ? trimmedString(body.appId) : previous?.appId || '';
  const app = findApp(appId);
  if (!appId) errors.push(fieldError('appId', 'REQUIRED', 'Pick an app'));
  else if (!app || app.enabled === false) {
    errors.push(fieldError('appId', 'APP_NOT_FOUND', 'The app does not exist or is disabled'));
  } else if (!canUserAccessResource(user, 'apps', app.id)) {
    errors.push(fieldError('appId', 'APP_NOT_ACCESSIBLE', 'You do not have access to this app'));
  }
  out.appId = app?.id || appId;

  // Model override
  const modelId = has('modelId') ? trimmedString(body.modelId) || null : previous?.modelId || null;
  if (modelId && app) {
    const { data: models = [] } = configCache.getModels() || {};
    const model = findByIdCaseInsensitive(models, modelId);
    if (app.disallowModelSelection) {
      errors.push(
        fieldError('modelId', 'MODEL_SELECTION_DISABLED', 'This app does not allow picking a model')
      );
    } else if (!model || model.enabled === false) {
      errors.push(fieldError('modelId', 'MODEL_NOT_FOUND', 'The model does not exist'));
    } else if (!canUserAccessResource(user, 'models', model.id)) {
      errors.push(
        fieldError('modelId', 'MODEL_NOT_ACCESSIBLE', 'You do not have access to this model')
      );
    } else if (Array.isArray(app.allowedModels) && app.allowedModels.length > 0) {
      if (!app.allowedModels.some(id => String(id).toLowerCase() === model.id.toLowerCase())) {
        errors.push(fieldError('modelId', 'MODEL_NOT_ALLOWED', 'The app does not use this model'));
      }
    }
    out.modelId = model?.id || modelId;
  } else {
    out.modelId = null;
  }

  // App variables
  const rawVariables = has('variables') ? body.variables : previous?.variables;
  out.variables = normalizeChatVariables(rawVariables) || null;
  if (app && Array.isArray(app.variables)) {
    const declared = new Set(app.variables.map(v => v.name));
    if (out.variables) {
      for (const name of Object.keys(out.variables)) {
        if (!declared.has(name)) delete out.variables[name];
      }
      if (Object.keys(out.variables).length === 0) out.variables = null;
    }
    for (const variable of app.variables) {
      if (!variable.required) continue;
      const value = out.variables?.[variable.name];
      if (value === undefined || value === '') {
        errors.push(
          fieldError(
            `variables.${variable.name}`,
            'REQUIRED',
            `The app needs a value for ${localizedName(variable.label, language) || variable.name}`
          )
        );
      }
    }
  } else {
    out.variables = null;
  }

  // Tool subset
  const rawTools = has('enabledTools') ? body.enabledTools : previous?.enabledTools;
  // Web search is `websearchEnabled`, never a tool of the task. A list from
  // before it was (the engine's search, the page reader) switches it on.
  let listedWebSearch = false;
  if (rawTools === null || rawTools === undefined) {
    out.enabledTools = null;
  } else if (!Array.isArray(rawTools) || rawTools.length > MAX_TOOLS) {
    errors.push(fieldError('enabledTools', 'INVALID', 'Tools must be a list of tool ids'));
    out.enabledTools = null;
  } else {
    let ids = [...new Set(rawTools.filter(id => typeof id === 'string' && id))];
    out.enabledTools = ids;
    if (app) {
      const webIds = await webSearchToolIds(app, user, language);
      listedWebSearch = ids.some(id => webIds.has(id));
      ids = ids.filter(id => !webIds.has(id));
      // References (a chat's `enabledTools`: `ifinder`, an MCP server id)
      // become the tool ids they select; a task stores tool ids.
      const resolved = resolveTaskToolRefs(
        app,
        await offeredToolsOf(app, user, language),
        ids,
        await loadToolSelector()
      );
      if (resolved.unknown.length > 0) {
        errors.push(
          fieldError(
            'enabledTools',
            'TOOL_NOT_AVAILABLE',
            `The app does not offer these tools to a scheduled run: ${resolved.unknown.join(', ')}`
          )
        );
      }
      out.enabledTools = resolved.ids;
    }
  }

  // Integration scopes (#3057): the snapshot of where the task's
  // integrations search and whom they ask, checked as the owner. An edit that
  // does not name them keeps (and re-checks) the task's own.
  const scopeCheck = await validateTaskScopes(
    has('integrationScopes') ? body.integrationScopes : previous?.integrationScopes,
    { user, app, modelId: out.modelId, language }
  );
  if (scopeCheck.error) {
    errors.push(fieldError('integrationScopes', scopeCheck.error.code, scopeCheck.error.message));
  }
  out.integrationScopes = scopeCheck.scopes;

  // Web search: what the request says; else on when the request lists a web
  // search tool; else the task's own setting, which an edit that names
  // neither keeps; only a task without one is switched on by a web search
  // tool its list still holds from before.
  const previousWeb =
    typeof previous?.websearchEnabled === 'boolean' ? previous.websearchEnabled : null;
  if (has('websearchEnabled')) {
    out.websearchEnabled =
      typeof body.websearchEnabled === 'boolean' ? body.websearchEnabled : null;
  } else if (listedWebSearch && has('enabledTools')) {
    out.websearchEnabled = true;
  } else if (previousWeb !== null) {
    out.websearchEnabled = previousWeb;
  } else {
    out.websearchEnabled = listedWebSearch ? true : null;
  }
}

/**
 * Validate and normalize the editable fields of a task.
 *
 * @param {Object} input - Request body.
 * @param {Object} options
 * @param {Object} options.user - Expanded owner principal.
 * @param {Object} options.settings
 * @param {Object} [options.previous] - The task being edited (absent fields keep its values).
 * @param {string} [options.language='en']
 * @param {string} [options.timezone] - Default timezone (the browser's).
 * @param {number} [options.now=Date.now()]
 * @returns {Promise<Object>} The validated fields.
 * @throws {ServiceError} 400 `INVALID_TASK` with `details.issues` listing every problem.
 */
export async function validateTaskFields(
  input,
  { user, settings, previous = null, language = 'en', timezone, now = Date.now() }
) {
  const body = input && typeof input === 'object' ? input : {};
  const has = key => Object.hasOwn(body, key) && body[key] !== undefined;
  const errors = [];
  const out = {};

  out.name = has('name') ? trimmedString(body.name) : previous?.name || '';
  if (!out.name) errors.push(fieldError('name', 'REQUIRED', 'A name is required'));
  else if (out.name.length > MAX_NAME_LENGTH) {
    errors.push(fieldError('name', 'TOO_LONG', `Name is limited to ${MAX_NAME_LENGTH} characters`));
  }

  out.description = has('description')
    ? trimmedString(body.description)
    : previous?.description || '';
  if (out.description.length > MAX_DESCRIPTION_LENGTH) {
    errors.push(
      fieldError(
        'description',
        'TOO_LONG',
        `Description is limited to ${MAX_DESCRIPTION_LENGTH} characters`
      )
    );
  }

  out.instructions = has('instructions')
    ? typeof body.instructions === 'string'
      ? body.instructions.trim()
      : ''
    : previous?.instructions || '';
  if (!out.instructions) {
    errors.push(fieldError('instructions', 'REQUIRED', 'Instructions are required'));
  } else if (out.instructions.length > settings.maxInstructionLength) {
    errors.push(
      fieldError(
        'instructions',
        'TOO_LONG',
        `Instructions are limited to ${settings.maxInstructionLength} characters`
      )
    );
  }

  // What the task runs: an app or an agent. Chosen when the task is created; an
  // edit may pick another app or another agent, not turn one into the other.
  const agent = await validateTaskAgent(body, { user, previous });
  if (agent.error) errors.push(fieldError('agentId', agent.error.code, agent.error.message));
  if ('agentId' in agent) out.agentId = agent.agentId;
  if (agent.runsAgent) {
    // The agent brings its own model, tools and settings.
    for (const field of APP_ONLY_FIELDS) {
      if (has(field) && isSet(body[field])) {
        errors.push(
          fieldError(
            field,
            'NOT_FOR_AGENT',
            `A task that runs an agent has no ${field}: the agent decides it`
          )
        );
      }
      out[field] = null;
    }
  } else {
    await validateAppFields(body, { out, errors, user, previous, language });
  }

  // The projects every run works with: the ones the request adds are checked as
  // the owner; an edit that does not name them keeps the task's own.
  const projectCheck = await validateTaskProjects(
    has('projectIds') ? body.projectIds : previous?.projectIds,
    {
      user,
      app: agent.runsAgent ? null : findApp(out.appId),
      previous: previous?.projectIds,
      appChanged: Boolean(previous) && !agent.runsAgent && previous.appId !== out.appId
    }
  );
  if (projectCheck.error) {
    errors.push(fieldError('projectIds', projectCheck.error.code, projectCheck.error.message));
  }
  out.projectIds = projectCheck.projectIds;

  // Memory between runs: a boolean or `{ enabled }`. An edit that does not
  // name it keeps what the task has.
  out.memory = has('memory')
    ? { enabled: (typeof body.memory === 'boolean' ? body.memory : body.memory?.enabled) === true }
    : { enabled: previous?.memory?.enabled === true };

  // Run retention: `{ maxRuns, maxAgeDays }` or null for the platform default.
  if (has('retention')) {
    const parsed = parseRetention(body.retention);
    errors.push(...parsed.errors);
    out.retention = parsed.value;
  } else {
    out.retention = previous?.retention ?? null;
  }

  out.notify = has('notify') ? body.notify : previous?.notify || 'always';
  if (!NOTIFY_MODES.includes(out.notify)) {
    errors.push(
      fieldError('notify', 'INVALID', `Notify must be one of ${NOTIFY_MODES.join(', ')}`)
    );
  } else if (out.notify === 'changes' && !out.memory.enabled) {
    errors.push(
      fieldError(
        'notify',
        'NOTIFY_CHANGES_NEEDS_MEMORY',
        'Notifying only when something changed needs "Remember between runs"'
      )
    );
  }

  // Schedule
  const scheduleInput = has('schedule') ? body.schedule : previous?.schedule;
  const defaultZone =
    (isValidTimezone(timezone) && timezone) || previous?.schedule?.timezone || 'UTC';
  const preview = previewSchedule(scheduleInput || { type: 'manual' }, {
    timezone: defaultZone,
    minIntervalMinutes: settings.minIntervalMinutes,
    now,
    previous: previous?.schedule,
    // An unchanged one-time schedule that already fired is not an error on
    // an edit that only renames the task.
    requireFuture: !previous || has('schedule')
  });
  errors.push(...preview.errors);
  out.schedule = preview.schedule;

  if (errors.length > 0) {
    throw new ServiceError('INVALID_TASK', errors[0].message, { details: { issues: errors } });
  }
  return out;
}

// ── projection ─────────────────────────────────────────────────────────────

/**
 * A task as the API returns it: the document plus the derived views the
 * client shows (schedule in words, next runs).
 *
 * @param {Object} task
 * @param {Object} [options]
 * @param {string} [options.language='en']
 * @param {Object} [options.settings]
 * @param {boolean} [options.admin=false] - Include the owner's groups.
 * @param {number} [options.now]
 * @returns {Object}
 */
export function toPublicTask(task, { language = 'en', settings, admin = false, now } = {}) {
  const cfg = settings || currentPolicy().settings;
  const stagger = staggerOffsetMs(task.id, cfg.staggerMinutes);
  const upcoming =
    task.status === 'active' && task.nextSlotAt
      ? nextSlots(task.schedule, {
          count: 3,
          after: Date.parse(task.nextSlotAt) - 1,
          runCount: task.scheduledRunCount || 0
        }).map(slot => new Date(slot.getTime() + stagger).toISOString())
      : [];
  // `lastOutageAt` only tells the server which runs to read (`modelOutages.js`).
  const { owner, managed, webhook, lastOutageAt: _lastOutageAt, ...rest } = task;
  return {
    ...rest,
    // An agent brings its own; a task from before may still store its app's.
    ...(task.agentId ? Object.fromEntries(APP_ONLY_FIELDS.map(field => [field, null])) : {}),
    ...(managed ? { managed: publicManaged(managed, { admin }) } : {}),
    ...(webhook ? { webhook: publicWebhook(webhook) } : {}),
    owner: owner
      ? {
          userId: owner.userId,
          username: owner.username,
          name: owner.name,
          ...(admin ? { email: owner.email, groups: owner.groups, authMode: owner.authMode } : {})
        }
      : null,
    scheduleDescription: describeSchedule(task.schedule, language),
    upcomingRuns: upcoming,
    staggerMinutes: cfg.staggerMinutes,
    retention: task.retention ?? null,
    effectiveRetention: effectiveRetention(task, cfg),
    unseenCount: Array.isArray(task.unseenRuns) ? task.unseenRuns.length : 0,
    ...(now ? { generatedAt: new Date(now).toISOString() } : {})
  };
}

/**
 * Who set a task up, as the API returns it: the owner sees the names of the
 * administrators who created and last changed it; an admin also gets the
 * assignment and the administrators' ids.
 *
 * @param {Object|undefined} managed - `task.managed`
 * @param {Object} options
 * @param {boolean} options.admin
 * @returns {Object|null}
 */
function publicManaged(managed, { admin }) {
  if (!managed || typeof managed !== 'object') return null;
  const person = actor =>
    actor ? (admin ? { ...actor } : { name: actor.name || actor.username || '' }) : null;
  return {
    ...(admin ? { assignmentId: managed.assignmentId } : {}),
    createdBy: person(managed.createdBy),
    createdAt: managed.createdAt || null,
    updatedBy: person(managed.updatedBy),
    updatedAt: managed.updatedAt || null
  };
}

/**
 * Tasks as the API returns them, each one that runs an agent with that agent's
 * name, icon and colour (`agent`). An agent the viewer cannot see, or that is
 * gone, is left out.
 *
 * @param {Object[]} tasks - Stored tasks.
 * @param {Object} user - The viewer.
 * @param {Object} [options] - See {@link toPublicTask}.
 * @returns {Promise<Object[]>}
 */
export async function toPublicTasks(tasks, user, options = {}) {
  const labels = await agentLabelsOfTasks(tasks, user);
  return tasks.map(task => {
    const view = toPublicTask(task, options);
    const label = labels.get(task.agentId);
    return label ? { ...view, agent: { id: task.agentId, ...label } } : view;
  });
}

/** {@link toPublicTasks} for one task. */
export async function toPublicTaskFor(task, user, options) {
  return (await toPublicTasks([task], user, options))[0];
}

async function agentLabelsOfTasks(tasks, user) {
  const ids = [...new Set(tasks.map(task => task.agentId).filter(Boolean))];
  if (ids.length === 0) return new Map();
  const [{ agentLabelsFor }, { isAdmin }] = await Promise.all([
    import('../../agents/agentResolution.js'),
    import('../../../utils/authorization.js')
  ]);
  // Administrators see the name of every agent (Admin → Agents lists them).
  return agentLabelsFor(
    ids.map(appId => ({ appId })),
    user,
    { all: isAdmin(user) }
  );
}

// ── user operations ─────────────────────────────────────────────────────────

/**
 * Whether a task passes the `agentId` list filter: only the tasks that run this
 * agent. Without the filter every task matches.
 *
 * @param {Object} task
 * @param {string} [agentId]
 * @returns {boolean}
 */
function matchesAgent(task, agentId) {
  if (agentId === undefined) return true;
  return typeof task.agentId === 'string' && task.agentId === agentId;
}

/**
 * The caller's tasks, newest first.
 *
 * @param {Object} user
 * @param {Object} [options]
 * @param {string} [options.language]
 * @returns {Promise<Object[]>}
 */
export async function listTasks(user, { language = 'en', agentId } = {}) {
  const { settings } = assertAvailable();
  const { id: ownerId } = await ownerIdentity(user);
  const tasks = (await getScheduledTaskRepository().listTasksByOwner(ownerId)).filter(task =>
    matchesAgent(task, agentId)
  );
  tasks.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return toPublicTasks(tasks, user, { language, settings });
}

/**
 * One of the caller's tasks.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
export async function getTask(user, taskId, { language = 'en' } = {}) {
  const { settings } = assertAvailable();
  const { task } = await loadOwnedTask(user, taskId);
  const view = await toPublicTaskFor(task, user, { language, settings });
  // Whether the caller may add a webhook to it: the task page offers one then. Only
  // set when true, like the other optional parts of the view, so the view of a task
  // that cannot have one stays as it was.
  if (await canAddWebhook(user, task)) view.webhookAllowed = true;
  return view;
}

/**
 * Create a task.
 *
 * @param {Object} user - Expanded principal.
 * @param {Object} input
 * @param {Object} [options]
 * @param {string} [options.language]
 * @param {string} [options.timezone]
 * @param {'ui'|'tool'|'duplicate'|'admin'} [options.createdVia='ui']
 * @param {string} [options.proposalId] - The confirmation card this came from; saving
 *   the same card twice is refused.
 * @param {string} [options.sourceChatId]
 * @returns {Promise<Object>} The stored task (raw document).
 */
export async function createTask(
  user,
  input,
  { language = 'en', timezone, createdVia = 'ui', proposalId, sourceChatId } = {}
) {
  const { settings } = assertAvailable();
  assertPrincipal(user);
  const now = Date.now();
  const fields = await validateTaskFields(input, { user, settings, language, timezone, now });
  const identity = await ownerIdentity(user);
  const repository = getScheduledTaskRepository();
  const cleanProposalId =
    typeof proposalId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(proposalId) ? proposalId : null;
  // The limit and the proposal check read all of the owner's tasks: under the
  // owner's lock, so two saves at once (a double click, two tabs) cannot both
  // pass them.
  const stored = await repository.withOwnerLock(identity.id, async () => {
    const existing = await repository.listTasksByOwner(identity.id);
    // Schedules an administrator set up for the user do not count: the user
    // did not choose them, and deleting one is their way out of it.
    const ownTasks = existing.filter(task => !isManagedTask(task));
    if (settings.maxTasksPerUser > 0 && ownTasks.length >= settings.maxTasksPerUser) {
      throw new ServiceError(
        'TASK_LIMIT_REACHED',
        `You can have at most ${settings.maxTasksPerUser} scheduled tasks`
      );
    }
    if (cleanProposalId) {
      const saved = existing.find(task => task.proposalId === cleanProposalId);
      if (saved) {
        throw new ServiceError('PROPOSAL_ALREADY_SAVED', 'This task was already saved', {
          details: {
            taskId: saved.id
          }
        });
      }
    }
    const task = newTaskDocument(fields, {
      id: newTaskId(),
      ownerId: identity.id,
      owner: taskOwnerSnapshot(user, identity.mode),
      now,
      staggerMinutes: settings.staggerMinutes,
      createdVia,
      extra: {
        ...(cleanProposalId ? { proposalId: cleanProposalId } : {}),
        ...(typeof sourceChatId === 'string' && sourceChatId.length <= 100 ? { sourceChatId } : {})
      }
    });
    return repository.createTask(task);
  });
  announceTaskChanged(stored.id);
  logger.info('Scheduled task created', {
    component: COMPONENT,
    taskId: stored.id,
    appId: stored.appId,
    agentId: stored.agentId,
    scheduleType: stored.schedule.type,
    createdVia
  });
  return stored;
}

/**
 * Edit a task. Absent fields keep their values; the owner snapshot is
 * refreshed from the editing user, so the task runs with their current groups.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {Object} input
 * @param {Object} [options]
 * @param {string} [options.language]
 * @param {string} [options.timezone]
 * @param {Object} [options.restrict] - `{ fields: string[] }`: only these may change (tools
 *   inside a scheduled run).
 * @returns {Promise<Object>} The stored task.
 */
export async function updateTask(
  user,
  taskId,
  input,
  { language = 'en', timezone, restrict } = {}
) {
  const { settings } = assertAvailable();
  assertPrincipal(user);
  const { task: current, ownerId } = await loadOwnedTask(user, taskId);
  assertNotManaged(current);
  const body = input && typeof input === 'object' ? { ...input } : {};
  if (restrict?.fields) {
    for (const key of Object.keys(body)) if (!restrict.fields.includes(key)) delete body[key];
  }
  const now = Date.now();
  const fields = await validateTaskFields(body, {
    user,
    settings,
    previous: current,
    language,
    timezone,
    now
  });
  const identity = await ownerIdentity(user);
  const { task } = await getScheduledTaskRepository().mutateTask(taskId, stored => {
    if (stored.ownerId !== ownerId) throw notFound();
    assertNotManaged(stored);
    const agentBefore = stored.agentId || null;
    applyTaskEdit(stored, fields, { now, settings });
    if ((stored.agentId || null) !== agentBefore) {
      // A webhook starts runs as the agent it was added for, never as another.
      delete stored.webhook;
      // Another agent is what a task waited for that lost its own.
      if (stored.status === 'paused' && LOST_AGENT_REASONS.has(stored.statusReason?.code)) {
        resumeTask(stored, { now, staggerMinutes: settings.staggerMinutes });
      }
    }
    stored.owner = taskOwnerSnapshot(user, identity.mode);
    return stored;
  });
  if (!task) throw notFound();
  announceTaskChanged(taskId);
  return task;
}

/**
 * Whether an administrator set the task up for its owner (`task.managed`,
 * `assignments.js`). Only an administrator changes what such a task does; its
 * owner can run, pause, resume and delete it.
 *
 * @param {Object|null} task
 * @returns {boolean}
 */
export function isManagedTask(task) {
  return Boolean(task?.managed && typeof task.managed === 'object');
}

/**
 * Throw `TASK_MANAGED` for a task an administrator set up.
 *
 * @param {Object} task
 */
export function assertNotManaged(task) {
  if (isManagedTask(task)) {
    throw new ServiceError(
      'TASK_MANAGED',
      'An administrator set up this schedule for you. You can run, pause or delete it, but only an administrator can change it.'
    );
  }
}

/**
 * Apply validated fields to a stored task (mutated): a changed schedule starts
 * its run count over and wakes a completed task; an active task gets its next
 * run computed again.
 *
 * @param {Object} stored - Mutated.
 * @param {Object} fields - From {@link validateTaskFields}.
 * @param {Object} options
 * @param {number} options.now
 * @param {Object} options.settings
 * @returns {Object} The task.
 */
export function applyTaskEdit(stored, fields, { now, settings }) {
  const scheduleChanged = JSON.stringify(stored.schedule) !== JSON.stringify(fields.schedule);
  Object.assign(stored, fields);
  if (scheduleChanged) {
    // A new schedule starts over: its max-runs count from now on.
    stored.scheduledRunCount = 0;
    if (stored.status === 'completed') {
      stored.status = 'active';
      stored.statusReason = null;
    }
  }
  if (stored.status === 'active') {
    Object.assign(
      stored,
      computeNextRun(stored, { after: now, staggerMinutes: settings.staggerMinutes })
    );
    if (stored.schedule.type !== 'manual' && !stored.nextRunAt && !stored.activeRun) {
      holdTask(
        stored,
        'completed',
        reasonOf('NO_FUTURE_RUNS', 'The schedule has no future runs', now)
      );
    }
  }
  return stored;
}

/**
 * Pause or resume a task.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {'paused'|'active'} status
 * @returns {Promise<Object>}
 */
export async function setTaskStatus(user, taskId, status) {
  const { settings } = assertAvailable();
  // Pausing stops work the owner already has, like deleting it: allowed
  // after the permission was withdrawn. Resuming starts it again, so it is not.
  if (status !== 'paused') assertPrincipal(user);
  const { task: current, ownerId } = await loadOwnedTask(user, taskId);
  // Resumed without its agent, the task would only pause again at its next run.
  if (status !== 'paused' && current.status === 'paused' && current.agentId) {
    const { error } = await checkTaskAgent(current.agentId, user);
    if (error?.code === 'AGENT_NOT_FOUND') {
      throw new ServiceError(
        'TASK_AGENT_NOT_AVAILABLE',
        'The agent of this task no longer exists, or you may no longer use it. Edit the task and choose another agent.'
      );
    }
    if (error) throw new ServiceError(error.code, error.message);
  }
  const now = Date.now();
  const { task } = await getScheduledTaskRepository().mutateTask(taskId, stored => {
    if (stored.ownerId !== ownerId) throw notFound();
    if (stored.status === 'disabled') {
      throw new ServiceError(
        'TASK_DISABLED',
        stored.statusReason?.message || 'This task is disabled and cannot run'
      );
    }
    if (status === 'paused') {
      if (stored.status === 'paused') return null;
      holdTask(stored, 'paused', reasonOf('PAUSED_BY_OWNER', 'Paused by the owner', now));
      return stored;
    }
    if (stored.status === 'active') return null;
    resumeTask(stored, { now, staggerMinutes: settings.staggerMinutes });
    return stored;
  });
  if (!task) throw notFound();
  announceTaskChanged(taskId);
  return task;
}

/**
 * Copy a task (active, with no history).
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
export async function duplicateTask(user, taskId, { language = 'en' } = {}) {
  const { task, ownerId } = await loadOwnedTask(user, taskId);
  const suffix = language.startsWith('de') ? ' (Kopie)' : ' (copy)';
  const schedule = { ...task.schedule };
  delete schedule.anchorAt;
  const copy = await createTask(
    user,
    {
      name: `${task.name}`.slice(0, MAX_NAME_LENGTH - suffix.length) + suffix,
      description: task.description,
      instructions: task.instructions,
      ...(task.agentId
        ? { agentId: task.agentId }
        : {
            appId: task.appId,
            modelId: task.modelId,
            variables: task.variables,
            enabledTools: task.enabledTools,
            integrationScopes: task.integrationScopes ?? null,
            websearchEnabled: task.websearchEnabled
          }),
      projectIds: task.projectIds ?? null,
      // The setting, not the notes: the copy starts with its own first run.
      memory: task.memory,
      retention: task.retention ?? null,
      schedule: schedule.type === 'once' ? { type: 'manual' } : schedule,
      notify: task.notify
    },
    { language, createdVia: 'duplicate' }
  );
  // The copy brings the original's attached files (its own blobs).
  await copyTaskFiles(task.id, copy.id, { ownerId });
  return copy;
}

/**
 * Stop whatever run a task has in flight.
 *
 * @param {Object} task
 * @param {string} reasonCode
 * @param {string} message
 * @param {Object} cause - Why and by whom (`services/chat/abortCause.js`); recorded on the run.
 * @returns {Promise<void>}
 */
async function stopActiveRun(task, reasonCode, message, cause) {
  const active = task.activeRun;
  if (!active) return;
  const repository = getScheduledTaskRepository();
  const now = Date.now();
  // The run's job: stopped where it runs (the marker), or settled when it
  // waits for a slot or an approval.
  const executor = getRunExecutor();
  if (executor) {
    await executor
      .cancel(jobRunIdOf(task.id, active.id), {
        by: cause?.actor?.type === 'admin' ? 'admin' : 'owner',
        code: reasonCode
      })
      .catch(error =>
        logger.warn('Could not stop the job of a scheduled run', {
          component: COMPONENT,
          taskId: task.id,
          error: error.message
        })
      );
  }
  if (active.status === 'running' && active.chatId) {
    // The run records the aborted turn as cancelled.
    abortChatRequest(active.chatId, cause);
    return;
  }
  const run = await repository.mutateRun(task.id, active.id, stored => {
    if (isFinalRunStatus(stored.status)) return null;
    stored.status = 'cancelled';
    stored.finishedAt = new Date(now).toISOString();
    stored.reason = reasonOf(reasonCode, message, now, { cause });
    return stored;
  });
  // A queued or waiting run never reaches the runner again (it only executes
  // `queued` runs), so nothing else would release the task from it: left in
  // place, a task an admin re-activates refuses every Run now and skips every
  // slot as PREVIOUS_RUN_ACTIVE.
  await repository.mutateTask(task.id, stored => {
    if (stored.activeRun?.id !== active.id) return null;
    return applyRunOutcome(stored, run || { ...stored.activeRun, status: 'cancelled' }, {
      now,
      settings: currentPolicy().settings,
      notify: false
    });
  });
  if (active.status === 'awaiting_approval' && run?.approval?.interactionId) {
    try {
      await interactionService.cancel(run.approval.interactionId, 'cancelled');
    } catch (error) {
      logger.warn('Could not cancel a scheduled run approval', {
        component: COMPONENT,
        taskId: task.id,
        error: error.message
      });
    }
  }
}

/**
 * Delete a task and its run history; optionally its run chats too.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {Object} [options]
 * @param {boolean} [options.deleteChats=false]
 * @returns {Promise<{deleted: boolean, chatsDeleted: number}>}
 */
export async function deleteTask(user, taskId, { deleteChats = false } = {}) {
  assertAvailable();
  const { task } = await loadOwnedTask(user, taskId);
  const cause = await userAbortCause('task_deleted', user, {
    mode: task.owner?.identityMode,
    ownerId: task.ownerId,
    via: 'DELETE /api/schedules/:taskId',
    related: { taskId, runId: task.activeRun?.id }
  });
  return removeTask(task, { deleteChats, cause });
}

async function removeTask(task, { deleteChats, cause }) {
  const repository = getScheduledTaskRepository();
  await stopActiveRun(task, 'TASK_DELETED', 'The task was deleted', cause);
  await repository.deleteTask(task.id);
  // The notes go with the task even when the run history cannot be removed: once the task
  // record is gone nobody could reach them to clear them. A run that is still writing finds
  // the task gone and its write is refused.
  let runs;
  let runsError = null;
  try {
    runs = await repository.deleteRunsOfTask(task.id);
  } catch (error) {
    runsError = error;
  }
  await getTaskMemoryRepository().delete(task.id);
  // The attached files (original and extracted text) go with the task.
  await deleteTaskFiles(task.id);
  if (runsError) throw runsError;
  let chatsDeleted = 0;
  if (deleteChats) {
    for (const run of runs) {
      if (!run.chatId || run.chatDeleted) continue;
      if (await deleteRunChat(run.chatId)) chatsDeleted += 1;
    }
  }
  announceTaskChanged(task.id);
  logger.info('Scheduled task deleted', {
    component: COMPONENT,
    taskId: task.id,
    runs: runs.length,
    chatsDeleted
  });
  return { deleted: true, chatsDeleted };
}

/**
 * Delete a run's chat with the same cascade the chat delete uses.
 *
 * @param {string} chatId
 * @returns {Promise<boolean>}
 */
export async function deleteRunChat(chatId) {
  const repository = getChatRepository();
  if (!repository.isAvailable()) return false;
  try {
    const chat = await repository.getChat(chatId);
    if (!chat) return false;
    await deleteChatWithCascade(repository, chatId, {
      deleteRun: runId => runLog.deleteRun(runId),
      removeWorkflowState: runId => getWorkflowStateRepository().remove(runId),
      component: COMPONENT
    });
    return true;
  } catch (error) {
    logger.warn('Could not delete a scheduled run chat', {
      component: COMPONENT,
      chatId,
      error: error.message
    });
    return false;
  }
}

/**
 * Ask for a run now.
 *
 * @param {Object} user
 * @param {string} taskId
 * @returns {Promise<Object>} The queued run.
 */
export async function requestRun(user, taskId) {
  assertAvailable();
  assertPrincipal(user);
  const { ownerId } = await loadOwnedTask(user, taskId);
  const repository = getScheduledTaskRepository();
  // The owner is here: a snapshot too old to run on is taken again from this
  // request first, so 'Run now' does not pause the task for its age.
  const current = await repository.getTask(taskId);
  const paused = await pauseRefusalOf(current?.agentId);
  if (paused) throw new ServiceError(paused.code, paused.message);
  if (
    current &&
    isOwnerSnapshotStale(current, {
      now: Date.now(),
      maxAgeDays: runLimitSettings(configCache.getPlatform() || {}).principalMaxAgeDays
    })
  ) {
    await refreshTaskOwners(user, { force: true }).catch(error =>
      logger.warn('Could not refresh the owner snapshot before a run', {
        component: COMPONENT,
        taskId,
        error: error.message
      })
    );
  }
  const now = Date.now();
  let queued = null;
  let waited = null;
  await repository.mutateTask(taskId, stored => {
    if (stored.ownerId !== ownerId) throw notFound();
    if (stored.status === 'disabled') {
      throw new ServiceError(
        'TASK_DISABLED',
        stored.statusReason?.message || 'This task is disabled and cannot run'
      );
    }
    // A run that waits for its model gives way: the owner wants one now.
    const waits = stored.activeRun?.status === WAITING_FOR_MODEL ? stored.activeRun.id : null;
    if (stored.activeRun && !waits) {
      throw new ServiceError('RUN_IN_PROGRESS', 'The task is already running');
    }
    queued = newRunDocument(stored, {
      trigger: 'manual',
      status: 'queued',
      now,
      extra: waits ? { supersedes: waits } : {}
    });
    waited = waits ? stored.activeRun : null;
    attachQueuedRun(stored, queued);
    return stored;
  });
  await repository.putRun(queued);
  // Admitted by the run executor now, so a run over the owner's quota is
  // refused here (429) rather than queued; without an executor in this
  // process the scheduler owner submits it at its next tick.
  const executor = getRunExecutor();
  if (executor) {
    const task = await repository.getTask(taskId);
    try {
      await executor.submit(
        scheduledRunSpec(task || { id: taskId, ownerId }, queued, {
          actsAs: await scheduledActsAs(queued)
        })
      );
    } catch (error) {
      if (error?.code === 'RUN_QUEUE_FULL') {
        await withdrawQueuedRun(taskId, queued.id, waited);
        throw error;
      }
      // This process is shutting down: the run stays queued, and the
      // scheduler owner of the next start submits it at its tick.
      if (error?.code !== SHUTTING_DOWN) throw error;
      logger.info('A run asked for during a shutdown stays queued for the next start', {
        component: COMPONENT,
        taskId
      });
    }
  }
  // Only now: a run that is refused leaves the one that waits in its place.
  if (queued.supersedes) {
    const { endSupersededRun } = await import('./taskExecution.js');
    await endSupersededRun(taskId, queued.supersedes);
    await endWaitingJob(taskId, queued.supersedes, 'NEWER_RUN_WAITS');
  }
  announceTaskChanged(taskId);
  return queued;
}

/**
 * Take back a queued run that was not admitted: it was never acknowledged,
 * so it leaves no trace in the history. The run that waited for its model goes
 * on waiting (`waited`, its entry on the task).
 */
async function withdrawQueuedRun(taskId, runId, waited = null) {
  const repository = getScheduledTaskRepository();
  await repository.mutateTask(taskId, stored => {
    if (stored.activeRun?.id !== runId) return null;
    stored.activeRun = waited;
    stored.runNumber = Math.max(0, (stored.runNumber || 1) - 1);
    return stored;
  });
  await repository.deleteRun(taskId, runId);
}

/**
 * Cancel the run a task has in flight.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {string} runId
 * @returns {Promise<Object|null>} The run.
 */
export async function cancelRun(user, taskId, runId) {
  assertAvailable();
  const { task } = await loadOwnedTask(user, taskId);
  if (!isRunId(runId) || task.activeRun?.id !== runId) {
    throw new ServiceError('RUN_NOT_ACTIVE', 'This run is not in progress');
  }
  await stopActiveRun(
    task,
    'CANCELLED_BY_OWNER',
    'Cancelled by the owner',
    await userAbortCause('task_run_cancelled', user, {
      mode: task.owner?.identityMode,
      ownerId: task.ownerId,
      via: 'POST /api/schedules/:taskId/runs/:runId/_cancel',
      related: { taskId, runId }
    })
  );
  if (task.activeRun.status !== 'running') announceTaskChanged(taskId);
  return withoutWebhookBody(await getScheduledTaskRepository().getRun(taskId, runId));
}

/**
 * A page of a task's runs, newest first.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {Object} [options]
 * @returns {Promise<{items: Object[], nextCursor: string|null}>}
 */
export async function listRuns(user, taskId, { limit, cursor } = {}) {
  assertAvailable();
  await loadOwnedTask(user, taskId);
  const page = await getScheduledTaskRepository().listRuns(taskId, { limit, cursor });
  return { ...page, items: (page.items || []).map(withoutWebhookBody) };
}

/**
 * One run of one of the caller's tasks.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {string} runId
 * @returns {Promise<Object>}
 */
export async function getRun(user, taskId, runId) {
  assertAvailable();
  await loadOwnedTask(user, taskId);
  const run = isRunId(runId) ? await getScheduledTaskRepository().getRun(taskId, runId) : null;
  if (!run) throw new ServiceError('RUN_NOT_FOUND', 'Run not found');
  return withoutWebhookBody(run);
}

// ── run deletion and retention ──────────────────────────────────────────────

/**
 * Delete runs of a task: the run documents, their chats and their entries in
 * the task's unseen list. Runs that have not finished are left alone.
 *
 * @param {Object} task
 * @param {Object[]} runs
 * @param {Object} [options]
 * @param {boolean} [options.deleteChats=true]
 * @returns {Promise<{deleted: number, chatsDeleted: number, skipped: number, failed: number}>}
 */
async function removeRuns(task, runs, { deleteChats = true } = {}) {
  const repository = getScheduledTaskRepository();
  let deleted = 0;
  let chatsDeleted = 0;
  let skipped = 0;
  let failed = 0;
  const removedIds = new Set();
  for (const run of runs) {
    if (!isFinalRunStatus(run.status)) {
      skipped += 1;
      continue;
    }
    if (deleteChats && run.chatId && !run.chatDeleted) {
      if (await deleteRunChat(run.chatId)) {
        chatsDeleted += 1;
      } else if (await chatStillExists(run.chatId)) {
        // The record is the only pointer to the chat: keep it so the delete can be retried.
        failed += 1;
        continue;
      }
    }
    if (await repository.deleteRun(task.id, run.id)) {
      deleted += 1;
      removedIds.add(run.id);
    }
  }
  if (removedIds.size > 0) {
    await repository
      .mutateTask(task.id, stored => {
        const unseen = Array.isArray(stored.unseenRuns) ? stored.unseenRuns : [];
        const kept = unseen.filter(entry => !removedIds.has(entry.id));
        if (kept.length === unseen.length) return null;
        stored.unseenRuns = kept;
        return stored;
      })
      .catch(error =>
        logger.warn('Could not update the unseen runs of a task', {
          component: COMPONENT,
          taskId: task.id,
          error: error.message
        })
      );
    announceTaskChanged(task.id);
  }
  return { deleted, chatsDeleted, skipped, failed };
}

/** Whether a chat is still stored (an error counts as yes: do not orphan it). */
async function chatStillExists(chatId) {
  try {
    return Boolean(await getChatRepository().getChat(chatId));
  } catch {
    return true;
  }
}

/** Every run document of a task, page by page. */
async function allRunsOf(taskId) {
  const repository = getScheduledTaskRepository();
  const runs = [];
  let cursor = null;
  do {
    const page = await repository.listRuns(taskId, {
      limit: MAX_RUN_PAGE,
      ...(cursor ? { cursor } : {})
    });
    runs.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return runs;
}

/** Finished runs read past the count limit when pruning after a run. */
const PRUNE_LOOK_PAST = 25;

/**
 * Apply a task's retention limits (its own and the platform's) to its history.
 *
 * `countOnly` is what runs after each run ends: it applies only the count
 * limit and stops paging a little past it (history is newest first and older
 * runs were pruned by earlier calls), so it does not read a long history on
 * every run. The age limit is left to the periodic sweep, which reads it all.
 *
 * @param {Object} task
 * @param {Object} [settings]
 * @param {number} [now]
 * @param {Object} [options]
 * @param {boolean} [options.countOnly=false]
 * @returns {Promise<number>} Runs deleted.
 */
export async function pruneTaskRuns(
  task,
  settings = currentPolicy().settings,
  now = Date.now(),
  { countOnly = false } = {}
) {
  const limits = effectiveRetention(task, settings);
  if (countOnly) limits.maxAgeDays = 0;
  if (!(limits.maxRuns > 0) && !(limits.maxAgeDays > 0)) return 0;
  const runs = countOnly
    ? await recentRunsOf(task.id, limits.maxRuns + PRUNE_LOOK_PAST)
    : await allRunsOf(task.id);
  const stale = selectRunsToPrune(runs, limits, now);
  if (stale.length === 0) return 0;
  const { deleted } = await removeRuns(task, stale);
  logger.info('Scheduled task runs past retention deleted', {
    component: COMPONENT,
    taskId: task.id,
    deleted
  });
  return deleted;
}

/** The newest runs of a task, until `enough` of them ran (newest first). */
async function recentRunsOf(taskId, enough) {
  const repository = getScheduledTaskRepository();
  const runs = [];
  let ran = 0;
  let cursor = null;
  do {
    const page = await repository.listRuns(taskId, {
      limit: MAX_RUN_PAGE,
      ...(cursor ? { cursor } : {})
    });
    for (const run of page.items) {
      runs.push(run);
      if (run.startedAt && isFinalRunStatus(run.status) && run.status !== 'skipped') ran += 1;
    }
    cursor = page.nextCursor;
  } while (cursor && ran < enough);
  return runs;
}

/**
 * Delete chosen runs of a task, or all finished ones.
 *
 * @param {Object} task
 * @param {Object} selection
 * @param {string[]} [selection.runIds]
 * @param {boolean} [selection.all=false]
 * @param {boolean} [selection.deleteChats=true]
 * @returns {Promise<{deleted: number, chatsDeleted: number, skipped: number, failed: number}>}
 */
async function deleteSelectedRuns(task, { runIds, all = false, deleteChats = true }) {
  const repository = getScheduledTaskRepository();
  let runs;
  if (all) {
    runs = await allRunsOf(task.id);
  } else {
    if (!Array.isArray(runIds) || runIds.length === 0 || runIds.length > MAX_RUN_PAGE) {
      throw new ServiceError('INVALID_RUNS', `Name between 1 and ${MAX_RUN_PAGE} runs to delete`);
    }
    if (!runIds.every(isRunId)) {
      throw new ServiceError('INVALID_RUNS', 'Invalid run id');
    }
    runs = (
      await Promise.all([...new Set(runIds)].map(id => repository.getRun(task.id, id)))
    ).filter(Boolean);
    if (runs.length === 0) throw new ServiceError('RUN_NOT_FOUND', 'Run not found');
  }
  const result = await removeRuns(task, runs, { deleteChats });
  if (!all && result.deleted === 0 && result.skipped > 0 && result.failed === 0) {
    throw new ServiceError('RUN_IN_PROGRESS', 'A run in progress cannot be deleted');
  }
  return result;
}

/**
 * Delete runs of one of the caller's tasks.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {Object} selection - See `deleteSelectedRuns`.
 * @returns {Promise<{deleted: number, chatsDeleted: number, skipped: number, failed: number}>}
 */
export async function deleteRuns(user, taskId, selection) {
  assertAvailable();
  const { task } = await loadOwnedTask(user, taskId);
  return deleteSelectedRuns(task, selection);
}

/**
 * Delete runs of any task, for an admin.
 *
 * @param {string} taskId
 * @param {Object} selection - See `deleteSelectedRuns`.
 * @returns {Promise<{deleted: number, chatsDeleted: number, skipped: number, failed: number}>}
 */
export async function adminDeleteRuns(taskId, selection) {
  const task = isTaskId(taskId) ? await getScheduledTaskRepository().getTask(taskId) : null;
  if (!task) throw notFound();
  return deleteSelectedRuns(task, selection);
}

/**
 * Remove a tool from the task's "always allow" list.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {string} toolId
 * @returns {Promise<Object>}
 */
export async function revokeAllowedTool(user, taskId, toolId) {
  assertAvailable();
  const { ownerId } = await loadOwnedTask(user, taskId);
  const { task } = await getScheduledTaskRepository().mutateTask(taskId, stored => {
    if (stored.ownerId !== ownerId) throw notFound();
    const before = Array.isArray(stored.allowedTools) ? stored.allowedTools : [];
    const after = before.filter(entry => entry.toolId !== toolId);
    if (after.length === before.length) return null;
    stored.allowedTools = after;
    return stored;
  });
  return task;
}

/**
 * Answer the approval a run is waiting for.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {string} runId
 * @param {Object} answer
 * @param {'approve'|'reject'} answer.decision
 * @param {boolean} [answer.alwaysAllow=false] - Keep approving this tool for this task.
 * @returns {Promise<Object>} The run.
 */
export async function answerApproval(user, taskId, runId, { decision, alwaysAllow = false }) {
  assertAvailable();
  await loadOwnedTask(user, taskId);
  const run = isRunId(runId) ? await getScheduledTaskRepository().getRun(taskId, runId) : null;
  if (!run || run.status !== 'awaiting_approval' || !run.approval?.interactionId) {
    throw new ServiceError('NO_PENDING_APPROVAL', 'This run is not waiting for approval');
  }
  if (decision !== 'approve' && decision !== 'reject') {
    throw new ServiceError('INVALID_DECISION', 'Decision must be approve or reject');
  }
  try {
    await interactionService.answer(
      run.approval.interactionId,
      {
        value: decision,
        decision,
        data: { alwaysAllow: decision === 'approve' && alwaysAllow === true },
        ...(decision === 'reject' ? { reason: 'Rejected by the task owner' } : {})
      },
      { user, channel: 'run_page' }
    );
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError('APPROVAL_FAILED', error.message, {
      status: Number.isInteger(error.status) ? error.status : 409
    });
  }
  return withoutWebhookBody(await getScheduledTaskRepository().getRun(taskId, runId));
}

/**
 * Apply an answered scheduled-run approval to its task and run. Registered
 * as an `InteractionService.onAnswer` handler, so it runs on whichever worker
 * took the answer, before the answer is stored — throwing rejects the answer.
 *
 * @param {Object} interaction - Answered interaction.
 * @returns {Promise<void>}
 */
export async function applyApprovalAnswer(interaction) {
  const taskId = interaction?.source?.scheduledTaskId;
  const runId = interaction?.source?.scheduledRunId;
  if (!taskId || !runId || interaction.kind !== 'approval') return;
  const repository = getScheduledTaskRepository();
  const now = Date.now();
  const approved = interaction.answer?.decision === 'approve';
  // A call the taint gate parked runs once, with exactly the approved
  // arguments; "always allow" does not apply to it (`run/seams/taintGate.js`).
  const parked = isParkedApproval(interaction);
  const alwaysAllow = approved && !parked && interaction.answer?.data?.alwaysAllow === true;
  const toolId = interaction.source.toolId;
  const run = await repository.mutateRun(taskId, runId, stored => {
    if (
      stored.status !== 'awaiting_approval' ||
      stored.approval?.interactionId !== interaction.id
    ) {
      throw new ServiceError('NO_PENDING_APPROVAL', 'This run is not waiting for approval');
    }
    stored.approval = {
      ...stored.approval,
      status: approved ? 'approved' : 'rejected',
      decidedAt: new Date(now).toISOString(),
      alwaysAllow
    };
    if (approved) {
      stored.status = 'queued';
      stored.continuation = parked
        ? {
            approvedToolId: toolId,
            interactionId: interaction.id,
            parked: true,
            approvedCall: { toolId, args: interaction.prompt?.displayData?.args || {} }
          }
        : { approvedToolId: toolId, interactionId: interaction.id };
      // A run that waited since an earlier version gets its job now; the
      // continuation runs once, as that job.
      stored.jobRunId = stored.jobRunId || jobRunIdOf(taskId, runId);
    } else {
      stored.status = 'cancelled';
      stored.finishedAt = new Date(now).toISOString();
      stored.reason = reasonOf('APPROVAL_REJECTED', `The owner rejected running ${toolId}`, now);
    }
    return stored;
  });
  if (!run) {
    throw new ServiceError('RUN_NOT_FOUND', 'The run no longer exists');
  }
  await repository.mutateTask(taskId, stored => {
    if (alwaysAllow && toolId) {
      const list = Array.isArray(stored.allowedTools) ? stored.allowedTools : [];
      if (!list.some(entry => entry.toolId === toolId)) {
        stored.allowedTools = [...list, { toolId, allowedAt: new Date(now).toISOString() }];
      }
    }
    stored.unseenRuns = (stored.unseenRuns || []).filter(entry => entry.id !== runId);
    if (stored.activeRun?.id === runId) {
      if (approved) stored.activeRun = { ...stored.activeRun, status: 'queued' };
      else applyRunOutcome(stored, run, { now, settings: currentPolicy().settings, notify: false });
    }
    return stored;
  });
  // A rejected run's job stops waiting (an approved one is woken by the
  // scheduler, which hands the queued run over).
  if (!approved) await endWaitingJob(taskId, runId, 'APPROVAL_REJECTED');
  announceTaskChanged(taskId);
}

/** End the job of a run that waited and will not continue, so it takes no place any more. */
async function endWaitingJob(taskId, runId, code) {
  const executor = getRunExecutor();
  if (!executor) return;
  await executor.cancel(jobRunIdOf(taskId, runId), { by: 'system', code }).catch(error =>
    logger.warn('Could not end the job of a scheduled run that waited', {
      component: COMPONENT,
      taskId,
      error: error.message
    })
  );
}

/**
 * An expired scheduled-run approval fails its run.
 *
 * @param {Object} interaction
 * @returns {Promise<void>}
 */
export async function applyApprovalExpiry(interaction) {
  const taskId = interaction?.source?.scheduledTaskId;
  const runId = interaction?.source?.scheduledRunId;
  if (!taskId || !runId) return;
  await failAwaitingRun(
    taskId,
    runId,
    interaction.id,
    'APPROVAL_TIMED_OUT',
    'The approval timed out'
  );
}

/**
 * Fail a run that is waiting for an approval that will not come.
 *
 * @param {string} taskId
 * @param {string} runId
 * @param {string|null} interactionId - Only when it is still this approval.
 * @param {string} code
 * @param {string} message
 * @returns {Promise<void>}
 */
export async function failAwaitingRun(taskId, runId, interactionId, code, message) {
  const repository = getScheduledTaskRepository();
  const now = Date.now();
  const run = await repository.mutateRun(taskId, runId, stored => {
    if (stored.status !== 'awaiting_approval') return null;
    if (interactionId && stored.approval?.interactionId !== interactionId) return null;
    stored.status = 'failed';
    stored.finishedAt = new Date(now).toISOString();
    stored.reason = reasonOf(code, message, now);
    stored.approval = { ...stored.approval, status: 'expired' };
    return stored;
  });
  if (!run || run.status !== 'failed') return;
  await repository.mutateTask(taskId, stored => {
    if (stored.activeRun?.id !== runId) return null;
    return applyRunOutcome(stored, run, { now, settings: currentPolicy().settings });
  });
  await endWaitingJob(taskId, runId, code);
  announceTaskChanged(taskId);
}

// ── notifications ──────────────────────────────────────────────────────────

/**
 * The notices of a run a follow-up woke (`followups/notifyUser.js`), or none
 * while follow-ups are off. Never fails the list: the unseen runs still show.
 */
async function unseenNotices(user) {
  if (typeof user?.id !== 'string' || !user.id || user.id === 'anonymous') return [];
  try {
    const { areFollowUpsConfigured } = await import('../../followups/followUpSettings.js');
    if (!areFollowUpsConfigured(configCache.getFeatures?.() || {}, configCache.getPlatform?.())) {
      return [];
    }
    const { unseenNoticesOf } = await import('../../followups/notifyUser.js');
    return await unseenNoticesOf(user.id);
  } catch (error) {
    logger.warn('Could not list the notices of a user', {
      component: COMPONENT,
      error: error.message
    });
    return [];
  }
}

/**
 * Runs the caller has not looked at yet, and the notices of follow-ups
 * (`kind: 'notice'`), newest first. A run carries `kind: 'run'`.
 *
 * @param {Object} user
 * @returns {Promise<Array<Object>>}
 */
export async function listNotifications(user) {
  if (!currentPolicy().configured) return [];
  const { id: ownerId } = await ownerIdentity(user);
  const tasks = await getScheduledTaskRepository().listTasksByOwner(ownerId);
  const out = [];
  for (const task of tasks) {
    for (const entry of task.unseenRuns || []) {
      // A run as an agent links to the agent's chat (`appId` is then the agent's id).
      out.push({
        kind: 'run',
        ...entry,
        taskId: task.id,
        taskName: task.name,
        appId: entry.agentId || taskAppId(task)
      });
    }
  }
  out.push(...(await unseenNotices(user)));
  out.sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)));
  return out;
}

/**
 * Mark runs and notices seen: the given ones, or every one.
 *
 * @param {Object} user
 * @param {Object} [options]
 * @param {string} [options.taskId]
 * @param {string[]} [options.runIds]
 * @returns {Promise<number>} How many were cleared.
 */
export async function markNotificationsSeen(user, { taskId, runIds } = {}) {
  if (!currentPolicy().configured) return 0;
  const { id: ownerId } = await ownerIdentity(user);
  const repository = getScheduledTaskRepository();
  const tasks = taskId
    ? [await repository.getTask(taskId)].filter(task => task?.ownerId === ownerId)
    : await repository.listTasksByOwner(ownerId);
  const ids = Array.isArray(runIds) ? new Set(runIds) : null;
  let cleared = 0;
  for (const task of tasks) {
    if (!task.unseenRuns?.length) continue;
    await repository.mutateTask(task.id, stored => {
      const before = stored.unseenRuns || [];
      const after = ids ? before.filter(entry => !ids.has(entry.id)) : [];
      if (after.length === before.length) return null;
      cleared += before.length - after.length;
      stored.unseenRuns = after;
      return stored;
    });
  }
  if (!taskId) cleared += await markNoticesSeenOf(user, runIds);
  return cleared;
}

/** Mark the caller's notices seen: the given ids, or every one. Never throws. */
async function markNoticesSeenOf(user, ids) {
  if (typeof user?.id !== 'string' || !user.id || user.id === 'anonymous') return 0;
  try {
    const { markNoticesSeen } = await import('../../followups/notifyUser.js');
    return await markNoticesSeen(user.id, { ids: Array.isArray(ids) ? ids : undefined });
  } catch (error) {
    logger.warn('Could not mark the notices of a user seen', {
      component: COMPONENT,
      error: error.message
    });
    return 0;
  }
}

/**
 * The owner opened a run's chat: its notification is done. Never throws — a
 * failure here must not fail the chat read that triggered it.
 *
 * @param {Object} chat - Stored chat with `origin.createdVia === 'scheduled-task'`.
 * @returns {Promise<void>}
 */
export async function markRunChatSeen(chat) {
  const taskId = chat?.origin?.taskId;
  if (!isTaskId(taskId)) return;
  const repository = getScheduledTaskRepository();
  if (!repository.isAvailable()) return;
  try {
    await repository.mutateTask(taskId, stored => {
      if (stored.ownerId !== chat.ownerId) return null;
      const before = stored.unseenRuns || [];
      const after = before.filter(entry => entry.chatId !== chat.id);
      if (after.length === before.length) return null;
      stored.unseenRuns = after;
      return stored;
    });
  } catch (error) {
    logger.warn('Could not clear a run notification', {
      component: COMPONENT,
      taskId,
      chatId: chat.id,
      error: error.message
    });
  }
}

// ── previews ───────────────────────────────────────────────────────────────

/**
 * Validate a schedule and say what it means.
 *
 * @param {Object} input - `{ schedule, taskId? }`
 * @param {Object} [options]
 * @param {string} [options.language]
 * @param {string} [options.timezone]
 * @param {number} [options.count=5]
 * @returns {Object}
 */
export function previewTaskSchedule(input, { language = 'en', timezone, count = 5 } = {}) {
  const { settings } = currentPolicy();
  const preview = previewSchedule(input?.schedule || input, {
    language,
    timezone: isValidTimezone(timezone) ? timezone : 'UTC',
    minIntervalMinutes: settings.minIntervalMinutes,
    count,
    staggerMs: 0
  });
  return {
    ...preview,
    nextRunsLocal: preview.nextRuns.map(iso =>
      formatZonedIso(iso, preview.schedule.timezone || 'UTC')
    ),
    minIntervalMinutes: settings.minIntervalMinutes,
    staggerMinutes: settings.staggerMinutes
  };
}

// ── admin operations ───────────────────────────────────────────────────────

/**
 * Every task, for the admin overview.
 *
 * @param {Object} [options]
 * @param {string} [options.status]
 * @param {string} [options.language]
 * @returns {Promise<Object[]>}
 */
export async function adminListTasks({ status, agentId, language = 'en', viewer = null } = {}) {
  const { settings } = currentPolicy();
  const repository = getScheduledTaskRepository();
  const out = [];
  for await (const task of repository.scanTasks()) {
    if (status && task.status !== status) continue;
    if (!matchesAgent(task, agentId)) continue;
    out.push(task);
  }
  out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return toPublicTasks(out, viewer, { language, settings, admin: true });
}

/**
 * One task, for an admin.
 *
 * @param {string} taskId
 * @returns {Promise<Object>}
 */
export async function adminGetTask(taskId, { language = 'en', viewer = null } = {}) {
  const task = isTaskId(taskId) ? await getScheduledTaskRepository().getTask(taskId) : null;
  if (!task) throw notFound();
  return toPublicTaskFor(task, viewer, {
    language,
    settings: currentPolicy().settings,
    admin: true
  });
}

/**
 * Pause, resume or disable any task.
 *
 * @param {Object} admin - Acting admin.
 * @param {string} taskId
 * @param {'paused'|'active'|'disabled'} status
 * @param {string} [message]
 * @returns {Promise<Object>}
 */
export async function adminSetTaskStatus(admin, taskId, status, message) {
  if (!['paused', 'active', 'disabled'].includes(status)) {
    throw new ServiceError('INVALID_STATUS', 'Status must be paused, active or disabled');
  }
  if (!isTaskId(taskId)) throw notFound();
  const { settings } = currentPolicy();
  const now = Date.now();
  const by = admin?.username || admin?.id || 'admin';
  const { task } = await getScheduledTaskRepository().mutateTask(taskId, stored => {
    if (status === 'active') {
      if (stored.status === 'active') return null;
      return resumeTask(stored, { now, staggerMinutes: settings.staggerMinutes });
    }
    holdTask(
      stored,
      status,
      reasonOf(
        status === 'paused' ? 'PAUSED_BY_ADMIN' : 'DISABLED_BY_ADMIN',
        (typeof message === 'string' && message.trim().slice(0, 500)) ||
          (status === 'paused'
            ? `Paused by an administrator (${by})`
            : `Disabled by an administrator (${by})`),
        now
      )
    );
    return stored;
  });
  if (!task) throw notFound();
  if (status === 'disabled' && task.activeRun) {
    await stopActiveRun(
      task,
      'DISABLED_BY_ADMIN',
      'Disabled by an administrator',
      await userAbortCause('task_disabled', admin, {
        admin: true,
        // The task's identity mode, as the owner's own stops use: a
        // pseudonymized task never carries the administrator's raw id either.
        mode: task.owner?.identityMode,
        via: 'admin status change of a scheduled task',
        related: { taskId, runId: task.activeRun?.id }
      })
    );
    announceTaskChanged(taskId);
    return (await getScheduledTaskRepository().getTask(taskId)) || task;
  }
  announceTaskChanged(taskId);
  return task;
}

/**
 * A page of any task's runs, for an admin.
 *
 * @param {string} taskId
 * @param {Object} [options]
 * @returns {Promise<{items: Object[], nextCursor: string|null}>}
 */
export async function adminListRuns(taskId, { limit, cursor } = {}) {
  if (!isTaskId(taskId)) throw notFound();
  const page = await getScheduledTaskRepository().listRuns(taskId, { limit, cursor });
  return { ...page, items: (page.items || []).map(withoutWebhookBody) };
}

/**
 * Delete any task, for an admin.
 *
 * @param {string} taskId
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
export async function adminDeleteTask(taskId, { deleteChats = false } = {}) {
  const task = isTaskId(taskId) ? await getScheduledTaskRepository().getTask(taskId) : null;
  if (!task) throw notFound();
  return removeTask(task, {
    deleteChats,
    cause: abortCause('task_deleted', {
      actor: { type: 'admin' },
      via: 'admin delete of a scheduled task',
      related: { taskId, runId: task.activeRun?.id }
    })
  });
}

/**
 * Delete every task a user owns, with its run history, notes and run chats: what
 * deleting the user needs. A task is a standing instruction to act as its owner,
 * so it cannot outlive them.
 *
 * A task's owner id is the run principal, which differs by identity mode, so the
 * caller names each id the user may have been filed under.
 *
 * @param {string[]} ownerIds - Every principal id the user may own tasks as
 * @returns {Promise<{tasks: number, chatsDeleted: number}>}
 */
export async function deleteTasksOfOwner(ownerIds) {
  const repository = getScheduledTaskRepository();
  let tasks = 0;
  let chatsDeleted = 0;
  for (const ownerId of new Set(ownerIds)) {
    for (const task of await repository.listTasksByOwner(ownerId)) {
      const result = await removeTask(task, {
        deleteChats: true,
        cause: abortCause('user_deleted', {
          actor: { type: 'admin' },
          via: 'user deletion',
          related: { taskId: task.id, runId: task.activeRun?.id }
        })
      });
      tasks += 1;
      chatsDeleted += result.chatsDeleted;
    }
  }
  return { tasks, chatsDeleted };
}

// ── webhooks ───────────────────────────────────────────────────────────────

/**
 * Whether a task can have a webhook: it runs as a provided agent with its own
 * identity (`agents/agentIdentity.js`). A webhook call has no person behind
 * it, so the run must not act as one.
 *
 * @param {Object} task
 * @returns {Promise<boolean>}
 */
async function runsAsOwnIdentity(task) {
  if (!task?.agentId) return false;
  const [{ getAgentRepository }, { hasOwnIdentity }] = await Promise.all([
    import('../../agents/AgentRepository.js'),
    import('../../agents/agentIdentity.js')
  ]);
  const repository = getAgentRepository();
  if (!repository.isAvailable()) return false;
  const agent = await repository.get(task.agentId).catch(() => null);
  return hasOwnIdentity(agent);
}

/** Only an administrator adds a webhook or replaces its secret. */
function assertWebhookAdmin(user) {
  if (!isAdmin(user)) {
    throw new ServiceError(
      'AGENT_IDENTITY_ADMIN_ONLY',
      'Only an administrator can add a webhook to a task that runs as an agent with its own identity'
    );
  }
}

const needsOwnIdentity = () =>
  new ServiceError(
    'TRIGGER_NEEDS_OWN_IDENTITY',
    'A webhook can start only a task that runs as a provided agent with its own identity'
  );

/**
 * Whether the caller may add a webhook to their task now: the address and
 * panel of the task page show only then.
 *
 * @param {Object} user
 * @param {Object} task - The stored task.
 * @returns {Promise<boolean>}
 */
export async function canAddWebhook(user, task) {
  return isAdmin(user) && (await runsAsOwnIdentity(task));
}

/**
 * Add a webhook to one of the caller's tasks. The secret is returned here and
 * when it is replaced, never again.
 *
 * @param {Object} user
 * @param {string} taskId
 * @returns {Promise<{webhook: Object, secret: string}>}
 */
export async function createTaskWebhook(user, taskId) {
  assertAvailable();
  assertPrincipal(user);
  const { task, ownerId } = await loadOwnedTask(user, taskId);
  assertWebhookAdmin(user);
  if (!(await runsAsOwnIdentity(task))) throw needsOwnIdentity();
  const secret = newWebhookSecret();
  const now = new Date().toISOString();
  const { task: saved } = await getScheduledTaskRepository().mutateTask(taskId, stored => {
    if (stored.ownerId !== ownerId) throw notFound();
    if (stored.agentId !== task.agentId) throw needsOwnIdentity();
    if (stored.webhook) {
      throw new ServiceError('WEBHOOK_EXISTS', 'This task already has a webhook');
    }
    stored.webhook = {
      id: newWebhookId(),
      secret: tokenStorageService.encryptString(secret),
      createdAt: now,
      createdBy: { id: String(user.id), name: user.name || user.username || '' },
      rotatedAt: null
    };
    stored.updatedAt = now;
    return stored;
  });
  if (!saved) throw notFound();
  announceTaskChanged(taskId);
  return { webhook: publicWebhook(saved.webhook), secret };
}

/**
 * Replace the secret of a task's webhook: calls signed with the old one are
 * refused from now on.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {string} webhookId - the webhook the caller means; another id changes nothing
 * @returns {Promise<{webhook: Object, secret: string}>}
 */
export async function rotateTaskWebhookSecret(user, taskId, webhookId) {
  assertAvailable();
  assertPrincipal(user);
  const { ownerId } = await loadOwnedTask(user, taskId);
  assertWebhookAdmin(user);
  const secret = newWebhookSecret();
  const now = new Date().toISOString();
  const { task: saved } = await getScheduledTaskRepository().mutateTask(taskId, stored => {
    if (stored.ownerId !== ownerId) throw notFound();
    // The id is checked before the secret changes: a stale id leaves the live secret as it is.
    if (!stored.webhook || stored.webhook.id !== webhookId) throw webhookNotFound();
    stored.webhook = {
      ...stored.webhook,
      secret: tokenStorageService.encryptString(secret),
      rotatedAt: now
    };
    stored.updatedAt = now;
    return stored;
  });
  if (!saved) throw notFound();
  announceTaskChanged(taskId);
  return { webhook: publicWebhook(saved.webhook), secret };
}

/**
 * Remove a task's webhook. Its owner may always do so, admin or not.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {string} webhookId - The webhook to remove; another one stays
 * @returns {Promise<void>}
 */
export async function deleteTaskWebhook(user, taskId, webhookId) {
  assertAvailable();
  const { ownerId } = await loadOwnedTask(user, taskId);
  const { task: saved } = await getScheduledTaskRepository().mutateTask(taskId, stored => {
    if (stored.ownerId !== ownerId) throw notFound();
    if (!stored.webhook || stored.webhook.id !== webhookId) throw webhookNotFound();
    delete stored.webhook;
    stored.updatedAt = new Date().toISOString();
    return stored;
  });
  if (!saved) throw notFound();
  announceTaskChanged(taskId);
}

const webhookNotFound = () => new ServiceError('WEBHOOK_NOT_FOUND', 'Webhook not found');

/** A refused call: the error, with the outcome the metric counts. */
function refusedCall(outcome, code, message) {
  const error = new ServiceError(code, message);
  error.webhookOutcome = outcome;
  return error;
}

/**
 * Queue the run of a webhook call, or find it when an earlier delivery of the
 * same call queued it. Refused while the task runs, or is paused or disabled.
 *
 * @param {string} taskId
 * @param {string} runId - Derived from the call (`webhookRunId`).
 * @param {Object} input - From `webhookRunInput`.
 * @param {number} now
 * @param {Object} verified - The task as the call was checked against: the run
 *   is queued only while the task has the same webhook, secret and agent.
 * @returns {Promise<Object>} The run.
 */
async function queueWebhookRun(taskId, runId, input, now, verified) {
  // Deliveries of one call run one after another, across workers: attaching
  // the run, admitting it and taking it back again never interleave, so no
  // delivery acknowledges a run another one withdraws.
  return withWebhookRunLock(runId, lease =>
    queueWebhookRunLocked(taskId, runId, input, now, verified, lease)
  );
}

/** How long a delivery waits for another delivery of the same call. */
const WEBHOOK_RUN_LOCK = { ttlMs: 30_000, waitMs: 15_000 };

async function withWebhookRunLock(runId, fn) {
  const { getStorage, readFacet } = await import('../../../storage/bootstrap.js');
  let locks = null;
  try {
    locks = readFacet(getStorage(), 'locks');
  } catch {
    locks = null;
  }
  if (!locks || typeof locks.withLock !== 'function') return fn(null);
  try {
    return await locks.withLock(`webhook-run:${runId}`, fn, WEBHOOK_RUN_LOCK);
  } catch (error) {
    if (error?.code !== 'LOCK_TIMEOUT') throw error;
    throw refusedCall('busy', 'RUN_IN_PROGRESS', 'Another delivery of this call is being taken');
  }
}

/**
 * Whether this delivery still holds the call's lock. A delivery that stalled
 * past it takes nothing back: the delivery that took the lock over may have
 * attached or admitted the run meanwhile, and a queued run left over is
 * handed over by the scheduler.
 */
async function stillHolds(lease) {
  if (!lease || typeof lease.isCurrent !== 'function') return true;
  try {
    return (await lease.isCurrent()) === true;
  } catch {
    return false;
  }
}

async function queueWebhookRunLocked(taskId, runId, input, now, verified, lease = null) {
  const repository = getScheduledTaskRepository();
  const refusal = stored => {
    if (!stored) return refusedCall('not_found', 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    // Removed, replaced, its secret rotated, or the task moved to another
    // agent since the call was checked: the call is not for this task now.
    if (
      stored.webhook?.id !== verified.webhook.id ||
      stored.webhook?.secret !== verified.webhook.secret ||
      (stored.agentId || null) !== (verified.agentId || null)
    ) {
      return refusedCall('not_found', 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    }
    if (stored.status === 'disabled') {
      return refusedCall(
        'inactive',
        'TASK_DISABLED',
        stored.statusReason?.message || 'This task is disabled and cannot run'
      );
    }
    if (stored.status === 'paused') {
      return refusedCall('inactive', 'TASK_PAUSED', 'This task is paused and starts no run');
    }
    if (stored.activeRun && stored.activeRun.id !== runId) {
      return refusedCall('busy', 'RUN_IN_PROGRESS', 'The task is already running');
    }
    return null;
  };
  let stored = await repository.getRun(taskId, runId);
  // Started, or ended: an earlier delivery of the call got that far.
  if (stored && stored.status !== 'queued') return stored;
  const current = await repository.getTask(taskId);
  // Queued and attached by an earlier delivery, whose admission may still be
  // pending: this delivery is acknowledged only once the run is admitted.
  if (stored && current?.activeRun?.id === runId) return admitWebhookRun(taskId, stored, lease);
  if (!stored) {
    const early = refusal(current);
    if (early) throw early;
    // The run first, with the call's body, and only then the task's mark: a
    // task never points at a webhook run that lacks its body.
    ({ run: stored } = await repository.createRun(
      newRunDocument(current, {
        trigger: 'webhook',
        status: 'queued',
        now,
        id: runId,
        extra: { webhook: input }
      })
    ));
    if (stored.status !== 'queued') return stored;
  }
  let runNumber = null;
  try {
    await repository.mutateTask(taskId, task => {
      runNumber = null;
      // Attached by another delivery first: its run, whatever the task's state now.
      if (task?.activeRun?.id === runId) return null;
      const refused = refusal(task);
      if (refused) throw refused;
      attachQueuedRun(task, stored);
      runNumber = task.runNumber;
      return task;
    });
  } catch (error) {
    // Not attached, so it never runs: the queued run goes, and the call may
    // be delivered again. A run another delivery attached meanwhile stays.
    // Under the call's lock no other delivery attaches it meanwhile; a task
    // that cannot be read keeps the run (the scheduler's sweep finds it).
    const latest = await repository.getTask(taskId).then(
      task => ({ task }),
      () => null
    );
    if (latest && latest.task?.activeRun?.id !== runId && (await stillHolds(lease))) {
      await repository.deleteRun(taskId, runId).catch(() => {});
    }
    throw error;
  }
  let run = stored;
  if (runNumber !== null && runNumber !== stored.runNumber) {
    run = (await repository.mutateRun(taskId, runId, doc => ({ ...doc, runNumber }))) || stored;
  }
  return admitWebhookRun(taskId, run, lease);
}

/**
 * Admit a queued webhook run to the executor. Every delivery of a call
 * submits it: the executor admits a run id once, so a duplicate is
 * acknowledged only when the run holds its place, and a refusal over the
 * quota reaches every delivery waiting on it.
 *
 * @param {string} taskId
 * @param {Object} run
 * @param {Object|null} [lease] - The call's lock: a delivery that lost it
 *   withdraws nothing.
 * @returns {Promise<Object>} The run.
 */
async function admitWebhookRun(taskId, run, lease = null) {
  const repository = getScheduledTaskRepository();
  const executor = getRunExecutor();
  if (executor) {
    const task = await repository.getTask(taskId);
    try {
      await executor.submit(
        scheduledRunSpec(task || { id: taskId, ownerId: run.ownerId }, run, {
          actsAs: await scheduledActsAs(run)
        })
      );
    } catch (error) {
      if (error?.code === 'RUN_QUEUE_FULL') {
        if (await stillHolds(lease)) await withdrawQueuedRun(taskId, run.id);
        throw refusedCall('busy', 'RUN_QUEUE_FULL', error.message || 'Too many runs are waiting');
      }
      // Shutting down, or the job exists already (an earlier delivery
      // submitted it): the run stays queued, and the scheduler owner hands it
      // over at its next tick.
      if (error?.code !== SHUTTING_DOWN) {
        logger.info('A webhook run was not submitted now; the scheduler hands it over', {
          component: COMPONENT,
          taskId,
          code: error?.code || 'unknown'
        });
      }
    }
  }
  announceTaskChanged(taskId);
  return run;
}

/**
 * Take a webhook call (`POST /api/schedules/{taskId}/webhooks/{webhookId}`):
 * check its form, its time and its signature, take it once, and queue the
 * task's run with the call's body as data. See `taskWebhooks.js`.
 *
 * Errors carry `webhookOutcome`, the metric's label.
 *
 * @param {Object} call
 * @param {string} call.taskId
 * @param {string} call.webhookId
 * @param {Object} call.headers - `req.headers`
 * @param {Buffer} call.rawBody
 * @param {string|null} [call.contentType]
 * @param {number} [call.now]
 * @returns {Promise<{run: Object, outcome: 'accepted'|'completed'}>}
 * @throws {ServiceError}
 */
export async function acceptWebhookCall({
  taskId,
  webhookId,
  headers,
  rawBody,
  contentType = null,
  now = Date.now()
}) {
  assertAvailable();
  if (!isTaskId(taskId) || !isWebhookId(webhookId)) {
    throw refusedCall('not_found', 'WEBHOOK_NOT_FOUND', 'Webhook not found');
  }
  const task = await getScheduledTaskRepository().getTask(taskId);
  if (!task?.webhook || task.webhook.id !== webhookId) {
    throw refusedCall('not_found', 'WEBHOOK_NOT_FOUND', 'Webhook not found');
  }
  const call = readWebhookHeaders(headers, now);
  if (!call.ok) {
    throw refusedCall(
      call.outcome,
      'WEBHOOK_SIGNATURE_INVALID',
      call.outcome === 'stale'
        ? 'The call is too old or dated in the future'
        : 'The call needs the headers X-iHub-Timestamp, X-iHub-Nonce and X-iHub-Signature in their form'
    );
  }
  let secret = null;
  try {
    secret = tokenStorageService.decryptString(task.webhook.secret);
  } catch {
    secret = null;
  }
  if (!verifyWebhookSignature(secret, call, rawBody)) {
    throw refusedCall('bad_signature', 'WEBHOOK_SIGNATURE_INVALID', 'The signature does not match');
  }
  if (!chatOnRunService()) {
    // Without the run service a run has no context: it could not start
    // tainted, so no webhook call is taken (`taskExecution.js` refuses it too).
    throw refusedCall(
      'inactive',
      'TRIGGER_NEEDS_OWN_IDENTITY',
      'Webhook calls are turned off while runs do not use the run service'
    );
  }
  if (!(await runsAsOwnIdentity(task))) {
    throw refusedCall(
      'inactive',
      'TRIGGER_NEEDS_OWN_IDENTITY',
      'The task no longer runs as an agent with its own identity'
    );
  }
  const paused = await pauseRefusalOf(task.agentId);
  if (paused && paused.code !== AGENT_PAUSED) {
    // The agent could not be read: an outage here, not a webhook that is switched off.
    throw new ServiceError(paused.code, 'Webhook calls cannot be taken now');
  }
  if (paused) {
    // Before the nonce is taken, so the sender may deliver the call again later. The
    // reason stays inside: the sender is another system.
    throw refusedCall('inactive', paused.code, 'The agent of this webhook is paused');
  }
  const nonces = getWebhookNonceStore();
  if (!nonces.isAvailable()) {
    throw new ServiceError('SCHEDULED_TASKS_UNAVAILABLE', 'Webhook calls cannot be taken now');
  }
  const nonceHash = nonceHashOf(call.nonce);
  const runId = webhookRunId(webhookId, call.timestampMs, nonceHash);
  const claim = await nonces.claim({
    webhookId,
    nonceHash,
    taskId,
    runId,
    timestampMs: call.timestampMs
  });
  if (!claim.created && claim.nonce?.done === true) {
    throw refusedCall('replayed', 'WEBHOOK_REPLAYED', 'This call was already taken');
  }
  const nonce = claim.nonce || {
    webhookId,
    taskId,
    runId,
    expiresAt: new Date(call.timestampMs).toISOString()
  };
  let run;
  try {
    run = await queueWebhookRun(
      taskId,
      nonce.runId || runId,
      webhookRunInput(rawBody, { contentType, now }),
      now,
      task
    );
  } catch (error) {
    // Nothing started: the sender may deliver the call again.
    if (claim.created && error?.webhookOutcome) {
      await nonces.release(webhookId, nonceHash).catch(() => {});
    }
    throw error;
  }
  await nonces.markDone(nonce, nonceHash);
  return { run: withoutWebhookBody(run), outcome: claim.created ? 'accepted' : 'completed' };
}

/**
 * The scheduler's sweep of the nonces too old to matter.
 *
 * @param {number} [now]
 * @returns {Promise<number>}
 */
export async function sweepWebhookNonces(now = Date.now()) {
  return getWebhookNonceStore().sweep(now);
}

// ── memory ─────────────────────────────────────────────────────────────────

/** A memory store error as the error the routes and tools already know. */
function memoryFailure(error) {
  if (!(error instanceof TaskMemoryError)) return error;
  switch (error.code) {
    case 'VERSION_CONFLICT':
      return new ServiceError('VERSION_CONFLICT', error.message, {
        details: {
          currentVersion: error.currentVersion
        }
      });
    case 'MEMORY_TOO_LONG':
      return new ServiceError('MEMORY_TOO_LONG', error.message, {
        details: {
          chars: error.chars,
          maxChars: error.maxChars
        }
      });
    case 'TASK_NOT_FOUND':
      return notFound();
    default:
      return new ServiceError('MEMORY_UNAVAILABLE', error.message);
  }
}

/**
 * The notes a task keeps between runs, for their owner. Readable while memory
 * is switched off (the notes are kept), so the owner can still see and clear
 * them.
 *
 * @param {Object} user
 * @param {string} taskId
 * @returns {Promise<{enabled: boolean, platformEnabled: boolean, body: string, version: number,
 *   chars: number, maxChars: number, updatedAt: string|null, updatedBy: string|null}>}
 */
export async function getTaskMemory(user, taskId) {
  const { settings } = assertAvailable();
  const { task } = await loadOwnedTask(user, taskId);
  const doc = await readTaskMemory(task);
  return {
    enabled: task.memory?.enabled === true,
    platformEnabled: settings.memoryEnabled,
    body: doc.body,
    version: doc.version,
    chars: doc.chars,
    maxChars: settings.memoryMaxChars,
    updatedAt: doc.updatedAt,
    updatedBy: doc.updatedBy
  };
}

/**
 * Replace the notes of a task. Editing them changes what the task does, so it
 * needs the same permission editing the task does.
 *
 * @param {Object} user
 * @param {string} taskId
 * @param {Object} input
 * @param {string} input.content
 * @param {number} [input.expectedVersion] - Without it the write wins over any version.
 * @returns {Promise<{version: number, chars: number, updatedAt: string}>}
 */
export async function setTaskMemory(user, taskId, { content, expectedVersion } = {}) {
  const { settings } = assertAvailable();
  assertPrincipal(user);
  const { task } = await loadOwnedTask(user, taskId);
  if (typeof content !== 'string') {
    throw new ServiceError('INVALID_BODY', 'content must be a string');
  }
  const versioned = expectedVersion != null;
  if (versioned && !(Number.isInteger(expectedVersion) && expectedVersion >= 0)) {
    throw new ServiceError('INVALID_BODY', 'expectedVersion must be a non-negative integer');
  }
  try {
    const result = await writeTaskMemory(task, {
      mode: 'replace',
      content,
      ...(versioned ? { expectedVersion } : {}),
      updatedBy: 'owner',
      maxChars: settings.memoryMaxChars
    });
    announceTaskChanged(task.id);
    return { version: result.version, chars: result.chars, updatedAt: result.updatedAt };
  } catch (error) {
    throw memoryFailure(error);
  }
}

/**
 * Clear the notes of a task. Like deleting what one owns, it needs no
 * permission: a user whose permission was withdrawn can still clean up.
 *
 * @param {Object} user
 * @param {string} taskId
 * @returns {Promise<{version: number}>}
 */
export async function deleteTaskMemory(user, taskId) {
  assertAvailable();
  const { task } = await loadOwnedTask(user, taskId);
  try {
    const result = await clearTaskMemory(task, { updatedBy: 'owner' });
    announceTaskChanged(task.id);
    return result;
  } catch (error) {
    throw memoryFailure(error);
  }
}

/**
 * What an admin sees of a task's notes: metadata only, never the content.
 *
 * @param {string} taskId
 * @returns {Promise<Object>}
 */
export async function adminGetTaskMemory(taskId) {
  const task = isTaskId(taskId) ? await getScheduledTaskRepository().getTask(taskId) : null;
  if (!task) throw notFound();
  return taskMemoryMetadata(task);
}

/**
 * Clear a task's notes as an admin.
 *
 * @param {string} taskId
 * @returns {Promise<{version: number}>}
 */
export async function adminClearTaskMemory(taskId) {
  const task = isTaskId(taskId) ? await getScheduledTaskRepository().getTask(taskId) : null;
  if (!task) throw notFound();
  try {
    const result = await clearTaskMemory(task, { updatedBy: 'admin' });
    announceTaskChanged(task.id);
    return result;
  } catch (error) {
    throw memoryFailure(error);
  }
}

// Re-exported for the runner, which records outcomes the same way.

export { activeRunOf, lastRunOf, applyRunOutcome } from './taskModel.js';
