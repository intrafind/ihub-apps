// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Personal workflow access — who may see, run, change, share, hand over and
 * delete a personal workflow. The roles of personal apps
 * (`services/userApps/userAppAccess.js`), in the share format of user
 * prompts and skills:
 *
 *  - The **owner** may do everything, as long as they hold `userWorkflows`;
 *    sharing also needs `userWorkflowSharing`.
 *  - A share reaches a user, a group (inheritance resolved) or everyone
 *    signed in as `use` ("Can use": see and run) or `edit` ("Can edit": also
 *    change it, and share it when the caller holds `userWorkflowSharing`).
 *    The strongest matching share wins.
 *  - **Shares count only while the owner may hold and share personal
 *    workflows** and the account is active. Otherwise members still see the
 *    workflow and can do nothing else (`suspended`).
 *  - A shared workflow whose owner's account was deleted has no owner
 *    (`ownerLeft`). It runs for nobody; who it is shared with may still copy it.
 *  - A **full admin** who is no member may see, delete and hand over a
 *    workflow, and never run or change it.
 *  - **Anonymous** callers, OAuth clients, agents and third-party apps holding
 *    a user-delegated token never hold or see one. A **personal API key**
 *    reaches the workflows its user owns and no other.
 *
 * Pure, except {@link lookupUserWorkflowOwner}, which reads `users.json` and
 * the group configuration through `resolveOwnerPrincipal`.
 *
 * @module services/userWorkflows/userWorkflowAccess
 */
import { isAnonymousUser } from '../loop/runIdentity.js';
import { sharePermissionFor } from '../prompts/userPromptAccess.js';
import { resolveOwnerPrincipal } from '../scheduler/tasks/ownerPrincipal.js';

/** How long a shared workflow stays after its owner's account was deleted, as with agents. */
export const OWNERLESS_DAYS = 30;

/**
 * When a workflow without an owner is deleted; null for every other workflow.
 *
 * @param {Object} record
 * @returns {string|null} ISO time
 */
export function userWorkflowDeletionTime(record) {
  const left = Date.parse(record?.ownerLeft?.at);
  if (Number.isNaN(left)) return null;
  return new Date(left + OWNERLESS_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

/** What a caller without access gets. */
export const NO_ACCESS = Object.freeze({
  canView: false,
  canRun: false,
  canEdit: false,
  canShare: false,
  canDelete: false,
  canTransfer: false,
  canDuplicate: false,
  isOwner: false,
  access: null,
  readOnly: true,
  suspended: null
});

/** The owner lookup when nothing is known: no share grants anything. */
export const UNKNOWN_OWNER = Object.freeze({
  active: false,
  mayHold: false,
  mayShare: false,
  stale: true,
  principal: null,
  reason: 'OWNER_UNKNOWN'
});

/**
 * Whether a principal may hold personal workflows at all: signed in, a person
 * (not an OAuth client or an agent), and not a third-party app acting on a
 * user's behalf.
 *
 * @param {Object|undefined} user - `req.user`.
 * @returns {boolean}
 */
export function canHoldUserWorkflows(user) {
  if (isAnonymousUser(user)) return false;
  if (user.isOAuthClient || user.isAgent === true) return false;
  if (user.authMode === 'oauth_authorization_code') return false;
  return true;
}

/** Whether the request is made with a personal API key. */
export function isPersonalApiKey(user) {
  return user?.authMode === 'oauth_personal_key';
}

/**
 * Whether a principal may create personal workflows (`userWorkflows`).
 *
 * @param {Object|undefined} user - `req.user` with resolved permissions.
 * @returns {boolean}
 */
export function mayCreateUserWorkflows(user) {
  return canHoldUserWorkflows(user) && user.permissions?.userWorkflows === true;
}

/**
 * Whether a principal may share personal workflows (`userWorkflowSharing`).
 *
 * @param {Object|undefined} user - `req.user` with resolved permissions.
 * @returns {boolean}
 */
export function mayShareUserWorkflows(user) {
  return canHoldUserWorkflows(user) && user.permissions?.userWorkflowSharing === true;
}

/**
 * Whether the stored owner snapshot can no longer be trusted: the owner signs
 * in through an identity provider and the snapshot is older than
 * `limits.ownerSnapshotMaxAgeDays`. A local owner is never stale: their
 * groups are read from `users.json` on every lookup.
 *
 * @param {Object|null|undefined} record - Stored personal workflow.
 * @param {Object} settings - `userWorkflowSettings(...)`.
 * @param {number} [now] - Clock in milliseconds.
 * @returns {boolean}
 */
export function isOwnerSnapshotStale(record, settings, now = Date.now()) {
  const maxAgeDays = settings?.limits?.ownerSnapshotMaxAgeDays ?? 0;
  if (maxAgeDays <= 0) return false;
  if (record?.ownerPrincipal?.authMode === 'local') return false;
  const takenAt = Date.parse(record?.ownerPrincipalAt || '');
  if (!Number.isFinite(takenAt)) return true;
  return now - takenAt > maxAgeDays * 24 * 60 * 60 * 1000;
}

/**
 * What iHub knows about the owner of a personal workflow right now: the
 * owner's principal rebuilt from the stored snapshot and resolved against the
 * current group configuration. Any failure of the lookup reads as inactive.
 *
 * @param {Object} record - Stored personal workflow.
 * @param {Object} [options]
 * @param {Object} [options.settings] - `userWorkflowSettings(...)`.
 * @param {Function} [options.resolve] - `resolveOwnerPrincipal`, injectable for tests.
 * @param {number} [options.now] - Clock in milliseconds.
 * @returns {{active: boolean, mayHold: boolean, mayShare: boolean, stale: boolean,
 *   principal: Object|null, reason: string|null}}
 */
export function lookupUserWorkflowOwner(
  record,
  { settings, resolve = resolveOwnerPrincipal, now = Date.now() } = {}
) {
  const stale = isOwnerSnapshotStale(record, settings, now);
  if (!record?.ownerPrincipal) return { ...UNKNOWN_OWNER, stale };
  let resolved;
  try {
    resolved = resolve({ owner: record.ownerPrincipal });
  } catch (error) {
    resolved = { ok: false, code: 'OWNER_LOOKUP_FAILED', message: error.message };
  }
  if (!resolved?.ok || !resolved.user) {
    return {
      active: false,
      mayHold: false,
      mayShare: false,
      stale,
      principal: null,
      reason: resolved?.code || 'OWNER_LOOKUP_FAILED'
    };
  }
  const principal = resolved.user;
  return {
    active: true,
    mayHold: mayCreateUserWorkflows(principal),
    mayShare: mayShareUserWorkflows(principal),
    stale,
    principal,
    reason: null
  };
}

/**
 * The owner lookup for a request the owner makes: their rights are those of
 * the request.
 *
 * @param {Object} user - `req.user` of the owner.
 * @returns {ReturnType<typeof lookupUserWorkflowOwner>}
 */
export function ownerLookupFromRequest(user) {
  return {
    active: true,
    mayHold: mayCreateUserWorkflows(user),
    mayShare: mayShareUserWorkflows(user),
    stale: false,
    principal: user,
    reason: null
  };
}

/**
 * What the caller may do with one personal workflow.
 *
 * @param {Object|null} record - Stored personal workflow.
 * @param {Object|undefined} user - `req.user` with resolved permissions.
 * @param {Object} [context]
 * @param {string[]} [context.groups] - The caller's effective groups.
 * @param {boolean} [context.isAdmin] - Full admin. Ignored for a personal API key.
 * @param {ReturnType<typeof lookupUserWorkflowOwner>} [context.owner] - The owner lookup;
 *   without it no share grants anything.
 * @returns {{canView: boolean, canRun: boolean, canEdit: boolean, canShare: boolean,
 *   canDelete: boolean, canTransfer: boolean, canDuplicate: boolean, isOwner: boolean,
 *   access: 'owner'|'edit'|'use'|'admin'|null, readOnly: boolean,
 *   suspended: null|'ownerMayNotShare'|'ownerInactive'|'ownerGone'}}
 *
 * @example
 * const owner = lookupUserWorkflowOwner(record, { settings });
 * const permissions = userWorkflowPermissions(record, req.user, { groups, isAdmin, owner });
 * if (!permissions.canView) throw new ServiceError('NOT_FOUND', 'Workflow not found');
 */
export function userWorkflowPermissions(
  record,
  user,
  { groups = [], isAdmin = false, owner = UNKNOWN_OWNER } = {}
) {
  if (!record || !user || !canHoldUserWorkflows(user)) return NO_ACCESS;
  const isOwner = String(record.ownerId ?? '') === String(user.id);
  const viaApiKey = isPersonalApiKey(user);
  if (viaApiKey && !isOwner) return NO_ACCESS;
  const admin = isAdmin === true && !viaApiKey;

  if (isOwner) {
    const holds = mayCreateUserWorkflows(user);
    return {
      canView: true,
      canRun: holds,
      canEdit: holds,
      canShare: holds && mayShareUserWorkflows(user),
      canDelete: true,
      canTransfer: true,
      canDuplicate: holds,
      isOwner: true,
      access: 'owner',
      readOnly: !holds,
      suspended: null
    };
  }

  const shared = sharePermissionFor(record, user, groups);
  if (!shared) {
    if (!admin) return NO_ACCESS;
    return {
      ...NO_ACCESS,
      canView: true,
      canDelete: true,
      canTransfer: true,
      access: 'admin'
    };
  }

  const ownerInfo = owner || UNKNOWN_OWNER;
  let suspended = null;
  if (record.ownerLeft) suspended = 'ownerGone';
  else if (ownerInfo.active !== true) suspended = 'ownerInactive';
  else if (ownerInfo.mayHold !== true || ownerInfo.mayShare !== true) {
    suspended = 'ownerMayNotShare';
  }
  const works = suspended === null;
  const canEdit = works && shared === 'edit';
  return {
    canView: true,
    canRun: works,
    canEdit,
    canShare: canEdit && mayShareUserWorkflows(user),
    canDelete: admin,
    canTransfer: admin,
    // A copy runs with the copier's own rights, so it needs no owner.
    canDuplicate: (works || suspended === 'ownerGone') && mayCreateUserWorkflows(user),
    isOwner: false,
    access: shared,
    readOnly: !canEdit,
    suspended
  };
}
