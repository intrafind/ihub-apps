// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Scheduling tools — set up, inspect and change scheduled tasks from a chat.
 *
 *   schedule_task            propose a new task (confirmation card; nothing is saved)
 *   list_scheduled_tasks     the user's tasks with schedule, next run, last status
 *   update_scheduled_task    pause/resume directly; any other change is a proposal
 *   delete_scheduled_task    propose deleting a task (confirmation card)
 *   run_scheduled_task_now   start a run of an existing task
 *
 * Nothing that creates recurring work, changes what a task does or deletes
 * one happens on the model's word alone: content a tool fetched (a page, an
 * email, a ticket) could otherwise plant a task that keeps running as the
 * user. Those calls return a proposal the chat renders as a card, and only
 * the user's click on it calls the task API (see
 * `services/scheduler/tasks/proposals.js`).
 *
 * Inside a scheduled run (`user.scheduledRun`) a task may pause itself or
 * change its own schedule, and nothing else.
 *
 * Two more tools exist only inside a run (`list_task_runs`, `get_task_run`):
 * they read the earlier runs of the task that is running, and only when that
 * task keeps memory. `executeTaskRun` adds them to the run's tool list; an app
 * never offers them.
 *
 * Every failure is returned as `{ error: true, code, message }` so the model
 * can explain it or correct its call.
 *
 * @module tools/scheduledTaskTools
 */
import crypto from 'node:crypto';
import { isAgentId } from '../../shared/agentDefinition.js';
import configCache from '../configCache.js';
import { findByIdCaseInsensitive } from '../utils/resourceLookup.js';
import { getLocalizedString } from '../utils/localize.js';
import {
  describeSchedule,
  formatInstant,
  nextSlots,
  staggerOffsetMs
} from '../services/scheduler/schedule.js';
import { getScheduledTaskRepository } from '../services/scheduler/tasks/ScheduledTaskRepository.js';
import * as tasks from '../services/scheduler/tasks/taskService.js';
import { ServiceError } from '../utils/ServiceError.js';
import { MEMORY_SCOPE_TASK, resolveMemoryScope } from '../services/memory/memoryService.js';
import { listEarlierRuns, readEarlierRun } from '../services/scheduler/tasks/runHistory.js';
import { logAudit } from '../services/AuditLogService.js';

/** Fields `update_scheduled_task` may change from inside a scheduled run. */
const SELF_UPDATE_FIELDS = ['schedule'];

function failure(error) {
  if (error instanceof ServiceError) {
    return {
      error: true,
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {})
    };
  }
  return {
    error: true,
    code: 'SCHEDULING_FAILED',
    message: error?.message || 'The request failed'
  };
}

/**
 * The audit entry a tool's change gets. The routes write theirs per request;
 * a change a tool applies directly has no request, so the user it acts for is
 * named as the actor.
 */
function audit(user, action, taskId, summary) {
  logAudit({ actor: user, action, resource: 'scheduledTask', resourceId: taskId, summary });
}

function refuse(code, message) {
  return { error: true, code, message };
}

function languageOf(language) {
  return typeof language === 'string' && language ? language : 'en';
}

function appName(appId, language) {
  const { data: apps = [] } = configCache.getApps() || {};
  const app = findByIdCaseInsensitive(apps, appId);
  return app ? getLocalizedString(app.name, language) || app.id : appId;
}

/** The name of the agent a task runs; its id when the user can no longer see it. */
function agentName(task) {
  return task.agent?.name || task.agentId;
}

/** What a task runs, as the model reads it: `{ agent }` or `{ app }`. */
function targetOf(task, language) {
  return task.agentId ? { agent: agentName(task) } : { app: appName(task.appId, language) };
}

/**
 * The part of a task (or draft) a card and the model show: what runs, when.
 */
async function summarize(fields, { language, user, taskId, runCount = 0, before, agent }) {
  const { settings } = tasks.currentPolicy();
  const stagger = taskId ? staggerOffsetMs(taskId, settings.staggerMinutes) : 0;
  const zone = fields.schedule?.timezone || 'UTC';
  const upcoming = nextSlots(fields.schedule, { count: 5, runCount });
  const app = appOf(fields.appId);
  let toolNames = null;
  if (Array.isArray(fields.enabledTools)) {
    const offered = app ? await tasks.toolsOfferedByApp(app, user, language) : [];
    toolNames = fields.enabledTools.map(id => offered.find(tool => tool.id === id)?.name || id);
  }
  return {
    ...(await toolSummaryOf(app, fields, { language, user, before })),
    name: fields.name,
    description: fields.description || '',
    instructions: fields.instructions,
    appId: fields.appId,
    appName: agent ? agent.name : appName(fields.appId, language),
    ...(agent ? { runsAgent: true } : {}),
    modelId: fields.modelId || null,
    schedule: fields.schedule,
    scheduleDescription: describeSchedule(fields.schedule, language),
    timezone: zone,
    nextRuns: upcoming.map(slot => new Date(slot.getTime() + stagger).toISOString()),
    nextRunsFormatted: upcoming.map(slot => formatInstant(slot, zone, language)),
    tools: toolNames,
    notify: fields.notify || 'always',
    memory: fields.memory?.enabled === true,
    staggerMinutes: settings.staggerMinutes
  };
}

function appOf(appId) {
  if (typeof appId !== 'string' || !appId.trim()) return null;
  appId = appId.trim();
  const { data: apps = [] } = configCache.getApps() || {};
  return findByIdCaseInsensitive(apps, appId) || null;
}

/**
 * The card's view of a task's tools (web search, the integrations on, and for
 * a change what it adds or removes). Without it (`{}`) the card shows the tool
 * names instead, so a failure here only leaves it out; an empty
 * `integrations` would read as "none".
 */
async function toolSummaryOf(app, fields, { language, user, before }) {
  if (!app) return {};
  try {
    return await tasks.taskToolSummary({ app, user, language, task: fields, before });
  } catch {
    return {};
  }
}

function withinScheduledRun(user) {
  return Boolean(user?.scheduledRun?.taskId);
}

/**
 * Propose a new scheduled task.
 *
 * @param {Object} params - Model arguments plus the trusted `user`, `appConfig`, `chatId`,
 *   `language`, `clientTimezone`.
 * @returns {Promise<Object>}
 */
export async function scheduleTask(params = {}) {
  const { user, appConfig, chatId, clientTimezone, integrationScopes, chatToolSelection } = params;
  const language = languageOf(params.language);
  if (withinScheduledRun(user)) {
    return refuse('NOT_AVAILABLE', 'A scheduled run cannot create further scheduled tasks');
  }
  try {
    const { settings } = tasks.assertAvailable();
    tasks.assertPrincipal(user);
    const appId = (typeof params.appId === 'string' && params.appId.trim()) || appConfig?.id;
    // A task for this chat's own app keeps the chat's integration scopes
    // (#3057): it searches where the chat searched when it was proposed. Set
    // by iHub, never by the model (`integrationScopes` is reserved).
    const sameApp =
      typeof appId === 'string' &&
      typeof appConfig?.id === 'string' &&
      appId.toLowerCase() === appConfig.id.toLowerCase();
    const chatScopes =
      sameApp && integrationScopes && Object.keys(integrationScopes).length > 0
        ? { integrationScopes }
        : {};
    // The task starts with what the chat has switched on (another app: the
    // user's default for it, else the app's), tools and web search alike. Set
    // by iHub (`chatToolSelection` is reserved); the model's `tools` may only
    // leave some of them out, never add one.
    const app = appOf(appId);
    // In a chat of an agent, the task runs that agent, with the agent's own tools.
    const runsAgent = sameApp && isAgentId(appId);
    const selection = app
      ? await tasks.proposedTaskSelection({
          app,
          user,
          language,
          chat: chatToolSelection,
          fromChat: sameApp,
          narrowTo: Array.isArray(params.tools) ? params.tools : undefined
        })
      : null;
    const draft = {
      name: params.name,
      description: params.description,
      instructions: params.instructions,
      ...(runsAgent
        ? { agentId: appId }
        : {
            appId,
            modelId: params.modelId || null,
            enabledTools: selection ? selection.enabledTools : null,
            ...(selection ? { websearchEnabled: selection.websearchEnabled } : {}),
            ...chatScopes
          }),
      notify: params.notify || 'always',
      ...(typeof params.memory === 'boolean' ? { memory: params.memory } : {}),
      schedule: params.schedule || { type: 'manual' }
    };
    const fields = await tasks.validateTaskFields(draft, {
      user,
      settings,
      language,
      timezone: clientTimezone
    });
    const { id: ownerId } = await tasks.ownerIdentity(user);
    const existing = await getScheduledTaskRepository().listTasksByOwner(ownerId);
    if (settings.maxTasksPerUser > 0 && existing.length >= settings.maxTasksPerUser) {
      return refuse(
        'TASK_LIMIT_REACHED',
        `The user already has ${existing.length} scheduled tasks, the most allowed. They have to delete one first.`
      );
    }
    const summary = await summarize(fields, {
      language,
      user,
      agent: runsAgent ? { name: getLocalizedString(appConfig.name, language) || appId } : null
    });
    // Whether web search is what this chat has (a task of the chat's own app):
    // the card says "as in this chat" only then.
    if (summary.webSearch) summary.webSearch = { ...summary.webSearch, fromChat: sameApp };
    const leftOut = selection?.leftOut || [];
    return {
      status: 'proposed',
      saved: false,
      message:
        'Not saved yet. The user sees this task on a confirmation card with Save, Edit and Cancel; ' +
        'it is created only when they click Save. Summarize it in one or two sentences and ask ' +
        'them to review the card.' +
        (leftOut.length > 0
          ? ` Left out because they are not switched on ${sameApp ? 'in this chat' : 'for that app'}: ` +
            `${leftOut.join(', ')}. A task can only use what is on; the user can switch it on in the ` +
            'chat or in the task form. Tell them.'
          : ''),
      summary,
      scheduledTaskProposal: {
        proposalId: crypto.randomUUID(),
        action: 'create',
        draft: { ...fields, ...(chatId ? { sourceChatId: String(chatId) } : {}) },
        summary
      }
    };
  } catch (error) {
    return failure(error);
  }
}

/**
 * The user's scheduled tasks.
 *
 * @param {Object} params
 * @returns {Promise<Object>}
 */
export async function listScheduledTasks(params = {}) {
  const { user } = params;
  const language = languageOf(params.language);
  try {
    tasks.assertAvailable();
    const items = await tasks.listTasks(user, { language });
    return {
      count: items.length,
      tasks: items.map(task => ({
        taskId: task.id,
        name: task.name,
        status: task.status,
        ...(task.statusReason?.message ? { statusReason: task.statusReason.message } : {}),
        ...targetOf(task, language),
        schedule: task.scheduleDescription,
        nextRun: task.nextRunAt || null,
        lastRun: task.lastRun
          ? {
              status: task.lastRun.status,
              at: task.lastRun.startedAt || task.lastRun.finishedAt,
              ...(task.lastRun.reason?.message ? { reason: task.lastRun.reason.message } : {})
            }
          : null,
        running: Boolean(task.activeRun),
        ...(withinScheduledRun(user) && user.scheduledRun.taskId === task.id
          ? { thisTask: true }
          : {})
      }))
    };
  } catch (error) {
    return failure(error);
  }
}

/**
 * Check a proposed change to a task's tools. The change may remove tools, and
 * add only what the user has switched on in the chat it comes from, and only
 * for a task of that chat's app: content the model read must not switch an
 * integration on for a task that runs unattended. Web search is not switched
 * by the list: a web search tool in it is dropped.
 *
 * @returns {Promise<{refusal?: Object, enabledTools?: string[], websearchEnabled?: boolean}>}
 *   The list to propose (with web search kept on for a task from before it was
 *   a setting), or why the change is refused
 */
async function checkToolChange(
  changes,
  previous,
  { user, language, appConfig, chatToolSelection }
) {
  const app = appOf(changes.appId || previous?.appId);
  // Fail closed: without the app there is no chat selection to check against.
  if (!app) {
    return { refusal: refuse('APP_NOT_AVAILABLE', "The task's app is not available") };
  }
  const webIds = await tasks.webSearchToolIds(app, user, language);
  const listed = changes.enabledTools.filter(id => !webIds.has(id));
  const offered = await tasks.toolsOfferedByApp(app, user, language);
  const options = await tasks.taskToolOptions({ app, user, language });
  // A reference that selects nothing stays, so validation names it.
  const unknown = listed.filter(ref => !offered.some(tool => tool.id === ref) && !webIds.has(ref));
  const current = Array.isArray(previous?.enabledTools)
    ? previous.enabledTools
    : options.appDefaults.enabledTools;
  // The tools without a switch stay part of the task whatever the list says.
  // One an integration binds (`iassistant__ask`) stays only if the task has it:
  // a task copied from a chat whose list left it out does not gain it here.
  const alwaysIncluded = options.alwaysIncluded
    .map(tool => tool.id)
    .filter(id => current.includes(id) || !offered.find(tool => tool.id === id)?.selectedByApp);
  const resolved = await tasks.resolveToolIds(app, user, language, listed);
  const ids = [
    ...new Set([...resolved, ...alwaysIncluded.filter(id => !resolved.includes(id)), ...unknown])
  ];
  // A task saved before web search was a setting of its own runs with it on
  // when its list names a web search tool; the new list drops those, so the
  // change keeps web search on explicitly.
  const legacyWeb =
    typeof previous?.websearchEnabled !== 'boolean' &&
    Array.isArray(previous?.enabledTools) &&
    previous.enabledTools.some(id => webIds.has(id));
  const accepted = { enabledTools: ids, ...(legacyWeb ? { websearchEnabled: true } : {}) };
  const added = ids.filter(id => !current.includes(id) && !unknown.includes(id));
  if (added.length === 0) return accepted;
  const sameApp =
    typeof appConfig?.id === 'string' && appConfig.id.toLowerCase() === app.id.toLowerCase();
  const chatOn = sameApp
    ? (
        await tasks.proposedTaskSelection({
          app,
          user,
          language,
          chat: chatToolSelection,
          fromChat: true
        })
      ).enabledTools
    : [];
  const notOn = added.filter(id => !chatOn.includes(id));
  if (notOn.length === 0) return accepted;
  const names = notOn.map(id => offered.find(tool => tool.id === id)?.name || id);
  return {
    refusal: refuse(
      'TOOL_NOT_ON',
      `Not switched on ${sameApp ? 'in this chat' : `in a chat of ${appName(app.id, language)}`}: ` +
        `${names.join(', ')}. A change may add only tools the user has switched on in the chat. ` +
        'Tell the user to switch them on in the chat and ask again, or to add them in the task form.'
    )
  };
}

/**
 * Change a task: pause or resume it at once, propose anything else.
 *
 * @param {Object} params
 * @returns {Promise<Object>}
 */
export async function updateScheduledTask(params = {}) {
  const { user, clientTimezone, appConfig, chatToolSelection } = params;
  const language = languageOf(params.language);
  const taskId = typeof params.taskId === 'string' ? params.taskId.trim() : '';
  const inRun = withinScheduledRun(user);
  if (inRun && taskId !== user.scheduledRun.taskId) {
    return refuse('NOT_AVAILABLE', 'A scheduled run may only change its own task');
  }
  try {
    const { settings } = tasks.assertAvailable();
    const current = await tasks.getTask(user, taskId, { language });
    const changes = {};
    for (const key of ['name', 'description', 'instructions', 'schedule', 'notify', 'appId']) {
      if (params[key] !== undefined && params[key] !== null) changes[key] = params[key];
    }
    if (Array.isArray(params.tools)) changes.enabledTools = params.tools;
    if (typeof params.memory === 'boolean') changes.memory = params.memory;
    const status = params.status;
    if (status !== undefined && status !== 'active' && status !== 'paused') {
      return refuse('INVALID_STATUS', 'status must be active or paused');
    }
    // A task an administrator set up for the user: they may pause or resume
    // it, but only an administrator changes what it does or when.
    const managedRefusal = () =>
      refuse(
        'TASK_MANAGED',
        'An administrator set this task up for the user, so only an administrator can change it. ' +
          'The user can still run, pause, resume or delete it.'
      );

    if (inRun) {
      if (status === 'active') {
        return refuse('NOT_AVAILABLE', 'A scheduled run cannot resume its own task');
      }
      const disallowed = Object.keys(changes).filter(key => !SELF_UPDATE_FIELDS.includes(key));
      if (disallowed.length > 0) {
        return refuse(
          'NOT_AVAILABLE',
          `A scheduled run may only change its own schedule or pause itself, not: ${disallowed.join(', ')}`
        );
      }
      let task = current;
      if (changes.schedule && current.managed) {
        // Pause anyway when asked: the user's task may stop itself.
        if (status === 'paused') {
          await tasks.setTaskStatus(user, taskId, 'paused');
          audit(user, 'toggle', taskId, 'Paused a scheduled task from its own run');
        }
        return managedRefusal();
      }
      if (changes.schedule) {
        task = tasks.toPublicTask(
          await tasks.updateTask(user, taskId, changes, {
            language,
            timezone: clientTimezone,
            restrict: { fields: SELF_UPDATE_FIELDS }
          }),
          { language, settings }
        );
        audit(user, 'update', taskId, 'Changed the schedule of a scheduled task from its own run');
      }
      if (status === 'paused') {
        task = tasks.toPublicTask(await tasks.setTaskStatus(user, taskId, 'paused'), {
          language,
          settings
        });
        audit(user, 'toggle', taskId, 'Paused a scheduled task from its own run');
      }
      return {
        status: 'updated',
        taskId,
        taskStatus: task.status,
        schedule: task.scheduleDescription,
        nextRun: task.nextRunAt || null
      };
    }

    if (Object.keys(changes).length === 0) {
      if (!status) return refuse('NOTHING_TO_CHANGE', 'Name a change or a status');
      tasks.assertPrincipal(user);
      const task = await tasks.setTaskStatus(user, taskId, status);
      audit(
        user,
        'toggle',
        taskId,
        `${status === 'paused' ? 'Paused' : 'Resumed'} scheduled task from a chat`
      );
      return {
        status: 'updated',
        taskId,
        taskStatus: task.status,
        message: status === 'paused' ? 'The task is paused.' : 'The task is active again.'
      };
    }

    // A change to what the task does, when, or with which tools: proposed.
    if (current.managed) return managedRefusal();
    tasks.assertPrincipal(user);
    if (current.agentId && (changes.appId !== undefined || changes.enabledTools)) {
      return refuse(
        'NOT_FOR_AGENT',
        'This task runs an agent, which brings its own tools. Change the tools on the agent, or create a new task to run an app.'
      );
    }
    const previous = await getScheduledTaskRepository().getTask(taskId);
    // Another app: the task's tools are of the old one, so it starts again like
    // a new task (`schedule_task`): what this chat has on when the task moves to
    // the chat's own app, else the user's default for that app, else the app's.
    // The model's `tools` may only leave some out, and the card shows all of
    // it as added.
    const movedTo = changes.appId ? appOf(changes.appId) : null;
    const appChanged =
      changes.appId !== undefined &&
      (!movedTo ||
        String(previous?.appId || '')
          .trim()
          .toLowerCase() !== movedTo.id.toLowerCase());
    let leftOut = [];
    let movedFromChat = false;
    if (appChanged) {
      if (!movedTo) return refuse('APP_NOT_AVAILABLE', 'That app is not available');
      movedFromChat =
        typeof appConfig?.id === 'string' &&
        appConfig.id.toLowerCase() === movedTo.id.toLowerCase();
      const selection = await tasks.proposedTaskSelection({
        app: movedTo,
        user,
        language,
        chat: chatToolSelection,
        fromChat: movedFromChat,
        narrowTo: changes.enabledTools
      });
      changes.enabledTools = selection.enabledTools;
      changes.websearchEnabled = selection.websearchEnabled;
      leftOut = selection.leftOut;
    } else if (changes.enabledTools) {
      const checked = await checkToolChange(changes, previous, {
        user,
        language,
        appConfig,
        chatToolSelection
      });
      if (checked.refusal) return checked.refusal;
      changes.enabledTools = checked.enabledTools;
      if (checked.websearchEnabled !== undefined && changes.websearchEnabled === undefined) {
        changes.websearchEnabled = checked.websearchEnabled;
      }
    }
    const fields = await tasks.validateTaskFields(changes, {
      user,
      settings,
      previous,
      language,
      timezone: clientTimezone
    });
    const toolsTouched = 'enabledTools' in changes || 'appId' in changes;
    // After a move nothing was on before: every tool of the new app is new.
    const before = appChanged ? { enabledTools: [], websearchEnabled: false } : previous;
    const summary = await summarize(fields, {
      language,
      user,
      taskId,
      agent: current.agentId ? { name: agentName(current) } : null,
      ...(toolsTouched ? { before } : {})
    });
    return {
      status: 'proposed',
      saved: false,
      message:
        'Not changed yet. The user sees the change on a confirmation card and applies it with Save. ' +
        'Tell them what changes and ask them to review the card.' +
        (leftOut.length > 0
          ? ` Left out because they are not switched on ${movedFromChat ? 'in this chat' : 'for that app'}: ` +
            `${leftOut.join(', ')}. A task can only use what is on; the user can switch it on in the ` +
            'chat or in the task form. Tell them.'
          : ''),
      summary,
      scheduledTaskProposal: {
        proposalId: crypto.randomUUID(),
        action: 'update',
        taskId,
        draft: {
          ...changes,
          schedule: changes.schedule ? fields.schedule : undefined,
          ...(status ? { status } : {})
        },
        summary: {
          ...summary,
          before: {
            name: current.name,
            scheduleDescription: current.scheduleDescription,
            instructions: current.instructions
          },
          changedFields: Object.keys(changes)
        }
      }
    };
  } catch (error) {
    return failure(error);
  }
}

/**
 * Propose deleting a task.
 *
 * @param {Object} params
 * @returns {Promise<Object>}
 */
export async function deleteScheduledTask(params = {}) {
  const { user } = params;
  const language = languageOf(params.language);
  if (withinScheduledRun(user)) {
    return refuse('NOT_AVAILABLE', 'A scheduled run cannot delete scheduled tasks');
  }
  try {
    tasks.assertAvailable();
    const task = await tasks.getTask(user, String(params.taskId || ''), { language });
    const summary = {
      name: task.name,
      appId: task.appId,
      appName: task.agentId ? agentName(task) : appName(task.appId, language),
      ...(task.agentId ? { runsAgent: true } : {}),
      scheduleDescription: task.scheduleDescription,
      instructions: task.instructions
    };
    return {
      status: 'proposed',
      saved: false,
      message:
        'Not deleted yet. The user confirms the deletion on a card in the chat. Tell them to confirm it there.',
      summary,
      scheduledTaskProposal: {
        proposalId: crypto.randomUUID(),
        action: 'delete',
        taskId: task.id,
        summary
      }
    };
  } catch (error) {
    return failure(error);
  }
}

/**
 * Start a run of an existing task.
 *
 * @param {Object} params
 * @returns {Promise<Object>}
 */
export async function runScheduledTaskNow(params = {}) {
  const { user } = params;
  if (withinScheduledRun(user)) {
    return refuse('NOT_AVAILABLE', 'A scheduled run cannot start other runs');
  }
  try {
    const run = await tasks.requestRun(user, String(params.taskId || ''));
    audit(user, 'execute', run.taskId, 'Started a scheduled task run from a chat');
    return {
      status: 'queued',
      taskId: run.taskId,
      runId: run.id,
      chatId: run.chatId,
      message:
        'The run is queued and starts within moments. Its result becomes its own chat, listed on the task in Tasks.'
    };
  } catch (error) {
    return failure(error);
  }
}

const RUN_HISTORY_MESSAGES = {
  RUN_NOT_FOUND: 'No earlier run of this task has that number, or it was removed.',
  CURRENT_RUN: 'That is the run you are in. Ask for an earlier one.'
};

/**
 * The run that is asking to read earlier runs, when it may: a scheduled run of
 * a task that keeps memory. The task comes from the run's own principal, never
 * from an argument.
 *
 * @returns {Promise<{taskId?: string, runId?: string, refusal?: Object}>}
 */
async function askingRun(user) {
  const taskId = user?.scheduledRun?.taskId;
  if (!taskId) {
    return { refusal: refuse('NOT_AVAILABLE', 'Only a scheduled run can read earlier runs') };
  }
  const scope = await resolveMemoryScope(user);
  if (scope?.kind !== MEMORY_SCOPE_TASK) {
    return { refusal: refuse('NOT_AVAILABLE', 'This task does not keep notes between runs') };
  }
  return { taskId, runId: user.scheduledRun.runId };
}

/**
 * The earlier runs of the task that is running, newest first.
 *
 * Everything sits under `runs`: a past run's reason can say "reconnect …", and
 * a result with that at its top level would fail the run that merely looked.
 *
 * @param {Object} params - `limit` plus the trusted `user`.
 * @returns {Promise<Object>}
 */
export async function listTaskRuns(params = {}) {
  const asking = await askingRun(params.user);
  if (asking.refusal) return asking.refusal;
  const limit = Number.parseInt(params.limit, 10);
  try {
    const runs = await listEarlierRuns(params.user, asking.taskId, {
      limit: Number.isFinite(limit) ? limit : undefined,
      currentRunId: asking.runId
    });
    return { runs };
  } catch (error) {
    return failure(error);
  }
}

/**
 * What an earlier run of the task that is running answered, read from the
 * run's own chat.
 *
 * @param {Object} params - `runNumber`, `include` plus the trusted `user`.
 * @returns {Promise<Object>}
 */
export async function getTaskRun(params = {}) {
  const asking = await askingRun(params.user);
  if (asking.refusal) return asking.refusal;
  const runNumber = Number(params.runNumber);
  if (!Number.isInteger(runNumber) || runNumber < 1) {
    return refuse('INVALID_ARGUMENT', 'runNumber must be a whole number from list_task_runs');
  }
  try {
    const { settings } = tasks.currentPolicy();
    const result = await readEarlierRun(params.user, {
      taskId: asking.taskId,
      currentRunId: asking.runId,
      runNumber,
      include: params.include === 'conversation' ? 'conversation' : 'answer',
      maxChars: settings.maxHistoryReadChars
    });
    if (result.found === false) {
      return { ...result, message: RUN_HISTORY_MESSAGES[result.code] || 'Run not found' };
    }
    return result;
  } catch (error) {
    return failure(error);
  }
}

export default {
  scheduleTask,
  listScheduledTasks,
  updateScheduledTask,
  deleteScheduledTask,
  runScheduledTaskNow,
  listTaskRuns,
  getTaskRun
};
