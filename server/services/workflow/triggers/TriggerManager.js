// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * TriggerManager
 *
 * Central registry for workflow triggers. It connects triggers to the
 * workflow engine so that fired triggers start a new workflow execution.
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
 * While an admin has paused unattended runs (`services/run/unattendedPause.js`)
 * no trigger that fires without a person starts a run: a schedule trigger is
 * held (one per trigger; it fires once when the runs are resumed, unless the
 * server restarted in between or the trigger was removed from the workflow)
 * and a webhook is refused with 503: a sender that retries on 503 sends it
 * again later, one that does not loses the event. New mail (`mailCheck.js`)
 * waits in its mailbox. A manual trigger, which a
 * person starts, is not held.
 *
 * A run a trigger starts belongs to the trigger's owner and acts with the
 * owner's rights (`triggerRunner.js`): the admin who set an admin workflow's
 * trigger, the owner of a personal workflow. It is registered under the owner,
 * so it shows in their My runs and Activity, and a question it asks goes to
 * them. An owner who may no longer run the workflow pauses the trigger; what
 * came of each fire is kept in the trigger store (`triggerStore.js`), for the
 * editor and the admin overview.
 *
 * The held schedule triggers are on the process that holds the scheduler
 * lock. The resume reaches it as an event when it is made in this process or
 * another worker of this host; on every scheduler tick it also reads the
 * stored pause again while it holds a trigger
 * ({@link TriggerManager#fireHeldIfResumed}), so a resume made on another
 * server releases them within a tick.
 *
 * @module services/workflow/triggers/TriggerManager
 */

import { isLegacyWorkflow } from '../legacyInventory.js';
import { WebhookTrigger } from './WebhookTrigger.js';
import {
  startSchedulerLockHeartbeat,
  stopSchedulerLockHeartbeat,
  isSchedulerOwner
} from './schedulerLock.js';
import configCache from '../../../configCache.js';
import logger from '../../../utils/logger.js';
import { findByIdCaseInsensitive } from '../../../utils/resourceLookup.js';
import { onUnattendedPauseChange, readUnattendedPause } from '../../run/unattendedPause.js';
import { startWorkflow } from '../startWorkflow.js';
import { withoutAdminRights } from '../../run/principalResolver.js';
import { UNATTENDED_STARTS } from '../v2/runTelemetry.js';
import { withRunLanguage } from '../v2/runLanguage.js';
import { getExecutionRegistry } from '../ExecutionRegistry.js';
import { recordWorkflowTriggerFire } from '../../../telemetry/metrics.js';
import {
  getUserWorkflowRepository,
  isUserWorkflowId
} from '../../userWorkflows/UserWorkflowRepository.js';
import { engineWorkflowOf } from '../../userWorkflows/userWorkflowDefinition.js';
import {
  currentUserWorkflowSettings,
  isUserWorkflowsEnabled
} from '../../userWorkflows/userWorkflowSettings.js';
import {
  MANUAL_PAUSE_REASONS,
  WorkflowTriggerStore,
  getWorkflowTriggerStore
} from './triggerStore.js';
import { adminTriggerRunner, personalTriggerRunner } from './triggerRunner.js';
import { openWebhookSecret } from './webhookSecrets.js';

/** Trigger types that fire without a person: held while unattended runs are paused. */
const UNATTENDED_TRIGGER_TYPES = UNATTENDED_STARTS;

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
    /** @type {import('../v2/engine.js').WorkflowEngineV2|null} */
    this.engine = null;
    /** @type {Function|null} Async function that returns workflow definitions */
    this.workflowLoader = null;
    /** @type {{activeTriggers: () => Object[]}|null} The scheduler's workflow trigger source. */
    this.scheduleSource = null;
    /**
     * Schedule triggers that came due while unattended runs were paused, one
     * per trigger: they fire once at the resume.
     * @type {Map<string, {workflowId: string, trigger: Object}>}
     */
    this.heldTriggers = new Map();
    /** @type {() => Promise<{paused: boolean}>} The pause of unattended runs as it stands. */
    this.readPause = () => readUnattendedPause();
    /** @type {(() => void)|null} */
    this._offPause = null;
    /** @type {() => import('./triggerStore.js').WorkflowTriggerStore} */
    this.triggerStore = () => {
      try {
        return getWorkflowTriggerStore();
      } catch {
        // No storage provider (a test, a broken boot): nothing is recorded.
        return new WorkflowTriggerStore();
      }
    };
    /** @type {() => import('../../userWorkflows/UserWorkflowRepository.js').UserWorkflowRepository} */
    this.personalWorkflows = () => getUserWorkflowRepository();
    /** Whether personal workflows are switched on. */
    this.personalEnabled = () => isUserWorkflowsEnabled();
  }

  /**
   * The workflow a trigger belongs to, as it is configured now, and the
   * trigger in it: an admin workflow from the workflow files, a personal one
   * from its document.
   *
   * @param {string} workflowId
   * @param {string} triggerId
   * @returns {Promise<{workflow: Object, trigger: Object|undefined, record: Object|null}|null>}
   */
  async loadTriggerWorkflow(workflowId, triggerId) {
    if (isUserWorkflowId(workflowId)) {
      if (!this.personalEnabled()) return null;
      const record = await this.personalWorkflows().get(workflowId);
      if (!record) return null;
      const workflow = engineWorkflowOf(record.id, record);
      const trigger = (record.triggers || []).find(item => item?.id === triggerId);
      return { workflow: { ...workflow, triggers: record.triggers || [] }, trigger, record };
    }
    if (!this.workflowLoader) return null;
    const workflow = findByIdCaseInsensitive(await this.workflowLoader(false), workflowId);
    if (!workflow) return null;
    const trigger = (workflow.triggers || []).find(item => item?.id === triggerId);
    return { workflow, trigger, record: null };
  }

  /**
   * A webhook trigger as it is configured now: an admin workflow's from the
   * workflow files (a saved change applies without a restart), a personal
   * workflow's from its document.
   *
   * @param {string} workflowId
   * @param {string} triggerId
   * @returns {Promise<{trigger: WebhookTrigger, workflow: Object, workflowId: string, triggerId: string,
   *   personal: boolean, record: Object|null}|undefined>}
   */
  async resolveWebhook(workflowId, triggerId) {
    let loaded = await this.loadTriggerWorkflow(workflowId, triggerId);
    if (!loaded && !isUserWorkflowId(workflowId)) {
      // A webhook URL made before V275 lowercased the workflow's ID.
      const ref = this.getWebhookTrigger(workflowId, triggerId);
      if (ref) loaded = await this.loadTriggerWorkflow(ref.workflowId, triggerId);
    }
    if (!loaded?.trigger || loaded.trigger.type !== 'webhook') return undefined;
    return {
      trigger: new WebhookTrigger({
        ...loaded.trigger,
        secret: openWebhookSecret(loaded.trigger.secret)
      }),
      workflow: loaded.workflow,
      workflowId: loaded.workflow.id,
      triggerId: loaded.trigger.id,
      personal: Boolean(loaded.record),
      record: loaded.record
    };
  }

  /**
   * Whether unattended runs are paused. A pause that cannot be read does not
   * hold a legacy trigger: it is logged, and the trigger fires as before.
   *
   * @returns {Promise<boolean>}
   */
  async isUnattendedPaused() {
    try {
      return (await this.readPause()).paused === true;
    } catch (error) {
      logger.warn({
        component: 'TriggerManager',
        message: 'The pause of unattended runs could not be read; triggers fire',
        error: error.message
      });
      return false;
    }
  }

  /**
   * Listen for the resume of unattended runs: the held schedule triggers fire
   * then. Called once the engine is set.
   */
  listenForResume() {
    if (this._offPause) return;
    this._offPause = onUnattendedPauseChange(view => {
      if (view?.paused === false) {
        this.fireHeldTriggers().catch(error =>
          logger.error({
            component: 'TriggerManager',
            message: 'Held workflow triggers could not be fired',
            error: error.message
          })
        );
      }
    });
  }

  /**
   * Fire the held schedule triggers once the stored pause says unattended
   * runs are resumed. The scheduler calls it on every tick: the resume event
   * reaches only the workers of the host that took the request, and the
   * scheduler lock may be held on another server. Reads nothing while no
   * trigger is held.
   *
   * @returns {Promise<number>} How many were fired
   */
  async fireHeldIfResumed() {
    if (this.heldTriggers.size === 0) return 0;
    let pause;
    try {
      pause = await this.readPause();
    } catch (error) {
      logger.warn({
        component: 'TriggerManager',
        message: 'The pause of unattended runs could not be read; held triggers wait',
        error: error.message
      });
      return 0;
    }
    if (pause?.paused !== false) return 0;
    return this.fireHeldTriggers();
  }

  /**
   * Fire the schedule triggers held during a pause, each once. A trigger the
   * workflow no longer has (removed or renamed during the pause) does not
   * fire; one that is still there fires with its current configuration.
   *
   * @returns {Promise<number>} How many were fired
   */
  async fireHeldTriggers() {
    const held = [...this.heldTriggers.values()];
    this.heldTriggers.clear();
    let fired = 0;
    for (const { workflowId, trigger } of held) {
      if ((await this.fireTrigger(workflowId, trigger, { heldReplay: true }))?.fired) fired += 1;
    }
    if (held.length > 0) {
      logger.info({
        component: 'TriggerManager',
        message: `Fired ${fired} of ${held.length} workflow schedule triggers held while unattended runs were paused`
      });
    }
    return fired;
  }

  /**
   * Connects this manager to the workflow engine so fired triggers
   * can start workflow executions.
   *
   * @param {import('../v2/engine.js').WorkflowEngineV2} engine
   */
  setEngine(engine) {
    this.engine = engine;
    this.listenForResume();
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

    // A workflow of nodes and edges starts nothing: its engine was removed.
    if (!workflow.triggers?.length || isLegacyWorkflow(workflow)) return;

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
    this._offPause?.();
    this._offPause = null;
    this.heldTriggers.clear();
    // Release the scheduler lock so another instance can take over promptly
    // rather than waiting for the TTL to lapse.
    stopSchedulerLockHeartbeat();
  }

  /**
   * Fires a trigger by starting a new workflow execution.
   * Reads the workflow as it is configured now, so the latest version runs,
   * and fires the trigger as the workflow has it now.
   *
   * Scheduled and webhook triggers run as the trigger's owner, with the
   * owner's rights (`triggerRunner.js`); a trigger without an owner (set
   * before triggers had owners) runs as the synthetic `system` user with NO
   * group memberships. A trigger an admin paused, or whose owner may no longer
   * run the workflow, starts nothing. Manual triggers may pass a `user` in
   * options to run as the calling user.
   *
   * @param {string} workflowId - ID of the workflow to execute
   * @param {Object} trigger - Trigger metadata
   * @param {string} trigger.id - Trigger identifier
   * @param {string} trigger.type - Trigger type ('schedule', 'webhook', 'mail', 'manual')
   * @param {Object} [trigger.initialData] - Data to pass as initial workflow input
   * @param {string} [trigger.executionId] - The id of the run, chosen by the server
   *   (`webhookCalls.js`: a repeated call names the same run)
   * @param {Object} [options] - Execution options
   * @param {Object} [options.user] - User to run the workflow as (defaults to the owner)
   * @param {boolean} [options.heldReplay] - A schedule trigger held during a pause fires now:
   *   like every fire, only while the workflow still has it, with its current configuration
   * @returns {Promise<{outcome: string, held?: true, fired?: true, paused?: true,
   *   reason?: string, executionId?: string, status?: string, startedAt?: string}|undefined>} `held` while unattended runs are
   *   paused: a schedule trigger fires at the resume, a webhook is refused by its route;
   *   `paused` when the trigger is paused (`reason`); `fired` once the workflow was started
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

    // Only the scheduler-lock owner ticks the scheduler, so a schedule or mail
    // trigger arrives here on one process. The guard stays as a backstop: such
    // a fire on a process that lost the lock mid-tick must not start a second
    // run. Manual / webhook triggers are user- or HTTP-initiated and always
    // fire.
    if (['schedule', 'mail'].includes(trigger.type) && !isSchedulerOwner()) {
      logger.debug({
        component: 'TriggerManager',
        message: `Skipping scheduled trigger '${trigger.id}' — not the scheduler-lock owner`,
        workflowId
      });
      return;
    }

    // Paused by an admin: nothing that fires without a person starts now.
    if (
      UNATTENDED_TRIGGER_TYPES.has(trigger.type) &&
      !options.user &&
      (await this.isUnattendedPaused())
    ) {
      if (trigger.type === 'schedule') {
        this.heldTriggers.set(webhookKey(workflowId, trigger.id), { workflowId, trigger });
      }
      logger.info({
        component: 'TriggerManager',
        message: `Trigger for workflow '${workflowId}' held: unattended runs are paused`,
        triggerId: trigger.id,
        triggerType: trigger.type
      });
      recordWorkflowTriggerFire({ kind: trigger.type, outcome: 'held' });
      return { held: true, outcome: 'held' };
    }

    const kind = trigger.type;
    const store = this.triggerStore();
    const finish = (outcome, extra = {}) => {
      if (UNATTENDED_TRIGGER_TYPES.has(kind)) recordWorkflowTriggerFire({ kind, outcome });
      return { outcome, ...extra };
    };

    try {
      const loaded = await this.loadTriggerWorkflow(workflowId, trigger.id);
      if (!loaded) {
        logger.error({
          component: 'TriggerManager',
          message: `Workflow not found: ${workflowId}`,
          workflowId
        });
        return finish('skipped');
      }
      const { workflow, record } = loaded;

      let fired = trigger;
      if (UNATTENDED_TRIGGER_TYPES.has(kind)) {
        // The trigger as it is configured now: the workflow may have changed
        // or dropped it since it came due (or since it was held during a pause).
        fired = loaded.trigger?.type === kind ? loaded.trigger : null;
        if (!fired) {
          logger.info({
            component: 'TriggerManager',
            message: `Trigger for workflow '${workflow.id}' not fired: the workflow no longer has it`,
            triggerId: trigger.id
          });
          return finish('skipped');
        }
      }
      // A schedule starts with the data configured now; a webhook with what it was sent.
      // Nobody's screen says a language, so the run asks and reports in the installation's.
      const initialData = withRunLanguage(
        workflow,
        kind === 'schedule'
          ? fired.initialData || {}
          : (trigger.initialData ?? fired.initialData ?? {}),
        configCache.getPlatform()?.defaultLanguage
      );

      // Whom the run acts as: the person who started it by hand, or the
      // trigger's owner.
      let user = options.user || null;
      let owner = user ? { id: String(user.id), name: user.name || user.id } : null;
      if (!user) {
        const state = await store.get(workflow.id, fired.id);
        // Held until a person acts: an admin's pause, or steps someone else
        // changed in a personal workflow, until its owner saves the triggers.
        if (MANUAL_PAUSE_REASONS.has(state?.paused?.reason)) {
          logger.info({
            component: 'TriggerManager',
            message: `Trigger for workflow '${workflow.id}' not fired: it is paused`,
            triggerId: fired.id,
            reason: state.paused.reason
          });
          return finish('paused', { paused: true, reason: state.paused.reason });
        }
        const runner = record
          ? personalTriggerRunner(record, fired, { settings: currentUserWorkflowSettings() })
          : adminTriggerRunner(workflow, fired, { state });
        owner = runner.owner;
        if (!runner.ok) {
          const outcome = runner.pause ? 'paused' : 'failed';
          await store.recordFire(workflow.id, fired.id, {
            outcome,
            kind,
            pause: runner.pause ? { reason: runner.pause } : null,
            owner
          });
          logger.warn({
            component: 'TriggerManager',
            message: `Trigger for workflow '${workflow.id}' not fired: its owner cannot run it`,
            triggerId: fired.id,
            reason: runner.pause || 'lookup_failed'
          });
          return finish(outcome, runner.pause ? { paused: true, reason: runner.pause } : {});
        }
        user = runner.user;
      }

      logger.info({
        component: 'TriggerManager',
        message: `Firing trigger for workflow '${workflow.id}'`,
        triggerId: fired.id,
        triggerType: fired.type
      });

      // A schedule, a webhook or a new mail started it, and nobody is present:
      // the run is recorded as its trigger's and acts without admin rights.
      // A person who starts a workflow by hand is present.
      const unattended = !options.user && UNATTENDED_TRIGGER_TYPES.has(kind);
      const state = await startWorkflow(
        workflow,
        initialData,
        {
          user: unattended ? withoutAdminRights(user) : user,
          chatId: `trigger-${Date.now()}`,
          ...(unattended ? { triggeredBy: kind } : {}),
          // The trigger's owner lets its runs change other systems without asking.
          ...(unattended && fired.withoutAsking === true ? { withoutAsking: true } : {}),
          ...(trigger.executionId ? { executionId: trigger.executionId } : {})
        },
        { v2: this.engine }
      );
      if (state?.executionId) {
        try {
          getExecutionRegistry().register(state.executionId, {
            userId: String(user.id),
            workflowId: workflow.id,
            workflowName: workflow.name,
            status: state.status,
            engine: state.engine,
            startedAt: state.createdAt,
            source: UNATTENDED_TRIGGER_TYPES.has(kind) ? kind : 'manual'
          });
        } catch (error) {
          logger.warn({
            component: 'TriggerManager',
            message: 'A triggered run could not be registered',
            error: error.message
          });
        }
      }
      if (UNATTENDED_TRIGGER_TYPES.has(kind)) {
        await store.recordFire(workflow.id, fired.id, {
          outcome: 'started',
          kind,
          runId: state?.executionId || null,
          owner
        });
      }
      return finish('started', {
        fired: true,
        executionId: state?.executionId || null,
        status: state?.status,
        startedAt: state?.createdAt
      });
    } catch (error) {
      logger.error({
        component: 'TriggerManager',
        message: `Failed to fire trigger for workflow '${workflowId}'`,
        error: error.message
      });
      if (UNATTENDED_TRIGGER_TYPES.has(kind)) {
        await store.recordFire(workflowId, trigger.id, { outcome: 'failed', kind });
      }
      return finish('failed');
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
