// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which audit entries are security events, for `ihub.security.events`.
 *
 * Every security-relevant action already writes an audit entry (who, what,
 * when). The counter adds the rate, so a SIEM or an alert can see a burst of
 * failed logins or a sudden run of permission changes without reading the
 * audit log; the detail stays in the audit log, never on the metric.
 *
 * @module telemetry/securityEvents
 */

/**
 * Audit resources whose changes alter who may do what; `agentConsent` lets an
 * agent act without asking when nobody is present, or withdraws that.
 */
const PERMISSION_RESOURCES = new Set(['group', 'credential', 'agentConsent']);
/** Audit resources of OAuth clients (iHub as authorization server). */
const OAUTH_CLIENT_RESOURCES = new Set(['oauthClient', 'oauthCimdClient', 'oauthCimd']);
/** What an admin reads of another person (`services/run/adminReadAudit.js`). */
const ADMIN_READ_RESOURCES = new Set(['chat', 'run', 'interaction', 'chatLessonCheck']);
/** Audit resources of sharing something with others. */
const SHARE_RESOURCES = new Set([
  'chatShare',
  'projectShare',
  'userAppShare',
  'userPromptShare',
  'userSkillShare'
]);

/**
 * The security event an audit entry stands for, or null.
 *
 * @param {{action: string, resource: string, result?: string}} entry
 * @returns {string|null} One of `SECURITY_EVENTS` (`metrics.js`)
 */
export function securityEventOfAudit({ action, resource, result } = {}) {
  if (action === 'login' && result === 'failure') return 'login_failure';
  // A stored run record that does not verify: changed outside iHub, or the key was replaced.
  if (resource === 'runJob' && action === 'verify' && result === 'failure') return 'job_integrity';
  // A content guardrail that found a key or password of this installation.
  if (resource === 'guardrail' && action === 'verify' && result === 'failure') {
    return 'guardrail_secret_hit';
  }
  // A person sent a message despite a content guardrail ("Send anyway").
  if (resource === 'guardrail' && action === 'override') return 'guardrail_overridden';
  if (result === 'failure') return null;
  // An admin who read another person's chat or run (`services/run/adminReadAudit.js`).
  if (action === 'read' && ADMIN_READ_RESOURCES.has(resource)) return 'admin_content_read';
  if (resource === 'telemetryContentCapture') return 'content_capture_change';
  if (resource === 'platform' && action === 'update') return 'admin_config_change';
  if (PERMISSION_RESOURCES.has(resource)) return 'permission_change';
  if (resource === 'user') return 'user_change';
  // An admin-issued static key for an OAuth client is a key like a personal one.
  if (resource === 'personalApiKey' || resource === 'oauthToken') return 'api_key_change';
  if (OAUTH_CLIENT_RESOURCES.has(resource)) return 'oauth_client_change';
  // A user consenting to a client (`/oauth/authorize`) writes the connection.
  if (resource === 'oauthConnection' && action === 'create') return 'oauth_grant';
  if (resource === 'oauthConnection' && (action === 'delete' || action === 'revoke')) {
    return 'oauth_revoke';
  }
  if (action === 'export') return 'bulk_export';
  if (SHARE_RESOURCES.has(resource) && action !== 'delete') return 'share_created';
  return null;
}
