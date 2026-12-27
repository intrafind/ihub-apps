// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { z } from 'zod';

/**
 * Schema for a single audit-log entry.
 *
 * `action`, `result`, and `source` are constrained to known enums. `resource`
 * is intentionally a free-form string: the global audit middleware derives
 * resource names from request paths, so the set is open-ended.
 */
export const auditActions = [
  'create',
  'update',
  'delete',
  'toggle',
  // Starting something by hand: a manual retention run, a scheduled task run.
  'execute',
  'import',
  'export',
  'login',
  'logout',
  // Reading stored content when the admin asked for it to be audited
  // (project item text, spec 1 §11), and an admin's read of another person's chat or
  // run (`services/run/adminReadAudit.js`).
  'read',
  // Changing who may reach something: project members.
  'share',
  // Withdrawing a grant: an integration connection disconnected by its user or
  // an admin (`connection.revoke`), revoked upstream when the server supports it.
  'revoke',
  // A user asking for a catalog integration (`integration.request`) and an
  // admin's answer, or the request closing because it was installed
  // (`integration.requestDecision`).
  'request',
  'requestDecision',
  // A stored record that failed its integrity check (a run job, `runJob`).
  'verify',
  // A server start that overrode the check of the boot record (`IHUB_FORCE_BOOT=1`).
  'force_boot',
  // A person sent a message despite a content guardrail ("Send anyway", #4432).
  'override'
];

export const auditResults = ['success', 'failure'];

// `schedule`: what a scheduled run did with nobody there (a tool call it was refused).
// `system`: what the server did by itself (a forced start).
export const auditSources = ['web', 'mcp', 'api', 'admin', 'schedule', 'system'];

export const auditActorSchema = z.object({
  id: z.string().min(1),
  username: z.string(),
  // Display name at the time of the event. Optional: entries written before
  // it was recorded only carry `username`.
  name: z.string().optional(),
  groups: z.array(z.string()).prefault([]),
  authenticated: z.boolean()
});

export const auditEntrySchema = z.object({
  id: z.string().uuid(),
  ts: z.string().datetime(),
  actor: auditActorSchema,
  action: z.enum(auditActions),
  resource: z.string().min(1),
  resourceId: z.string().prefault(''),
  summary: z.string().prefault(''),
  result: z.enum(auditResults).prefault('success'),
  source: z.enum(auditSources).prefault('web'),
  requestId: z.string().optional(),
  // `null` is a valid value: when `audit.anonymizeIp: "drop"` the recorder
  // explicitly drops the IP to null so the field is preserved for log shape
  // consistency but contains no PII.
  ip: z.string().nullable().optional(),
  // Structured context for the entry's detail view, e.g. the groups a login
  // brought along (`details.groups`, see utils/loginGroupDetails.js).
  details: z.record(z.string(), z.unknown()).optional()
});

/**
 * Validate an audit entry. Returns `{ success, error }` and never throws so it
 * can be used as a warn-and-still-write gate.
 *
 * @param {Object} entry
 * @returns {{ success: boolean, error?: string }}
 */
export function validateAuditEntry(entry) {
  const result = auditEntrySchema.safeParse(entry);
  if (result.success) return { success: true };
  return {
    success: false,
    error: result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')
  };
}
