// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The audit entry of a call the run service or the tool runner refused: an
 * app a principal may not run, a tool outside the grant of a run.
 *
 * A refusal is written to the audit log (`AuditLogService.logAudit`, action
 * `execute`, result `failure`) with the principal as the actor, so an admin
 * sees who tried what and why it was refused. Writing it never fails the
 * caller: the audit log swallows its own errors. Each refusal also counts as
 * `access_refused` on `ihub.security.events`.
 *
 * What the tool calls of agents changed goes to a record of its own
 * ({@link auditAgentToolCall}, `agents/agentChanges.js`), not to the audit log:
 * it is kept per agent and for its own period.
 *
 * @module services/run/runAudit
 */

import { logAudit } from '../AuditLogService.js';
import logger from '../../utils/logger.js';
import { recordAgentChangeEntry, recordSecurityEvent } from '../../telemetry/metrics.js';
import { runAgentIdOf } from '../agents/runAgentRef.js';

/**
 * The audit source of a call, by the caller that made it: a person's chat,
 * and a report or handoff that wakes it, is `web`; a scheduled run and a
 * follow-up the chat scheduled are `schedule`; a webhook call is `api`.
 */
const SOURCE_BY_ORIGIN = Object.freeze({
  mcp: 'mcp',
  a2a: 'api',
  inference: 'api',
  webhook: 'api',
  schedule: 'schedule',
  followup: 'schedule'
});

/**
 * Record a refusal in the audit log.
 *
 * @param {Object} params
 * @param {Object|null} params.principal - who asked
 * @param {'app'|'tool'} params.resource
 * @param {string} params.resourceId
 * @param {string} params.code - why it was refused
 * @param {string} [params.origin] - the caller (`chat`, `schedule`, `inference`, `subagent`, `mcp`, `a2a`)
 * @param {string|null} [params.runId] - the run the refused call belongs to
 * @param {string|null} [params.parentRunId] - the run that started that run
 * @param {string} params.summary
 * @returns {Object|null} the entry, or null when none was written
 */
export function auditRefusal({
  principal,
  resource,
  resourceId,
  code,
  origin,
  runId,
  parentRunId,
  summary
}) {
  const actor = principal?.id
    ? {
        id: String(principal.id),
        username: principal.username,
        name: principal.name,
        groups: Array.isArray(principal.groups) ? [...principal.groups] : [],
        authenticated: principal.id !== 'anonymous'
      }
    : { id: 'unknown', username: 'unknown', groups: [], authenticated: false };
  // Counted on its own: the audit log derives no security event from a failure
  // other than a login. Who and what stay in the audit entry.
  recordSecurityEvent('access_refused');
  return logAudit({
    action: 'execute',
    resource,
    resourceId: String(resourceId || ''),
    summary,
    result: 'failure',
    source: SOURCE_BY_ORIGIN[origin] || 'web',
    actor,
    details: {
      code,
      ...(origin ? { origin } : {}),
      ...(runId ? { runId: String(runId) } : {}),
      ...(parentRunId ? { parentRunId: String(parentRunId) } : {})
    }
  });
}

/**
 * Record a call the taint gate held (`seams/taintGate.js`): a tainted run that
 * nobody watches tried an external write or a destructive call. Written as a
 * failed `execute` with the code `TOOL_PARKED`, and counted as `tool_parked`
 * on `ihub.security.events`. `asked` says whether a person was asked to
 * approve it, or it was refused because nobody could be.
 *
 * @param {Object} params
 * @param {Object|null} params.principal - whom the run acts as
 * @param {string} params.toolId
 * @param {boolean} params.asked
 * @param {string|null} [params.runId]
 * @param {string|null} [params.parentRunId]
 * @param {string} [params.runOrigin] - what woke the run (`followup`, `child_report`, …)
 * @returns {Object|null} the entry, or null when none was written
 */
export function auditParkedCall({ principal, toolId, asked, runId, parentRunId, runOrigin }) {
  recordSecurityEvent('tool_parked');
  const actor = principal?.id
    ? {
        id: String(principal.id),
        username: principal.username,
        name: principal.name,
        groups: Array.isArray(principal.groups) ? [...principal.groups] : [],
        authenticated: principal.id !== 'anonymous'
      }
    : { id: 'unknown', username: 'unknown', groups: [], authenticated: false };
  return logAudit({
    action: 'execute',
    resource: 'tool',
    resourceId: String(toolId || ''),
    summary: asked
      ? `Held tool ${toolId} for approval: the run read content from outside and nobody was present`
      : `Refused tool ${toolId}: the run read content from outside and nobody could approve`,
    result: 'failure',
    source: SOURCE_BY_ORIGIN[runOrigin] || 'web',
    actor,
    details: {
      code: 'TOOL_PARKED',
      asked: asked === true,
      ...(runOrigin ? { runOrigin } : {}),
      ...(runId ? { runId: String(runId) } : {}),
      ...(parentRunId ? { parentRunId: String(parentRunId) } : {})
    }
  });
}

export default auditRefusal;

/**
 * Record what a tool rule or an admin's tool hook decided on a call (#3195):
 * a refusal (`deny`, also counted as `tool_denied` on `ihub.security.events`),
 * an approval a hook forced (`ask`), or a result a post hook replaced or that
 * was withheld. Who and which tool is here, never in the metrics.
 *
 * @param {Object} params
 * @param {string|null} params.principalId - whom the run acts as (as the run log keeps it)
 * @param {string} params.ruleId - the tool's rule id (`mcp:hr:delete_file`)
 * @param {'deny'|'ask'|'allow'|'replace'|'withheld'} params.decision - `allow`: the review
 *   model let a call run without asking (#4485)
 * @param {'rule'|'hook'|'review'} params.by
 * @param {string} [params.hookId]
 * @param {string} [params.pattern] - the rule's pattern
 * @param {string} [params.scope] - `platform` or `app`, for a rule
 * @param {string} [params.code] - the tool result code the model got
 * @param {string|null} [params.runId]
 * @param {string} [params.runKind] - `chat`, `workflow`, `agent`, …
 * @param {boolean} [params.anonymous] - the run acts for nobody signed in
 * @param {string} [params.runOrigin] - what started the run (`schedule`, `followup`, `webhook`, …): the audit source
 * @returns {Object|null} the entry, or null when none was written
 */
export function auditToolPolicyDecision({
  principalId,
  ruleId,
  decision,
  by,
  hookId,
  pattern,
  scope,
  code,
  runId,
  runKind,
  runOrigin,
  anonymous = false
}) {
  if (decision === 'deny') recordSecurityEvent('tool_denied');
  const what =
    by === 'rule' ? `rule "${pattern}"` : by === 'review' ? 'review model' : `hook "${hookId}"`;
  const summaries = {
    allow: `Ran tool ${ruleId} without asking: ${what}`,
    deny: `Refused tool ${ruleId}: ${what}`,
    ask: `Asked a person before tool ${ruleId}: ${what}`,
    replace: `Replaced the result of tool ${ruleId}: ${what}`,
    withheld: `Withheld the result of tool ${ruleId}: ${what} failed`
  };
  return logAudit({
    action: 'execute',
    resource: 'tool',
    resourceId: String(ruleId || ''),
    summary: summaries[decision] || `Tool ${ruleId}: ${what}`,
    result: decision === 'deny' || decision === 'withheld' ? 'failure' : 'success',
    source: SOURCE_BY_ORIGIN[runOrigin] || 'web',
    actor: principalId
      ? {
          id: String(principalId),
          username: String(principalId),
          groups: [],
          authenticated: anonymous !== true
        }
      : { id: 'unknown', username: 'unknown', groups: [], authenticated: false },
    details: {
      decision,
      by,
      ...(hookId ? { hookId } : {}),
      ...(pattern ? { pattern } : {}),
      ...(scope ? { scope } : {}),
      ...(code ? { code } : {}),
      ...(runId ? { runId: String(runId) } : {}),
      ...(runKind ? { runKind } : {}),
      ...(runOrigin ? { runOrigin } : {})
    }
  });
}

/** The entries of {@link auditAgentToolCall} still being written. */
const pendingRecords = new Set();

/** Tools of the loop itself, which reach nothing outside the run. */
const isLoopTool = toolDef =>
  toolDef?.interactive === true ||
  toolDef?.isCompactionRecall === true ||
  toolDef?.isToolSearch === true;

/** The connected system a tool belongs to, by id and name; null for a tool of iHub. */
function integrationOf(toolDef, label) {
  const id = toolDef?._integration?.instanceId || toolDef?._mcp?.serverId || toolDef?._a2a?.agentId;
  return id ? { id: String(id), name: label || String(id) } : null;
}

/** The workflow run a step's call belongs to, from the chat id its refs carry. */
function workflowRunIdOf(refs) {
  const chatId = typeof refs?.chatId === 'string' ? refs.chatId : '';
  return chatId.startsWith('workflow:') ? chatId.slice('workflow:'.length) : null;
}

/** The agent a workflow run belongs to, from its stored refs. */
async function agentOfWorkflowRun(runId) {
  const { getRunSummaryRepository } = await import('../runtime/RunSummaryRepository.js');
  return runAgentIdOf((await getRunSummaryRepository().get(runId))?.refs || {});
}

async function writeAgentChange({
  agentId: known,
  workflowRunId,
  run,
  runId,
  parentRunId,
  toolDef,
  toolId,
  call
}) {
  const agentId = known || (await agentOfWorkflowRun(workflowRunId));
  if (!agentId) return;
  const [
    { appendAgentChange },
    { getAgentRepository },
    { isIdentityOfAgent },
    { trustOfTool },
    { toolDisplayOf }
  ] = await Promise.all([
    import('../agents/agentChanges.js'),
    import('../agents/AgentRepository.js'),
    import('../agents/runAgent.js'),
    import('./seams/taintGate.js'),
    import('../../utils/toolDisplay.js')
  ]);
  const sideEffect = toolDef ? (await trustOfTool(toolDef)).sideEffect : 'unknown';
  if (sideEffect === 'read') return;
  // The name now: the agent may be renamed or deleted later. Without it the
  // entry still names the agent by id.
  const agent = await getAgentRepository()
    .get(agentId)
    .catch(() => null);
  const display = toolDisplayOf(toolDef);
  const principalId = run?.principal?.id ? String(run.principal.id) : null;
  const ownIdentity =
    run?.principal?.agentIdentity?.agentId === agentId || isIdentityOfAgent(principalId, agentId);
  await appendAgentChange({
    ...call,
    agentId,
    agentVersion: run?.agentVersion ?? null,
    agentName: agent?.content?.name || null,
    actsAs: ownIdentity ? 'agent' : 'person',
    personId: ownIdentity ? null : principalId,
    integration: integrationOf(toolDef, display.integration),
    tool: { id: toolId, name: display.title || toolId },
    sideEffect,
    runId: runId ?? null,
    parentRunId: parentRunId ?? null,
    origin: run?.origin ?? null
  });
  recordAgentChangeEntry('recorded');
}

/** Codes of a failure after which nobody knows whether the call took effect. */
const TIMEOUT_CODES = new Set(['TIMEOUT', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'TOOL_TIMEOUT']);

/**
 * Whether a tool call ended in a timeout: the other system may have done what
 * it was asked to, so nobody knows what came of it.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isTimeout(error) {
  return Boolean(error) && (error.name === 'TimeoutError' || TIMEOUT_CODES.has(error.code));
}

/**
 * Record a tool call of an agent's run that may have changed something, once
 * it ended: the one place the agent loop, a workflow's Action step and a
 * stopped run write the change record through (`agents/agentChanges.js`).
 *
 * A call of a run without an agent, a trusted read and a tool of the loop
 * itself are not recorded. The entry says what ran where, for whom, who
 * allowed it and what came of it; the arguments and the result are not taken
 * here, so they cannot reach it.
 *
 * Returns at once and never throws: a write that fails is logged and counted
 * (`ihub.agent.changes`), and the run goes on.
 *
 * @param {Object} params
 * @param {Readonly<Object>|null} params.run - The run context: agent, version, principal, origin
 * @param {Object|null} [params.refs] - The refs of the run, for a run whose context names no agent:
 *   a step of a workflow (`chatId: 'workflow:<runId>'`) belongs to the agent of that run
 * @param {string|null} [params.runId] - Default the context's
 * @param {Object|null} params.toolDef - null when it is not known any more (after a restart)
 * @param {string} params.toolId
 * @param {string|null} [params.allowedBy] - Of `CHANGE_ALLOWED_BY`; none for a call that did not run
 * @param {string} params.result - Of `CHANGE_RESULTS`
 * @returns {void}
 */
export function auditAgentToolCall({
  run,
  refs = null,
  runId = run?.runId,
  toolDef,
  toolId,
  allowedBy = null,
  result
}) {
  const agentId = runAgentIdOf({ agentId: run?.agentId }) || runAgentIdOf(refs || {});
  const workflowRunId = agentId ? null : workflowRunIdOf(refs);
  if ((!agentId && !workflowRunId) || isLoopTool(toolDef)) return;
  const record = writeAgentChange({
    agentId,
    workflowRunId,
    run,
    runId,
    parentRunId: run?.parentRunId,
    toolDef,
    toolId: String(toolId || toolDef?.id || ''),
    call: { allowedBy, result, at: new Date().toISOString() }
  })
    .catch(error => {
      recordAgentChangeEntry('failed');
      logger.error('A change of an agent could not be recorded', {
        component: 'RunAudit',
        agentId,
        runId,
        toolId: toolDef?.id,
        error: error?.code || error?.name
      });
    })
    .finally(() => pendingRecords.delete(record));
  pendingRecords.add(record);
}

/** Wait until every entry handed to {@link auditAgentToolCall} is written or failed. */
export async function settleAgentToolCallRecords() {
  while (pendingRecords.size > 0) await Promise.all([...pendingRecords]);
}
