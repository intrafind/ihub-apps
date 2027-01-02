// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tool runner: the one way a tool call of a run, of the MCP gateway or of
 * an inbound A2A task reaches a tool.
 *
 * `execute(call, { toolId, toolDef, args, signal, toolContext })` applies the
 * checks every caller had on its own before (see docs/agent-loop.md, "Tool
 * runner"), builds the tool's parameters from the call's arguments and the
 * trusted context, and dispatches the call to `runTool`
 * (`services/tools/runTool.js`), which keeps the checks of the tool kinds themselves (skills, system skills,
 * workflows, integrations, scripts).
 *
 * What a call is and how it is labelled is decided by `toolDisplayOf`
 * (`utils/toolDisplay.js`) and nothing else; the runner logs every call with
 * those fields.
 *
 * A call of a run on the run service carries its frozen run context
 * (`toolContext.run`, `RunContext.js`). The runner then re-checks the grant on
 * every call, whatever was checked when the tools were listed: the tool is one
 * the run was granted, an integration's installation is still enabled and the
 * principal's groups still grant it (and the run may reach it), a people
 * directory is one the principal may use.
 * A refused call never reaches a tool and is written to the audit log.
 *
 * Taint (#3785): once a call of a run reached a tool that returns content
 * from outside iHub's control (`resolveUntrustedInput` of
 * `utils/toolApproval.js`: a search, a page or document read, an external or
 * remote tool, a tool or action an admin flagged `untrustedInput`), the run is
 * marked tainted (`RunContext.markRunTainted`): its `taint` reads true from
 * then on, so from the next step. Also when the tool failed: its error can
 * carry the outside content. The runner is the only code that marks a run.
 *
 * Parking: {@link parkingDecision} says whether a call of a tainted run that
 * nobody watches is held for a person (an external write, any destructive
 * call; `seams/taintGate.js`). The gate seam parks it before the approval
 * seam; the runner refuses such a call (`TOOL_PARKED`) unless it is the one
 * call a person approved.
 *
 * @module services/run/ToolRunner
 */

import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { isValidId } from '../../utils/pathSecurity.js';
import { userLogFields } from '../../telemetry/identity.js';
import { toolDisplayOf } from '../../utils/toolDisplay.js';
import { RESERVED_TOOL_CONTEXT_KEYS } from '../../utils/toolCallContext.js';
import { APPROVAL_ERROR_CODES } from '../../../shared/toolApproval.js';
import { repairToolArguments } from '../loop/toolArgs.js';
import { runTool as defaultRunTool } from '../tools/runTool.js';
import { isRunContext, markRunTainted } from './RunContext.js';
import { DELEGATE_TOOL_ID } from '../delegation/delegateToolIds.js';
import { FOLLOWUP_TOOL_IDS } from '../followups/followUpToolIds.js';
import { SUB_AGENT_TOOL_IDS } from '../delegation/subAgentToolIds.js';
import { AGENT_TOOL_IDS } from '../agents/agentToolIds.js';
import { PLAN_SET_TOOL_ID, PLAN_TOOL_IDS } from '../agents/planToolIds.js';
import { parkingDecision, takeParkedApproval, trustOfTool } from './seams/taintGate.js';

const COMPONENT = 'ToolRunner';

/**
 * Prefix of a workflow's tool (`WORKFLOW_TOOL_ID_PREFIX` of `tools/catalog.js`,
 * which this module does not import: the catalog loads every tool source).
 */
const WORKFLOW_TOOL_ID_PREFIX = 'workflow_';

/** Codes of a call the runner refused before it reached a tool. */
export const TOOL_REFUSAL_CODES = Object.freeze({
  /** The tool id is not a safe id. */
  INVALID_TOOL_ID: 'TOOL_ID_INVALID',
  /** The caller handed no definition it resolved for this tool id. */
  NOT_RESOLVED: 'TOOL_NOT_RESOLVED',
  /** The caller did not say who decides the approval of the call. */
  APPROVAL_UNDECIDED: 'TOOL_APPROVAL_UNDECIDED',
  /** The tool needs a person's approval and nobody here can give it. */
  APPROVAL_REQUIRED_NO_USER: APPROVAL_ERROR_CODES.APPROVAL_REQUIRED_NO_USER,
  /** An administrator's rule says never to run the tool (`toolApproval.rules.deny`). */
  DENIED_BY_RULE: 'TOOL_DENIED_BY_RULE',
  /** The call names a run context that `createRunContext` did not build. */
  RUN_CONTEXT_INVALID: 'RUN_CONTEXT_INVALID',
  /** The tool is outside the grant of the run, or the principal may no longer use it. */
  NOT_GRANTED: 'TOOL_NOT_GRANTED',
  /** The call was held for a person: a tainted run nobody watches. */
  PARKED: 'TOOL_PARKED'
});

/**
 * Whether calls of gated runs are held (`seams/taintGate.js`): on. The gate
 * seam parks such a call before the approval seam; the runner holds the same
 * rule for any call that reaches it another way.
 */
export const TAINT_PARKING_ENABLED = true;

/**
 * Whether a call would be held for a person (`seams/taintGate.js`): in a run
 * that is tainted, unattended and of a gated origin, an external write (side
 * effect `write`, `destructive` or `unknown` with data flow `external`) and
 * any destructive call.
 */
export { parkingDecision };

/**
 * Who decides whether a call needs a person's approval.
 *
 * - `seam`: the run's approval seam did, before the call reached the runner
 *   (chat turns and apps run without a client; the seam is the first of the run).
 * - `refuse`: nobody can approve here; a call the approval policy gates is
 *   refused with `APPROVAL_REQUIRED_NO_USER` (the MCP gateway).
 * - `caller`: the call is the caller's own act, not a tool a model picked: a
 *   workflow an MCP client or an A2A agent starts by name, like a person
 *   starting it on the workflow page.
 */
export const APPROVAL_DECIDERS = Object.freeze(['seam', 'refuse', 'caller']);

/** A call the runner refused. `code` is one of {@link TOOL_REFUSAL_CODES}. */
export class ToolCallRefusedError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'ToolCallRefusedError';
    this.code = code;
  }
}

const RESERVED = new Set(RESERVED_TOOL_CONTEXT_KEYS);

const isWorkflowTool = toolId => String(toolId).startsWith(WORKFLOW_TOOL_ID_PREFIX);

/**
 * The tool definition of a workflow an external caller starts by name (the
 * MCP gateway's `workflows/run`, an A2A skill): what `execute` takes as the
 * resolved definition of that call.
 *
 * @param {string} workflowId
 * @param {Object} [workflow] - The workflow's configuration, for its name
 * @returns {{id: string, name?: unknown}}
 */
export function workflowToolDef(workflowId, workflow = null) {
  return {
    id: `${WORKFLOW_TOOL_ID_PREFIX}${workflowId}`,
    ...(workflow?.name ? { name: workflow.name } : {})
  };
}

/**
 * The parameter names a tool's own schema declares.
 *
 * @param {Object|null|undefined} toolDef
 * @returns {Set<string>}
 */
function declaredParameters(toolDef) {
  const properties = toolDef?.parameters?.properties;
  return new Set(properties && typeof properties === 'object' ? Object.keys(properties) : []);
}

/**
 * The call's own arguments without the keys that carry iHub's context.
 *
 * Arguments an external caller sent (`argsFrom: 'caller'`) lose every
 * reserved key. A model's arguments keep a reserved key only where the
 * tool's own schema declares that parameter (the `runId` of the evidence
 * tools), the tool is not a workflow, whose runner reads those keys as
 * context, and the call is not a passthrough call: the
 * passthrough seam never took a `runId` from the model, whatever the tool
 * declared, and keeps every reserved key for iHub.
 *
 * @param {Object} args
 * @param {Object|null} toolDef
 * @param {string} toolId
 * @param {Object} options
 * @param {'model'|'caller'} options.argsFrom
 * @param {boolean} options.passthrough
 * @returns {Object}
 */
function ownArguments(args, toolDef, toolId, { argsFrom, passthrough }) {
  const declared =
    argsFrom === 'model' && !passthrough && !isWorkflowTool(toolId)
      ? declaredParameters(toolDef)
      : new Set();
  const own = {};
  for (const [key, value] of Object.entries(args)) {
    if (RESERVED.has(key) && !declared.has(key)) continue;
    own[key] = value;
  }
  return own;
}

/**
 * The parameters the tool is called with: a default the arguments may
 * override, the call's own arguments, then the trusted context, which always
 * wins. The order of the keys is the order the callers used before.
 *
 * @param {Object} params
 * @param {string} params.toolId
 * @param {Object|null} params.toolDef
 * @param {Object} params.args
 * @param {Object} params.toolContext
 * @returns {Object}
 */
export function buildToolParams({ toolId, toolDef, args, toolContext }) {
  const argsFrom = toolContext.argsFrom === 'caller' ? 'caller' : 'model';
  const passthrough = toolContext.passthrough === true;
  const params = {};
  // A model's call: the context's language is a default the model may
  // override. An external caller's call: the language the caller vouches for
  // (`toolContext.language`, set below) wins when it sets one; where it sets
  // none (the MCP gateway), a `language` argument stays as the client sent it.
  if (argsFrom === 'model' && toolContext.language !== undefined) {
    params.language = toolContext.language;
  }
  Object.assign(params, ownArguments(args, toolDef, toolId, { argsFrom, passthrough }));
  const set = (key, value) => {
    if (value !== undefined) params[key] = value;
  };
  set('chatId', toolContext.chatId);
  // The identity the tool runs as. Today a user object; a service account an
  // admin chooses for an agent has the same shape.
  set('user', toolContext.principal);
  if (passthrough) params.passthrough = true;
  set('appConfig', toolContext.appConfig);
  if (argsFrom === 'caller') set('language', toolContext.language);
  set('integrationScopes', toolContext.integrationScopes);
  set('integrationSearches', toolContext.integrationSearches);
  set('handedFiles', toolContext.handedFiles);
  set('turnSkills', toolContext.turnSkills);
  // The tools and web search the user switched on for the chat, which a task
  // the scheduling tools propose from it copies (`tools/scheduledTaskTools.js`).
  set('chatToolSelection', toolContext.chatToolSelection);
  // The user's timezone, for the scheduling tools' defaults. Only when known:
  // a value the model put in `args` could only pick a default timezone.
  if (toolContext.clientTimezone) params.clientTimezone = toolContext.clientTimezone;
  // The first plan of an agent starts a workflow run in the chat, like a workflow tool.
  // Both are always set, so an argument can never claim an approval nobody gave.
  if (toolId === PLAN_SET_TOOL_ID) {
    params._chatStored = toolContext.chatStored === true;
    params._planApproved = toolContext.planApproved === true;
  }
  if (isWorkflowTool(toolId)) {
    // The upload, for the workflow's input files.
    if (toolContext.fileData) params._fileData = toolContext.fileData;
    // A workflow links its execution back to the chat only when the chat is
    // stored (see `tools/workflowRunner.js`). Always set, so an argument can
    // never claim a stored chat the caller did not vouch for.
    params._chatStored = toolContext.chatStored === true;
  }
  return params;
}

/**
 * The call's arguments: as the caller resolved them, else repaired from the
 * raw arguments of the model's call (glued objects, missing braces, prose
 * around the JSON).
 *
 * @param {Object|null} call
 * @param {unknown} args
 * @param {string} toolId
 * @returns {Object}
 */
function resolveArguments(call, args, toolId) {
  if (args && typeof args === 'object' && !Array.isArray(args)) return args;
  const raw = call?.function?.arguments;
  if (raw === undefined || raw === null || raw === '') return {};
  const repair = repairToolArguments(raw);
  if (repair.failed) {
    logger.warn('Failed to parse tool arguments', {
      component: COMPONENT,
      toolId,
      length: String(raw).length
    });
  }
  return repair.args && typeof repair.args === 'object' ? repair.args : {};
}

/**
 * The runner. Construct one per service; `runTool` is injectable for tests.
 */
export class ToolRunner {
  /**
   * @param {Object} [options]
   * @param {Function} [options.runTool] - `runTool(toolId, params, options)`; tests inject a stub
   * @param {Function} [options.getPlatform] - the platform configuration (approval defaults)
   * @param {{enabled?: boolean}} [options.parking] - the parking hook (default: on)
   */
  constructor({ runTool, getPlatform, parking } = {}) {
    this.runTool = runTool || defaultRunTool;
    this.getPlatform = getPlatform || (() => configCache.getPlatform?.() || null);
    this.parking = { enabled: parking?.enabled === false ? false : TAINT_PARKING_ENABLED };
  }

  /**
   * Run one tool call.
   *
   * @param {Object|null} call - The model's tool call (`{ id, function: { name, arguments } }`),
   *   or null for a call an external caller made
   * @param {Object} request
   * @param {string} request.toolId - The tool to run
   * @param {Object} [request.toolDef] - The definition the caller resolved for `toolId` from
   *   what it offers (the loop's offered tools, the gateway's registered tools); a call
   *   without it is refused
   * @param {Object} [request.args] - The call's arguments; repaired from `call` when left out
   * @param {AbortSignal} [request.signal] - The caller's abort signal; reaches integration
   *   tools
   * @param {string} [request.idempotencyKey] - `<runId>:<callId>`, the same for every attempt
   *   of one call (`AgentLoop`); reaches integration tools (`options.idempotencyKey`, a
   *   native connector's `ctx.idempotencyKey`)
   * @param {Object} request.toolContext - What the caller vouches for:
   * @param {string} request.toolContext.origin - `chat`, `schedule`, `inference`, `subagent`, `mcp`,
   *   `a2a` (logged, and the audit source of a refused call)
   * @param {'seam'|'refuse'|'caller'} request.toolContext.approval - who decides approval,
   *   see {@link APPROVAL_DECIDERS}
   * @param {Object} [request.toolContext.principal] - the identity the tool runs as
   * @param {string} [request.toolContext.chatId]
   * @param {Object} [request.toolContext.appConfig] - the calling app
   * @param {string} [request.toolContext.language] - a default the model may override; set
   *   by an external caller, the language of the call (without it, a caller's `language`
   *   argument stays)
   * @param {'model'|'caller'} [request.toolContext.argsFrom='model'] - who wrote the arguments
   * @param {Object} [request.toolContext.integrationScopes]
   * @param {Object} [request.toolContext.integrationSearches] - the search attached per integration
   * @param {{chatId: string, fileIds: string[]}} [request.toolContext.handedFiles] - a
   *   sub-agent's: the files of its parent's chat it may open (`tools/chatFiles.js`)
   * @param {Object} [request.toolContext.turnSkills]
   * @param {Object|null} [request.toolContext.chatToolSelection] - the chat's tools and web search
   * @param {string} [request.toolContext.clientTimezone]
   * @param {boolean} [request.toolContext.chatStored] - for workflow tools; anything but
   *   `true` is `false`
   * @param {boolean} [request.toolContext.planApproved] - for `plan_set`: the person approved
   *   this plan in the chat (`agents/planApproval.js`)
   * @param {Array} [request.toolContext.fileData] - the upload, for workflow tools
   * @param {boolean} [request.toolContext.passthrough] - a passthrough call (workflow from chat)
   * @param {{admit: Function}} [request.toolContext.pageReads] - the turn's page-read gate
   * @param {Function} [request.toolContext.onMcpAppResult] - receives an MCP App's raw result
   * @param {Object} [request.toolContext.platform] - platform configuration for the approval
   *   policy (defaults to the cached one)
   * @param {Readonly<Object>} [request.toolContext.run] - the run context of a run on the run
   *   service (`RunContext.js`): its grant is re-checked for its principal, which a
   *   `principal` of the caller must be (by id); without one the tool runs as the run's
   * @returns {Promise<unknown>} The tool's result
   * @throws {ToolCallRefusedError} When a check refuses the call
   */
  async execute(call, { toolId, toolDef, args, signal, toolContext, idempotencyKey } = {}) {
    const context = toolContext || {};
    if (!isValidId(toolId)) {
      throw new ToolCallRefusedError(TOOL_REFUSAL_CODES.INVALID_TOOL_ID, 'Invalid tool id');
    }
    if (!toolDef || toolDef.id !== toolId) {
      logger.warn('Refused a tool call without a resolved definition', {
        component: COMPONENT,
        toolId,
        origin: context.origin || null
      });
      throw new ToolCallRefusedError(
        TOOL_REFUSAL_CODES.NOT_RESOLVED,
        `Tool '${toolId}' is not registered for this run.`
      );
    }
    if (!APPROVAL_DECIDERS.includes(context.approval)) {
      throw new ToolCallRefusedError(
        TOOL_REFUSAL_CODES.APPROVAL_UNDECIDED,
        `Tool '${toolId}' was called without saying who decides its approval.`
      );
    }
    // A call of a run on the run service: the grant is checked again on every
    // call, for the run's principal.
    const run = context.run ?? null;
    if (run !== null) {
      if (!isRunContext(run)) {
        throw new ToolCallRefusedError(
          TOOL_REFUSAL_CODES.RUN_CONTEXT_INVALID,
          `Tool '${toolId}' was called with a run context the run service did not build.`
        );
      }
      // The caller's principal, when it names one, is the run's: never another identity.
      if (context.principal && String(context.principal.id) !== String(run.principal.id)) {
        throw new ToolCallRefusedError(
          TOOL_REFUSAL_CODES.RUN_CONTEXT_INVALID,
          `Tool '${toolId}' was called for another principal than its run's.`
        );
      }
      await this._checkGrant(toolId, toolDef, run, context.origin);
    }
    // What the tool returns from outside taints the run; resolved before the
    // call, marked when it settles.
    const trust = run !== null ? await this._trustOf(toolDef) : null;
    if (
      trust &&
      parkingDecision({ run, tool: trust, toolDef, enabled: this.parking.enabled }) === 'park' &&
      // The one call a person approved after the taint gate parked it.
      !takeParkedApproval(run, call?.id)
    ) {
      logger.warn('Held a call of a tainted run nobody watches', {
        component: COMPONENT,
        toolId,
        origin: context.origin || null
      });
      throw new ToolCallRefusedError(
        TOOL_REFUSAL_CODES.PARKED,
        `Tool '${toolId}' was held for a person: the run read content from outside and nobody is present.`
      );
    }

    // Page reads are capped per turn (`websearch.maxPageReads`): past the cap
    // the gate answers the call itself instead of fetching the page.
    const capped = context.pageReads?.admit?.(toolId);
    if (capped) return capped;

    // A "never run" rule is no approval anyone can give. In the agent loop the
    // tool-policy seam answers it (`approval: 'seam'`); here every other caller.
    if (context.approval !== 'seam' && (await this._isDeniedByRule(toolDef, context))) {
      const { auditRefusal } = await import('./runAudit.js');
      auditRefusal({
        principal: context.principal ?? context.run?.principal ?? null,
        resource: 'tool',
        resourceId: toolId,
        code: TOOL_REFUSAL_CODES.DENIED_BY_RULE,
        origin: context.origin,
        runId: context.run?.runId,
        parentRunId: context.run?.parentRunId,
        summary: `Refused tool ${toolId}: an administrator's rule does not allow it`
      });
      throw new ToolCallRefusedError(
        TOOL_REFUSAL_CODES.DENIED_BY_RULE,
        `Tool '${toolId}' is not allowed here by an administrator's rule.`
      );
    }

    if (context.approval === 'refuse' && (await this._needsApproval(toolDef, context))) {
      throw new ToolCallRefusedError(
        TOOL_REFUSAL_CODES.APPROVAL_REQUIRED_NO_USER,
        `Tool '${toolId}' needs a person's approval and nobody here can give it.`
      );
    }

    const params = buildToolParams({
      toolId,
      toolDef,
      args: resolveArguments(call, args, toolId),
      toolContext: run && !context.principal ? { ...context, principal: run.principal } : context
    });

    // Only the closed-set display fields: a title or an integration label is
    // free text (an action, MCP or A2A title, an instance name) and stays on
    // the run events, never on a log line.
    const { activityKind, activityOrigin } = toolDisplayOf(toolDef);
    logger.info('Tool call', {
      component: COMPONENT,
      toolId,
      origin: context.origin || null,
      ...userLogFields(context.principal?.id),
      ...(activityKind ? { activityKind } : {}),
      ...(activityOrigin ? { activityOrigin } : {})
    });

    const options = {};
    if (signal) options.signal = signal;
    // `<runId>:<callId>`: the same for every attempt of one call (`AgentLoop`).
    if (typeof idempotencyKey === 'string' && idempotencyKey) {
      options.idempotencyKey = idempotencyKey;
    }
    if (typeof context.onMcpAppResult === 'function') {
      options.onMcpAppResult = context.onMcpAppResult;
    }
    // The run the call belongs to, for the tool that starts a run of its own
    // (`delegate`) and the tools that schedule a later run of the chat
    // (follow-ups: its taint and generation), and the tools that look after the
    // chat's sub-agents (its principal), and the tools of agent chats (the
    // run whose end `finish_run` records), and the tools of planned mode (the
    // run whose plan they set). An option, never a parameter: no argument can
    // set it, and no other tool gets it.
    if (
      run !== null &&
      (toolId === DELEGATE_TOOL_ID ||
        FOLLOWUP_TOOL_IDS.includes(toolId) ||
        SUB_AGENT_TOOL_IDS.includes(toolId) ||
        AGENT_TOOL_IDS.includes(toolId) ||
        PLAN_TOOL_IDS.includes(toolId))
    ) {
      options.run = run;
    }
    if (!trust) return this.runTool(toolId, params, options);
    // A connector may know better whose content this result holds than its
    // installation says: `outside` always counts, `company` only where the
    // installation's setting alone made it untrusted.
    let reported = null;
    if (toolDef?._integration) {
      options.reportContent = content => {
        if (reported !== 'outside') reported = content;
      };
    }
    try {
      return await this.runTool(toolId, params, options);
    } finally {
      // The result (or the error) is in the run's hands: from the next step
      // the run is tainted.
      const outside =
        reported === 'outside' ||
        (trust.untrustedInput && !(reported === 'company' && trust.untrustedByContent));
      if (outside && markRunTainted(run)) {
        logger.info('Run read content from outside', {
          component: COMPONENT,
          toolId,
          origin: context.origin || null
        });
      }
    }
  }

  /**
   * How far the run may trust what a tool returns, and what the tool does:
   * whether its result is untrusted input, its side effect and data flow,
   * with the admin's overrides of its installation. Loaded on demand like
   * the approval policy.
   *
   * @private
   * @returns {Promise<{untrustedInput: boolean, sideEffect: string, dataFlow: string}>}
   */
  async _trustOf(toolDef) {
    return trustOfTool(toolDef);
  }

  /**
   * Whether the approval policy gates this call where nobody can approve:
   * resolved like a chat without an app (platform default, tool or
   * installation, action). Loaded on demand: the policy module reaches the
   * audit log, which a caller that never refuses does not need.
   *
   * @private
   */
  async _needsApproval(toolDef, context) {
    const [{ directCallNeedsApproval }, { installedIntegrationById }] = await Promise.all([
      import('../../utils/toolApproval.js'),
      import('../integrations/installedRefs.js')
    ]);
    return directCallNeedsApproval(toolDef, context.platform ?? this.getPlatform(), {
      getInstallation: installedIntegrationById
    });
  }

  /**
   * Whether an administrator's rule says never to run the tool.
   *
   * @private
   */
  async _isDeniedByRule(toolDef, context) {
    const { isToolDeniedByRule } = await import('../../utils/toolApproval.js');
    return isToolDeniedByRule(toolDef, context.platform ?? this.getPlatform());
  }

  /**
   * The grant check of a call, before anything else asks about it (the MCP
   * gateway runs it before it asks a person for approval). Resolves when the
   * call may run; throws (and audits) like `execute` does when it may not.
   *
   * @param {string} toolId
   * @param {Object} toolDef
   * @param {Object} run - the run context (`principal`, `toolGrant`, ...)
   * @param {string} [origin] - the caller
   * @returns {Promise<void>}
   * @throws {ToolCallRefusedError} `TOOL_NOT_GRANTED`
   */
  checkGrant(toolId, toolDef, run, origin) {
    return this._checkGrant(toolId, toolDef, run, origin);
  }

  /**
   * Whether the call may run in its run: refused with `TOOL_NOT_GRANTED` (and
   * audited) when the tool is outside the run's grant, or when the principal
   * may no longer use what the tool reaches. Loaded on demand: a call of an
   * integration or a people directory needs their services.
   *
   * @private
   */
  async _checkGrant(toolId, toolDef, run, origin) {
    const principal = run.principal;
    let reason = null;
    if (!Array.isArray(run.toolGrant) || !run.toolGrant.includes(toolId)) {
      reason = 'the tool is not granted to this run';
    } else if (toolDef._integration) {
      reason = await this._integrationRefusal(toolDef, run);
    }
    if (!reason && toolDef._peopleDirectory) {
      const { mayUseDirectoryTool } = await import('../peopleDirectory/PeopleDirectoryService.js');
      if (!mayUseDirectoryTool(principal, toolDef._peopleDirectory)) {
        reason = 'the principal may not use this people directory';
      }
    }
    if (!reason) return;
    // `principalId`, not `userId`: the logger writes it by
    // `spans.userIdMode` (pseudonymised by default), never in clear text.
    logger.warn('Refused a tool call outside the grant of its run', {
      component: COMPONENT,
      toolId,
      origin: origin || null,
      principalId: principal?.id || null,
      reason
    });
    const { auditRefusal } = await import('./runAudit.js');
    auditRefusal({
      principal,
      resource: 'tool',
      resourceId: toolId,
      code: TOOL_REFUSAL_CODES.NOT_GRANTED,
      origin,
      // The run that made the call; the run that started it beside it.
      runId: run.runId,
      parentRunId: run.parentRunId,
      summary: `Refused tool ${toolId}: ${reason}`
    });
    throw new ToolCallRefusedError(
      TOOL_REFUSAL_CODES.NOT_GRANTED,
      `Tool '${toolId}' is not permitted for this caller.`
    );
  }

  /**
   * Why an integration's call may not run: its installation is gone or
   * disabled, the principal's groups no longer grant it, or the run may not
   * reach it. Null when it may.
   *
   * @private
   */
  async _integrationRefusal(toolDef, run) {
    // The installation as the tool listing and the integration runner see it:
    // through the service, with the always-installed built-ins (`ihub`) that
    // the file may lack or hold switched off.
    const [{ default: installedIntegrationService }, { userMayUse }] = await Promise.all([
      import('../integrations/InstalledIntegrationService.js'),
      import('../integrations/integrationTools.js')
    ]);
    const instanceId = toolDef._integration.instanceId;
    const instance = installedIntegrationService.get(instanceId);
    if (!instance || instance.enabled === false) return 'the installation is gone or disabled';
    if (!userMayUse(instance, run.principal)) return "the principal's groups do not grant it";
    if (Array.isArray(run.integrationGrant) && !run.integrationGrant.includes(instanceId)) {
      return 'the run may not reach this installation';
    }
    return null;
  }
}

/** The runner of the server. */
export const toolRunner = new ToolRunner();

export default toolRunner;
