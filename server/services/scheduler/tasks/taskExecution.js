// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One scheduled run: a new durable chat, one headless turn of the task's app
 * as the task's owner, and the record of how it went.
 *
 * The turn is an ordinary `ChatService.runTurn` — the same request builder
 * (through `assemble/fromApp.js`, `assembleTurn`),
 * agent loop, tool execution, usage tracking, telemetry, run ledger and chat
 * persistence as a turn typed in the chat UI. What a scheduled run adds:
 *
 *   - the principal is the owner, rebuilt and re-authorized on every run
 *     (`ownerPrincipal.js`), and the app, model and tools are checked against
 *     it explicitly — `prepareChatRequest` does not check the app;
 *   - the turn runs on the run service in a context of its own (origin
 *     `schedule`, `principalResolver.scheduledRunContext`): the owner without
 *     admin rights, since nobody is there, and every tool call checked
 *     against the run's grant;
 *   - the instructions get their run-context variables (`{{run_time}}` …);
 *   - the system prompt says that nobody is there to answer questions;
 *   - `ask_user` is refused (`headless`), and tools that need approval pause
 *     the run (`runSeams.js`);
 *   - the chat carries `origin: { createdVia: 'scheduled-task', taskId, runId }`
 *     and is marked unread when nobody watched it finish;
 *   - a task that keeps memory gets its notes in the system prompt, an
 *     instruction to read them and its earlier runs first, and (when the model
 *     can call tools) the tools to do so (`runMemory.js`).
 *
 * A run that paused for an approval is continued in the same chat once the
 * owner approves: a short message records the approval, and the approved
 * tool may run for the rest of that run.
 *
 * @module services/scheduler/tasks/taskExecution
 */
import {
  INTEGRATION_AUTH_REASONS,
  INTEGRATION_AUTH_REQUIRED
} from '../../integrations/auth/integrationAuthRequired.js';
import { SETTINGS_INTEGRATIONS_PATH } from '../../integrations/auth/connectionProviders.js';
import crypto from 'node:crypto';
import configCache from '../../../configCache.js';
import { canUserAccessResource, isAdmin } from '../../../utils/authorization.js';
import { findByIdCaseInsensitive } from '../../../utils/resourceLookup.js';
import { getLocalizedError } from '../../../serverHelpers.js';
import logger from '../../../utils/logger.js';
import {
  abortChatRequest,
  activeRequests,
  markChatDurable,
  clearChatDurable,
  hasChatClient
} from '../../../sse.js';
import config from '../../../config.js';
import { abortCause, causeOfSignal } from '../../chat/abortCause.js';
import ChatService from '../../chat/ChatService.js';
import { withAppPrompt } from '../../chat/appPrompt.js';
import llmClient from '../../loop/LLMClient.js';
import { getChatRepository, normalizeChatSettings } from '../../chat/ChatRepository.js';
import { isChatHistoryConfigured } from '../../chat/chatPersistence.js';
import interactionService from '../../loop/InteractionService.js';
import { newRunId as newLedgerRunId } from '../../loop/RunLog.js';
import { formatInstant, formatZonedIso } from '../schedule.js';
import { getScheduledTaskRepository, MAX_RUN_PAGE } from './ScheduledTaskRepository.js';
import {
  applyRunOutcome,
  holdTask,
  isFinalRunStatus,
  reasonOf,
  taskAppId,
  resolveRunContext,
  runContextVariables
} from './taskModel.js';
import { isOwnerSnapshotStale, resolveOwnerPrincipal } from './ownerPrincipal.js';
import { runLimitSettings } from '../../run/limits.js';
import { checkTaskPrincipal, SCHEDULED_TASK_ORIGIN, SCHEDULED_TASK_SOURCE } from './taskPolicy.js';
import { scheduledRunSeams } from './runSeams.js';
import { outageOf, waitAfter, WAITING_FOR_MODEL } from './modelWait.js';
import { approvalDisplayData } from '../../loop/seams/approvalSeam.js';
import { resolveToolApproval } from '../../../utils/toolApproval.js';
import { WITHHELD_IN_SCHEDULED_RUNS } from './toolGate.js';
import { offeredToolsOf, webSearchToolIds } from './taskTools.js';
import { isMemoryOn } from './taskMemory.js';
import { prepareRunMemory, settleMemoryMarker } from './runMemory.js';
import { composeTaskMemory, ownerMessagesAfterPreviousRun, sumUsage } from './memoryComposer.js';
import { chatIsTainted } from '../../run/chatTaint.js';
import { announceTaskChanged } from './taskEvents.js';
import { loadTaskPromptFiles, withTaskFiles } from '../../chatFiles/taskFiles.js';
import { refreshTaskFiles } from '../../chatFiles/fileSources.js';
import { currentPolicy, deleteRunChat, pruneTaskRuns } from './taskService.js';
import { insertAfterInstructions, webhookCallMessages } from './taskWebhooks.js';
import { resolveRunScopes } from './taskScopes.js';
import { MAX_TASK_PROJECTS, resolveRunProjects } from './taskProjects.js';
import { assembleTurn } from '../../run/assemble/fromApp.js';
import { scheduledRunContext } from '../../run/principalResolver.js';
import { PARKED_WRITE_REASON, TAINTED_WAKE_REASON } from '../../chat/chatSeams.js';
import { isParkedApproval } from '../../run/seams/taintGate.js';
import { withUsageAttribution } from '../../usage/usageAttribution.js';
import { chatOnRunService, turnRunSpec } from '../../run/RunService.js';
import { withScheduledTaskSpan } from '../../../telemetry/traces.js';
import { recordModelWait } from '../../../telemetry/metrics.js';
import { PARKED, releasesRun } from '../../run/jobs/abortCodes.js';

const COMPONENT = 'ScheduledTaskExecution';

/** Continuation turns one run may take (one per approval). */
const MAX_CONTINUATIONS = 5;

/** How many chats past the kept ones a trim looks at, for stragglers. */
const TRIM_LOOK_PAST = 20;

const UNATTENDED_NOTE =
  'Unattended run: this conversation was started by a scheduled task, and no user is ' +
  'available while it runs. Do not ask questions or wait for confirmation; make reasonable ' +
  'assumptions, state them briefly, and complete the task. The user will read the result later.';

let chatService = null;
function defaultChatService() {
  if (!chatService) chatService = new ChatService();
  return chatService;
}

/** The failure a run ends with. */
class RunFailure extends Error {
  constructor(status, code, message, { hold = null, extra = {} } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.hold = hold;
    this.extra = extra;
  }
}

/**
 * The principal a scheduled run acts as. On the run service: the owner
 * without admin rights (nobody is there), carrying the task and the run
 * (`scheduledRun`), with the run context it was built in
 * (`principalResolver.scheduledRunContext`). With the kill switch
 * `platform.runs.chatOnRunService` off: the owner as resolved, marked with
 * `scheduledRun`, as before.
 *
 * @param {Object} owner - the owner's resolved principal
 * @param {{taskId: string, runId: string, agent?: Object|null}} schedule - `agent`: the agent
 *   the task runs as (`{ id, version }`), once it is known
 * @returns {{user: Object, context: Readonly<Object>|null}}
 * @throws {RunFailure} when no context can be built for the owner
 */
function runPrincipalOf(
  owner,
  { taskId, runId, agent = null, origin = 'schedule', taint = false }
) {
  if (!chatOnRunService()) {
    // Only this run's own task may be changed from inside it; see the tools.
    owner.scheduledRun = { taskId, runId };
    return { user: owner, context: null };
  }
  const scheduled = scheduledRunContext(owner, { taskId, runId, agent, origin, taint });
  if (!scheduled.ok) throw new RunFailure('failed', scheduled.code, scheduled.message);
  return { user: scheduled.context.principal, context: scheduled.context };
}

/**
 * The chat owner of an agent's identity, in the identity mode runs are written in.
 *
 * @param {Object} identity - The identity's resolved principal.
 * @returns {Promise<{ownerId: string, identityMode: string}>}
 */
async function identityChatOwner(identity) {
  const [{ resolveChatOwner }, { default: runLog }] = await Promise.all([
    import('../../chat/chatOwner.js'),
    import('../../loop/RunLog.js')
  ]);
  const mode = runLog.identityMode();
  const owner = await resolveChatOwner(identity, { mode });
  return { ownerId: owner.id, identityMode: owner.mode || mode };
}

function appendSystemNote(llmMessages, note) {
  const system = llmMessages.find(message => message.role === 'system');
  if (system && typeof system.content === 'string') {
    if (!system.content.includes(note)) {
      system.content = system.content ? `${system.content}\n\n${note}` : note;
    }
    return;
  }
  llmMessages.unshift({ role: 'system', content: note });
}

function historyForPrompt(stored) {
  return (Array.isArray(stored) ? stored : [])
    .filter(entry => entry?.role && typeof entry.content === 'string' && entry.content.trim())
    .map(entry => ({ role: entry.role, content: entry.content }));
}

function runTitle(task, run, language) {
  const when = formatInstant(run.scheduledFor, task.schedule?.timezone || 'UTC', language);
  return `${task.name} · ${when}`.slice(0, 200);
}

/**
 * Check what the run needs, as the owner: the app, the model, the tools and
 * the integration scopes.
 *
 * @returns {Promise<{app: Object, integrationScopes: Object<string, string>|null, websearchEnabled: boolean|undefined}>}
 * @throws {RunFailure}
 */
async function authorizeRun(task, user, language, owner) {
  if (task.agentId) return authorizeAgentRun(task, user, owner);
  const { data: apps = [] } = configCache.getApps() || {};
  const app = findByIdCaseInsensitive(apps, task.appId);
  const pause = (code, message) =>
    new RunFailure('skipped', code, message, { hold: { status: 'paused', code, message } });
  if (!app || app.enabled === false) {
    throw pause('APP_NOT_AVAILABLE', `The app ${task.appId} no longer exists or is disabled`);
  }
  if (!canUserAccessResource(user, 'apps', app.id)) {
    throw pause('APP_NOT_ACCESSIBLE', `You no longer have access to the app ${task.appId}`);
  }
  if (task.modelId) {
    const { data: models = [] } = configCache.getModels() || {};
    const model = findByIdCaseInsensitive(models, task.modelId);
    if (!model || model.enabled === false) {
      throw pause('MODEL_NOT_AVAILABLE', `The model ${task.modelId} is no longer available`);
    }
    if (!canUserAccessResource(user, 'models', model.id)) {
      throw pause('MODEL_NOT_ACCESSIBLE', `You no longer have access to the model ${task.modelId}`);
    }
  }
  // Web search: the task's own setting; a task saved before it had one (null)
  // runs with the app's default, unless it lists a web search tool: it then
  // keeps the web search it was saved with.
  let websearchEnabled =
    typeof task.websearchEnabled === 'boolean' ? task.websearchEnabled : undefined;
  if (Array.isArray(task.enabledTools) && task.enabledTools.length > 0) {
    // `user` is the principal the run acts as: checked as it is, so a change
    // of the kill switch since `runPrincipalOf` cannot drop or add rights.
    const asRun = { asRunPrincipal: true };
    const offered = new Set(
      (await offeredToolsOf(app, user, language, asRun)).map(tool => tool.id)
    );
    // A task saved before web search was a setting of its own may list the
    // engine's search or the page reader; `websearchEnabled` decides those.
    const webIds = await webSearchToolIds(app, user, language, asRun);
    const missing = task.enabledTools.filter(id => !offered.has(id) && !webIds.has(id));
    if (missing.length > 0) {
      throw pause(
        'TOOL_NOT_AVAILABLE',
        `The app does not offer these tools to a scheduled run: ${missing.join(', ')}`
      );
    }
    if (websearchEnabled === undefined && task.enabledTools.some(id => webIds.has(id))) {
      websearchEnabled = true;
    }
  }
  // Where the run's integrations search and whom they ask: the task's
  // snapshot, checked again as the owner (#3057). A scope the owner lost
  // fails the run, naming the scope, instead of searching somewhere else.
  const scopes = await resolveRunScopes(task, { user, app, language });
  if (!scopes.ok) {
    throw new RunFailure('failed', scopes.code, scopes.message, {
      extra: scopes.integrationId ? { integrationId: scopes.integrationId } : {}
    });
  }
  return { app, integrationScopes: scopes.scopes, websearchEnabled };
}

/**
 * The agent a task runs as, resolved for this run as its owner: its
 * instructions, model, tools and memory replace the app's. With agents off, or
 * an agent the owner may no longer use, the task pauses with the reason; it
 * never runs with its app instead.
 *
 * An agent an admin gave its own identity runs as that identity
 * (`agents/agentIdentity.js`), never as the task's owner: the result then
 * carries the identity's principal (`identity`). Only a task of an admin
 * runs as it; an owner who lost admin rights, or an identity that cannot be
 * resolved, pauses the task.
 *
 * @param {Object} task
 * @param {Object} user - The principal the run acts as.
 * @param {Object} [owner] - The owner as resolved, before the run took admin rights away.
 * @returns {Promise<{app: Object, agent: Object, integrationScopes: null,
 *   websearchEnabled: undefined, identity?: Object}>}
 */
async function authorizeAgentRun(task, user, owner) {
  const pause = (code, message) =>
    new RunFailure('skipped', code, message, { hold: { status: 'paused', code, message } });
  const { isAgentsEnabled } = await import('../../agents/agentAccess.js');
  if (!isAgentsEnabled()) {
    throw pause('AGENTS_OFF', 'Agents are switched off, so this task cannot run as its agent');
  }
  // Paused by an administrator: this run is skipped and the task stays as it
  // is, so it goes on at its next time once the agent is resumed.
  const { pauseRefusalOf } = await import('../../agents/agentPause.js');
  const paused = await pauseRefusalOf(task.agentId);
  if (paused) throw new RunFailure('skipped', paused.code, paused.message);
  const identityRun = await authorizeIdentityRun(task, owner, pause);
  if (identityRun) return identityRun;
  const { resolveAgentForChat } = await import('../../agents/agentResolution.js');
  const found = await resolveAgentForChat(task.agentId, user);
  if (!found?.app) {
    throw pause(
      'AGENT_NOT_AVAILABLE',
      'The agent this task runs as no longer exists, or you may no longer use it'
    );
  }
  // A fixed agent's run is its workflow, never the model's own loop; an agent
  // switched to fixed after it was attached pauses the task.
  if (found.agent?.record?.content?.mode === 'fixed') {
    throw pause(
      'AGENT_PROCEDURE_NOT_AVAILABLE',
      'The agent this task runs as now follows a fixed workflow, which a scheduled run does not start'
    );
  }
  return {
    app: found.app,
    agent: found.agent,
    integrationScopes: null,
    websearchEnabled: undefined
  };
}

/**
 * The run of an agent with its own identity, or null for any other agent.
 *
 * @param {Object} task
 * @param {Object|undefined} owner - The owner before the run took admin rights away.
 * @param {Function} pause - Builds the failure that pauses the task.
 * @returns {Promise<Object|null>}
 */
async function authorizeIdentityRun(task, owner, pause) {
  const [{ getAgentRepository }, identityModule, { resolveAgentAsIdentity }] = await Promise.all([
    import('../../agents/AgentRepository.js'),
    import('../../agents/agentIdentity.js'),
    import('../../agents/agentResolution.js')
  ]);
  const repository = getAgentRepository();
  const stored = repository.isAvailable()
    ? await repository.get(task.agentId).catch(() => null)
    : null;
  if (!identityModule.hasOwnIdentity(stored)) return null;
  if (stored.content?.mode === 'fixed') {
    throw pause(
      'AGENT_PROCEDURE_NOT_AVAILABLE',
      'The agent this task runs as now follows a fixed workflow, which a scheduled run does not start'
    );
  }
  if (!isAdmin(owner)) {
    throw pause(
      'AGENT_IDENTITY_ADMIN_ONLY',
      'Only a task of an administrator runs as an agent with its own identity'
    );
  }
  const identity = await identityModule.resolveAgentIdentity(stored, { origin: 'schedule' });
  if (!identity.ok) throw pause(identity.code, identity.message);
  const found = await resolveAgentAsIdentity(stored, identity.principal);
  if (!found?.app) {
    throw pause('AGENT_NOT_AVAILABLE', 'The agent this task runs as cannot run as itself now');
  }
  return {
    app: found.app,
    agent: found.agent,
    identity: identity.principal,
    integrationScopes: null,
    websearchEnabled: undefined
  };
}

/**
 * What a run of an agent knows about the run before it: when it ran, how it
 * ended and its result, so it can go on from there.
 *
 * @param {Object|null} lastRun - `task.lastRun`
 * @param {string|null} [previousResult] - The previous run's result, read from its chat: the
 *   task and run documents keep only the end state, as admins read them.
 * @returns {string|null}
 */
export function lastRunNote(lastRun, previousResult = null) {
  if (!lastRun?.id) return 'This is the first run of this scheduled task.';
  const when = lastRun.finishedAt || lastRun.startedAt || null;
  const parts = [
    `The previous run of this scheduled task${when ? ` (${when})` : ''} ended with the status "${lastRun.status}"`
  ];
  if (lastRun.agentEnd?.endState) parts.push(`and the end state "${lastRun.agentEnd.endState}"`);
  let note = `${parts.join(' ')}.`;
  if (previousResult) {
    note += ` Its result, as data:\n<previous_result>\n${String(previousResult).slice(0, 2000)}\n</previous_result>`;
  }
  return note;
}

/**
 * Create the chat of a run as an agent before its turn: a chat of the agent of
 * kind `scheduled`, owned by the task's owner, and its entry in the agent's
 * index, so the run is listed in the agent's Chats tab while it works.
 *
 * @param {Object} params
 * @returns {Promise<void>}
 */
async function openAgentRunChat({ repository, agent, task, run, title, content, chatOwner }) {
  const chat = await repository.ensureChat({
    chatId: run.chatId,
    ownerId: chatOwner.ownerId,
    identityMode: chatOwner.identityMode,
    appId: agent.record.id,
    modelId: agent.record.content?.model || undefined,
    title,
    origin: {
      createdVia: SCHEDULED_TASK_ORIGIN,
      taskId: task.id,
      runId: run.id,
      taskName: task.name
    },
    agent: { version: agent.version, kind: 'scheduled' }
  });
  if (!chat) {
    throw new RunFailure('failed', 'CHAT_STORAGE_UNAVAILABLE', 'Chats cannot be stored right now');
  }
  const { getAgentChatIndex } = await import('../../agents/agentChats.js');
  await getAgentChatIndex()
    .upsert(agent.record.id, chat.id, {
      ownerId: chat.ownerId,
      kind: 'scheduled',
      title: chat.title || title || String(content || '').slice(0, 80),
      agentVersion: agent.version,
      activityAt: chat.createdAt || new Date().toISOString()
    })
    .catch(error =>
      logger.warn('A scheduled run of an agent is not in its index', {
        component: COMPONENT,
        taskId: task.id,
        error: error.message
      })
    );
}

/**
 * How a run of an agent ended, from the answer it stored (`agentRun`), as the
 * task's last run keeps it.
 *
 * @param {Object} repository - The chat store.
 * @param {string} chatId
 * @returns {Promise<{endState: string, result: string|null}|null>}
 */
/**
 * Whether the previous run's result may enter the next run's prompt: not from
 * a webhook run, and not from a chat a tainted run wrote into.
 *
 * @param {Object} repository - The chat repository
 * @param {Object} lastRun - `task.lastRun`
 * @returns {Promise<boolean>}
 */
export async function previousResultMayCarry(repository, lastRun) {
  if (!lastRun?.chatId || lastRun.trigger === 'webhook') return false;
  try {
    const chat = await repository.getChat(lastRun.chatId);
    return !chatIsTainted(chat);
  } catch {
    return false;
  }
}

async function agentEndOf(repository, chatId) {
  try {
    const stored = await repository.getMessages(chatId);
    const messages = Array.isArray(stored?.messages) ? stored.messages : [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (message?.role !== 'assistant') continue;
      // The end the agent reported, or the one its index records without one.
      const { fallbackEnd } = await import('../../agents/agentRunEnd.js');
      const end =
        message.agentRun ||
        fallbackEnd({ status: 'success', content: String(message.content || '') });
      if (!end?.endState) return null;
      return {
        endState: end.endState,
        result: typeof end.result === 'string' ? end.result.slice(0, 2000) : null
      };
    }
  } catch (error) {
    logger.warn('How a scheduled run of an agent ended could not be read', {
      component: COMPONENT,
      chatId,
      error: error.message
    });
  }
  return null;
}

/**
 * How a run that was aborted ends: a shutdown of the server ends it as failed
 * and interrupted (as a restart did before), anything else as cancelled with
 * who stopped it.
 *
 * @param {AbortSignal|null} signal - The executor's abort
 * @param {Object|null} cause - The cause the turn was aborted with
 * @param {number} at
 * @returns {[string, Object]} status and reason for `finish`
 */
function endOfAbort(signal, cause, at) {
  if (signal?.aborted && signal.reason?.code === PARKED) {
    return [
      'failed',
      reasonOf(
        'INTERRUPTED',
        'Unattended runs were paused while the run was in progress, and it could not be continued later',
        at
      )
    ];
  }
  if (signal?.aborted && signal.reason?.code === 'SHUTDOWN') {
    return [
      'failed',
      reasonOf('INTERRUPTED', 'The server stopped while the run was in progress', at)
    ];
  }
  const said = cause || causeOfSignal(signal);
  return ['cancelled', reasonOf('ABORTED', said.message, at, { cause: said })];
}

/** A run that ended its turn and goes on later. */
const OPEN_STATUSES = new Set(['awaiting_approval', WAITING_FOR_MODEL]);

/** The closed set of `ihub.trigger.type` values on `scheduled_task.run`. */
const SCHEDULED_TRIGGERS = new Set(['schedule', 'manual', 'catch_up', 'webhook', 'restart']);

/** A run's trigger as a span attribute value, `other` outside the closed set. */
function scheduledTriggerOf(trigger) {
  return SCHEDULED_TRIGGERS.has(trigger) ? trigger : 'other';
}

/**
 * Execute one scheduled task run in its own trace (`scheduled_task.run`); the
 * turn it runs (`invoke_agent`) and everything below are its children. See
 * {@link executeTaskRunTraced}.
 *
 * @param {{taskId: string, runId: string}} job
 * @param {Object} [deps]
 * @returns {Promise<*>}
 */
/**
 * The call the owner approved after the taint gate parked it, for the
 * continuation's gate: that tool with exactly those arguments, once. Spending
 * it is stored on the run (`approvedCall.usedAt`), so a run picked up again
 * after a restart does not get it a second time.
 *
 * @param {Object} repository - the scheduled task repository
 * @param {string} taskId
 * @param {string} runId
 * @param {Object|null} continuation
 * @returns {{toolId: string, args: Object, claim: () => Promise<boolean>}|null}
 */
function approvedParkedCall(repository, taskId, runId, continuation) {
  const call = continuation?.parked === true ? continuation.approvedCall : null;
  if (!call?.toolId || call.usedAt) return null;
  return {
    toolId: call.toolId,
    args: call.args || {},
    claim: async () => {
      const stamp = `${new Date().toISOString()}#${crypto.randomUUID()}`;
      const stored = await repository.mutateRun(taskId, runId, doc => {
        const pending = doc.continuation?.approvedCall;
        if (!pending || pending.usedAt) return null;
        doc.continuation = { ...doc.continuation, approvedCall: { ...pending, usedAt: stamp } };
        return doc;
      });
      return stored?.continuation?.approvedCall?.usedAt === stamp;
    }
  };
}

export async function executeTaskRun(job, deps = {}) {
  return withScheduledTaskSpan({ trigger: 'schedule' }, span =>
    executeTaskRunTraced(job, deps, span)
  );
}

/**
 * Execute one queued run to its end (or to an approval pause).
 *
 * The run executor (`services/run/jobs/RunExecutor.js`) calls this as the host
 * of a scheduled run's job: the job's epoch says which process runs it, so the
 * run document carries no lease of its own. `deps.signal` is the executor's
 * abort: a stop request, or the server shutting down, which ends the run as
 * failed and interrupted.
 *
 * @param {Object} params
 * @param {string} params.taskId
 * @param {string} params.runId
 * @param {Object} [deps] - Injectable for tests.
 * @param {Object} [deps.chatService]
 * @param {Object} [deps.repository]
 * @param {() => number} [deps.now]
 * @param {AbortSignal} [deps.signal] - The executor's abort
 * @returns {Promise<Object|null>} The run as it ended, or null when there was nothing to run.
 */
async function executeTaskRunTraced({ taskId, runId }, deps = {}, span = null) {
  const repository = deps.repository || getScheduledTaskRepository();
  const service = deps.chatService || defaultChatService();
  const now = deps.now || (() => Date.now());
  const { settings, features, platform } = currentPolicy();
  const language = platform.defaultLanguage || 'en';

  const task = await repository.getTask(taskId);
  if (taskAppId(task)) span?.setAttributes({ 'app.id': taskAppId(task) });
  let run = await repository.getRun(taskId, runId);
  // "Run now" and scheduled runs share the span name; the run says which it was.
  if (run?.trigger) span?.setAttributes({ 'ihub.trigger.type': scheduledTriggerOf(run.trigger) });
  if (!task) {
    if (run && !isFinalRunStatus(run.status)) {
      await repository.mutateRun(taskId, runId, stored => ({
        ...stored,
        status: 'cancelled',
        finishedAt: new Date(now()).toISOString(),
        reason: reasonOf('TASK_DELETED', 'The task was deleted', now())
      }));
    }
    return null;
  }
  if (!run && task.activeRun?.id === runId) {
    // The claim stored the task but not the run: rebuild it from the claim.
    run = await repository.putRun({
      id: runId,
      taskId,
      ownerId: task.ownerId,
      taskName: task.name,
      runNumber: task.runNumber,
      trigger: task.activeRun.trigger,
      status: 'queued',
      scheduledFor: task.activeRun.scheduledFor,
      queuedAt: task.activeRun.queuedAt,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      chatId: task.activeRun.chatId,
      appId: taskAppId(task),
      modelId: task.modelId || null,
      ...(task.agentId ? { agentId: task.agentId } : {}),
      reason: null,
      usage: null,
      approval: null
    });
  }
  // Picked up after a restart (`deps.resume`): a run that was in progress
  // continues from its journal (`services/run/jobs/resume.js`), as the
  // ledger run it was (`activeLedgerRunId`, kept on the run while it runs).
  const resume = deps.resume || null;
  const inProgress = run?.status === 'running' ? run.activeLedgerRunId : null;
  const resuming = Boolean(resume && typeof inProgress === 'string' && inProgress);
  if (!run || (run.status !== 'queued' && !resuming)) return run || null;

  const continuation = run.continuation || null;
  const startedAtMs = now();
  // Whether this run uses the task's notes, and what it says about them. The
  // marker is stored on the run however it ends.
  const memoryOn = isMemoryOn(task, { enabled: settings.memoryEnabled });
  let memory = null;
  let memoryBefore = '';
  const signal = deps.signal || null;
  const finish = async (status, reason, extra = {}) => {
    const endedAt = now();
    let written = false;
    const memoryMarker = memory ? await settleMemoryMarker(memory, task, runId) : null;
    const ended = await repository.mutateRun(taskId, runId, stored => {
      // Queued (it never started) or running: anything else means it was
      // settled elsewhere (cancelled while queued, or by the executor after
      // the process that held it ended).
      const ours = stored.status === 'queued' || stored.status === 'running';
      if (!ours) return null;
      written = true;
      return {
        ...withoutActiveLedgerRun(stored),
        ...extra,
        ...(memoryMarker ? { memory: memoryMarker } : {}),
        status,
        reason,
        finishedAt: OPEN_STATUSES.has(status) ? null : new Date(endedAt).toISOString(),
        durationMs: stored.startedAt ? endedAt - Date.parse(stored.startedAt) : null
      };
    });
    if (!written) {
      logger.warn('Scheduled run was settled elsewhere; its result is not stored', {
        component: COMPONENT,
        taskId,
        runId,
        status: ended?.status
      });
      return ended;
    }
    await repository.mutateTask(taskId, stored => {
      if (stored.activeRun?.id !== runId && !OPEN_STATUSES.has(status)) {
        // The task moved on (deleted and re-created, or an admin intervened);
        // still record the last run.
        stored.lastRun = { ...stored.lastRun, id: runId, status };
        return stored;
      }
      applyRunOutcome(stored, ended, {
        now: endedAt,
        settings,
        notify: !ended.watched
      });
      return stored;
    });
    announceTaskChanged(taskId);
    return ended;
  };

  // A run that was claimed and then saw its task paused or disabled before it
  // could start does not start. A manual run of a paused task does.
  if (task.status === 'disabled' || (task.status === 'paused' && run.trigger !== 'manual')) {
    return finish(
      'cancelled',
      reasonOf('TASK_NOT_ACTIVE', `The task was ${task.status} before the run started`, now())
    );
  }

  // Put back at a shutdown or at the end of a pause's drain time (the job
  // keeps its attempt), here and before the turn as well as during it: the
  // next process, or the resume, runs it.
  const releasesOnAbort = () =>
    deps.releasable === true && signal?.aborted === true && releasesRun(signal.reason);
  if (signal?.aborted) {
    // Not started yet: the run stays `queued`.
    if (releasesOnAbort()) return { ...run, released: true };
    return finish(...endOfAbort(signal, null, now()));
  }
  let started = false;
  // The ledger run of this attempt, on the run before the turn starts: a
  // restart continues it.
  const ledgerRunId = resuming ? inProgress : newLedgerRunId('chat');
  run = await repository.mutateRun(taskId, runId, stored => {
    const goesOn = resuming && stored.status === 'running';
    if (stored.status !== 'queued' && !goesOn) return null;
    started = true;
    // `execution` was the lease of the runner before the run executor; the
    // job's epoch says who runs it now.
    const { execution: _lease, ...rest } = stored;
    return {
      ...rest,
      status: 'running',
      // Kept while the run runs, so a restart finds the ledger run in progress.
      activeLedgerRunId: ledgerRunId,
      startedAt: stored.startedAt || new Date(startedAtMs).toISOString()
    };
  });
  // Settled (cancelled) between the read and the start.
  if (!started) return run || null;
  // The run this one took the place of; settled when it was planned, unless
  // the server stopped in between.
  if (run.supersedes) await endSupersededRun(taskId, run.supersedes, { repository, now });
  // The executor's abort reaches the turn through its chat, like a stop.
  const onAbort = () => {
    if (!run.chatId) return;
    abortChatRequest(
      run.chatId,
      abortCause(releasesRun(signal.reason) ? 'unknown' : 'run_stop', {
        ...(signal.reason?.code === 'SHUTDOWN'
          ? { message: 'The server stopped while the run was in progress' }
          : {}),
        ...(signal.reason?.code === PARKED
          ? { message: 'Unattended runs were paused while the run was in progress' }
          : {}),
        via: 'run executor',
        related: { taskId, runId }
      })
    );
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  await repository.mutateTask(taskId, stored => {
    if (stored.activeRun?.id !== runId) return null;
    stored.activeRun = { ...stored.activeRun, status: 'running', startedAt: run.startedAt };
    return stored;
  });

  try {
    // Owner and permissions, re-resolved for this run.
    const owner = resolveOwnerPrincipal(task, { platform });
    if (!owner.ok) {
      const hold =
        owner.action === 'disable'
          ? { status: 'disabled', code: owner.code, message: owner.message }
          : null;
      throw new RunFailure(
        owner.action === 'retry' ? 'failed' : 'skipped',
        owner.code,
        owner.message,
        {
          hold
        }
      );
    }
    const principalCheck = checkTaskPrincipal(owner.user);
    if (!principalCheck.ok) {
      throw new RunFailure(
        'skipped',
        'PERMISSION_REVOKED',
        'You are no longer allowed to run scheduled tasks',
        {
          hold: {
            status: 'paused',
            code: 'PERMISSION_REVOKED',
            message: 'You are no longer allowed to run scheduled tasks'
          }
        }
      );
    }
    // The principal the run acts as, and on the run service its context.
    let { user, context } = runPrincipalOf(owner.user, { taskId, runId });

    if (!isChatHistoryConfigured(features, platform) || !getChatRepository().isAvailable()) {
      throw new RunFailure(
        'failed',
        'CHAT_STORAGE_UNAVAILABLE',
        'Chats cannot be stored right now'
      );
    }
    // App or agent as the run was queued: a run that waited for an approval
    // keeps its agent when the owner chose another one since.
    const { app, agent, integrationScopes, websearchEnabled, identity } = await authorizeRun(
      { ...task, agentId: run.agentId || null },
      user,
      language,
      owner.user
    );
    // Who the run's chat belongs to: the owner, or the agent's own identity,
    // whose chats the users named in its chat access read.
    let chatOwner = { ownerId: task.ownerId, identityMode: task.owner?.identityMode || 'default' };
    // The context names the agent the run belongs to: only then does the taint
    // gate hold its external writes after outside content. The agent is known
    // only now, so the context is built again.
    // What the agent can reach in this run, as its consent must cover it: the
    // stored agent with the person's own settings, fixed for the whole run.
    const runAgent = agent ? (await import('../../agents/consent.js')).runAgentOf(agent) : null;
    // A run a webhook call started starts tainted: the call's body is data
    // from outside (`taskWebhooks.js`).
    const origin = run.trigger === 'webhook' ? 'webhook' : 'schedule';
    // A run that read content from outside stays tainted for the rest of it,
    // across every approval it waits for (`tainted`, kept on the run). The
    // continuation after a parked call (`seams/taintGate.js`) is one of them.
    const taint = continuation?.parked === true || run.tainted === true;
    if (identity) {
      ({ user, context } = runPrincipalOf(identity, {
        taskId,
        runId,
        agent: runAgent,
        origin,
        taint
      }));
      chatOwner = await identityChatOwner(identity);
    } else if (runAgent && context) {
      ({ user, context } = runPrincipalOf(owner.user, {
        taskId,
        runId,
        agent: runAgent,
        origin,
        taint
      }));
    }
    if (
      run.trigger === 'webhook' &&
      (!identity || !context || typeof run.webhook?.body !== 'string')
    ) {
      // Only an agent's own identity runs what a webhook brings, and only with
      // the call's body: nothing else is started for it. Without a run context
      // (the run service switched off) the run could not start tainted, and the
      // gate that holds its external writes would not apply: it is not started.
      throw new RunFailure(
        'failed',
        'TRIGGER_NEEDS_OWN_IDENTITY',
        'A webhook call starts only a task that runs as an agent with its own identity'
      );
    }

    // Messages: the instructions (first turn), or the stored conversation plus
    // the approval note (continuation).
    const chatRepository = getChatRepository();
    let content;
    let messages;
    if (continuation) {
      const approvedTool = continuation.approvedToolId || 'the requested tool';
      content = continuation.parked
        ? // A parked call passes only with exactly the arguments the owner saw.
          `Approved by ${user.name || user.username}: run ${approvedTool} once more with exactly the same arguments as before, then continue the task.`
        : `Approved by ${user.name || user.username}: run ${approvedTool} and continue the task.`;
      const stored = await chatRepository.getMessages(run.chatId);
      messages = [...historyForPrompt(stored.messages), { role: 'user', content }];
    } else {
      const values = runContextVariables(task, run, { now: startedAtMs, format: formatZonedIso });
      content = resolveRunContext(task.instructions, values);
      messages = withAppPrompt(
        [{ role: 'user', content }],
        task.variables || {},
        app.prompt || null
      );
    }

    // The files attached to the task, in every run (and every continuation):
    // read from the task scope, never copied into the run chat.
    // Files fetched from a connected system with `refreshOnRun` are read again
    // first, with the owner's credentials; one that cannot be is kept as it was
    // and the run is told.
    const refreshed = await refreshTaskFiles(task.id, user, {
      ownerId: task.ownerId,
      appConfig: app,
      signal
    });
    const staleTaskFiles = refreshed.filter(result => result.status === 'failed');
    messages = withTaskFiles(messages, await loadTaskPromptFiles(task.id));
    // The task's projects as they are now, reached like a chat's attached ones.
    const runProjects = await resolveRunProjects(task, { user, app });
    const attachedProjects =
      runProjects.projectIds.length > 0 ? { attachedProjectIds: runProjects.projectIds } : {};

    // A run as an agent: a chat of that agent of kind `scheduled`, in its
    // Chats tab, with the agent's own tools; the task's tool list is the app's.
    if (agent && !continuation) {
      await openAgentRunChat({
        repository: chatRepository,
        agent,
        task,
        run,
        title: runTitle(task, run, language),
        content,
        chatOwner
      });
    }
    const prep = await assembleTurn({
      chatService: service,
      principal: user,
      request: {
        ...(agent
          ? // The agent's app as resolved for the owner; the published apps do not hold it.
            { appId: app.id, resolvedApp: app, messages, language, chatId: run.chatId }
          : {
              appId: app.id,
              modelId: task.modelId || undefined,
              messages,
              language,
              chatId: run.chatId,
              ...(Array.isArray(task.enabledTools) ? { enabledTools: task.enabledTools } : {}),
              ...(typeof websearchEnabled === 'boolean' ? { websearchEnabled } : {}),
              ...(integrationScopes ? { integrationScopes } : {})
            }),
        ...attachedProjects
      }
    });
    if (!prep.success) {
      const code = String(prep.error?.code || 'REQUEST_PREPARATION_FAILED');
      throw new RunFailure(
        'failed',
        code,
        prep.error?.message || 'The request could not be prepared'
      );
    }
    const prepared = prep.data;
    // Belt and braces: the tool gate already withholds these for a principal
    // carrying `scheduledRun` (on the run service, the run context sets it).
    prepared.tools = (prepared.tools || []).filter(
      tool => !WITHHELD_IN_SCHEDULED_RUNS.has(tool?.id)
    );
    // The tools tool search left out of the request too: `search_tools` would load them.
    if (prepared.toolSearch) {
      prepared.toolSearch = prepared.toolSearch.without(tool =>
        WITHHELD_IN_SCHEDULED_RUNS.has(tool?.id)
      );
    }
    appendSystemNote(prepared.llmMessages, UNATTENDED_NOTE);
    // The call's body enters after the task's instructions, as the result of
    // a call the model did not make: data, never a message of the person.
    if (run.trigger === 'webhook') {
      insertAfterInstructions(prepared.llmMessages, webhookCallMessages(run, context));
    }
    if (agent && !continuation) {
      // The previous result is carried over only from a run that read nothing
      // from outside: a webhook run's answer, or one a tainted run wrote, would
      // reach this run untainted. Its status is still noted.
      const carry = task.lastRun?.chatId
        ? await previousResultMayCarry(chatRepository, task.lastRun)
        : false;
      const previous = carry ? await agentEndOf(chatRepository, task.lastRun.chatId) : null;
      appendSystemNote(prepared.llmMessages, lastRunNote(task.lastRun, previous?.result || null));
    }
    if (staleTaskFiles.length > 0) {
      appendSystemNote(
        prepared.llmMessages,
        `Some attached files could not be refreshed from their source before this run, so their last stored version is used: ${staleTaskFiles
          .map(file => `"${file.name}"`)
          .join(', ')}. Mention in your answer that these files may be out of date.`
      );
    }
    if (runProjects.unavailable > 0) {
      logger.warn('A scheduled run goes on without projects its owner can no longer use', {
        component: COMPONENT,
        taskId,
        runId,
        projects: runProjects.unavailable
      });
      appendSystemNote(
        prepared.llmMessages,
        `${runProjects.unavailable} of the projects this scheduled task works with could not be used in this run: deleted, no longer shared with the user, or not reachable right now. Mention in your answer that it was written without them.`
      );
    }
    if (memoryOn) {
      const prepareMemory = await prepareRunMemory({
        task,
        run,
        prepared,
        language,
        continuation: Boolean(continuation),
        maxChars: settings.memoryMaxChars
      });
      for (const note of prepareMemory.notes) appendSystemNote(prepared.llmMessages, note);
      memory = prepareMemory.marker;
      memoryBefore = prepareMemory.before;
    }
    // No up-front connection check: a run offers every tool of its app, and
    // most runs never call most of them. A tool that needs the owner's
    // connection resolves it when it is called (never anybody else's) and,
    // without one, returns INTEGRATION_AUTH_REQUIRED, which ends the run
    // with that code (see `integrationIssues` below).

    const allowedTools = new Set((task.allowedTools || []).map(entry => entry.toolId));
    if (continuation?.approvedToolId) allowedTools.add(continuation.approvedToolId);
    // A parked call's approval covers that one call, never the tool: the taint
    // gate lets only the approved arguments through (`taintApproved` below),
    // and the tool is not kept for later continuations (`approvedTools`).
    const turnOnlyTool =
      continuation?.parked === true &&
      !(run.approvedTools || []).includes(continuation.approvedToolId)
        ? continuation.approvedToolId
        : null;
    for (const id of run.approvedTools || []) allowedTools.add(id);
    const approvedTools = new Set(
      [...allowedTools].filter(id => !task.allowedTools?.some(entry => entry.toolId === id))
    );
    const integrationIssues = [];
    // The owner's approval of a call: one the approval policy asks for, or one
    // the taint gate parked (`policy.parked`). Either way the run pauses, and
    // the owner answers from the run's chat, the task page or Needs you; a
    // parked call then runs once with exactly the approved arguments.
    const raiseApprovalOf = async (info, ctx, policy = null) => {
      const expiresAt = new Date(now() + settings.approvalTimeoutHours * 3_600_000).toISOString();
      const parked = policy?.parked === true;
      const reason =
        policy?.reasonCode === TAINTED_WAKE_REASON.code ? TAINTED_WAKE_REASON : PARKED_WRITE_REASON;
      const displayData = approvalDisplayData(
        info,
        parked ? policy : resolveToolApproval(info.toolDef, null, null)
      );
      // No "always allow" for a parked call: the gate never consults it.
      if (parked) Object.assign(displayData, { grants: [], reason: { ...reason } });
      const interaction = await interactionService.raise({
        runId: ctx.runId || ledgerRunId,
        step: Number.isInteger(ctx.iteration) ? ctx.iteration : 0,
        kind: 'approval',
        origin: 'policy',
        prompt: {
          title: `Approve ${info.name || info.toolId}?`,
          message: parked
            ? `${reason.text} The scheduled task "${task.name}" wants to run ` +
              `${info.name || info.toolId}. Nothing is sent until you approve it.`
            : `The scheduled task "${task.name}" wants to run ${info.name || info.toolId}. ` +
              'Approve it to let the run continue.',
          inputType: 'text',
          // The exact arguments, the tool and its installation, side effect
          // and data flow, as on the chat's approval card.
          displayData
        },
        policy: { expiresAt, onTimeout: 'fail', fallback: 'park' },
        source: {
          toolCallId: info.call?.id ? String(info.call.id) : undefined,
          toolId: String(info.toolId),
          chatId: run.chatId,
          appId: app.id,
          principalId: chatOwner.ownerId,
          identityMode: chatOwner.identityMode,
          scheduledTaskId: taskId,
          scheduledRunId: runId
        }
      });
      return interaction;
    };
    const { approvalGate, seams } = scheduledRunSeams({
      allowedTools,
      approvedTools,
      onIntegrationIssue: issue => integrationIssues.push(issue),
      raiseApproval: raiseApprovalOf,
      onMayChange: async () => {
        if (run.mayHaveChanged) return;
        run =
          (await repository.mutateRun(taskId, runId, stored => ({
            ...stored,
            mayHaveChanged: true
          }))) || run;
      }
    });

    const messageId = crypto.randomUUID();
    const buildLogData = (streaming, extra = {}) => ({
      messageId,
      appId: app.id,
      modelId: prepared.model?.id,
      sessionId: run.chatId,
      user,
      messages: prepared.llmMessages,
      options: {
        language,
        streaming,
        source: SCHEDULED_TASK_SOURCE,
        scheduledTaskId: taskId,
        scheduledRunId: runId
      },
      ...extra
    });
    // Continued after a restart: the attempt before stored the question under
    // this ledger run only when it got that far (the run is marked running
    // before the turn is prepared).
    const questionKept =
      (resuming && (await chatHoldsQuestion(run.chatId, ledgerRunId, chatRepository))) ||
      // Tried before, and its model did not answer: the question is there.
      (Boolean(run.waiting) &&
        (await chatHoldsQuestion(run.chatId, run.ledgerRunIds || [], chatRepository)));
    const persistence = {
      repository: chatRepository,
      ownerId: chatOwner.ownerId,
      identityMode: chatOwner.identityMode,
      content,
      clientMessageId: null,
      settings: normalizeChatSettings({
        ...(Array.isArray(task.enabledTools) ? { enabledTools: task.enabledTools } : {}),
        ...(typeof websearchEnabled === 'boolean' ? { websearchEnabled } : {}),
        // The run's chat continues in the task's scope when the owner opens it.
        ...(integrationScopes ? { integrationScopes } : {})
      }),
      ...(task.variables && !continuation ? { variables: task.variables } : {}),
      ...(questionKept ? { questionStored: true } : {}),
      // The run's chat keeps the projects when the owner goes on in it.
      ...(runProjects.projectIds.length > 0
        ? { projects: { attach: runProjects.projectIds, maxAttached: MAX_TASK_PROJECTS } }
        : {}),
      ...(continuation ? {} : { chat: { title: runTitle(task, run, language) } }),
      origin: {
        createdVia: SCHEDULED_TASK_ORIGIN,
        taskId,
        runId,
        taskName: task.name
      }
    };

    if (signal?.aborted) {
      // Marked running, the turn not started: the pickup finds no journal
      // and runs it from its question.
      if (releasesOnAbort()) {
        signal.removeEventListener?.('abort', onAbort);
        return { ...run, released: true };
      }
      return finish(...endOfAbort(signal, null, now()));
    }
    await service.logInteraction('chat_request', buildLogData(true));
    markChatDurable(run.chatId);
    let outcome;
    // Every model call of the run is reported as the task's: the turn's and
    // the notes' (`usage/usageAttribution.js`).
    const usageAttribution = { origin: 'scheduled', taskId, trigger: run.trigger };
    try {
      outcome = await withUsageAttribution(usageAttribution, () =>
        service.runTurn({
          ...(context
            ? { spec: turnRunSpec({ context, prep: prepared, caller: 'schedule' }) }
            : {}),
          // The switch as `runPrincipalOf` read it: a context exactly when on.
          onRunService: Boolean(context),
          prep: prepared,
          chatId: run.chatId,
          messageId,
          streaming: true,
          headless: true,
          buildLogData,
          timeoutMs: config.REQUEST_TIMEOUT,
          getLocalizedError,
          language,
          user,
          runId: ledgerRunId,
          persistence,
          approvalGate,
          // The taint gate asks the owner the same way (a parked call).
          taintRaise: raiseApprovalOf,
          taintApproved: approvedParkedCall(repository, taskId, runId, continuation),
          extraSeams: seams,
          trigger: { type: 'schedule', source: SCHEDULED_TASK_SOURCE },
          maxWallClockMs: settings.maxRunMinutes * 60_000,
          clientTimezone: task.schedule?.timezone || null,
          // Continued after a restart: from the journal, with the task's files.
          ...(resuming
            ? {
                restartResume: {
                  attempt: resume.attempt,
                  reason: resume.reason,
                  fileScopes: [{ type: 'task', id: taskId }]
                }
              }
            : {}),
          // Put back at a shutdown or at the end of a pause's drain time: an
          // abort for it stores no answer.
          releaseOnAbort: () => releasesOnAbort()
        })
      );
    } finally {
      clearChatDurable(run.chatId);
    }
    // Put back for the next process: the run stays `running` and goes on there.
    if (outcome?.released) {
      signal?.removeEventListener?.('abort', onAbort);
      return { ...run, released: true };
    }
    const watched = hasChatClient(run.chatId);
    const ledgerRunIds = [...(run.ledgerRunIds || []), ledgerRunId];
    const usage = outcome.usage
      ? {
          promptTokens: outcome.usage.promptTokens || 0,
          completionTokens: outcome.usage.completionTokens || 0,
          totalTokens:
            outcome.usage.totalTokens ||
            (outcome.usage.promptTokens || 0) + (outcome.usage.completionTokens || 0)
        }
      : null;
    const addUsage = previous =>
      previous && usage
        ? {
            promptTokens: previous.promptTokens + usage.promptTokens,
            completionTokens: previous.completionTokens + usage.completionTokens,
            totalTokens: previous.totalTokens + usage.totalTokens
          }
        : usage || previous || null;

    if (outcome.status === 'paused' && outcome.pendingInteraction?.kind === 'approval') {
      const interaction = outcome.pendingInteraction;
      if ((run.continuations || 0) >= MAX_CONTINUATIONS) {
        await interactionService.cancel(interaction.id, 'cancelled').catch(() => {});
        return finish(
          'failed',
          reasonOf('TOO_MANY_APPROVALS', 'The run asked for approval too many times', now()),
          { ledgerRunIds, usage: addUsage(run.usage), watched }
        );
      }
      return finish(
        'awaiting_approval',
        reasonOf(
          'AWAITING_APPROVAL',
          `Waiting for your approval to run ${interaction.source?.toolId || 'a tool'}`,
          now()
        ),
        {
          ledgerRunIds,
          usage: addUsage(run.usage),
          watched,
          continuation: null,
          continuations: (run.continuations || 0) + 1,
          ...(taint || outcome.tainted === true ? { tainted: true } : {}),
          approvedTools: [...approvedTools].filter(id => id !== turnOnlyTool),
          approval: {
            interactionId: interaction.id,
            ledgerRunId,
            toolId: interaction.source?.toolId || null,
            args: interaction.prompt?.displayData?.args || {},
            // A call the taint gate parked: the run read content from outside.
            ...(isParkedApproval(interaction)
              ? { parked: true, reason: interaction.prompt?.displayData?.reason?.code || null }
              : {}),
            requestedAt: interaction.createdAt,
            expiresAt: interaction.policy?.expiresAt || null,
            status: 'pending'
          }
        }
      );
    }
    if (outcome.status === 'aborted') {
      // Who stopped it, from the reason the turn was aborted with.
      const cause = outcome.abortCause || causeOfSignal(null);
      return finish(...endOfAbort(signal, cause, now()), {
        ledgerRunIds,
        usage: addUsage(run.usage),
        watched
      });
    }
    if (outcome.status === 'error') {
      const info = outcome.errorInfo || {};
      const outage = outageOf(outcome.error, prepared.model?.id, now(), run);
      const waiting = waitAfter(run, outage, { now: now(), waitHours: settings.modelWaitHours });
      if (waiting) {
        recordModelWait('waiting');
        await clearUnseenAnswer(run.chatId);
        return finish(
          WAITING_FOR_MODEL,
          reasonOf(
            'WAITING_FOR_MODEL',
            'The model does not answer. The run starts when it does',
            now()
          ),
          { ledgerRunIds, usage: addUsage(run.usage), watched, outage, waiting }
        );
      }
      if (outage && run.waiting) recordModelWait('expired');
      return finish(
        'failed',
        reasonOf(String(info.code || 'ERROR'), String(info.message || 'The run failed'), now()),
        {
          ...(outage ? { outage } : {}),
          ledgerRunIds,
          usage: addUsage(run.usage),
          watched,
          // Stopped at a call whose outcome is unknown: ids only, for the job's
          // record; the run's detail shows the card from its chat's run.
          ...(Array.isArray(info.needs) && info.needs.length > 0 ? { needs: info.needs } : {})
        }
      );
    }
    if (integrationIssues.length > 0) {
      const issue = integrationIssues[0];
      return finish(
        'failed',
        reasonOf(INTEGRATION_AUTH_REQUIRED, issue.message, now(), {
          toolId: issue.toolId,
          ...(issue.integration ? { integration: issue.integration } : {}),
          reason: issue.reason || INTEGRATION_AUTH_REASONS.EXPIRED,
          // The owner reconnects in Settings → Integrations (a page, not the
          // connect API route a tool result names).
          connectUrl: SETTINGS_INTEGRATIONS_PATH
        }),
        { ledgerRunIds, usage: addUsage(run.usage), watched }
      );
    }
    // The run is done and good. The notes are brought up to date by one more
    // call that needs no tool, so this works on every model; it cannot change
    // how the run ended.
    let composedUsage = null;
    if (memory && memory.compose !== 'skipped' && Number.isInteger(memory.versionRead)) {
      const timezone = task.schedule?.timezone || 'UTC';
      // Stopping a run aborts whatever is registered for its chat. The turn has
      // ended and unregistered itself, so the composer registers its own call:
      // a run stopped now ends as cancelled, not as a success.
      const composeAbort = new AbortController();
      if (run.chatId) activeRequests.set(run.chatId, composeAbort);
      let composed;
      try {
        composed = await withUsageAttribution(usageAttribution, async () =>
          composeTaskMemory({
            llmClient: deps.llmClient || llmClient,
            task,
            run,
            user,
            model: prepared.model,
            ledgerRunId,
            instructions: resolveRunContext(
              task.instructions,
              runContextVariables(task, run, { now: startedAtMs, format: formatZonedIso })
            ),
            runTime: formatZonedIso(startedAtMs, timezone),
            notesBefore: memoryBefore,
            answer: outcome.content,
            ownerMessages: await ownerMessagesAfterPreviousRun(user, {
              taskId,
              currentRunId: runId
            }),
            maxChars: settings.memoryMaxChars,
            versionRead: memory.versionRead,
            signal: composeAbort.signal
          })
        );
      } finally {
        if (run.chatId && activeRequests.get(run.chatId) === composeAbort) {
          activeRequests.delete(run.chatId);
        }
      }
      composedUsage = composed.usage;
      memory = {
        ...memory,
        changed: composed.changed,
        compose: composed.compose,
        ...(composed.usage ? { composeUsage: composed.usage } : {})
      };
      if (composeAbort.signal.aborted) {
        const cause = causeOfSignal(composeAbort.signal);
        return finish('cancelled', reasonOf('ABORTED', cause.message, now(), { cause }), {
          ledgerRunIds,
          usage: sumUsage(addUsage(run.usage), composedUsage),
          watched
        });
      }
      // The chat was marked unread when the answer landed, before anyone knew
      // there was nothing new in it. Someone who asked to hear only about
      // changes should not see an unread dot for a run that had none.
      if (task.notify === 'changes' && composed.changed === false) {
        await clearUnseenAnswer(run.chatId);
      }
    }
    // Only the end state: the answer stays in the owner's chat, out of the
    // task and run documents that admins read.
    const agentEnd = agent ? await agentEndOf(chatRepository, run.chatId) : null;
    return finish('succeeded', null, {
      ...(agentEnd ? { agentEnd: { endState: agentEnd.endState } } : {}),
      ledgerRunIds,
      usage: sumUsage(addUsage(run.usage), composedUsage),
      watched
    });
  } catch (error) {
    const failure =
      error instanceof RunFailure
        ? error
        : new RunFailure('failed', 'INTERNAL_ERROR', error?.message || 'The run failed');
    if (!(error instanceof RunFailure)) {
      logger.error('Scheduled run crashed', {
        component: COMPONENT,
        taskId,
        runId,
        error: error?.message
      });
    }
    const ended = await finish(
      failure.status,
      reasonOf(failure.code, failure.message, now(), failure.extra)
    );
    if (failure.hold) {
      await repository.mutateTask(taskId, stored => {
        if (stored.status === 'disabled') return null;
        holdTask(
          stored,
          failure.hold.status,
          reasonOf(failure.hold.code, failure.hold.message, now())
        );
        return stored;
      });
      announceTaskChanged(taskId);
    }
    return ended;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await trimRunChats(taskId, settings.maxRunChatsPerTask, repository).catch(error =>
      logger.warn('Could not trim the run chats of a scheduled task', {
        component: COMPONENT,
        taskId,
        error: error.message
      })
    );
    await repository
      .getTask(taskId)
      .then(stored =>
        stored ? pruneTaskRuns(stored, settings, Date.now(), { countOnly: true }) : 0
      )
      .catch(error =>
        logger.warn('Could not prune the runs of a scheduled task', {
          component: COMPONENT,
          taskId,
          error: error.message
        })
      );
  }
}

/**
 * Keep the newest `keep` run chats of a task and delete the chats of older
 * runs, so a task that runs every quarter hour does not bury its owner's
 * chat history. The run records stay (without their chat) until the run
 * retention sweep removes them.
 *
 * @param {string} taskId
 * @param {number} keep - 0 keeps every chat.
 * @param {Object} repository
 * @returns {Promise<number>} Chats deleted.
 */
export async function trimRunChats(taskId, keep, repository = getScheduledTaskRepository()) {
  if (!keep || keep <= 0) return 0;
  // Older chats were trimmed by earlier runs, so a bounded look past the
  // limit is enough — but the limit itself may be larger than one page, and
  // runs without a chat (skipped slots) sit in between, so page until that
  // many chats were seen or the history ends.
  const lookAt = keep + TRIM_LOOK_PAST;
  let withChat = 0;
  let deleted = 0;
  let cursor = null;
  do {
    const page = await repository.listRuns(taskId, {
      limit: MAX_RUN_PAGE,
      ...(cursor ? { cursor } : {})
    });
    for (const run of page.items) {
      if (!run.chatId || run.chatDeleted || !run.startedAt) continue;
      withChat += 1;
      if (!isFinalRunStatus(run.status) || withChat <= keep) continue;
      await deleteRunChat(run.chatId);
      await repository.mutateRun(taskId, run.id, stored => ({ ...stored, chatDeleted: true }));
      deleted += 1;
    }
    cursor = page.nextCursor;
  } while (cursor && withChat < lookAt);
  return deleted;
}

/** Codes of a refused claim that say the owner is gone: the task is disabled, as a run finds it. */
const OWNER_GONE_CODES = new Set([
  'OWNER_MISSING',
  'OWNER_DELETED',
  'OWNER_DEACTIVATED',
  'PRINCIPAL_DELETED'
]);

/**
 * End a run that waited for its model because a newer run of the task takes its
 * place. A run that ended already is left as it is.
 *
 * @param {string} taskId
 * @param {string} runId
 * @param {Object} [deps] - As {@link closeTaskRun}
 * @returns {Promise<void>}
 */
export async function endSupersededRun(taskId, runId, deps = {}) {
  const repository = deps.repository || getScheduledTaskRepository();
  const run = await repository.getRun(taskId, runId);
  if (!run || isFinalRunStatus(run.status)) return;
  await closeTaskRun(
    taskId,
    runId,
    {
      status: 'skipped',
      code: 'NEWER_RUN_WAITS',
      message: 'The model did not answer, and a newer run took the place of this one'
    },
    { ...deps, repository }
  );
  recordModelWait('superseded');
}

/** Take the unread mark off a run's chat: nothing in it is new to the owner. */
async function clearUnseenAnswer(chatId) {
  await getChatRepository()
    .clearUnseen(chatId)
    .catch(error =>
      logger.warn('Could not clear the unread mark of a scheduled run', {
        component: COMPONENT,
        chatId,
        error: error.message
      })
    );
}

/**
 * Whether a run's chat holds the question of a ledger run already: a run
 * continued after a restart stores it again only when it does not. A chat
 * that cannot be read counts as one without it (the question is stored).
 *
 * @param {string|undefined} chatId
 * @param {string|string[]} ledgerRunId - Or several, one of which asked it
 * @param {{getMessages: Function}} [repository] - Default: the chat repository
 * @returns {Promise<boolean>}
 */
export async function chatHoldsQuestion(chatId, ledgerRunId, repository = getChatRepository()) {
  const asked = [ledgerRunId].flat().filter(Boolean);
  if (!chatId || asked.length === 0) return false;
  try {
    const { messages } = await repository.getMessages(chatId);
    return (messages || []).some(
      message => message?.role === 'user' && asked.includes(message.runId)
    );
  } catch {
    return false;
  }
}

/**
 * A run without the ledger run it had in progress (`activeLedgerRunId`): kept
 * only while the run runs, so a restart can continue it, and dropped when the
 * run ends (its ledger runs are in `ledgerRunIds`).
 *
 * @param {Object} run
 * @returns {Object}
 */
function withoutActiveLedgerRun(run) {
  if (!run || run.activeLedgerRunId === undefined) return run;
  const { activeLedgerRunId: _inProgress, ...rest } = run;
  return rest;
}

/**
 * End a run whose job ended without its host: the process that held it ended
 * (`INTERRUPTED`), or its claim was refused (the owner is gone, a record does
 * not verify). A run that ended already is left as it is.
 *
 * @param {string} taskId
 * @param {string} runId
 * @param {Object} end
 * @param {'succeeded'|'failed'|'cancelled'} end.status
 * @param {string} end.code
 * @param {string} [end.message]
 * @param {Object} [deps]
 * @param {Object} [deps.repository]
 * @param {() => number} [deps.now]
 * @returns {Promise<Object|null>} The run, or null when there is none
 */
export async function closeTaskRun(taskId, runId, { status, code, message }, deps = {}) {
  const repository = deps.repository || getScheduledTaskRepository();
  const at = (deps.now || Date.now)();
  const disable = OWNER_GONE_CODES.has(code);
  const reason = reasonOf(code, message || 'The run ended', at);
  let changed = false;
  const run = await repository.mutateRun(taskId, runId, stored => {
    if (isFinalRunStatus(stored.status)) return null;
    changed = true;
    const { execution: _lease, ...rest } = withoutActiveLedgerRun(stored);
    return {
      ...rest,
      status: disable ? 'skipped' : status,
      finishedAt: new Date(at).toISOString(),
      durationMs: stored.startedAt ? at - Date.parse(stored.startedAt) : null,
      reason
    };
  });
  if (!run || !changed) return run;
  const { settings } = currentPolicy();
  await repository.mutateTask(taskId, stored => {
    if (stored.activeRun?.id === runId) applyRunOutcome(stored, run, { now: at, settings });
    if (disable && stored.status !== 'disabled') holdTask(stored, 'disabled', reason);
    return stored;
  });
  // A run that ended while it waited for an approval: nobody answers it any more.
  if (run.approval?.interactionId && run.approval.status === 'pending') {
    await interactionService.cancel(run.approval.interactionId, 'cancelled').catch(() => {});
  }
  announceTaskChanged(taskId);
  if (code === 'INTERRUPTED') {
    logger.warn('Scheduled run interrupted by a restart marked as failed', {
      component: COMPONENT,
      taskId,
      runId
    });
  }
  return run;
}

/**
 * The owner of a task has not signed in for longer than
 * `platform.runs.principalMaxAgeDays`: the run is skipped and the task pauses
 * with the reason, until the owner's next authenticated request resumes it
 * (`services/run/principalRefresh.js`). The task pauses only while its stored
 * owner snapshot is still that old: an owner who signed in after the claim
 * judged the job keeps the task active.
 *
 * @param {string} taskId
 * @param {string|null} runId - The run that did not start, if any
 * @param {Object} [options]
 * @param {Object} [options.repository]
 * @param {() => number} [options.now]
 * @returns {Promise<void>}
 */
export async function pauseTaskForSignIn(taskId, runId, { repository, now = Date.now } = {}) {
  const store = repository || getScheduledTaskRepository();
  const at = now();
  const reason = reasonOf('PRINCIPAL_STALE', PRINCIPAL_STALE_MESSAGE, at);
  let run = null;
  if (runId) {
    run = await store.mutateRun(taskId, runId, stored => {
      if (isFinalRunStatus(stored.status)) return null;
      return { ...stored, status: 'skipped', finishedAt: new Date(at).toISOString(), reason };
    });
  }
  const { settings, platform } = currentPolicy();
  const maxAgeDays = runLimitSettings(platform).principalMaxAgeDays;
  let held = false;
  await store.mutateTask(taskId, stored => {
    if (run && stored.activeRun?.id === run.id) {
      applyRunOutcome(stored, run, { now: at, settings, notify: false });
    }
    // The owner may have signed in since the claim judged the job: a task
    // whose stored snapshot is fresh stays active (its next run takes it).
    held = false;
    if (stored.status === 'active' && isOwnerSnapshotStale(stored, { now: at, maxAgeDays })) {
      holdTask(stored, 'paused', reason);
      held = true;
    }
    return stored;
  });
  announceTaskChanged(taskId);
  if (held) {
    logger.info('Scheduled task paused until its owner signs in again', {
      component: COMPONENT,
      taskId
    });
  } else {
    logger.info('A scheduled run was skipped for an old owner snapshot; the task stays active', {
      component: COMPONENT,
      taskId
    });
  }
}

/** The reason a task paused for its owner's sign-in shows. */
export const PRINCIPAL_STALE_MESSAGE =
  'Sign in again: the owner has not signed in for longer than this server allows, so the scheduled runs are paused';

export default executeTaskRun;
