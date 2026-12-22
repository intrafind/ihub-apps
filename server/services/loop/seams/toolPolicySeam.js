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
 *   approval seam behind asks a person even where no mode would. A platform
 *   rule that asks, saved while a run goes on, marks the call the same way.
 * - **`postTool` hooks**: may replace the result the model and the chat get.
 *   They run before an MCP tool's files are stored, so a result a hook
 *   replaced or withheld stores no file and adds no sources to the answer.
 *   They are not called when one of our integrations asks the person to sign
 *   in, so the Connect card and a scheduled task's Reconnect still appear.
 *
 * Every refusal, forced approval and replaced result is written to the audit
 * log (`run/runAudit.js#auditToolPolicyDecision`) and counted on
 * `ihub.tool_policy.decisions`.
 *
 * @module services/loop/seams/toolPolicySeam
 */
import configCache from '../../../configCache.js';
import { resolveToolApproval, toolRuleFor, toolRuleIdOf } from '../../../utils/toolApproval.js';
import { hooksFor, runPostToolHooks, runPreToolHooks } from '../../tools/toolHooks.js';
import { auditToolPolicyDecision } from '../../run/runAudit.js';
import { recordToolPolicyDecision } from '../../../telemetry/metrics.js';
import { TOOL_RULE_ERROR_CODES } from '../../../../shared/toolRules.js';
import { integrationIssueOf } from '../../scheduler/tasks/runSeams.js';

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
export function replaceResult(result, content) {
  if (result.message) {
    result.message = { ...result.message, content };
    delete result.message.imageData;
  }
  result.rawResult = resultValueOf(content);
  // The text as the hook wrote it, for a message the loop has yet to write.
  result.content = content;
  result.lifted = null;
  // What the tool reported on the side (passages, hits) came from the result
  // a hook replaced: the loop drops it.
  result.replaced = true;
}

/** Content blocks of an MCP result that carry a file (base64), as `toolOutputFiles` lifts them. */
function binaryOf(part) {
  if (!part || typeof part !== 'object') return null;
  if ((part.type === 'image' || part.type === 'audio') && typeof part.data === 'string') {
    return {
      type: part.type,
      mimeType: part.mimeType,
      name: part.name || part.title,
      data: part.data
    };
  }
  const resource = part.type === 'resource' ? part.resource : null;
  if (resource && typeof resource === 'object' && typeof resource.blob === 'string') {
    return {
      type: 'file',
      mimeType: resource.mimeType,
      name: resource.name || part.name,
      data: resource.blob
    };
  }
  return null;
}

/** Decoded size of a base64 text, without its padding. */
function base64Bytes(data) {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

/**
 * The result as a hook reads it: the message the model would get or, before
 * it is written, the tool's result, where a file block (an MCP tool's base64)
 * is named with its type and size instead of its bytes.
 */
export function hookContentOf(result) {
  if (typeof result?.message?.content === 'string') return result.message.content;
  const raw = result?.rawResult;
  if (typeof raw === 'string') return raw;
  if (raw === undefined) return '';
  const blocks = Array.isArray(raw) ? raw : null;
  const value = blocks
    ? blocks.map(part => {
        const file = binaryOf(part);
        if (!file) return part;
        const { data, ...rest } = file;
        return { ...rest, bytes: base64Bytes(data), omitted: true };
      })
    : raw;
  return JSON.stringify(value);
}

/**
 * Whether the result is one of our integrations asking the person to sign in
 * (again). It goes through untouched: a hook must not hide the Connect card
 * or a scheduled task's Reconnect.
 */
export function isIntegrationSignIn(toolDef, result) {
  if (!toolDef?._integration) return false;
  const raw = resultValueOf(result?.rawResult ?? result?.message?.content);
  return integrationIssueOf(String(toolDef.id || ''), raw) !== null;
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
  // The stamp a tool got when the run started, and the platform's rules as
  // they are now: a "never run" rule saved during a run applies to its next call.
  const policyOf = (toolDef, platform) => {
    const policy = resolveToolApproval(toolDef, null, platform);
    if (policy.denied === true) return policy;
    const current = toolRuleFor(toolDef, null, platform);
    if (current?.decision === 'deny') return { ...policy, denied: true, rule: current };
    // An "ask first" rule saved during the run: asks from the next call on.
    if (current?.decision === 'ask' && policy.approval !== 'always') {
      return { ...policy, rule: current, askedByNewRule: true };
    }
    return policy;
  };

  return {
    name: 'tool-policy',

    mayTakeOver(ctx, info) {
      const toolDef = info?.toolDef;
      if (!toolDef || toolDef.interactive === true) return false;
      const platform = getPlatform();
      const policy = policyOf(toolDef, platform);
      if (policy.denied === true || policy.askedByNewRule === true) return true;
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
      // Read by the approval seams behind this one.
      if (policy.askedByNewRule === true) info.forceApproval = { rule: true };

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
     * Runs before an MCP tool's files are stored and before the result is
     * bounded and spilled, so the stored files, the spill, a later recall and
     * every seam after this one hold the result the hooks left. `result` holds
     * `rawResult` and, when the tool already wrote it, `message`.
     */
    async filterResult(ctx, info, result) {
      const toolDef = info?.toolDef;
      if (!toolDef || !result || (result.message === undefined && result.rawResult === undefined))
        return;
      if (isIntegrationSignIn(toolDef, result)) return;
      const platform = getPlatform();
      const ruleId = toolRuleIdOf(toolDef);
      const hooks = hooksFor(platform, 'postTool', ruleId);
      if (!hooks.length) return;
      const toolName = String(info.name || info.toolId || toolDef.id);
      const { content, changedBy, withheldBy } = await runPostToolHooks({
        hooks,
        payload: hookPayload('postTool', ctx, info, ruleId),
        content: hookContentOf(result),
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
