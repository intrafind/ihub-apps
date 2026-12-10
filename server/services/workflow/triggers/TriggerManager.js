// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * TriggerManager
 *
 * Central registry for workflow triggers. It connects triggers to the
 * WorkflowEngine so that fired triggers start a new workflow execution.
 *
 * Schedule triggers are not timers here any more: the unified scheduler
 * (`services/scheduler/`) reads them from the workflow configuration on every
 * tick and calls {@link TriggerManager#fireTrigger} when one is due — the same
 * scheduler that runs users' scheduled tasks. So a saved workflow's schedule
 * applies without a restart. This class keeps the webhook lookup table and the
 * firing logic.
 *
 * Uses a singleton pattern via getTriggerManager() / resetTriggerManager().
 *
 * @module services/workflow/triggers/TriggerManager
 */

import { WebhookTrigger } from './WebhookTrigger.js';
import {
  startSchedulerLockHeartbeat,
  stopSchedulerLockHeartbeat,
  isSchedulerOwner
} from './schedulerLock.js';
import logger from '../../../utils/logger.js';
import { findByIdCaseInsensitive } from '../../../utils/resourceLookup.js';

/** @type {TriggerManager|null} */
let triggerManagerInstance = null;

/**
 * Returns the singleton TriggerManager instance, creating it if needed.
 *
 * @returns {TriggerManager}
 */
export function getTriggerManager() {
  if (!triggerManagerInstance) {
    triggerManagerInstance = new TriggerManager();
  }
  return triggerManagerInstance;
}

/**
 * Tears down the singleton instance, stopping all active triggers.
 * Useful for tests and graceful shutdown.
 */
export function resetTriggerManager() {
  if (triggerManagerInstance) {
    triggerManagerInstance.unregisterAll();
  }
  triggerManagerInstance = null;
}

/**
 * Manages the lifecycle of all workflow triggers.
 *
 * Responsibilities:
 * - Register / unregister triggers when workflows are created, updated, or deleted
 * - Fire triggers by starting a new workflow execution via the WorkflowEngine
 * - Maintain a lookup map for webhook triggers so incoming HTTP requests can be routed
 *
 * @example
 * const manager = getTriggerManager();
 * manager.setEngine(engine);
 * manager.setWorkflowLoader(loadWorkflows);
 * manager.registerWorkflowTriggers(workflow);
 */
/**
 * Builds a composite key for the webhook trigger lookup map to avoid
 * collisions when two workflows define triggers with the same id.
 *
 * @param {string} workflowId
 * @param {string} triggerId
 * @returns {string} `${workflowId}:${triggerId}`
 */
function webhookKey(workflowId, triggerId) {
  return `${workflowId}:${triggerId}`;
}

export class TriggerManager {
  constructor() {
    /** @type {Map<string, Array<WebhookTrigger>>} workflowId -> webhook trigger instances */
    this.triggers = new Map();
    /** @type {Map<string, {trigger: WebhookTrigger, workflowId: string, triggerId: string}>} `${workflowId}:${triggerId}` -> ref */
    this.webhookTriggers = new Map();
    /** @type {import('../WorkflowEngine.js').WorkflowEngine|null} */
    this.engine = null;
    /** @type {Function|null} Async function that returns workflow definitions */
    this.workflowLoader = null;
    /** @type {{activeTriggers: () => Object[]}|null} The scheduler's workflow trigger source. */
    this.scheduleSource = null;
  }

  /**
   * Connects this manager to a WorkflowEngine instance so fired triggers
   * can start workflow executions.
   *
   * @param {import('../WorkflowEngine.js').WorkflowEngine} engine
   */
  setEngine(engine) {
    this.engine = engine;
    // Start the cross-process scheduler lock heartbeat once an engine is
    // attached. Only the lock owner will fire schedule triggers, so multiple
    // instances registering the same cron schedules won't double-fire.
    startSchedulerLockHeartbeat();
  }

  /**
   * Sets the function used to reload workflow definitions from disk.
   *
   * @param {Function} loader - Async function (includeDisabled: boolean) => Workflow[]
   */
  setWorkflowLoader(loader) {
    this.workflowLoader = loader;
  }

  /**
   * Registers the webhook triggers defined in a workflow's `triggers` array.
   * Any previously registered triggers for the same workflow are dropped first.
   * Schedule triggers are picked up by the scheduler from the workflow
   * configuration and need no registration.
   *
   * @param {Object} workflow - Workflow definition with an optional `triggers` array
   * @param {string} workflow.id - Unique workflow identifier
   * @param {Object[]} [workflow.triggers] - Trigger configurations
   */
  registerWorkflowTriggers(workflow) {
    // Always unregister first, so workflows that have ALL their triggers
    // removed in an update correctly stop firing.
    this.unregisterWorkflowTriggers(workflow.id);

    if (!workflow.triggers?.length) return;

    const instances = [];

    for (const triggerConfig of workflow.triggers) {
      try {
        if (triggerConfig.type === 'webhook') {
          const trigger = new WebhookTrigger(triggerConfig);
          instances.push(trigger);
          this.webhookTriggers.set(webhookKey(workflow.id, triggerConfig.id), {
            trigger,
            workflowId: workflow.id,
            triggerId: triggerConfig.id
          });
        }
      } catch (error) {
        logger.error({
          component: 'TriggerManager',
          message: `Failed to register trigger '${triggerConfig.id}' for workflow '${workflow.id}'`,
          error: error.message
        });
      }
    }

    if (instances.length > 0) {
      this.triggers.set(workflow.id, instances);
      logger.info({
        component: 'TriggerManager',
        message: `Registered ${instances.length} triggers for workflow '${workflow.id}'`,
        workflowId: workflow.id
      });
    }
  }

  /**
   * Stops and removes all triggers associated with a given workflow.
   *
   * @param {string} workflowId - The workflow whose triggers should be removed
   */
  unregisterWorkflowTriggers(workflowId) {
    const instances = this.triggers.get(workflowId);
    if (instances) {
      instances.forEach(t => t.stop?.());
      this.triggers.delete(workflowId);
    }
    // Always clean up webhook references for this workflow, even when
    // there were no instances in the map (defensive cleanup after restart).
    for (const [key, ref] of this.webhookTriggers) {
      if (ref.workflowId === workflowId) {
        this.webhookTriggers.delete(key);
      }
    }
  }

  /**
   * Stops and removes ALL registered triggers across all workflows.
   * Called during shutdown or reset.
   */
  unregisterAll() {
    for (const [workflowId] of this.triggers) {
      this.unregisterWorkflowTriggers(workflowId);
    }
    // Release the scheduler lock so another instance can take over promptly
    // rather than waiting for the TTL to lapse.
    stopSchedulerLockHeartbeat();
  }

  /**
   * Fires a trigger by starting a new workflow execution.
   * Reloads the workflow definition from disk to ensure the latest version is used.
   *
   * Scheduled and webhook triggers run as the synthetic 'system' user with
   * NO group memberships -- they are not admin. Manual triggers may pass a
   * `user` in options to run as the calling user.
   *
   * @param {string} workflowId - ID of the workflow to execute
   * @param {Object} trigger - Trigger metadata
   * @param {string} trigger.id - Trigger identifier
   * @param {string} trigger.type - Trigger type ('schedule', 'webhook', 'manual')
   * @param {Object} [trigger.initialData] - Data to pass as initial workflow input
   * @param {Object} [options] - Execution options
   * @param {Object} [options.user] - User to run the workflow as (defaults to system)
   */
  async fireTrigger(workflowId, trigger, options = {}) {
    if (!this.engine) {
      logger.error({
        component: 'TriggerManager',
        message: 'Cannot fire trigger: engine not set',
        workflowId
      });
      return;
    }

    // Only the scheduler-lock owner ticks the scheduler, so a schedule trigger
    // arrives here on one process. The guard stays as a backstop: a schedule
    // fire on a process that lost the lock mid-tick must not start a second
    // run. Manual / webhook triggers are user- or HTTP-initiated and always
    // fire.
    if (trigger.type === 'schedule' && !isSchedulerOwner()) {
      logger.debug({
        component: 'TriggerManager',
        message: `Skipping scheduled trigger '${trigger.id}' — not the scheduler-lock owner`,
        workflowId
      });
      return;
    }

    try {
      let workflow;
      if (this.workflowLoader) {
        const workflows = await this.workflowLoader(false);
        workflow = findByIdCaseInsensitive(workflows, workflowId);
      }

      if (!workflow) {
        logger.error({
          component: 'TriggerManager',
          message: `Workflow not found: ${workflowId}`,
          workflowId
        });
        return;
      }

      logger.info({
        component: 'TriggerManager',
        message: `Firing trigger for workflow '${workflowId}'`,
        triggerId: trigger.id,
        triggerType: trigger.type
      });

      // Default to a non-privileged system user. Callers (e.g. the manual
      // trigger admin endpoint) may pass their own authenticated user.
      const user = options.user || { id: 'system', name: 'System Trigger', groups: [] };

      await this.engine.start(workflow, trigger.initialData || {}, {
        user,
        chatId: `trigger-${Date.now()}`
      });
    } catch (error) {
      logger.error({
        component: 'TriggerManager',
        message: `Failed to fire trigger for workflow '${workflowId}'`,
        error: error.message
      });
    }
  }

  /**
   * Looks up a registered webhook trigger by workflow + trigger ID.
   *
   * @param {string} workflowId - The workflow ID
   * @param {string} triggerId - The trigger ID
   * @returns {{trigger: WebhookTrigger, workflowId: string, triggerId: string}|undefined}
   */
  getWebhookTrigger(workflowId, triggerId) {
    const exact = this.webhookTriggers.get(webhookKey(workflowId, triggerId));
    if (exact || typeof workflowId !== 'string') return exact;
    // A webhook URL made before V275 lowercased the workflow's ID still names it
    // in its old case. Only an unambiguous match counts.
    const wanted = workflowId.toLowerCase();
    const matches = [...this.webhookTriggers.values()].filter(
      ref => ref.triggerId === triggerId && ref.workflowId.toLowerCase() === wanted
    );
    return matches.length === 1 ? matches[0] : undefined;
  }

  /**
   * Returns a snapshot of all active triggers across all workflows.
   *
   * @returns {Object[]} Array of trigger info objects with workflowId, type, config, and nextRun
   */
  getActiveTriggers() {
    const result = [];
    for (const [workflowId, instances] of this.triggers) {
      for (const instance of instances) {
        result.push({ workflowId, type: 'webhook', config: instance.config, nextRun: null });
      }
    }
    return [...this.scheduleTriggers(), ...result];
  }

  /**
   * The schedule triggers the scheduler knows, with their next run.
   *
   * @returns {Object[]}
   */
  scheduleTriggers() {
    try {
      return this.scheduleSource?.activeTriggers() || [];
    } catch {
      return [];
    }
  }

  /**
   * Connect the scheduler source that fires schedule triggers, so the
   * trigger listing can report them.
   *
   * @param {{activeTriggers: () => Object[]}} source
   */
  setScheduleSource(source) {
    this.scheduleSource = source;
  }
}

export default TriggerManager;
