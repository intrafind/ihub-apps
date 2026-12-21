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
 * @module services/run/runAudit
 */

import { logAudit } from '../AuditLogService.js';
import { recordSecurityEvent } from '../../telemetry/metrics.js';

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
