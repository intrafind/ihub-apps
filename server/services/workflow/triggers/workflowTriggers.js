// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The triggers of a workflow as the editors send them, as they are stored,
 * and as they are shown.
 *
 * - **Secrets** are minted by the server (`POST …/triggers/{triggerId}/_new-secret`)
 *   and shown once. A read never returns one: a webhook trigger says
 *   `hasSecret` instead. A save that sends no secret keeps the stored one. They
 *   are stored encrypted (`webhookSecrets.js`).
 * - **Owners**: a trigger of an admin workflow belongs to the admin who set
 *   it. A save stamps the saving admin on a trigger that is new, changed, or
 *   has no owner yet, and keeps the stored owner of one that did not change
 *   (a save by that same admin stamps them anew, with their current groups).
 *   What a client sends as `owner` is ignored, and a stored owner is kept only
 *   when its seal verifies (`ownerSeal.js`).
 *
 * @module services/workflow/triggers/workflowTriggers
 */
import { randomBytes } from 'node:crypto';
import { isValidId } from '../../../utils/pathSecurity.js';
import { OWN_MAILBOX, sharedMailboxesOf } from '../../integrations/outlookMailConfig.js';
import { sealTriggerOwner } from './ownerSeal.js';
import { sealWebhookSecret } from './webhookSecrets.js';
import { isAdmin } from '../../../utils/authorization.js';
import {
  ownerRefOf,
  scheduleProblems,
  triggerOwnerSnapshot,
  trustedOwnerOf
} from './triggerRunner.js';

/** The kinds of trigger a workflow may have besides being started by hand. */
export const TRIGGER_KINDS = Object.freeze(['schedule', 'webhook', 'mail']);

/** The most triggers one workflow may have. */
export const MAX_TRIGGERS = 10;

/** Bytes of a minted webhook secret: 32 characters of base64url. */
const SECRET_BYTES = 24;

/** Keys a client may send for a trigger; everything else is the server's. */
const CLIENT_KEYS = Object.freeze([
  'id',
  'type',
  'cron',
  'timezone',
  'initialData',
  'path',
  'integration',
  'mailbox',
  'withoutAsking'
]);

/** Whether a trigger may name this mailbox: the person's own, or an address. */
function isMailbox(value) {
  return value === OWN_MAILBOX || sharedMailboxesOf([value]).length === 1;
}

/** Mint a webhook secret. */
export function mintWebhookSecret() {
  return randomBytes(SECRET_BYTES).toString('base64url');
}

/** What decides what a trigger does: a change of it is a change of the trigger. */
function configOf(trigger) {
  return JSON.stringify({
    type: trigger?.type,
    cron: trigger?.cron ?? null,
    timezone: trigger?.timezone ?? null,
    initialData: trigger?.initialData ?? null,
    integration: trigger?.integration ?? null,
    mailbox: trigger?.mailbox ?? null,
    // The owner's consent: whoever sets it is the owner from then on.
    withoutAsking: trigger?.withoutAsking === true
  });
}

function clientPart(trigger) {
  return Object.fromEntries(
    CLIENT_KEYS.filter(key => trigger?.[key] !== undefined).map(key => [key, trigger[key]])
  );
}

/**
 * The problems of a list of triggers as a client sent it.
 *
 * @param {Object[]} triggers
 * @param {Object} [options]
 * @param {number} [options.minIntervalMinutes=0] - Shortest time between two scheduled runs.
 * @param {number} [options.now]
 * @returns {Array<{path: string, code: string, message: string}>}
 */
export function triggerProblems(triggers, { minIntervalMinutes = 0, now = Date.now() } = {}) {
  if (triggers == null) return []; // No triggers: a save that does not touch them.
  if (!Array.isArray(triggers)) {
    return [{ path: 'triggers', code: 'INVALID', message: 'triggers must be a list' }];
  }
  const problems = [];
  if (triggers.length > MAX_TRIGGERS) {
    problems.push({
      path: 'triggers',
      code: 'TOO_MANY',
      message: `A workflow may have at most ${MAX_TRIGGERS} triggers`
    });
  }
  const seen = new Set();
  triggers.forEach((trigger, index) => {
    const at = `triggers.${index}`;
    if (!trigger || typeof trigger !== 'object' || !isValidId(trigger.id)) {
      problems.push({ path: `${at}.id`, code: 'INVALID', message: 'A trigger needs an id' });
      return;
    }
    if (seen.has(trigger.id)) {
      problems.push({ path: `${at}.id`, code: 'DUPLICATE', message: 'Trigger ids must differ' });
    }
    seen.add(trigger.id);
    if (!TRIGGER_KINDS.includes(trigger.type)) {
      problems.push({
        path: `${at}.type`,
        code: 'INVALID',
        message: `A trigger is one of: ${TRIGGER_KINDS.join(', ')}`
      });
      return;
    }
    if (trigger.withoutAsking !== undefined && typeof trigger.withoutAsking !== 'boolean') {
      problems.push({
        path: `${at}.withoutAsking`,
        code: 'INVALID',
        message: 'withoutAsking is true or false'
      });
    }
    if (trigger.type === 'mail') {
      if (!isValidId(trigger.integration)) {
        problems.push({
          path: `${at}.integration`,
          code: 'REQUIRED',
          message: 'Choose the mailbox to look into'
        });
      }
      if (trigger.mailbox !== undefined && !isMailbox(trigger.mailbox)) {
        problems.push({ path: `${at}.mailbox`, code: 'INVALID', message: 'Not a mailbox' });
      }
    }
    if (trigger.type === 'schedule') {
      for (const error of scheduleProblems(trigger, { minIntervalMinutes, now })) {
        problems.push({
          path: `${at}.${error.field === 'schedule.timezone' ? 'timezone' : 'cron'}`,
          code: error.code,
          message: error.message
        });
      }
    }
  });
  return problems;
}

/**
 * The triggers to store for an admin workflow: secrets kept, owners stamped.
 * An unchanged trigger keeps its owner when a full admin saves; any other
 * save makes the saver the owner of every trigger.
 *
 * @param {Object[]|undefined} incoming - The triggers of the saved workflow.
 * @param {Object[]|undefined} stored - The triggers stored before.
 * @param {Object} user - `req.user` of the saving admin.
 * @param {string} workflowId - The workflow's id, which the owner's seal covers.
 * @returns {Object[]|undefined}
 */
export function adminTriggersToStore(incoming, stored, user, workflowId) {
  if (!Array.isArray(incoming)) return incoming;
  const before = new Map((Array.isArray(stored) ? stored : []).map(item => [item?.id, item]));
  let snapshot = null;
  return incoming.map(trigger => {
    const previous = before.get(trigger.id);
    const next = clientPart(trigger);
    if (trigger.type === 'webhook') {
      // A secret an admin wrote into the file by hand is taken; otherwise the stored one stays.
      const secret =
        typeof trigger.secret === 'string' && trigger.secret.length >= 16
          ? trigger.secret
          : previous?.type === 'webhook'
            ? previous.secret
            : undefined;
      if (secret) next.secret = sealWebhookSecret(secret);
    }
    const unchanged = previous && configOf(previous) === configOf(trigger);
    // Another person's owner stays only when a full admin saves. A content
    // admin who changes the steps would otherwise have them run with the
    // rights of the admin who set the trigger; their save makes them the
    // owner, so the run acts with their own rights.
    const kept = unchanged && isAdmin(user) ? trustedOwnerOf(workflowId, previous) : null;
    if (kept && String(kept.userId) !== String(user?.id)) {
      next.owner = kept;
    } else {
      snapshot ??= triggerOwnerSnapshot(user);
      next.owner = sealTriggerOwner(snapshot, workflowId, trigger.id);
    }
    return next;
  });
}

/**
 * The triggers to store for a personal workflow: secrets kept; the owner is
 * the workflow's.
 *
 * @param {Object[]} incoming
 * @param {Object[]|undefined} stored
 * @returns {Object[]}
 */
export function personalTriggersToStore(incoming, stored) {
  const before = new Map((Array.isArray(stored) ? stored : []).map(item => [item?.id, item]));
  return (Array.isArray(incoming) ? incoming : []).map(trigger => {
    const next = clientPart(trigger);
    const previous = before.get(trigger.id);
    if (trigger.type === 'webhook' && previous?.type === 'webhook' && previous.secret) {
      next.secret = sealWebhookSecret(previous.secret);
    }
    return next;
  });
}

/**
 * A trigger as a reader sees it: no secret, whether there is one, and whom it runs as.
 *
 * @param {Object} trigger
 * @param {string} [workflowId] - The workflow's id: without it no owner is shown.
 * @returns {Object}
 */
export function triggerView(trigger, workflowId) {
  const { secret, owner: _owner, ...rest } = trigger || {};
  // Whom a run acts as: an owner the save route sealed, or nobody (`system`).
  const owner = workflowId === undefined ? null : trustedOwnerOf(workflowId, trigger);
  return {
    ...rest,
    ...(rest.type === 'webhook' ? { hasSecret: typeof secret === 'string' && secret !== '' } : {}),
    ...(owner ? { owner: ownerRefOf(owner) } : {})
  };
}

/**
 * A workflow with its triggers as a reader sees them.
 *
 * @param {Object} workflow
 * @returns {Object}
 */
export function withTriggerViews(workflow) {
  if (!workflow || !Array.isArray(workflow.triggers)) return workflow;
  return {
    ...workflow,
    triggers: workflow.triggers.map(trigger => triggerView(trigger, workflow.id))
  };
}

/**
 * What changed between two lists of triggers, for the audit log.
 *
 * @param {Object[]|undefined} before
 * @param {Object[]|undefined} after
 * @returns {{created: Object[], changed: Object[], removed: Object[]}}
 */
export function triggerChanges(before, after) {
  const old = new Map((Array.isArray(before) ? before : []).map(item => [item?.id, item]));
  const now = new Map((Array.isArray(after) ? after : []).map(item => [item?.id, item]));
  const created = [...now.values()].filter(item => !old.has(item.id));
  const changed = [...now.values()].filter(
    item => old.has(item.id) && configOf(old.get(item.id)) !== configOf(item)
  );
  const removed = [...old.values()].filter(item => !now.has(item.id));
  return { created, changed, removed };
}
