// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What saving or deleting a workflow does to its triggers: checked and
 * stamped before the write, recorded in the trigger store and the audit log
 * after it. Shared by the admin workflow routes and the personal workflow
 * routes.
 *
 * @module services/workflow/triggers/adminTriggers
 */
import logger from '../../../utils/logger.js';
import configStore from '../../config/ConfigStore.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { logAudit } from '../../AuditLogService.js';
import { getTriggerManager } from './TriggerManager.js';
import { ownerRefOf, trustedOwnerOf } from './triggerRunner.js';
import { adminTriggersToStore, triggerChanges, triggerProblems } from './workflowTriggers.js';

const COMPONENT = 'WorkflowTriggers';

/**
 * Throw `VALIDATION_FAILED` (or `WORKFLOW_TRIGGER_TOO_OFTEN`) for triggers that cannot be stored.
 *
 * @param {Object[]|undefined} triggers
 * @param {Object} [options]
 * @param {number} [options.minIntervalMinutes=0]
 */
export function assertTriggersValid(triggers, { minIntervalMinutes = 0 } = {}) {
  const problems = triggerProblems(triggers, { minIntervalMinutes });
  if (problems.length === 0) return;
  const tooOften = problems.find(problem => problem.code === 'BELOW_MIN_INTERVAL');
  if (tooOften && minIntervalMinutes > 0) {
    throw new ServiceError(
      'WORKFLOW_TRIGGER_TOO_OFTEN',
      `A schedule may run at most once every ${minIntervalMinutes} minutes`,
      { details: { minIntervalMinutes, path: tooOften.path } }
    );
  }
  throw new ServiceError('VALIDATION_FAILED', 'Invalid workflow triggers', {
    details: { issues: problems }
  });
}

/**
 * Check and stamp the triggers of an admin workflow before it is written.
 *
 * @param {Object} req - The request; `req.user` is the saving admin.
 * @param {Object} workflow - The validated workflow; its `triggers` are replaced.
 * @param {Object[]|undefined} storedTriggers - The triggers stored before.
 * @returns {Object} The workflow to write.
 */
export function prepareAdminTriggers(req, workflow, storedTriggers) {
  assertTriggersValid(workflow.triggers);
  if (!Array.isArray(workflow.triggers)) return workflow;
  return {
    ...workflow,
    triggers: adminTriggersToStore(workflow.triggers, storedTriggers, req.user, workflow.id)
  };
}

/** How often the trigger store is written before a failed sync is left to the next save. */
const SYNC_ATTEMPTS = 3;

/**
 * Bring the trigger store in step with the triggers of a saved workflow. A
 * failed write is tried again a few times; one that still fails is logged and
 * leaves the store as it was until the workflow is saved again. Never throws.
 *
 * @param {Object} workflow - The workflow as written: `{ id, triggers }`.
 * @param {Object} options
 * @param {boolean} options.personal
 * @param {(trigger: Object) => {id: string, name?: string}|null} options.ownerOf
 * @param {Object} [options.store] - The trigger store, for tests.
 * @returns {Promise<boolean>} Whether the store is in step.
 */
export async function syncSavedTriggers(workflow, { personal, ownerOf, store } = {}) {
  const target = store || getTriggerManager().triggerStore();
  for (let attempt = 1; ; attempt += 1) {
    try {
      await target.syncWorkflow(workflow, { personal, ownerOf });
      return true;
    } catch (error) {
      if (attempt < SYNC_ATTEMPTS) continue;
      logger.warn('The triggers of a saved workflow could not be recorded', {
        component: COMPONENT,
        workflowId: workflow.id,
        attempts: attempt,
        error: error.message
      });
      return false;
    }
  }
}

/**
 * Record the triggers of a saved workflow: the trigger store, the webhook
 * lookup and one audit entry per trigger created, changed or removed.
 *
 * @param {Object} req
 * @param {Object} workflow - The workflow as written: `{ id, triggers }`.
 * @param {Object[]|undefined} before - Its triggers before the save.
 * @param {Object} options
 * @param {boolean} options.personal
 * @param {(trigger: Object) => {id: string, name?: string}|null} [options.ownerOf]
 * @param {Object} [options.store] - The trigger store, for tests.
 * @param {boolean} [options.synced] - The store was brought in step already,
 *   under the workflow's lock (`syncSavedTriggers`).
 */
export async function recordSavedTriggers(
  req,
  workflow,
  before,
  {
    personal,
    ownerOf = trigger => ownerRefOf(trustedOwnerOf(workflow.id, trigger)),
    store,
    synced = false
  } = {}
) {
  const manager = getTriggerManager();
  if (!synced) await syncSavedTriggers(workflow, { personal, ownerOf, store });
  if (!personal) manager.registerWorkflowTriggers(workflow);
  const { created, changed, removed } = triggerChanges(before, workflow.triggers);
  const old = new Map((before || []).map(trigger => [trigger?.id, trigger]));
  // Letting the runs change other systems without asking is a decision of its own.
  const consentNote = trigger => {
    const now = trigger.withoutAsking === true;
    if (now === (old.get(trigger.id)?.withoutAsking === true)) return '';
    return now
      ? '; its runs may change other systems without asking'
      : '; its runs ask before they change other systems';
  };
  const entries = [
    ...created.map(trigger => ['create', trigger, 'Added']),
    ...changed.map(trigger => ['update', trigger, 'Changed']),
    ...removed.map(trigger => ['delete', trigger, 'Removed'])
  ];
  for (const [action, trigger, verb] of entries) {
    logAudit({
      req,
      action,
      resource: 'workflowTrigger',
      resourceId: `${workflow.id}/${trigger.id}`,
      summary: `${verb} the ${trigger.type} trigger ${trigger.id} of workflow ${workflow.id}${action === 'delete' ? '' : consentNote(trigger)}`
    });
  }
}

/**
 * Forget the triggers of a deleted workflow.
 *
 * @param {string} workflowId
 * @param {Object} [options]
 * @param {boolean} [options.personal]
 */
export async function forgetWorkflowTriggers(workflowId, { personal = false } = {}) {
  const manager = getTriggerManager();
  if (!personal) manager.unregisterWorkflowTriggers(workflowId);
  try {
    await manager.triggerStore().removeWorkflow(workflowId);
  } catch (error) {
    logger.warn('The triggers of a deleted workflow could not be removed', {
      component: COMPONENT,
      workflowId,
      error: error.message
    });
  }
}

/**
 * A user is deleted: the admin workflow triggers they set keep no trace of
 * them. Their owner snapshot (name, e-mail, groups) is replaced by
 * `{ removedAt }`, and such a trigger starts nothing until an admin saves it.
 *
 * @param {string} userId
 * @param {Object} [options]
 * @param {Object} [options.store] - The config store, for tests.
 * @param {number} [options.now]
 * @returns {Promise<number>} How many triggers lost their owner.
 */
export async function forgetAdminTriggerOwner(
  userId,
  { store = configStore, now = Date.now() } = {}
) {
  if (!userId) return 0;
  const removedAt = new Date(now).toISOString();
  let forgotten = 0;
  for (const document of await store.listDocuments('workflows')) {
    const triggers = document?.data?.triggers;
    if (!document?.path || !Array.isArray(triggers)) continue;
    let changed = 0;
    const next = triggers.map(trigger => {
      if (String(trigger?.owner?.userId ?? '') !== String(userId)) return trigger;
      changed += 1;
      return { ...trigger, owner: { removedAt } };
    });
    if (changed === 0) continue;
    await store.writeJson(document.path, { ...document.data, triggers: next });
    forgotten += changed;
  }
  return forgotten;
}
