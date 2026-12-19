// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tool rules and admin tool hooks on every run of the agent loop
 * (intrafind/ihub-apps#3195). The loop puts this seam in front of every other
 * one, so it applies alike in chats, sub-agents, workflow and agent nodes and
 * scheduled runs, before the taint gate or an approval seam can ask anyone.
 *
 * - **Denied by a rule** (`toolApproval.rules.deny`): the call is refused with
 *   `TOOL_DENIED_BY_RULE`. Such a tool is not offered in the first place
 *   (`getToolsForApp`); this catches one that reached the loop another way.
 * - **`preTool` hooks**: a `deny` refuses the call (`TOOL_DENIED_BY_HOOK`, with
 *   the hook's reason). An `ask` marks the call (`info.forceApproval`) so the
 *   approval seam behind asks a person even where no mode would.
 * - **`postTool` hooks**: may replace the result the model and the chat get.
 *   A result a hook replaced or withheld adds no sources to the answer.
 *
 * Every refusal, forced approval and replaced result is written to the audit
 * log (`run/runAudit.js#auditToolPolicyDecision`) and counted on
 * `ihub.tool_policy.decisions`.
 *
 * @module services/loop/seams/toolPolicySeam
 */
import configCache from '../../../configCache.js';
import { resolveToolApproval, toolRuleIdOf } from '../../../utils/toolApproval.js';
import { hooksFor, runPostToolHooks, runPreToolHooks } from '../../tools/toolHooks.js';
import { auditToolPolicyDecision } from '../../run/runAudit.js';
import { recordToolPolicyDecision } from '../../../telemetry/metrics.js';
import { TOOL_RULE_ERROR_CODES } from '../../../../shared/toolRules.js';

/** Payload of the tool result of a call a rule refused. */
export function deniedByRulePayload(toolName) {
  return {
    error: true,
    code: TOOL_RULE_ERROR_CODES.TOOL_DENIED_BY_RULE,
    message:
      `The tool "${toolName}" is not allowed here by an administrator's rule. It was not run. ` +
      'Do not call it again; continue without it.'
  };
}

/** Payload of the tool result of a call a hook refused. */
export function deniedByHookPayload(toolName, reason) {
  return {
    error: true,
    code: TOOL_RULE_ERROR_CODES.TOOL_DENIED_BY_HOOK,
    message:
      `The tool "${toolName}" was refused by the organization's policy check. It was not run.` +
      (reason ? ` Reason given: ${reason}` : '') +
      ' Do not call it again with the same arguments; continue without it, or tell the user why it was refused.'
  };
}

/** Payload of a result a failed `postTool` hook withheld. */
export function withheldPayload(toolName) {
  return {
    error: true,
    code: TOOL_RULE_ERROR_CODES.TOOL_RESULT_WITHHELD,
    message:
      `The tool "${toolName}" ran, but its result could not be checked by the organization's policy and is withheld. ` +
      'Do not call it again for the same result; continue without it.'
  };
}

/** The run's principal as the run log keeps it (pseudonymized unless the log keeps full identities). */
function principalOf(ctx) {
  return ctx?.runLog?.getRunMeta?.(ctx.runId)?.principalId ?? null;
}

function anonymousRun(ctx) {
  return ctx?.runLog?.getRunMeta?.(ctx.runId)?.anonymous === true;
}

/** The run an audit entry names: its id, kind and what started it. */
function runRefs(ctx) {
  const origin = ctx?.meta?.run?.origin;
  return {
    anonymous: anonymousRun(ctx),
    runId: ctx?.runId,
    runKind: ctx?.kind,
    ...(typeof origin === 'string' && origin ? { runOrigin: origin } : {})
  };
}

/** A replaced result as a value: parsed JSON when it is JSON, else the text. */
function resultValueOf(content) {
  if (typeof content !== 'string') return content;
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

/**
 * Put a replaced result in place of the tool's own: the message, the raw
 * result the later seams read (chat preview, interaction log, image lift),
 * and the binary parts lifted out of it.
 */
function replaceResult(result, content) {
  result.message = { ...result.message, content };
  delete result.message.imageData;
  result.rawResult = resultValueOf(content);
  result.lifted = null;
  // What the tool reported on the side (passages, hits) came from the result
  // a hook replaced: the loop drops it.
  result.replaced = true;
}

/** What a hook is told about the call, the run and whom it acts for. */
function hookPayload(event, ctx, info, ruleId) {
  const refs = ctx?.refs && typeof ctx.refs === 'object' ? ctx.refs : {};
  const principalId = principalOf(ctx);
  return {
    event,
    toolId: ruleId,
    tool: {
      id: String(info.toolId || info.toolDef?.id || ''),
      ...(info.call?.id ? { callId: String(info.call.id) } : {})
    },
    arguments: info.args && typeof info.args === 'object' ? info.args : {},
    run: {
      ...(ctx?.runId ? { id: String(ctx.runId) } : {}),
      ...(ctx?.kind ? { kind: String(ctx.kind) } : {})
    },
    ...(principalId ? { user: { id: String(principalId) } } : {}),
    ...(refs.appId ? { appId: String(refs.appId) } : {}),
    ...(refs.chatId ? { chatId: String(refs.chatId) } : {})
  };
}

function toolMessage(info, payload) {
  return {
    role: 'tool',
    tool_call_id: info.call?.id,
    name: info.name,
    content: JSON.stringify(payload)
  };
}

/**
 * @param {Object} [options]
 * @param {() => Object|null} [options.getPlatform] - platform config (tests)
 * @param {Function} [options.fetch] - `httpFetch` for the hooks (tests)
 * @param {Function} [options.audit] - audit writer (tests)
 * @returns {Object} the seam
 */
export function toolPolicySeam({
  getPlatform = () => configCache.getPlatform?.() || null,
  fetch,
  audit = auditToolPolicyDecision
} = {}) {
  const policyOf = (toolDef, platform) => resolveToolApproval(toolDef, null, platform);

  return {
    name: 'tool-policy',

    mayTakeOver(ctx, info) {
      const toolDef = info?.toolDef;
      if (!toolDef || toolDef.interactive === true) return false;
      const platform = getPlatform();
      if (policyOf(toolDef, platform).denied === true) return true;
      return hooksFor(platform, 'preTool', toolRuleIdOf(toolDef)).length > 0;
    },

    async preTool(ctx, info) {
      const { toolDef } = info || {};
      if (!toolDef || toolDef.interactive === true) return null;
      const platform = getPlatform();
      const ruleId = toolRuleIdOf(toolDef);
      const toolName = String(info.name || info.toolId || toolDef.id);
      const policy = policyOf(toolDef, platform);

      if (policy.denied === true) {
        recordToolPolicyDecision('rule', 'deny');
        audit({
          principalId: principalOf(ctx),
          ruleId,
          decision: 'deny',
          by: 'rule',
          pattern: policy.rule?.pattern,
          scope: policy.rule?.scope,
          code: TOOL_RULE_ERROR_CODES.TOOL_DENIED_BY_RULE,
          ...runRefs(ctx)
        });
        return {
          handled: true,
          execution: 'clarification',
          message: toolMessage(info, deniedByRulePayload(toolName))
        };
      }
      if (policy.rule?.decision === 'ask' || policy.rule?.decision === 'allow') {
        recordToolPolicyDecision('rule', policy.rule.decision);
      }

      const hooks = hooksFor(platform, 'preTool', ruleId);
      if (!hooks.length) return null;
      const verdict = await runPreToolHooks({
        hooks,
        payload: hookPayload('preTool', ctx, info, ruleId),
        signal: ctx?.signal,
        fetch
      });
      if (verdict.decision === 'deny') {
        audit({
          principalId: principalOf(ctx),
          ruleId,
          decision: 'deny',
          by: 'hook',
          hookId: verdict.hookId,
          code: TOOL_RULE_ERROR_CODES.TOOL_DENIED_BY_HOOK,
          ...runRefs(ctx)
        });
        return {
          handled: true,
          execution: 'clarification',
          message: toolMessage(info, deniedByHookPayload(toolName, verdict.reason))
        };
      }
      if (verdict.decision === 'ask') {
        audit({
          principalId: principalOf(ctx),
          ruleId,
          decision: 'ask',
          by: 'hook',
          hookId: verdict.hookId,
          ...runRefs(ctx)
        });
        // Read by the approval seams behind this one.
        info.forceApproval = {
          hookId: verdict.hookId,
          ...(verdict.reason ? { reason: verdict.reason } : {})
        };
      }
      return null;
    },

    /**
     * Runs before the result is bounded and spilled, so the spill, a later
     * recall and every seam after this one hold the result the hooks left.
     */
    async filterResult(ctx, info, result) {
      const toolDef = info?.toolDef;
      if (!toolDef || !result?.message) return;
      const platform = getPlatform();
      const ruleId = toolRuleIdOf(toolDef);
      const hooks = hooksFor(platform, 'postTool', ruleId);
      if (!hooks.length) return;
      const toolName = String(info.name || info.toolId || toolDef.id);
      const { content, changedBy, withheldBy } = await runPostToolHooks({
        hooks,
        payload: hookPayload('postTool', ctx, info, ruleId),
        content: result.message.content,
        signal: ctx?.signal,
        fetch
      });
      if (withheldBy) {
        replaceResult(result, JSON.stringify(withheldPayload(toolName)));
        audit({
          principalId: principalOf(ctx),
          ruleId,
          decision: 'withheld',
          by: 'hook',
          hookId: withheldBy,
          code: TOOL_RULE_ERROR_CODES.TOOL_RESULT_WITHHELD,
          ...runRefs(ctx)
        });
        return;
      }
      if (changedBy.length) {
        replaceResult(result, content);
        for (const hookId of changedBy) {
          audit({
            principalId: principalOf(ctx),
            ruleId,
            decision: 'replace',
            by: 'hook',
            hookId,
            ...runRefs(ctx)
          });
        }
      }
    }
  };
}

export default toolPolicySeam;
