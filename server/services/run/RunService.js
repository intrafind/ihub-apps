// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The run service: `run(spec, host)` runs one piece of model work on the
 * agent loop.
 *
 * A caller describes the run (`RunSpec`, built by {@link appRunSpec}): what
 * runs (an app), its frozen context (`RunContext.js`: who it acts as, where it
 * came from, its budget) and its inputs. The host (`hosts/HeadlessHost.js`)
 * says who watches it and receives what the run produces. The service checks
 * the context before anything runs, assembles the run (`assemble/fromApp.js`),
 * records it in the run ledger, takes its seams from `seamProfiles.build`
 * (approval first), runs the loop and hands the result to the host.
 *
 * What the service refuses, before the model is called, with the reason in
 * `error.code` and an entry in the audit log:
 *
 * - a spec without a run context built by `createRunContext`
 *   (`RUN_CONTEXT_INVALID`), and with it any principal without resolved
 *   permissions: no context can be built for one;
 * - an app the principal may not open (`APP_NOT_PERMITTED`), the same check
 *   the chat route applies (`canUserAccessResource`).
 *
 * Every tool call of the run goes through the tool runner with the run
 * context, granted exactly the tools the run offers its model (the app's
 * tools, the ones tool search can load, the web search fallback); the runner
 * refuses and audits any other.
 *
 * Two kinds of spec:
 *
 * - `app` ({@link appRunSpec}): an app run without a client, assembled here.
 *   Callers: an app called through the MCP gateway or by an A2A agent
 *   (`mcp/appInvoker.js`).
 * - `turn` ({@link turnRunSpec}): a chat turn the caller assembled
 *   (`assemble/fromApp.js`, `assembleTurn`): a person's chat
 *   (`chat/chatTurnStart.js`), a scheduled run
 *   (`scheduler/tasks/taskExecution.js`) and an app turn of the inference API
 *   (`inference/appTurn.js`, `/v1/chat/completions` and `/v1/responses`). The
 *   chat host (`hosts/ChatHost.js`) opens the turn (ledger, stored question,
 *   stream), calls {@link RunService#run} with the turn's loop inputs, and
 *   closes it with what the run returns.
 *
 * Every run runs inside the scope of its ids (`utils/runScope.js`): the log
 * lines and model-call spans written for it carry `runId`, `parentRunId`,
 * `kind`, `principalId`, `agentId`, `chatId` and `modelId`, and the gauge
 * `ihub.runs.active` counts it by kind and model while it runs. Its model
 * calls are recorded with where they came from (`usage/usageAttribution.js`):
 * `interactive` for a person's run, `scheduled` for a scheduled run,
 * `sub-agent` for a run nested in another; the agent and the scheduled task.
 *
 * @module services/run/RunService
 */

import { v4 as uuidv4 } from 'uuid';
import { startControllerRun } from './controllerRun.js';
import configCache from '../../configCache.js';
import { checkCallClearance } from '../routing/apiClearance.js';
import { buildFailoverPlan, failoverNeeds } from '../routing/failover.js';
import { routingModeFor } from '../routing/routingPolicy.js';
import logger from '../../utils/logger.js';
import { userLogFields } from '../../telemetry/identity.js';
import { canUserAccessResource } from '../../utils/authorization.js';
import {
  CHAT_MAX_TOOL_ROUNDS,
  chatCompactionModel,
  chatContextPolicies,
  chatToolPolicies
} from '../chat/chatTurnPolicies.js';
import { recordToolCall, registerRunObservers } from '../../telemetry/metrics.js';
import { withRunScope } from '../../utils/runScope.js';
import { usageAttributionOfRun, withUsageAttribution } from '../usage/usageAttribution.js';
import { markInteractiveTools } from '../loop/seams/index.js';
import defaultRunLog, { newRunId, isValidRunId } from '../loop/RunLog.js';
import { createPageReadGate, resolveMaxPageReads } from '../chat/pageReadLimit.js';
import { createTurnSkillLog } from '../chat/turnSkillLog.js';
import { recordTextOutput } from '../provenance/turnProvenance.js';
import {
  MAX_RUN_DEPTH,
  RunContextError,
  childRunContext,
  createRunContext,
  frameDelimiterOf,
  isRunContext,
  withToolGrant
} from './RunContext.js';
import { build as buildSeams } from './seamProfiles.js';
import { assembleFromApp } from './assemble/fromApp.js';
import { assembleFromBrief } from './assemble/fromBrief.js';
import {
  STEP_APP_ID,
  STEP_MODES,
  assembleFromStep,
  isStepApp,
  stepApp
} from './assemble/fromStep.js';
import { needsApproval, stricterMode } from '../../../shared/toolApproval.js';
import { startedDisplayOf, toolDisplayOf } from '../../utils/toolDisplay.js';
import { extractToolOutcome, extractToolSources } from '../sources/index.js';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import { withSegment } from '../loop/segmentScope.js';
import { applyParameterDefaults } from '../loop/toolArgs.js';
import { recordStepCall } from './stepCall.js';
import { StepHost } from './hosts/StepHost.js';
import { stepChatIdOf } from '../workflow/v2/runFiles.js';
import { newFrameDelimiter } from './assemble/dataFrame.js';
import { callToRun, callWithResult } from '../loop/loopResume.js';
import { approvalRefusalPayload } from '../chat/chatSeams.js';
import { mayWaiveApproval } from '../../utils/toolApproval.js';
import { auditAgentToolCall, auditRefusal, isTimeout } from './runAudit.js';
import { wrapUpAfterMs } from './limits.js';
import { isAbortError } from '../loop/contracts/errors.js';
import { agentRunRefusal } from '../agents/agentAccess.js';
import { AGENT_PAUSED, pauseRefusalOf } from '../agents/agentPause.js';
import { endToolSpan, endTurnSpan, startToolSpan, startTurnSpan } from '../../telemetry/traces.js';
import { currentClientChannel } from '../../telemetry/channel.js';

const COMPONENT = 'RunService';

/** Hard timeout of each model call of a run, unless its budget says otherwise. */
export const DEFAULT_MODEL_TIMEOUT_MS = 120_000;

/** Deadline of a whole run without a client, unless its budget says otherwise. */
export const DEFAULT_WALL_CLOCK_MS = 180_000;

/** Codes of a run the service refused before it started. */
export const RUN_REFUSAL_CODES = Object.freeze({
  /** The spec is not one the service runs. */
  SPEC_INVALID: 'RUN_SPEC_INVALID',
  /** The spec carries no run context built by `createRunContext`. */
  CONTEXT_INVALID: 'RUN_CONTEXT_INVALID',
  /** The host is not one the service runs on. */
  HOST_INVALID: 'RUN_HOST_INVALID',
  /** The principal may not open the app. */
  APP_NOT_PERMITTED: 'APP_NOT_PERMITTED',
  /** A sub-agent asked for a sub-agent of its own (`delegate`). */
  DELEGATION_DEPTH_EXCEEDED: 'DELEGATION_DEPTH_EXCEEDED',
  /** The run belongs to an agent and the principal may not use agents. */
  AGENTS_NOT_ALLOWED: 'AGENTS_NOT_ALLOWED',
  /** The run of an agent starts with nobody present, and the principal may not run unattended work. */
  AGENT_UNATTENDED_NOT_ALLOWED: 'AGENT_UNATTENDED_NOT_ALLOWED',
  /** The run belongs to an agent an administrator paused (`agents/agentPause.js`). */
  AGENT_PAUSED
});

let bypassLogged = false;

/**
 * Why the run of an agent may not start, or null: a run whose context names
 * an agent needs the permission `agents`, and, when nobody is present, the
 * permission for unattended work (`agents/agentAccess.js`). A run that
 * belongs to no agent is never refused here.
 *
 * "Nobody is present" is the run's origin, not `context.unattended`: a
 * personal API key is typed as a client, so its runs are unattended for
 * approvals, but the person behind it is the one who asked.
 *
 * The own identity of the run's agent (`agents/agentIdentity.js`) runs only
 * the scheduled tasks an admin attached to it: it is never present, and needs
 * no permission for unattended work of its own.
 *
 * @param {Readonly<Object>} context - The run context.
 * @param {Object} [options]
 * @param {Object} [options.featureConfig] - Saved feature flags, for tests.
 * @returns {null | {code: string, message: string}}
 */
export function refusalOfAgentRun(context, { featureConfig } = {}) {
  if (!context?.agentId) return null;
  const ownIdentity =
    context.principal?.agentIdentity?.agentId === context.agentId &&
    (context.origin === 'schedule' || context.origin === 'webhook');
  return agentRunRefusal(context.principal, {
    unattended: context.origin !== 'person' && !ownIdentity,
    featureConfig
  });
}

/**
 * Whether chat turns, scheduled runs and the app turns of the inference API
 * run on the run service: the internal kill switch
 * `platform.runs.chatOnRunService` (default on). It is read from the cached
 * platform config on every call, so a refresh of `platform.json` applies from
 * the next turn or run; each caller reads it once and keeps its answer for the
 * turn or run it starts. The documented way to change it is an edit and a
 * server restart. Off, a turn runs on the agent loop directly, as before it
 * moved onto the run service, and its callers keep the request's principal as
 * it is. Not in Admin → Features; removed one release after it shipped.
 *
 * @param {Object|null} [platform] - platform configuration (default: the cached one)
 * @returns {boolean}
 */
export function chatOnRunService(platform = configCache.getPlatform?.()) {
  const on = platform?.runs?.chatOnRunService !== false;
  if (!on && !bypassLogged) {
    bypassLogged = true;
    logger.warn(
      'Chat turns, scheduled runs and app turns of the inference API bypass the run service (platform.runs.chatOnRunService is false)',
      { component: COMPONENT }
    );
  }
  return on;
}

let chatJobsOffLogged = false;

/**
 * Whether the turn of a kept chat runs as a stored job that outlives its
 * request (#3777): the platform switch `platform.runs.chatJobs`. Absent means
 * on; only an explicit `false` turns it off, so a value an admin set is kept.
 * The kill switch wins: with `chatOnRunService: false` this is false, so the
 * rollback always lands on the tested v5.7.2 chat path, and that is logged
 * once. Off, a turn runs as an in-memory job of the process that took the
 * request.
 *
 * @param {Object|null} [platform] - platform configuration (default: the cached one)
 * @returns {boolean}
 */
export function chatJobs(platform = configCache.getPlatform?.()) {
  if (!chatOnRunService(platform)) {
    // Said only when an admin set it: the default needs no warning.
    if (platform?.runs?.chatJobs === true && !chatJobsOffLogged) {
      chatJobsOffLogged = true;
      logger.warn(
        'platform.runs.chatJobs is set, but chat turns do not run as jobs: platform.runs.chatOnRunService is false',
        { component: COMPONENT }
      );
    }
    return false;
  }
  return platform?.runs?.chatJobs !== false;
}

/**
 * Log at start how chat turns run: with the kill switch off, that `chatJobs`
 * resolves to false; with `chatJobs` on and the run ledger off, that the jobs
 * are not resumable.
 *
 * @param {Object} [options]
 * @param {Object} [options.platform]
 * @param {() => boolean} [options.ledgerOn] - Whether the run ledger records (`RunLog.isEnabled`)
 * @returns {{chatOnRunService: boolean, chatJobs: boolean, resumable: boolean}}
 */
export function logChatJobSwitches({ platform = configCache.getPlatform?.(), ledgerOn } = {}) {
  const onRunService = chatOnRunService(platform);
  const jobs = chatJobs(platform);
  const resumable = jobs && (typeof ledgerOn === 'function' ? ledgerOn() : false);
  if (!onRunService) {
    logger.info(
      'Chat turns run on the v5.7.2 path: platform.runs.chatOnRunService is false, so platform.runs.chatJobs is off',
      { component: COMPONENT }
    );
  } else if (jobs && !resumable) {
    logger.warn(
      'Chat turns run as jobs that are not resumable: the run ledger is off (platform.runs.chatJobs is on)',
      { component: COMPONENT }
    );
  } else {
    logger.info('Chat turns run as ' + (jobs ? 'stored jobs' : 'in-memory jobs'), {
      component: COMPONENT,
      chatJobs: jobs
    });
  }
  return { chatOnRunService: onRunService, chatJobs: jobs, resumable };
}

/** Who can answer the interactions of a turn's run (`seamProfiles.js`). */
const TURN_INTERACTIONS = Object.freeze(['none', 'person', 'owner']);

/** Runs in progress in this process, by kind and model: the gauge `ihub.runs.active`. */
const activeRuns = new Map();

/**
 * Count a run as active until the returned function is called (once).
 *
 * @param {string} kind
 * @param {string|null|undefined} model
 * @returns {() => void}
 */
export function trackActiveRun(kind, model) {
  const key = `${kind}\u0000${model || ''}`;
  const entry = activeRuns.get(key) || { kind, model: model || 'unknown', count: 0 };
  entry.count += 1;
  activeRuns.set(key, entry);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.count -= 1;
    if (entry.count <= 0) activeRuns.delete(key);
  };
}

/**
 * The runs in progress in this process: one entry per kind and model.
 *
 * @returns {Array<{kind: string, model: string, count: number}>}
 */
export function activeRunCounts() {
  return [...activeRuns.values()].map(entry => ({ ...entry }));
}

registerRunObservers({ getActiveRuns: activeRunCounts });

/**
 * The ids a run's log lines and spans carry (`utils/runScope.js`).
 *
 * @param {Object} params
 * @returns {Object}
 */
/**
 * Whether a run is a sub-agent of a chat turn: the turn checked the model for
 * the chat, and the level it holds (`routing/chatLevels.js`) covers the
 * sub-agent's calls, an expert's override included. A sub-agent of a workflow
 * or of an agent run has no such turn.
 */
function insideChatTurn(caller, chatId) {
  return caller === 'subagent' && typeof chatId === 'string' && !/^(workflow|agent):/.test(chatId);
}

/**
 * The clearance check of a run outside a chat turn (automatic model routing in
 * enforce mode): the policy and the models as configured when the call is made.
 *
 * @param {{principal: Object|null, app: Object}} params
 * @returns {function({model: Object, messages: Array}): (null|Object)}
 */
function clearanceCheckOf({ principal, app }) {
  return ({ model, messages }) =>
    checkCallClearance({
      policy: configCache.getModelRouting?.() || null,
      user: principal,
      app,
      appId: app?.id || null,
      model,
      models: configCache.getModels()?.data || [],
      messages
    });
}

/**
 * The failover plan of a sub-agent (#4670): when its model is busy or down
 * before it wrote anything, a model on that model's failover list takes over,
 * under the rules of a chat turn (`routing/failover.js`: never a model trusted
 * less, only one the person may use and the app allows). A sub-agent can ask
 * nobody, so the mode `ask` switches on its own, as for a run nobody started.
 *
 * None where failover is off for the app, and none in enforce mode: there the
 * chat turn holds a level the sub-agent does not know, and an approval never
 * extends to a backup.
 *
 * @param {Object} params
 * @returns {Object|null}
 */
function subAgentFailoverPlan({ app, principal, model, messages, tools, runId }) {
  let policy = null;
  let models = [];
  try {
    policy = configCache.getModelRouting?.() || null;
    models = configCache.getModels?.()?.data || [];
  } catch {
    return null;
  }
  if (routingModeFor(policy, app?.id || null) === 'enforce') return null;
  return buildFailoverPlan({
    policy,
    models,
    app,
    user: principal,
    model,
    needs: failoverNeeds({ messages, tools: Array.isArray(tools) && tools.length > 0 }),
    autoForChat: true,
    onSwitch: ({ to, reason }) => {
      logger.info('A sub-agent moved to another model', {
        component: 'RunService',
        runId,
        requestedModel: model?.id,
        model: to?.id,
        reason
      });
    }
  });
}

function runScopeOf({ runId, kind, context, chatId, model }) {
  return {
    runId,
    parentRunId: context?.parentRunId,
    kind,
    principalId: context?.principal?.id,
    agentId: context?.agentId,
    chatId,
    modelId: model?.id
  };
}

/**
 * Run `fn` inside the scopes of a run: its ids for the log lines and spans
 * (`utils/runScope.js`), and where its model calls came from for the usage
 * records (`usage/usageAttribution.js`: the origin, the agent and the
 * scheduled task of the run context, and the chat).
 *
 * @template T
 * @param {Object} ids - {@link runScopeOf}
 * @param {Readonly<Object>} run - the run context
 * @param {() => T} fn
 * @returns {T}
 */
function withRunScopes(ids, run, fn) {
  return withUsageAttribution({ ...usageAttributionOfRun(run), chatId: ids.chatId }, () =>
    withRunScope(ids, fn)
  );
}

/**
 * The spec of a chat turn: the run context and the request the caller
 * assembled (`assemble/fromApp.js`, `assembleTurn`). The chat host adds the
 * turn's own inputs (its run id, the messages after a continuation, its
 * budgets and abort signal) with {@link turnLoopSpec} when the turn reaches
 * its model.
 *
 * @param {Object} params
 * @param {Readonly<Object>} params.context - the run context (`createRunContext`)
 * @param {Object} params.prep - the assembled request (`prepareChatRequest().data`)
 * @param {'chat'|'schedule'|'inference'} [params.caller='chat'] - who asked, for the audit log
 * @returns {Readonly<Object>} the spec
 */
export function turnRunSpec({ context, prep, caller = 'chat' }) {
  return Object.freeze({
    kind: 'turn',
    context,
    prep,
    appId: prep?.app?.id ?? null,
    caller
  });
}

/**
 * A turn spec with the inputs of the turn's loop.
 *
 * @param {Readonly<Object>} spec - built by {@link turnRunSpec}
 * @param {Object} turn
 * @param {string} turn.runId - the turn's run id (minted, or the paused run it continues)
 * @param {string} turn.chatId
 * @param {string} turn.language
 * @param {Array<Object>} turn.messages - what the loop starts from
 * @param {Array<Object>} turn.tools - the tools offered to the model (`markInteractiveTools`)
 * @param {Object|null} [turn.resume] - the call(s) the loop runs first (approval, connect)
 * @param {string[]} [turn.archiveRunIds]
 * @param {boolean} [turn.persistChat] - The chat is stored: its compaction
 *   checkpoints are read and written (#3192).
 * @param {boolean} [turn.chatHistory] - false: the turn is sent without earlier turns,
 *   so the loop gives it nothing of their checkpoints.
 * @param {Object} turn.budgets - `policies.budgets`
 * @param {AbortSignal} turn.signal
 * @param {number} [turn.timeoutMs]
 * @param {Object} turn.refs - correlation ids of the ledger and telemetry
 * @returns {Readonly<Object>}
 */
export function turnLoopSpec(spec, turn) {
  return Object.freeze({ ...spec, runId: turn.runId, turn: Object.freeze({ ...turn }) });
}

/**
 * The spec of an app's run.
 *
 * @param {Object} params
 * @param {Readonly<Object>} params.context - the run context (`createRunContext`)
 * @param {string} params.appId
 * @param {Array<Object>} params.messages - the conversation; the last entry is the user's message
 * @param {Object} [params.variables] - app variables for the prompt template
 * @param {string} [params.modelId] - a model override
 * @param {string} [params.language='en']
 * @param {string} [params.chatId] - the chat the run belongs to; minted when left out
 * @param {AbortSignal} [params.signal]
 * @param {'subagent'|'mcp'|'a2a'} [params.caller='subagent'] - who asked, for logs and the audit log
 * @returns {Readonly<Object>} the spec
 */
export function appRunSpec({
  context,
  appId,
  messages = [],
  variables = {},
  modelId,
  language = 'en',
  chatId,
  signal,
  caller = 'subagent',
  includeUnpublished = false,
  promptTemplate = true
}) {
  return Object.freeze({
    kind: 'app',
    context,
    appId,
    messages: Array.isArray(messages) ? messages : [],
    variables: variables && typeof variables === 'object' ? variables : {},
    modelId,
    language,
    chatId: typeof chatId === 'string' && chatId ? chatId : null,
    signal,
    caller,
    includeUnpublished: includeUnpublished === true,
    promptTemplate: promptTemplate !== false
  });
}

/**
 * The tool ids a run may call: what it offers its model, the tools tool search
 * can load into it, and the search tool the loop falls back to when the
 * provider turns native web search down.
 *
 * The fallback is resolved here once, and the loop is handed the same tools
 * (`nativeWebSearchFallbackTools`): resolved again later, an `auto` engine
 * could pick another engine after an admin change, and the loop would offer
 * a tool the grant does not hold. `fallbackTools` is `undefined` when the run
 * asks for no native web search.
 *
 * @private
 * @returns {Promise<{ ids: string[], fallbackTools: Array|undefined }>}
 */
async function grantedToolIds({ tools, toolSearch, llmOptions, agentLoop, language, principal }) {
  const ids = new Set(tools.map(tool => tool?.id).filter(Boolean));
  for (const tool of toolSearch?.deferred || []) if (tool?.id) ids.add(tool.id);
  const directive = llmOptions?.nativeWebSearch;
  let fallbackTools;
  if (directive && typeof agentLoop?.resolveNativeWebSearchFallbackTools === 'function') {
    fallbackTools = [];
    try {
      const fallback = await agentLoop.resolveNativeWebSearchFallbackTools(directive, {
        app: llmOptions.appConfig,
        language,
        user: principal
      });
      fallbackTools = Array.isArray(fallback) ? fallback.filter(tool => tool?.id) : [];
      for (const tool of fallbackTools) ids.add(tool.id);
    } catch (error) {
      logger.warn('Could not resolve the web search fallback for the tool grant', {
        component: COMPONENT,
        error: error.message
      });
    }
  }
  return { ids: [...ids], fallbackTools };
}

/** The run service. One per process; collaborators are injectable for tests. */
/** An Action step's action that no installation the principal may use offers. */
export const ACTION_NOT_AVAILABLE = 'ACTION_NOT_AVAILABLE';

/**
 * The integration and the action of an Action step's `action`:
 * `integration:action` or `integration.action` (an installation id has no dot).
 *
 * @param {unknown} action
 * @returns {[string, string] | []}
 */
export function splitAction(action) {
  const match = /^([a-z0-9][a-z0-9_-]{0,63})[:.]([a-z0-9_][a-z0-9_.-]{0,127})$/i.exec(
    String(action ?? '')
  );
  return match ? [match[1], match[2]] : [];
}

/** The title an action shows, in the run's language. */
function toolTitleOf(tool, language) {
  const title = tool?.title ?? tool?.name;
  if (typeof title === 'string') return title === tool?.id ? null : title;
  if (title && typeof title === 'object') return title[language] ?? title.en ?? null;
  return null;
}

/** What a person sees of a call: the integration and the action, as a chat names it. */
function actionTitleOf(tool, language, fallback) {
  const shown = toolDisplayOf(tool);
  return (
    [shown.integration, shown.title || toolTitleOf(tool, language) || fallback]
      .filter(Boolean)
      .filter((part, index, parts) => parts.indexOf(part) === index)
      .join(': ') || fallback
  );
}

/** What the loop continues with after a person answered the call a step was held at. */
function resumeOfHeld({ state, approved }) {
  const { call, messages, sources, runIds } = state;
  return {
    messages,
    sources,
    runIds,
    pendingCalls: [
      approved === true
        ? callToRun(call)
        : callWithResult(call, approvalRefusalPayload('rejected', call.name))
    ]
  };
}

export class RunService {
  /**
   * @param {Object} [options]
   * @param {Object} [options.chatService] - prepares requests and keeps the run ledger
   *   (default: a `ChatService` of its own)
   * @param {Function} [options.toolsForApp] - `getToolsForApp(app, language, context)`
   *   (default: `services/tools/appTools.js`)
   */
  constructor({ chatService, toolsForApp, runLog = defaultRunLog } = {}) {
    this._chatService = chatService || null;
    this._toolsForApp = toolsForApp || null;
    // Where the steps of a workflow run record what they do.
    this._runLog = runLog;
  }

  /**
   * Start the controlling run of a new-engine workflow execution: one run id
   * (the execution id) and one ledger from its first event (`controllerRun.js`).
   *
   * @param {string} executionId
   * @param {Object|null} principal
   * @param {Object} [options] - See {@link startControllerRun}.
   * @returns {Promise<{runId: string}>}
   */
  startControllerRun(executionId, principal, options = {}) {
    return startControllerRun(executionId, principal, options);
  }

  /**
   * The chat service the runs prepare their requests with and keep their
   * ledger in: the one given, else one of its own. Loaded on demand: the chat
   * service's module loads the chat host, which loads this module, and this
   * module loads neither.
   *
   * @returns {Promise<import('../chat/ChatService.js').default>}
   */
  async chatServiceOf() {
    if (!this._chatService) {
      const { default: ChatService } = await import('../chat/ChatService.js');
      this._chatService ??= new ChatService();
    }
    return this._chatService;
  }

  /**
   * A refusal: logged, audited and handed to the host as a failed run.
   *
   * @private
   */
  _refuse({ host, runId, spec, code, message }) {
    const principal = isRunContext(spec?.context) ? spec.context.principal : null;
    logger.warn('Run refused', {
      component: COMPONENT,
      code,
      appId: spec?.appId || null,
      ...userLogFields(principal?.id),
      caller: spec?.caller || null
    });
    auditRefusal({
      principal,
      resource: 'app',
      resourceId: spec?.appId,
      code,
      origin: spec?.caller,
      runId,
      parentRunId: isRunContext(spec?.context) ? spec.context.parentRunId : null,
      summary: `Refused to run app ${spec?.appId || '(none)'}: ${message}`
    });
    const error = { code, message };
    return typeof host?.failed === 'function'
      ? host.failed({ runId, error })
      : { status: 'error', runId, error, finalMessage: null, toolCalls: [] };
  }

  /**
   * Run one piece of model work.
   *
   * @param {Readonly<Object>} spec - built by {@link appRunSpec}, or a chat turn's
   *   ({@link turnLoopSpec})
   * @param {{interactions?: string, seams?: Function, failed?: Function, completed?: Function}|null} host -
   *   who receives the run (`hosts/HeadlessHost.js`, the chat host's turn); anything else is
   *   refused
   * @returns {Promise<Object>} what the host makes of the run (`HeadlessHost.completed` /
   *   `failed`); a refusal is a failed run with `error.code` from {@link RUN_REFUSAL_CODES}
   */
  async run(spec, host) {
    // A chat turn already runs inside its span (`ChatService.runTurn`).
    if (spec?.kind === 'turn') return this._runTurn(spec, host);

    // The run's trace span (`invoke_agent {app.id}`, `ihub.turn.kind=subagent`).
    // A run for an MCP client or an A2A agent is that client's turn
    // (surface `api`, counted in `ihub.turns`); a run of any other caller is
    // part of the caller's turn and records no turn of its own.
    const principal = isRunContext(spec?.context) ? spec.context.principal : null;
    const ownTurn = spec?.caller === 'mcp' || spec?.caller === 'a2a';
    const span = startTurnSpan({
      appId: spec?.appId,
      chatId: spec?.chatId || undefined,
      userId: principal?.id,
      trigger: 'agent',
      streaming: false,
      kind: 'subagent',
      surface: ownTurn ? 'api' : 'agent',
      channel: currentClientChannel({ user: principal, platform: configCache.getPlatform?.() }),
      metrics: ownTurn
    });
    try {
      const result = await span.run(() => this._runTraced(spec, host));
      // A stopped run is returned as an error to its caller; the turn was aborted.
      endTurnSpan(span, result?.aborted ? { ...result, status: 'aborted' } : result);
      return result;
    } catch (error) {
      span.fail(error);
      throw error;
    } finally {
      span.end();
    }
  }

  /** @private */
  async _runTraced(spec, host) {
    // A sub-agent's id is derived from its parent's call (`delegation/childRun.js`).
    const runId =
      (spec?.kind === 'brief' || spec?.kind === 'step') && isValidRunId(spec.runId)
        ? spec.runId
        : newRunId('subagent');
    // Nobody answers a headless run; a sub-agent's questions go to its parent's
    // chat; a step's approvals go to the person its workflow acts for.
    const answeredBy =
      host?.interactions === 'none' ||
      (host?.interactions === 'parent' && spec?.kind === 'brief') ||
      (host?.interactions === 'owner' && spec?.kind === 'step');
    if (!host || !answeredBy || typeof host.seams !== 'function') {
      return this._refuse({
        host: null,
        runId,
        spec,
        code: RUN_REFUSAL_CODES.HOST_INVALID,
        message: 'The run has no host it can run on'
      });
    }
    const known =
      spec?.kind === 'app' ||
      ((spec?.kind === 'brief' || spec?.kind === 'step') && spec.assembled?.ok === true);
    if (!known || typeof spec.appId !== 'string' || !spec.appId) {
      return this._refuse({
        host,
        runId,
        spec,
        code: RUN_REFUSAL_CODES.SPEC_INVALID,
        message: 'The run names no app'
      });
    }
    if (!isRunContext(spec.context)) {
      return this._refuse({
        host,
        runId,
        spec,
        code: RUN_REFUSAL_CODES.CONTEXT_INVALID,
        message: 'The run has no context with a resolved principal'
      });
    }
    const agentRefusal = refusalOfAgentRun(spec.context);
    if (agentRefusal) return this._refuse({ host, runId, spec, ...agentRefusal });
    // A step belongs to a workflow that runs already, which a pause lets finish.
    if (spec.kind !== 'step') {
      const paused = await pauseRefusalOf(spec.context.agentId);
      if (paused) return this._refuse({ host, runId, spec, ...paused });
    }
    // A step runs as the step app, not as an app of the configuration: the
    // workflow it belongs to was checked when the person started it.
    // A sub-agent of a step runs as the step app too.
    const stepApp =
      spec.appId === STEP_APP_ID &&
      (spec.kind === 'step' || (spec.kind === 'brief' && spec.stepApp === true));
    if (!stepApp && !canUserAccessResource(spec.context.principal, 'apps', spec.appId)) {
      return this._refuse({
        host,
        runId,
        spec,
        code: RUN_REFUSAL_CODES.APP_NOT_PERMITTED,
        message: `You do not have permission to access app ${spec.appId}`
      });
    }
    try {
      return await this._runApp(spec, host, runId);
    } catch (error) {
      logger.error('Run failed', {
        component: COMPONENT,
        appId: spec.appId,
        runId,
        parentRunId: spec.context.parentRunId,
        error: error.message
      });
      return host.failed({ runId, error: { message: error.message } });
    }
  }

  /** @private */
  async _runApp(spec, host, runId) {
    const svc = await this.chatServiceOf();
    const { context, language } = spec;
    const principal = context.principal;
    const parentRunId = context.parentRunId;
    const chatId = spec.chatId || `agent:${parentRunId || 'no-run'}:${uuidv4().slice(0, 8)}`;
    const startedAt = Date.now();
    const buildLogData = (streaming, extra = {}) => ({
      appId: spec.appId,
      user: principal,
      userSessionId: chatId,
      sessionId: chatId,
      ...extra
    });

    // A sub-agent's run was assembled by `spawnChild`, before its context
    // could name the tools it may call.
    const assembled =
      spec.kind === 'brief' || spec.kind === 'step'
        ? spec.assembled
        : await assembleFromApp({
            chatService: svc,
            appId: spec.appId,
            messages: spec.messages,
            variables: spec.variables,
            modelId: spec.modelId,
            language,
            principal,
            chatId,
            includeUnpublished: spec.includeUnpublished,
            promptTemplate: spec.promptTemplate
          });
    if (!assembled.ok) return host.failed({ runId, error: assembled.error });
    const {
      app,
      model,
      llmMessages,
      tools = [],
      toolSearch = null,
      maxTokens,
      responseFormat,
      responseSchema,
      llmOptions = {},
      userFileData
    } = assembled.data;

    // The run may call what it offers its model, and nothing else.
    const grant = await grantedToolIds({
      tools,
      toolSearch,
      llmOptions,
      agentLoop: svc.agentLoop,
      language,
      principal
    });
    // A sub-agent keeps to the grant its context was built with (the
    // parent's tools it may use), whatever its assembly offers.
    const granted =
      spec.kind === 'brief'
        ? grant.ids.filter(id => (context.toolGrant || []).includes(id))
        : grant.ids;
    const run = withToolGrant(context, granted, { runId });

    // A segment is part of the controlling run, whose ledger run is open:
    // its events go there, and it starts and ends no run of its own.
    const segment = spec.kind === 'step' ? spec.segment || null : null;
    if (!segment) {
      await svc._startLedgerRun({
        runId,
        kind: 'subagent',
        user: principal,
        refs: { chatId, appId: app.id, ...(parentRunId ? { executionId: parentRunId } : {}) },
        model,
        language,
        parentRunId: parentRunId && isValidRunId(parentRunId) ? parentRunId : undefined
      });
    }

    // The caller of the run (`mcp`, `a2a`), for the runner's log and the audit
    // entry of a refused tool call.
    const origin = spec.caller || 'subagent';
    const platform = configCache.getPlatform?.() || null;
    const gates =
      host.interactions !== 'none' && typeof host.gates === 'function'
        ? host.gates({ app, platform })
        : {};
    const seams = buildSeams({
      interactions: host.interactions,
      host,
      bindings: {
        origin,
        chatId,
        app,
        principal,
        run,
        platform,
        ...gates,
        userFileData,
        buildLogData,
        logInteraction: svc.logInteraction,
        toolRunner: svc.toolRunner
      }
    });
    const pageReads = createPageReadGate(resolveMaxPageReads(app));
    const turnSkills = createTurnSkillLog();
    const budget = context.budget || {};
    // The gauge names the model as the inference metrics do: the id sent to
    // the provider, or the config id for a model without one.
    const release = trackActiveRun('subagent', model?.modelId || model?.id);
    const subAgentFailover =
      spec.kind === 'brief'
        ? subAgentFailoverPlan({
            app,
            principal,
            model,
            messages: llmMessages,
            tools,
            runId
          })
        : null;
    const result = await withRunScopes(
      runScopeOf({ runId, kind: 'subagent', context, chatId, model }),
      run,
      () =>
        svc.agentLoop.run({
          runId,
          kind: 'subagent',
          ...(segment ? { segment, purpose: 'workflow-step' } : {}),
          model,
          // A sub-agent whose model is busy or down moves to a backup (#4670).
          ...(subAgentFailover ? { failover: subAgentFailover } : {}),
          // A step goes on after its person answered: its own transcript, and the held call.
          messages: spec.resume?.messages ?? llmMessages,
          ...(spec.resume
            ? {
                resume: { pendingCalls: spec.resume.pendingCalls, sources: spec.resume.sources },
                archiveRunIds: spec.resume.runIds
              }
            : {}),
          tools: markInteractiveTools(tools),
          toolSearch,
          // The fallback the grant holds, not one resolved again later.
          ...(grant.fallbackTools ? { nativeWebSearchFallbackTools: grant.fallbackTools } : {}),
          toolExecution: 'server',
          policies: {
            budgets: {
              maxToolRounds: budget.maxToolRounds || CHAT_MAX_TOOL_ROUNDS,
              maxWallClockMs: budget.maxWallClockMs || DEFAULT_WALL_CLOCK_MS,
              // A step told nothing else still gets its wrap-up turn before the deadline.
              wrapUpAfterMs:
                budget.wrapUpAfterMs > 0
                  ? budget.wrapUpAfterMs
                  : wrapUpAfterMs(budget.maxWallClockMs || DEFAULT_WALL_CLOCK_MS),
              ...(budget.maxTokensPerRun > 0 ? { maxTokensPerRun: budget.maxTokensPerRun } : {})
            },
            // One call at a time unless the feature allows reads side by side and
            // the model does not opt out (`parallelToolCalls: false`).
            tools: chatToolPolicies({ app, model }),
            context: chatContextPolicies(model)
          },
          summaryModel: chatCompactionModel({ model, user: principal }),
          options: { maxTokens, responseFormat, responseSchema, ...llmOptions },
          language,
          signal: spec.signal,
          timeoutMs: budget.timeoutMs || DEFAULT_MODEL_TIMEOUT_MS,
          refs: { chatId, appId: app.id, userId: principal?.id, executionId: parentRunId },
          // Automatic model routing in enforce mode: each model call of a run
          // outside the chat checks what it sends. A sub-agent runs inside its
          // parent's chat turn, which that turn's check and level cover.
          ...(insideChatTurn(spec.caller, chatId)
            ? {}
            : { checkClearance: clearanceCheckOf({ principal, app }) }),
          // Seams read the run's context here; it is frozen.
          meta: { run },
          seams,
          executeTool: (call, { toolId, toolDef, args, signal, idempotencyKey }) =>
            svc.toolRunner.execute(call, {
              toolId,
              toolDef,
              args,
              signal,
              idempotencyKey,
              toolContext: {
                origin,
                // The approval seam above refuses or holds a gated call.
                approval: 'seam',
                run,
                principal,
                chatId,
                appConfig: app,
                language,
                // A caller over MCP or A2A picks no integration scopes; a
                // sub-agent has its parent's.
                integrationScopes: spec.integrationScopes || {},
                // A sub-agent searches inside the parent chat's attached search too.
                integrationSearches: spec.integrationSearches || {},
                // A sub-agent looks up the files and sources of its parent's chat.
                ...(spec.contextChatId ? { contextChatId: spec.contextChatId } : {}),
                turnSkills,
                // No chat whose tool selection a proposed scheduled task could copy.
                chatToolSelection: null,
                pageReads
              }
            })
        })
    ).finally(release);

    if (result.status === 'error' || result.status === 'aborted') {
      if (!segment) {
        svc._endLedgerRun(runId, {
          status: result.status,
          finishReason: result.finishReason,
          usage: result.usage,
          error: result.error,
          startedAt
        });
      }
      const failed = host.failed({
        runId,
        error: {
          message: result.error?.message || `App invocation ${result.status}`,
          code: result.error?.code,
          ...(result.error?.providerCode ? { providerCode: result.error.providerCode } : {}),
          ...(Number.isInteger(result.error?.status) ? { status: result.error.status } : {})
        }
      });
      return result.status === 'aborted' ? { ...failed, aborted: true } : failed;
    }
    // A step's call waits for its person: no answer yet.
    if (result.status === 'paused' && host.held) {
      if (!segment) {
        svc._endLedgerRun(runId, {
          status: 'paused',
          finishReason: result.finishReason,
          usage: result.usage,
          startedAt
        });
      }
      return host.paused({ runId, result });
    }
    // One place for MCP and A2A: the provenance of
    // the answer this run returns (null for an answer without text).
    const provenance = await recordTextOutput({
      text: result.content || '',
      finalText: result.answerText,
      model: { id: model.id },
      modelConfig: model,
      marking: result.marking?.text,
      user: principal
    });
    if (!segment) {
      svc._endLedgerRun(runId, {
        status: result.status,
        finishReason: result.finishReason,
        usage: result.usage,
        provenance,
        startedAt
      });
    }
    return host.completed({ runId, result, model, provenance });
  }

  /**
   * Run the model work of a workflow step on the controlling run of its
   * execution (#3772): the only way a step reaches a model or a tool.
   *
   * - `segment` (an Agent step): a segment of the controlling run. Its events
   *   go to that run's ledger under the segment id, and it reads the earlier
   *   segments the caller hands over (`transcript`). It may delegate within
   *   the workflow's level (`delegation`; `off` offers no `delegate`).
   * - `fresh` (an Agent step with a fresh context): a sub-agent of the
   *   controlling run, a run of its own with that run as parent. It reads
   *   nothing earlier and starts no sub-agent of its own.
   * - `structured` (Extract, the judge of Find documents): one answer without
   *   tools in the shape of `schema`, as a segment.
   *
   * The step acts for `principal`, with its permissions: the model is one
   * the principal may use, the tools are the step's that the principal may
   * use. A principal without resolved permissions is refused
   * (`RUN_CONTEXT_INVALID`). The step's own budget governs it (`budget`).
   *
   * @param {string} controllerRunId - The execution id.
   * @param {Object} params
   * @param {string} params.stepId
   * @param {Object} params.principal
   * @param {'person'|'schedule'|'webhook'} [params.origin='person'] - What started the workflow run
   * @param {boolean} [params.taint=false] - An earlier step of the run read content from outside
   * @param {string} [params.mode='segment'] - {@link STEP_MODES}
   * @param {string} params.instructions
   * @param {string} [params.system]
   * @param {Array<{instructions: string, text: string}>} [params.transcript]
   * @param {Object} [params.values] - Named values, framed as data.
   * @param {Array<{name: string, text: string}>} [params.documents] - Texts, framed as data.
   * @param {Object|null} [params.schema] - The answer's shape.
   * @param {string[]} [params.tools]
   * @param {boolean} [params.planTools] - A segment of a planned agent's run: it gets the plan tools
   * @param {string|null} [params.modelId]
   * @param {string} [params.delegation='normal']
   * @param {string} [params.segment] - The segment id (default `step:{stepId}`).
   * @param {string} [params.language='en']
   * @param {Object} [params.budget] - `{ maxToolRounds, maxWallClockMs, maxTokensPerRun, timeoutMs, maxTokens }`
   * @param {AbortSignal} [params.signal]
   * @param {boolean} [params.withoutAsking=false] - The person lets the run change other systems
   *   without asking.
   * @param {{state: Object, approved: boolean}|null} [params.resume] - Go on after the person
   *   answered: the `state` the segment ended with, and whether the held call may run.
   * @param {Object} [host] - Default a {@link StepHost}.
   * @returns {Promise<Object>} What the host makes of it: `{ status, text, sources, usage, … }`,
   *   with `tainted: true` when the segment read content from outside. A call that needs the
   *   person's approval ends it with `{ status: 'approval', title, args, parked, state,
   *   generatedFiles }`: nothing was called, and `resume` goes on from `state` (plain JSON).
   */
  async runSegment(
    controllerRunId,
    {
      stepId,
      principal,
      origin = 'person',
      taint = false,
      mode = STEP_MODES.SEGMENT,
      instructions,
      system,
      transcript = [],
      values = {},
      documents = [],
      schema = null,
      tools = [],
      skills = [],
      planTools = false,
      modelId = null,
      delegation = 'normal',
      segment,
      language = 'en',
      budget = {},
      signal,
      withoutAsking = false,
      resume = null
    } = {},
    givenHost = null
  ) {
    const held = resume?.state?.call ?? null;
    const host =
      givenHost ??
      new StepHost({
        withoutAsking,
        approvedCall: held && resume.approved === true ? { callId: held.id, args: held.args } : null
      });
    const fresh = mode === STEP_MODES.FRESH;
    const runId = fresh ? newRunId('subagent') : controllerRunId;
    const spec = {
      kind: 'step',
      appId: STEP_APP_ID,
      runId,
      chatId: stepChatIdOf(controllerRunId),
      caller: 'workflow'
    };
    if (!isValidRunId(controllerRunId) || !Object.values(STEP_MODES).includes(mode)) {
      return this._refuse({
        host,
        runId,
        spec,
        code: RUN_REFUSAL_CODES.SPEC_INVALID,
        message: 'The step names no run or no way to run'
      });
    }
    let context;
    try {
      context = createRunContext({
        principal,
        origin,
        runId,
        ...(fresh ? { parentRunId: controllerRunId, depth: 1 } : {}),
        workflowStep: true,
        // What the run read before this step, and the step before it waited, still counts.
        ...(taint || resume?.state?.tainted === true ? { taint: true } : {}),
        approvalRoute: 'owner',
        budget
      });
    } catch (error) {
      if (!(error instanceof RunContextError)) throw error;
      return this._refuse({
        host,
        runId,
        spec,
        code: RUN_REFUSAL_CODES.CONTEXT_INVALID,
        message: 'The step has no principal with resolved permissions'
      });
    }
    const svc = await this.chatServiceOf();
    const delimiter = resume?.state?.delimiter || newFrameDelimiter();
    const assembled = await assembleFromStep({
      chatService: svc,
      principal: context.principal,
      mode,
      instructions,
      system,
      transcript,
      values,
      documents,
      schema,
      tools,
      skills,
      // The plan tools go only to a segment of a planned run, never a sub-agent.
      planTools: planTools === true && mode === STEP_MODES.SEGMENT,
      modelId,
      delegation: fresh ? 'off' : delegation,
      maxTokens: budget.maxTokens,
      language,
      chatId: spec.chatId,
      delimiter
    });
    if (!assembled.ok) return host.failed({ runId, error: assembled.error });
    // The frames of the step's messages use the delimiter they were framed with.
    frameDelimiterOf(context, () => delimiter);
    const segmentId = segment || `step:${stepId}`;
    if (fresh) {
      // The step works in a run of its own: the controlling run says which.
      try {
        this._runLog.append(controllerRunId, RUN_LOG_EVENTS.SEGMENT_START, {
          segment: segmentId,
          stepId,
          purpose: 'workflow-step',
          childRunId: runId
        });
      } catch (error) {
        logger.warn('The run of a step was not recorded', {
          component: COMPONENT,
          runId,
          error: error?.name || 'Error'
        });
      }
    }
    const result = await withSegment({ runId: controllerRunId, segment: segmentId, stepId }, () =>
      this.run(
        Object.freeze({
          ...spec,
          context,
          assembled,
          language,
          signal,
          ...(held ? { resume: resumeOfHeld(resume) } : {}),
          ...(fresh ? {} : { segment: segmentId })
        }),
        host
      )
    );
    if (result?.status === 'approval') {
      const { held: waiting, toolDef, messages, sources, ...rest } = result;
      return {
        ...rest,
        title: actionTitleOf(toolDef, language, waiting.call.name),
        args: waiting.call.args,
        parked: waiting.parked,
        state: {
          call: waiting.call,
          messages,
          delimiter,
          tainted: context.taint === true,
          sources,
          runIds: [...(resume?.state?.runIds || []), runId].filter(
            (id, index, ids) => ids.indexOf(id) === index
          )
        }
      };
    }
    // Whether the segment read content from outside: the plan tools of a
    // later step read it (`agents/planTools.js`).
    return context.taint === true && result && typeof result === 'object'
      ? { ...result, tainted: true }
      : result;
  }

  /**
   * The tool an Action step's action is for this principal, with its title
   * and the run context of the call, or a refusal. Shared by
   * {@link RunService#runAction} and {@link RunService#actionApprovalOf}.
   * @private
   */
  async _resolveAction(controllerRunId, { stepId, principal, action, language, refused }) {
    const [key, actionName] = splitAction(action);
    if (!isValidRunId(controllerRunId) || !key || !actionName) {
      return refused(RUN_REFUSAL_CODES.SPEC_INVALID, 'The step names no run or no action');
    }
    let context;
    try {
      context = createRunContext({ principal, runId: controllerRunId });
    } catch (error) {
      if (!(error instanceof RunContextError)) throw error;
      return refused(
        RUN_REFUSAL_CODES.CONTEXT_INVALID,
        'The step has no principal with resolved permissions'
      );
    }
    // The tools an app binding only this action offers the principal, stamped
    // with their approval policy: no model is involved, so none is resolved.
    const app = stepApp({ tools: [`${key}:${actionName}`] });
    const toolsForApp = this._toolsForApp ?? (await import('../tools/appTools.js')).getToolsForApp;
    const offered = await toolsForApp(app, language, {
      user: context.principal,
      chatId: stepChatIdOf(controllerRunId),
      language,
      stepId
    });
    const tool = (offered || []).find(entry => entry?._integration?.action === actionName);
    if (!tool) {
      return refused(
        ACTION_NOT_AVAILABLE,
        `The action "${actionName}" of "${key}" is not installed or not available to this person`
      );
    }
    return { status: 'ok', tool, title: actionTitleOf(tool, language, actionName), context };
  }

  /**
   * Whether an Action step's action asks for a person before it is called,
   * without calling it: what a loop of a model-written plan reads to ask once
   * for all its items (`workflow/v2/loopApproval.js`). An action that is not
   * available asks nothing here; its call fails as it would.
   *
   * @param {string} controllerRunId - The execution id.
   * @param {Object} params
   * @param {string} params.stepId
   * @param {Object} params.principal
   * @param {string} params.action - `integration:action`.
   * @param {string} [params.language='en']
   * @returns {Promise<{needsApproval: boolean, title: string|null}>}
   */
  async actionApprovalOf(controllerRunId, { stepId, principal, action, language = 'en' } = {}) {
    const resolved = await this._resolveAction(controllerRunId, {
      stepId,
      principal,
      action,
      language,
      refused: (code, message) => ({ status: 'error', error: { code, message } })
    });
    if (resolved.status !== 'ok') return { needsApproval: false, title: null };
    return { needsApproval: needsApproval(resolved.tool), title: resolved.title };
  }

  /**
   * Call one action of an integration for a workflow step (#3774, the Action
   * step): no model, the step names the action and writes its arguments.
   *
   * The action is resolved like an Agent step's tools (`bindingsOf`): the
   * principal's grant of the installation applies, and the call runs through
   * the tool runner with the controlling run's context, so the grant is
   * checked again and what the action returns taints the run. The approval
   * policy of the action is the one a chat without an app would apply; when it
   * asks for a person and the step did not bring one (`approved`), nothing is
   * called and the answer is `{ status: 'approval' }`: the step asks its
   * person and calls again. `filled` holds the defaults of the arguments the
   * step left out: the person sees them, and the approved call brings them, so
   * a default that changed meanwhile does not change what was approved.
   *
   * @param {string} controllerRunId - The execution id.
   * @param {Object} params
   * @param {string} params.stepId
   * @param {Object} params.principal
   * @param {string} params.action - `integration:action`.
   * @param {Object} [params.args] - The arguments, written by the workflow.
   * @param {boolean} [params.approved=false] - A person approved this call.
   * @param {boolean} [params.withoutAsking=false] - The person lets the run change other systems
   *   without asking.
   * @param {boolean} [params.confirmWrites=false] - Ask before every call that is not a
   *   trusted read, whatever the action's policy (a workflow's test run).
   * @param {string} [params.language='en']
   * @param {string} [params.idempotencyKey] - The same for every attempt of the call.
   * @param {AbortSignal} [params.signal]
   * @returns {Promise<
   *   {status: 'ok', result: unknown, title: string, tainted?: true} |
   *   {status: 'approval', title: string, toolId: string, filled?: Object} |
   *   {status: 'error', error: {code: string, message: string}}
   * >}
   */
  async runAction(
    controllerRunId,
    {
      stepId,
      principal,
      action,
      args = {},
      approved = false,
      withoutAsking = false,
      confirmWrites = false,
      language = 'en',
      idempotencyKey,
      signal
    } = {}
  ) {
    const refused = (code, message) => {
      logger.warn('Action refused', {
        component: COMPONENT,
        code,
        ...userLogFields(principal?.id)
      });
      return { status: 'error', error: { code, message } };
    };
    const resolved = await this._resolveAction(controllerRunId, {
      stepId,
      principal,
      action,
      language,
      refused
    });
    if (resolved.status === 'error') return resolved;
    const { tool, title, context } = resolved;
    const policy = confirmWrites
      ? { ...tool, approval: stricterMode(tool.approval, 'writes') }
      : tool;
    const asks = needsApproval(policy);
    const waived = asks && withoutAsking && mayWaiveApproval(tool);
    if (!approved && asks && !waived) {
      const filled = Object.fromEntries(
        Object.entries(applyParameterDefaults({ ...args }, tool)).filter(
          ([key]) => args[key] === undefined
        )
      );
      return {
        status: 'approval',
        title,
        toolId: tool.id,
        ...(Object.keys(filled).length > 0 ? { filled } : {})
      };
    }
    let allowedBy = 'not_needed';
    if (approved) allowedBy = 'approved';
    else if (waived) allowedBy = 'without_asking';
    // The call may reach this one tool and nothing else.
    const run = withToolGrant(context, [tool.id]);
    const { toolRunner, ToolCallRefusedError } = await import('./ToolRunner.js');
    // The call is a tool call like one of a chat: `execute_tool` span, its
    // duration and the tool call counter, with the origin `integration`.
    const span = startToolSpan({ toolDef: tool, toolId: tool.id, origin: 'integration' });
    let failed = true;
    // Until the call returns, nobody knows whether it took effect.
    let change = 'unknown';
    // The run shows the call as a chat does.
    const endCall = recordStepCall(
      controllerRunId,
      { stepId, toolId: tool.id, display: startedDisplayOf(tool), args },
      this._runLog
    );
    try {
      const result = await toolRunner.execute(null, {
        toolId: tool.id,
        toolDef: tool,
        args,
        signal,
        ...(idempotencyKey ? { idempotencyKey } : {}),
        toolContext: {
          origin: 'workflow',
          // Approval was decided above: by the policy, or by the step's person.
          approval: 'caller',
          argsFrom: 'caller',
          principal: context.principal,
          language,
          run
        }
      });
      failed = Boolean(result && typeof result === 'object' && result.error === true);
      change = failed ? 'failed' : 'succeeded';
      const found = { toolId: tool.id, toolDef: tool, args, result, failed };
      endCall({
        result,
        ...(failed ? { error: { message: String(result.message || 'The action failed') } } : {}),
        ...extractToolOutcome(found),
        sources: extractToolSources(found)?.items
      });
      return { status: 'ok', result, title, ...(run.taint === true ? { tainted: true } : {}) };
    } catch (error) {
      if (error instanceof ToolCallRefusedError) change = 'refused';
      else if (change === 'unknown' && !isAbortError(error) && !isTimeout(error)) {
        change = 'failed';
      }
      endCall({ error });
      throw error;
    } finally {
      auditAgentToolCall({
        run,
        refs: { chatId: `workflow:${controllerRunId}` },
        toolDef: tool,
        toolId: tool.id,
        allowedBy: change === 'refused' ? null : allowedBy,
        result: change
      });
      const outcome = failed ? 'error' : 'results';
      endToolSpan(span, { origin: 'integration', outcome, failed });
      recordToolCall('integration', outcome);
    }
  }

  /**
   * Start a sub-agent of a run and wait for it (`delegation/childRun.js`).
   *
   * The child acts as the parent's principal, one level deeper
   * (`RunContext.childRunContext`); a parent that is itself a sub-agent is
   * refused with `DELEGATION_DEPTH_EXCEEDED`, whatever tool list it was given.
   * It is assembled from the brief (`assemble/fromBrief.js`): the parent's
   * app and model, a focused system prompt, and only the tools that the
   * parent may call and that are trusted reads. Its run is a `subagent` run
   * of the run ledger with the parent's run as `parentRunId`, on the host
   * given: headless (`interactions: 'none'`, nobody can answer it), or one
   * whose approvals and questions go to the parent's chat
   * (`interactions: 'parent'`, `delegation/childInteractions.js`). Nobody can
   * steer it.
   *
   * @param {Readonly<Object>} parent - the parent's run context, with its `runId` and `toolGrant`
   * @param {Object} params
   * @param {string} params.runId - the child's run id
   * @param {Object} params.app - the parent's app
   * @param {string} [params.modelId] - the parent's model
   * @param {Object} params.brief - `{ task, context?, files? }`
   * @param {string|null} [params.contextChatId] - the parent's chat, whose files and sources
   *   the child can look up
   * @param {string} params.chatId - the chat the child works in
   * @param {string} [params.language='en']
   * @param {string[]|null} [params.enabledTools] - the tools switched on in the parent's chat
   * @param {boolean} [params.websearchEnabled]
   * @param {Object} [params.integrationScopes] - the parent's
   * @param {Object} [params.integrationSearches] - the parent's
   * @param {Object} [params.budget] - `{ maxToolRounds, maxWallClockMs, maxTokensPerRun }`
   * @param {AbortSignal} [params.signal] - the parent's call: stopping it stops the child
   * @param {Object} host - a host with `interactions: 'none'` or `'parent'`
   * @returns {Promise<Object>} what the host makes of the run
   */
  async spawnChild(
    parent,
    {
      runId,
      app,
      modelId,
      brief,
      contextChatId = null,
      chatId,
      language = 'en',
      enabledTools,
      websearchEnabled,
      integrationScopes = {},
      integrationSearches = {},
      budget = {},
      signal
    },
    host
  ) {
    const spec = {
      kind: 'brief',
      appId: app?.id,
      runId,
      chatId,
      caller: 'subagent',
      ...(isStepApp(app) ? { stepApp: true } : {})
    };
    if (!isRunContext(parent)) {
      return this._refuse({
        host,
        runId,
        spec,
        code: RUN_REFUSAL_CODES.CONTEXT_INVALID,
        message: 'A sub-agent needs the run context of its parent'
      });
    }
    if (parent.depth + 1 > MAX_RUN_DEPTH) {
      return this._refuse({
        host,
        runId,
        spec: { ...spec, context: parent },
        code: RUN_REFUSAL_CODES.DELEGATION_DEPTH_EXCEEDED,
        message: 'A sub-agent cannot start a sub-agent of its own'
      });
    }
    const svc = await this.chatServiceOf();
    const delimiter = newFrameDelimiter();
    const assembled = await assembleFromBrief({
      chatService: svc,
      parent,
      app,
      modelId,
      brief,
      language,
      chatId,
      contextChatId,
      enabledTools,
      websearchEnabled,
      delimiter,
      // A sub-agent whose cards go to its parent's chat may ask the person.
      canAsk: host?.interactions === 'parent'
    });
    if (!assembled.ok) return host.failed({ runId, error: assembled.error });
    // Its cards say whether it only reads.
    if (host?.surface) host.surface.readsOnly = !assembled.changes;
    let context;
    try {
      context = childRunContext(parent, { toolGrant: assembled.toolIds, budget });
    } catch (error) {
      if (!(error instanceof RunContextError)) throw error;
      return this._refuse({
        host,
        runId,
        spec: { ...spec, context: parent },
        code: RUN_REFUSAL_CODES.DELEGATION_DEPTH_EXCEEDED,
        message: error.message
      });
    }
    // The frames of the child's run use the delimiter its brief was framed with.
    frameDelimiterOf(context, () => delimiter);
    return this.run(
      Object.freeze({
        ...spec,
        context,
        assembled,
        language,
        integrationScopes,
        integrationSearches,
        contextChatId,
        signal
      }),
      host
    );
  }

  /**
   * Run the model part of a chat turn (`hosts/ChatHost.js`): check the spec,
   * grant the run the tools it offers its model, build its seams from the
   * profile of who can answer (approval first, the host's after), run the loop
   * and hand the result to the host.
   *
   * A refusal (no context the run service built, a host it does not run on)
   * is audited and handed to the host as a failed run: the turn is told like
   * any other failed turn.
   *
   * @private
   * @param {Readonly<Object>} spec - {@link turnLoopSpec}
   * @param {Object} host - the turn: `interactions`, `principal`, `buildLogData`,
   *   `interactionBindings`, `structuredOutput`, `projectionSeams`, `seams`, `meta`,
   *   `channel`, `failover` (the failover plan, or null), `toolContext(info)`,
   *   `completed`, `failed`
   * @returns {Promise<Object>}
   */
  async _runTurn(spec, host) {
    const runId = spec.runId;
    const refuse = (code, message) => this._refuse({ host, runId, spec, code, message });
    if (
      !host ||
      !TURN_INTERACTIONS.includes(host.interactions) ||
      typeof host.completed !== 'function' ||
      typeof host.failed !== 'function'
    ) {
      return refuse(RUN_REFUSAL_CODES.HOST_INVALID, 'The run has no host it can run on');
    }
    if (!spec.prep?.app || !spec.prep?.model || !spec.turn || !isValidRunId(runId)) {
      return refuse(RUN_REFUSAL_CODES.SPEC_INVALID, 'The turn names no app, model or run');
    }
    if (!isRunContext(spec.context)) {
      return refuse(
        RUN_REFUSAL_CODES.CONTEXT_INVALID,
        'The run has no context with a resolved principal'
      );
    }
    const agentRefusal = refusalOfAgentRun(spec.context);
    if (agentRefusal) return refuse(agentRefusal.code, agentRefusal.message);
    // Asked again after `chatTurnStart`: the agent may be paused meanwhile.
    const paused = await pauseRefusalOf(spec.context.agentId);
    if (paused) return refuse(paused.code, paused.message);
    // The app was checked by the caller, with the same rule (the chat route's
    // `chatAuthRequired`, `authorizeRun` of a scheduled run, the inference API's
    // target resolution), before the question was stored.
    const svc = await this.chatServiceOf();
    const { context, prep, turn } = spec;
    const { app, model, toolSearch = null, llmOptions = {}, userFileData } = prep;
    const integrationScopes = prep.integrationScopes || {};
    // The identity the tools run as: the run's principal (the request's own
    // object for a person's chat; the tool runner holds it to the context's).
    const principal = host.principal ?? context.principal;

    // The run may call what it offers its model, and nothing else.
    const grant = await grantedToolIds({
      tools: turn.tools,
      toolSearch,
      llmOptions,
      agentLoop: svc.agentLoop,
      language: turn.language,
      principal
    });
    const run = withToolGrant(context, grant.ids, { runId });
    const seams = buildSeams({
      interactions: host.interactions,
      structuredOutput: host.structuredOutput || null,
      host,
      bindings: {
        chatId: turn.chatId,
        app,
        principal,
        run,
        platform: configCache.getPlatform?.() || null,
        userFileData,
        integrationScopes,
        buildLogData: host.buildLogData,
        logInteraction: svc.logInteraction,
        toolRunner: svc.toolRunner,
        language: turn.language,
        // Who asked (`chat`, `schedule`, `inference`): the runner logs it and
        // audits a refused passthrough call under it.
        origin: spec.caller || 'chat',
        ...host.interactionBindings
      }
    });
    const release = trackActiveRun('chat', model.modelId || model.id);
    try {
      const result = await withRunScopes(
        runScopeOf({ runId, kind: 'chat', context, chatId: turn.chatId, model }),
        run,
        () =>
          svc.agentLoop.run({
            runId,
            kind: 'chat',
            model,
            messages: turn.messages,
            ...(turn.resume ? { resume: turn.resume } : {}),
            tools: turn.tools,
            toolSearch,
            // The fallback the grant holds, not one resolved again later.
            ...(grant.fallbackTools ? { nativeWebSearchFallbackTools: grant.fallbackTools } : {}),
            toolExecution: 'server',
            policies: {
              budgets: turn.budgets,
              // Chat tools have side effects: one call at a time, except the
              // trusted reads of a step when the feature is on.
              tools: chatToolPolicies({ app, model }),
              context: chatContextPolicies(model)
            },
            summaryModel: chatCompactionModel({ model, user: principal }),
            ...(turn.archiveRunIds?.length ? { archiveRunIds: turn.archiveRunIds } : {}),
            ...(turn.persistChat === true ? { persistChat: true } : {}),
            ...(turn.chatHistory === false ? { chatHistory: false } : {}),
            options: {
              maxTokens: prep.maxTokens,
              responseFormat: prep.responseFormat,
              responseSchema: prep.responseSchema,
              ...llmOptions
            },
            language: turn.language,
            signal: turn.signal,
            timeoutMs: turn.timeoutMs,
            refs: turn.refs,
            // When the model is busy or down: which model may take over (#4516).
            ...(host.failover ? { failover: host.failover } : {}),
            // Seams read the run's context here; it is frozen.
            meta: { ...host.meta, run },
            seams,
            channel: host.channel ?? null,
            executeTool: (call, { toolId, toolDef, args, info, signal, idempotencyKey }) =>
              svc.toolRunner.execute(call, {
                toolId,
                toolDef,
                args,
                signal,
                idempotencyKey,
                toolContext: { ...host.toolContext(info), origin: spec.caller || 'chat', run }
              })
          })
      );
      return host.completed({ runId, result, run });
    } finally {
      release();
    }
  }
}

/** The run service of the server. */
export const runService = new RunService();

export default runService;
