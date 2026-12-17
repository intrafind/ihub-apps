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
import { ServiceError } from '../../../utils/ServiceError.js';
import { logAudit } from '../../AuditLogService.js';
import { getTriggerManager } from './TriggerManager.js';
import { ownerRefOf } from './triggerRunner.js';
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
    triggers: adminTriggersToStore(workflow.triggers, storedTriggers, req.user)
  };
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
 */
export async function recordSavedTriggers(
  req,
  workflow,
  before,
  { personal, ownerOf = trigger => ownerRefOf(trigger.owner), store } = {}
) {
  const manager = getTriggerManager();
  try {
    await (store || manager.triggerStore()).syncWorkflow(workflow, { personal, ownerOf });
  } catch (error) {
    logger.warn('The triggers of a saved workflow could not be recorded', {
      component: COMPONENT,
      workflowId: workflow.id,
      error: error.message
    });
  }
  if (!personal) manager.registerWorkflowTriggers(workflow);
  const { created, changed, removed } = triggerChanges(before, workflow.triggers);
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
      summary: `${verb} the ${trigger.type} trigger ${trigger.id} of workflow ${workflow.id}`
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
