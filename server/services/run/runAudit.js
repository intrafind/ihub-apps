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
 * The audit source of a call, by the caller that made it: a person's chat is
 * `web`, a scheduled run is `schedule`.
 */
const SOURCE_BY_ORIGIN = Object.freeze({
  mcp: 'mcp',
  a2a: 'api',
  inference: 'api',
  schedule: 'schedule'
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

export default auditRefusal;
