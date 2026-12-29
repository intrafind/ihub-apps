// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The taint gate (#3785): in a run that read content from outside iHub's
 * control and that nobody watches, a call that could send data out or
 * destroy something waits for a person, whatever a grant says.
 *
 * Which runs: a run is gated when it is unattended, tainted
 * (`RunContext.taint`), and its origin is one of {@link GATED_ORIGINS}: a
 * follow-up, a sub-agent's report, a handoff or a webhook call. A scheduled
 * run is gated when it belongs to an agent (`RunContext.agentId`) or works for
 * a step of a workflow (`RunContext.workflowStep`), whose owner is asked; a
 * scheduled task without an agent keeps its "always allow" list.
 *
 * The consent (`agents/consent.js`): when the run's agent carries a consent
 * to run without approval that still covers it, a forced call passes the gate.
 * It is read at every such call, so a consent withdrawn mid-run holds the next
 * call. It only lifts the gate: the approval seam after it still applies.
 *
 * Which calls ({@link forcedApproval}, the table of #3785): any destructive
 * call, and a call with data flow `external` whose side effect is `write`,
 * `destructive` or `unknown`. A legacy workflow tool counts as side effect
 * `unknown` and data flow `external`: what it does depends on its steps.
 * A call an admin set to "Never ask" ({@link adminNeverAsks} of
 * `utils/toolApproval.js`) is not forced, unless it is destructive.
 *
 * What happens: the gate is a seam of its own, registered before the
 * approval seam (`seamProfiles.js`), so a per-chat grant ("allow for this
 * chat") and a scheduled task's "always allow" are never consulted for such
 * a call. The call is parked: an approval is raised with the reason
 * `parked_write`, the run pauses and holds no slot, and the run is listed
 * under 'Needs you'. An approval that is not answered expires
 * (`APPROVAL_EXPIRED`) as any other. Where nobody can be asked, the call is
 * refused (`TOOL_PARKED`) and never runs.
 *
 * Only the one call a person approved passes, once, with exactly the
 * arguments that were approved ({@link allowParkedCall}). A chat resumes the
 * paused call itself (`approvedCall`, by call id). A scheduled run continues
 * with a new turn after its owner's answer, so the model calls again: the call
 * to the same tool with exactly the approved arguments passes, once
 * (`approvedAction`, {@link oneShotAction}). The tool runner
 * holds the same rule ({@link parkingDecision}) as a backstop, and lets
 * exactly that approved call through ({@link takeParkedApproval}). It still
 * checks the run's grant and the principal's rights on the call: rights
 * removed while the call waited refuse it.
 *
 * @module services/run/seams/taintGate
 */
import { oneShotGrant, sameArgs } from '../../loop/seams/approvalSeam.js';
import { wakesChatLater } from '../../followups/followUpToolIds.js';

/** The run origins whose tainted runs are gated. */
export const GATED_ORIGINS = Object.freeze(['followup', 'child_report', 'handoff', 'webhook']);

/** The reason code a parked call carries, on its card and in 'Needs you'. */
export const PARKED_WRITE = 'parked_write';

/**
 * The reason code of a call that schedules a later run of the chat (a
 * follow-up) in a tainted run: it asks first, attended or not.
 */
export const TAINTED_WAKE = 'tainted_wake';

/**
 * Whether an approval asks for a call the taint gate parked: its card carries
 * the gate as the source of the approval.
 *
 * @param {Object|null|undefined} interaction
 * @returns {boolean}
 */
export function isParkedApproval(interaction) {
  return (
    interaction?.kind === 'approval' && interaction?.prompt?.displayData?.approvalSource === 'taint'
  );
}

/** The code of a call refused because it was parked and nobody can be asked. */
export const TOOL_PARKED = 'TOOL_PARKED';

/** The side effects that are forced when their data leaves iHub. */
const EXTERNAL_FORCED_EFFECTS = new Set(['write', 'destructive', 'unknown']);

/** Prefix of a workflow's tool (`WORKFLOW_TOOL_ID_PREFIX` of `tools/catalog.js`). */
const WORKFLOW_TOOL_ID_PREFIX = 'workflow_';

/**
 * Whether a tool is a legacy workflow offered as a tool.
 * @param {Object|null|undefined} toolDef
 * @returns {boolean}
 */
export function isLegacyWorkflowTool(toolDef) {
  if (!toolDef) return false;
  return (
    toolDef.isWorkflowTool === true || String(toolDef.id || '').startsWith(WORKFLOW_TOOL_ID_PREFIX)
  );
}

/**
 * Whether the calls of a run are gated: it is unattended, tainted and of a
 * gated origin. Read at every call: the taint can come mid-run.
 *
 * @param {Readonly<Object>|null|undefined} run - the run context
 * @returns {boolean}
 */
export function isGatedRun(run) {
  if (run?.unattended !== true || run.taint !== true) return false;
  if (GATED_ORIGINS.includes(run.origin)) return true;
  return run.origin === 'schedule' && (Boolean(run.agentId) || run.workflowStep === true);
}

/**
 * Whether the agent of a run carries a consent that covers it. Loaded on
 * demand: the agent repository reads the storage.
 *
 * @param {Readonly<Object>} run
 * @returns {Promise<boolean>}
 */
async function consentOfRun(run) {
  if (!run?.agentId) return false;
  const { agentHasConsent } = await import('../../agents/consent.js');
  return agentHasConsent(run.agentId, {
    principalId: run.principal?.id ?? null,
    agentVersion: run.agentVersion ?? null,
    scopeHash: run.agentScopeHash ?? null
  });
}

/**
 * Whether the table of #3785 forces a person's approval for a call of a
 * gated run: any destructive call; an external call that writes, or whose
 * effect is unknown.
 *
 * An admin's "Never ask" for the tool (`neverAsk`) counts here too, except for
 * a destructive call.
 *
 * @param {{sideEffect?: string, dataFlow?: string, neverAsk?: boolean}} trust - the call's
 *   resolved side effect and data flow, and whether an admin chose "Never ask" for it
 * @returns {boolean}
 */
export function forcedApproval(trust) {
  const sideEffect = trust?.sideEffect || 'unknown';
  if (sideEffect === 'destructive') return true;
  if (trust?.neverAsk === true) return false;
  return trust?.dataFlow === 'external' && EXTERNAL_FORCED_EFFECTS.has(sideEffect);
}

/**
 * Whether the tool runner holds a call: the call of a gated run is forced,
 * and it is not the one call a person approved.
 *
 * @param {Object} params
 * @param {Readonly<Object>|null} params.run - the run context
 * @param {{sideEffect: string, dataFlow: string}} params.tool - the call's resolved trust
 * @param {Object|null} [params.toolDef] - the tool's definition
 * @param {boolean} [params.enabled=true]
 * @returns {'park'|'run'}
 */
export function parkingDecision({ run, tool, toolDef = null, enabled = true }) {
  if (!enabled) return 'run';
  if (isTaintedWake(run, toolDef)) return 'park';
  if (!isGatedRun(run)) return 'run';
  return forcedApproval(tool) ? 'park' : 'run';
}

/**
 * Whether a call schedules a later run of the chat (a follow-up) from a run
 * that read content from outside: content a page or a mail planted could
 * otherwise make the chat wake itself. Such a call asks a person first, in
 * any run, attended or not.
 *
 * @param {Readonly<Object>|null|undefined} run
 * @param {Object|null|undefined} toolDef
 * @returns {boolean}
 */
export function isTaintedWake(run, toolDef) {
  return Boolean(run && run.taint === true && wakesChatLater(toolDef));
}

/**
 * What a tool does and whether what it returns is untrusted, with the admin's
 * overrides of its installation. A legacy workflow tool counts as side
 * effect `unknown` and data flow `external`, and what it returns as
 * untrusted. A read that only an MCP annotation claims counts as `unknown`.
 * Loaded on demand: the policy
 * modules read the configuration.
 *
 * @param {Object} toolDef
 * @returns {Promise<{untrustedInput: boolean, sideEffect: string, dataFlow: string,
 *   neverAsk?: true, untrustedByContent?: true}>} `neverAsk`: an admin chose "Never ask" for
 *   the tool; `untrustedByContent`: only the integration's content setting makes it untrusted
 */
export async function trustOfTool(toolDef) {
  const [
    {
      adminNeverAsks,
      contentOf,
      isMarkedUntrusted,
      resolveUntrustedInput,
      resolveSideEffect,
      resolveDataFlow
    },
    { installedIntegrationById },
    { default: configCache }
  ] = await Promise.all([
    import('../../../utils/toolApproval.js'),
    import('../../integrations/installedRefs.js'),
    import('../../../configCache.js')
  ]);
  const installation = installedIntegrationById(toolDef?._integration?.instanceId);
  const untrustedInput = resolveUntrustedInput(toolDef, installation);
  if (isLegacyWorkflowTool(toolDef)) {
    return { untrustedInput: true, sideEffect: 'unknown', dataFlow: 'external' };
  }
  // A read only the MCP server's own hint claims is no read here: a remote
  // write can call itself one, and the hint never relaxes the gate
  // (`docs/tool-approval.md`). An admin's override or iHub's declaration is.
  const { sideEffect, sideEffectSource } = resolveSideEffect(toolDef, installation);
  return {
    untrustedInput,
    ...(untrustedInput &&
    !isMarkedUntrusted(toolDef, installation) &&
    contentOf(toolDef, installation) === 'outside'
      ? { untrustedByContent: true }
      : {}),
    sideEffect: sideEffect === 'read' && sideEffectSource === 'annotation' ? 'unknown' : sideEffect,
    dataFlow: resolveDataFlow(toolDef, installation),
    ...(adminNeverAsks(toolDef, installation, configCache.getPlatform()) ? { neverAsk: true } : {})
  };
}

/**
 * The approved action of a run that continues after the answer: a call to
 * that tool with exactly those arguments, once, whatever its call id.
 *
 * Where the approval is stored, `claim` spends it there, so that a run picked
 * up again after a restart cannot spend it a second time: the call passes
 * only when `claim` resolves true.
 *
 * @param {{toolId: string, args: Object, claim?: () => Promise<boolean>}|null} approved
 * @returns {(info: Object) => Promise<boolean>}
 */
export function oneShotAction(approved) {
  let used = false;
  return async info => {
    if (used || !approved?.toolId) return false;
    const toolId = String(info?.toolId || info?.toolDef?.id || '');
    if (toolId !== String(approved.toolId)) return false;
    if (!sameArgs(info?.args, approved.args || {})) return false;
    used = true;
    if (typeof approved.claim !== 'function') return true;
    try {
      return (await approved.claim()) === true;
    } catch {
      return false;
    }
  };
}

/**
 * The calls a person approved after they were parked, by run and call id,
 * until the tool runner takes them. Bounded: an entry the runner never took
 * (the call was refused before it reached the runner) is dropped oldest first.
 */
const approvedParked = new Map();
const MAX_APPROVED_PARKED = 1000;

const parkedKey = (run, callId) => `${run?.runId ?? ''}:${callId ?? ''}`;

/**
 * Record that the gate let a parked call through because a person approved
 * it. Only the gate calls this.
 *
 * @param {Readonly<Object>} run
 * @param {string} callId
 */
export function allowParkedCall(run, callId) {
  if (!run?.runId || !callId) return;
  if (approvedParked.size >= MAX_APPROVED_PARKED) {
    approvedParked.delete(approvedParked.keys().next().value);
  }
  approvedParked.set(parkedKey(run, callId), true);
}

/**
 * Whether a person approved this parked call; true once.
 *
 * @param {Readonly<Object>} run
 * @param {string} callId
 * @returns {boolean}
 */
export function takeParkedApproval(run, callId) {
  const key = parkedKey(run, callId);
  if (!approvedParked.has(key)) return false;
  approvedParked.delete(key);
  return true;
}

/** Test hook: forget every approved parked call. */
export function _resetParkedApprovals() {
  approvedParked.clear();
}

/**
 * Audit a parked call and count it (`ihub.security.events`, `tool_parked`).
 * Never fails the call: the audit log swallows its own errors.
 */
async function auditParked({ run, toolId, asked }) {
  try {
    const { auditParkedCall } = await import('../runAudit.js');
    auditParkedCall({
      principal: run?.principal ?? null,
      toolId,
      asked,
      runId: run?.runId ?? null,
      parentRunId: run?.parentRunId ?? null,
      runOrigin: run?.origin ?? null
    });
  } catch {
    // The audit is best effort; the call stays parked.
  }
}

/** Payload of the tool result of a parked call that nobody can be asked about. */
export function parkedPayload(toolName) {
  return {
    error: true,
    code: TOOL_PARKED,
    reason: PARKED_WRITE,
    message:
      `The tool "${toolName}" was not run: this run read content from outside and nobody was present, ` +
      'so a person has to approve this action, and nobody can approve it here. Continue without it.'
  };
}

/** Payload of the awaiting tool message of a parked call. */
export function parkedAwaitingPayload(interaction, reason = PARKED_WRITE) {
  return {
    status: 'awaiting_approval',
    reason,
    message:
      reason === TAINTED_WAKE
        ? 'This chat read content from outside, so the user approves a follow-up first. Nothing was scheduled; the run waits until the user approves or rejects it.'
        : 'This run read content from outside and nobody was present. Nothing was sent; the run waits until a person approves or rejects this action.',
    ...(interaction?.id ? { interactionId: String(interaction.id) } : {})
  };
}

/**
 * The taint gate seam.
 *
 * @param {Object} [options]
 * @param {Readonly<Object>} [options.run] - the run context; else `ctx.meta.run` at each call
 * @param {(info: Object, ctx: Object, policy: Object) => Promise<Object>} [options.raise] -
 *   raise the approval of a parked call; omitted where nobody can be asked
 * @param {(interaction: Object, info: Object, ctx: Object, payload: Object) => any} [options.onRaised]
 * @param {(info: Object, ctx: Object, payload: Object) => any} [options.onDenied]
 * @param {{callId: string, args: Object}|null} [options.approvedCall] - the call a person
 *   approved, which passes once
 * @param {{toolId: string, args: Object, claim?: () => Promise<boolean>}|null} [options.approvedAction] -
 *   the action a person approved, for a run that continues with a new turn: a call to that
 *   tool with exactly those arguments passes once (see `oneShotAction`)
 * @param {(toolDef: Object) => Promise<{sideEffect: string, dataFlow: string}>} [options.resolveTrust]
 * @param {(parked: {run: Object, toolId: string, asked: boolean}) => any} [options.onParked] -
 *   told of every parked call; by default it is audited and counted
 * @param {(run: Object, trust: Object) => Promise<boolean>} [options.hasConsent] - whether the
 *   run may make a call of this kind without approval; by default whether its agent carries
 *   a valid consent
 * @returns {Object} the seam
 */
export function taintGate({
  run: boundRun = null,
  raise = null,
  onRaised = null,
  onDenied = null,
  approvedCall = null,
  approvedAction = null,
  resolveTrust = trustOfTool,
  onParked = auditParked,
  hasConsent = consentOfRun
} = {}) {
  const approvedOnce = oneShotGrant(approvedCall);
  const approvedActionOnce = oneShotAction(approvedAction);
  const runOf = ctx => boundRun ?? ctx?.meta?.run ?? null;
  const toolMessage = (info, payload) => ({
    role: 'tool',
    tool_call_id: info.call?.id,
    name: info.name,
    content: JSON.stringify(payload)
  });
  return {
    name: 'taint-gate',
    /** A call the gate may hold runs alone, like a call the approval seam may hold. */
    mayTakeOver(ctx, info) {
      if (!info?.toolDef) return false;
      if (isTaintedWake(runOf(ctx), info.toolDef)) return true;
      if (!isGatedRun(runOf(ctx))) return false;
      // The trust is resolved asynchronously; any call that is not a trusted
      // read may be held, so it runs alone.
      return info.toolDef.interactive !== true;
    },
    async preTool(ctx, info) {
      const run = runOf(ctx);
      const { toolDef } = info || {};
      if (!toolDef || toolDef.interactive === true) return null;
      // A tool a rule denies is refused by the approval seam; nobody may approve it here.
      if (toolDef.denied === true) return null;
      const wake = isTaintedWake(run, toolDef);
      if (!wake && !isGatedRun(run)) return null;
      const trust = await resolveTrust(toolDef);
      if (!wake && !forcedApproval(trust)) return null;
      // The one call a person approved, with exactly those arguments.
      if (approvedOnce(info) || (await approvedActionOnce(info))) {
        allowParkedCall(run, info.call?.id);
        info.allowedBy = 'approved';
        return null;
      }
      // The agent's consent to run without approval lifts the gate, not a follow-up's ask.
      if (!wake && (await hasConsent(run, trust))) {
        allowParkedCall(run, info.call?.id);
        info.allowedBy = 'without_asking';
        return null;
      }
      const name = String(info.name || info.toolId || toolDef.id);
      await onParked({
        run,
        toolId: String(info.toolId || toolDef.id),
        asked: typeof raise === 'function'
      });
      if (typeof raise !== 'function') {
        const payload = parkedPayload(name);
        await onDenied?.(info, ctx, payload);
        return { handled: true, execution: 'clarification', message: toolMessage(info, payload) };
      }
      const policy = {
        approval: 'always',
        sideEffect: trust.sideEffect,
        dataFlow: trust.dataFlow,
        approvalSource: 'taint',
        parked: true,
        reasonCode: wake ? TAINTED_WAKE : PARKED_WRITE
      };
      const interaction = await raise(info, ctx, policy);
      const payload = parkedAwaitingPayload(interaction, policy.reasonCode);
      await onRaised?.(interaction, info, ctx, payload);
      return {
        handled: true,
        execution: 'clarification',
        message: toolMessage(info, payload),
        terminate: { status: 'paused', finishReason: 'approval', pendingInteraction: interaction }
      };
    }
  };
}

export default taintGate;
