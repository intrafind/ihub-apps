// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whom a triggered workflow run acts as, and whether it may start at all.
 *
 * A run that a schedule or a webhook starts belongs to the trigger's owner
 * and acts with the owner's rights, as a run the owner started by hand would:
 *
 * - an admin workflow's trigger is owned by the admin who last set it; the
 *   admin workflow route stores a snapshot of that admin on the trigger
 *   (`owner`), the way a scheduled task stores its owner;
 * - a personal workflow's triggers are owned by the workflow's owner; the
 *   stored snapshot of the owner's groups (`ownerPrincipal`) is used.
 *
 * The principal is rebuilt on every fire against the current users and
 * groups (`scheduler/tasks/ownerPrincipal.js`), so an owner who is
 * deactivated, deleted, or loses the workflow starts nothing more: the
 * trigger pauses with the reason, and resumes by itself on the first fire
 * that finds the reason gone.
 *
 * A trigger an admin set before triggers had owners has no `owner`: it keeps
 * running as the non-privileged `system` principal until an admin saves it
 * again (`SYSTEM_TRIGGER_USER`). So does a trigger whose `owner` the save
 * route did not seal (`ownerSeal.js`): one that came with a marketplace item,
 * a copied file or a hand edit names nobody a run may act as.
 *
 * The owner snapshot of an admin trigger is kept current from the owner's own
 * requests (`principalRefresh.js` writes `ownerSeen` into the trigger's state),
 * the way a scheduled task's is; a save by the same admin stamps it anew.
 * A trigger whose owner was deleted keeps only `{ removedAt }`: it starts
 * nothing until an admin saves it.
 *
 * @module services/workflow/triggers/triggerRunner
 */
import configCache from '../../../configCache.js';
import { runLimitSettings } from '../../run/limits.js';
import { normalizeSchedule, validateSchedule } from '../../scheduler/schedule.js';
import {
  isOwnerSnapshotStale,
  resolveOwnerPrincipal,
  taskOwnerSnapshot
} from '../../scheduler/tasks/ownerPrincipal.js';
import { lookupUserWorkflowOwner } from '../../userWorkflows/userWorkflowAccess.js';
import {
  deniedCapabilities,
  structuralProblems,
  userWorkflowCatalog
} from '../../userWorkflows/userWorkflowCapabilities.js';
import { filterByPermissions } from '../workflowAccess.js';
import { isTriggerOwnerSealed } from './ownerSeal.js';

/** The principal of a trigger that has no owner: no groups, no admin. */
export const SYSTEM_TRIGGER_USER = Object.freeze({
  id: 'system',
  name: 'System Trigger',
  groups: []
});

/**
 * The snapshot of an admin who sets a trigger, stored on the trigger as `owner`.
 *
 * @param {Object} user - `req.user`.
 * @returns {Object}
 */
export function triggerOwnerSnapshot(user) {
  return taskOwnerSnapshot(user, 'default');
}

/**
 * The owner snapshot of an admin workflow's trigger that a run may act as:
 * one the save route sealed for this workflow and trigger, or null.
 *
 * @param {string} workflowId
 * @param {Object} trigger
 * @returns {Object|null}
 */
export function trustedOwnerOf(workflowId, trigger) {
  const snapshot = trigger?.owner;
  if (!snapshot?.userId) return null;
  return isTriggerOwnerSealed(snapshot, workflowId, trigger.id) ? snapshot : null;
}

/** Whether an admin trigger's owner was deleted: only a tombstone is left. */
export function isOwnerRemoved(trigger) {
  return Boolean(trigger?.owner && !trigger.owner.userId && trigger.owner.removedAt);
}

/**
 * The snapshot as the owner was last seen: the groups and time of their last
 * request, when that is newer than the snapshot (`state.ownerSeen`).
 */
function seenSnapshot(snapshot, state) {
  const seen = state?.ownerSeen;
  if (!seen?.at || String(state.ownerId) !== String(snapshot.userId)) return snapshot;
  const seenAt = Date.parse(seen.at);
  const captured = Date.parse(snapshot.capturedAt || '');
  if (!Number.isFinite(seenAt) || (Number.isFinite(captured) && captured >= seenAt)) {
    return snapshot;
  }
  return {
    ...snapshot,
    capturedAt: seen.at,
    ...(Array.isArray(seen.groups) ? { groups: seen.groups.map(String) } : {})
  };
}

/** `{ id, name }` of a trigger's owner, from an owner snapshot. */
export function ownerRefOf(snapshot) {
  if (!snapshot?.userId) return null;
  return { id: String(snapshot.userId), name: String(snapshot.name || snapshot.userId) };
}

/**
 * The problems of a schedule trigger: an unusable pattern or time zone, or,
 * with `minIntervalMinutes`, one that runs more often than that.
 *
 * @param {Object} trigger - `{ cron, timezone }`.
 * @param {Object} [options]
 * @param {number} [options.minIntervalMinutes=0]
 * @param {number} [options.now]
 * @returns {Array<{field: string, code: string, message: string}>}
 */
export function scheduleProblems(trigger, { minIntervalMinutes = 0, now = Date.now() } = {}) {
  const schedule = normalizeSchedule(
    { type: 'cron', cron: trigger?.cron, timezone: trigger?.timezone || 'UTC' },
    { timezone: 'UTC', now }
  );
  return validateSchedule(schedule, { minIntervalMinutes, now });
}

/**
 * Whom a personal workflow's trigger runs as.
 *
 * @param {Object} record - The stored personal workflow.
 * @param {Object} trigger
 * @param {Object} options
 * @param {Object} options.settings - `userWorkflowSettings(...)`.
 * @param {number} [options.now]
 * @param {Function} [options.lookupOwner] - `lookupUserWorkflowOwner`, for tests.
 * @param {Function} [options.catalog] - `userWorkflowCatalog`, for tests.
 * @returns {{ok: true, user: Object, owner: Object} | {ok: false, pause?: string,
 *   owner: Object|null}}
 */
export function personalTriggerRunner(
  record,
  trigger,
  {
    settings,
    now = Date.now(),
    lookupOwner = lookupUserWorkflowOwner,
    catalog = userWorkflowCatalog
  } = {}
) {
  const owner = { id: String(record.ownerId), name: String(record.ownerName || record.ownerId) };
  const lookup = lookupOwner(record, { settings, now });
  if (!lookup.active || lookup.stale) {
    // A lookup that could not be made is tried again at the next fire.
    if (lookup.reason === 'OWNER_LOOKUP_FAILED') return { ok: false, owner };
    return { ok: false, pause: 'owner_inactive', owner };
  }
  const user = lookup.principal;
  if (!lookup.mayHold) return { ok: false, pause: 'owner_no_access', owner };
  if (user.permissions?.userWorkflowTriggers !== true) {
    return { ok: false, pause: 'not_allowed', owner };
  }
  if (
    trigger.type === 'schedule' &&
    scheduleProblems(trigger, {
      minIntervalMinutes: settings.triggers.minIntervalMinutes,
      now
    }).length > 0
  ) {
    return { ok: false, pause: 'too_often', owner };
  }
  const definition = record.definition || {};
  const tools = catalog();
  if (
    structuralProblems(definition, tools).length > 0 ||
    deniedCapabilities(definition, {
      owner: user,
      ownerStale: false,
      runner: user,
      settings,
      catalog: tools
    }).length > 0
  ) {
    return { ok: false, pause: 'owner_no_access', owner };
  }
  return { ok: true, user, owner };
}

/**
 * Whom an admin workflow's trigger runs as.
 *
 * @param {Object} workflow - The workflow as configured.
 * @param {Object} trigger - Its trigger, with `owner` when an admin set it since triggers have owners.
 * @param {Object} [options]
 * @param {Object|null} [options.state] - The trigger's stored state: `ownerSeen` refreshes the snapshot.
 * @param {Object} [options.platform]
 * @param {number} [options.now]
 * @param {Function} [options.resolve] - `resolveOwnerPrincipal`, for tests.
 * @returns {{ok: true, user: Object, owner: Object|null} | {ok: false, pause?: string,
 *   owner: Object|null}}
 */
export function adminTriggerRunner(
  workflow,
  trigger,
  {
    state = null,
    platform = configCache.getPlatform() || {},
    now = Date.now(),
    resolve = resolveOwnerPrincipal
  } = {}
) {
  if (isOwnerRemoved(trigger)) return { ok: false, pause: 'owner_inactive', owner: null };
  const sealed = trustedOwnerOf(workflow?.id, trigger);
  if (!sealed) return { ok: true, user: { ...SYSTEM_TRIGGER_USER }, owner: null };
  const snapshot = seenSnapshot(sealed, state);
  const owner = ownerRefOf(snapshot);
  const resolved = resolve({ owner: snapshot }, { platform });
  if (!resolved?.ok) {
    if (resolved?.action === 'retry') return { ok: false, owner };
    return { ok: false, pause: 'owner_inactive', owner };
  }
  if (
    isOwnerSnapshotStale(
      { owner: snapshot },
      { now, maxAgeDays: runLimitSettings(platform).principalMaxAgeDays }
    )
  ) {
    return { ok: false, pause: 'owner_inactive', owner };
  }
  if (filterByPermissions([workflow], resolved.user).length === 0) {
    return { ok: false, pause: 'owner_no_access', owner };
  }
  return { ok: true, user: resolved.user, owner };
}
