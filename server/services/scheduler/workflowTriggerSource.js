// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Workflow schedule triggers as a scheduler source.
 *
 * A workflow's `triggers: [{ type: 'schedule', cron, timezone }]` used to
 * become one in-memory `Cron` per trigger, created once at boot — editing,
 * adding or deleting a workflow changed nothing until the next restart. This
 * source reads the triggers from the config cache on every tick instead (a
 * cheap etag comparison), so a saved workflow's schedule applies right away,
 * and computes the next run with the same arithmetic as scheduled tasks.
 *
 * The schedules of personal workflows are read from the trigger store
 * (`workflow/triggers/triggerStore.js`), where every save of a personal
 * workflow writes them: at most once a minute, and at once after a save in
 * this process. A trigger an admin paused is left out.
 *
 * Firing is `TriggerManager.fireTrigger`, which runs the workflow as the
 * trigger's owner. Webhook triggers are not scheduling and stay with the
 * TriggerManager.
 *
 * Semantics kept from before: a slot missed while no process owned the
 * scheduler is skipped, not caught up. A slot found only slightly late (a
 * blocked event loop, a tick that ran long) still fires once.
 *
 * @module services/scheduler/workflowTriggerSource
 */
import configCache from '../../configCache.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import logger from '../../utils/logger.js';
import { nextSlot, normalizeSchedule, validateSchedule } from './schedule.js';
import { isUserWorkflowsEnabled } from '../userWorkflows/userWorkflowSettings.js';

/** How long the personal schedules read from the trigger store are kept. */
export const PERSONAL_REFRESH_MS = 60_000;

async function defaultPersonalSchedules() {
  if (!isUserWorkflowsEnabled()) return { items: [], generation: null };
  const { getWorkflowTriggerStore, MANUAL_PAUSE_REASONS } =
    await import('../workflow/triggers/triggerStore.js');
  let store;
  try {
    store = getWorkflowTriggerStore();
  } catch {
    return { items: [], generation: null };
  }
  const items = (await store.list()).filter(
    state =>
      state.personal === true &&
      state.kind === 'schedule' &&
      state.cron &&
      !MANUAL_PAUSE_REASONS.has(state.paused?.reason)
  );
  return {
    items: items.map(state => ({
      workflowId: state.workflowId,
      triggers: [
        { id: state.triggerId, type: 'schedule', cron: state.cron, timezone: state.timezone }
      ]
    })),
    generation: store.generation
  };
}

async function defaultStoreGeneration() {
  const { getWorkflowTriggerStore } = await import('../workflow/triggers/triggerStore.js');
  try {
    return getWorkflowTriggerStore().generation;
  } catch {
    return null;
  }
}

const COMPONENT = 'WorkflowTriggerSource';

export const WORKFLOW_TRIGGER_SOURCE_ID = 'workflow-triggers';

/** How late a slot may be found and still fire. */
export const WORKFLOW_LATE_GRACE_MS = 5 * 60_000;

function triggerKey(workflowId, triggerId) {
  return `${workflowId}:${triggerId}`;
}

async function defaultFire(workflowId, trigger) {
  const { getTriggerManager } = await import('../workflow/triggers/TriggerManager.js');
  return getTriggerManager().fireTrigger(workflowId, trigger);
}

async function defaultFireHeld() {
  const { getTriggerManager } = await import('../workflow/triggers/TriggerManager.js');
  return getTriggerManager().fireHeldIfResumed();
}

export class WorkflowTriggerSource {
  /**
   * @param {Object} [options]
   * @param {() => {data: Object[], etag: string|null}} [options.getWorkflows] - Enabled workflows.
   * @param {(workflowId: string, trigger: Object) => Promise<void>} [options.fire]
   * @param {() => boolean} [options.isEnabled] - Whether workflows are switched on.
   * @param {() => Promise<number>} [options.fireHeld] - Fires the schedule triggers held while
   *   unattended runs were paused once the stored pause says they are resumed
   *   (`TriggerManager.fireHeldIfResumed`); called on every tick.
   * @param {() => Promise<{items: Object[], generation: number|null}>} [options.getPersonal] -
   *   The schedules of personal workflows, as workflows (`{ workflowId, triggers }`).
   * @param {() => Promise<number|null>} [options.storeGeneration] - Changes on every write of
   *   the trigger store in this process.
   */
  constructor({
    getWorkflows = () => configCache.getWorkflows(false),
    fire = defaultFire,
    isEnabled = () => isFeatureEnabled('workflows', configCache.getFeatures() || {}),
    fireHeld = defaultFireHeld,
    getPersonal = defaultPersonalSchedules,
    storeGeneration = defaultStoreGeneration
  } = {}) {
    this.id = WORKFLOW_TRIGGER_SOURCE_ID;
    this.getWorkflows = getWorkflows;
    this.fire = fire;
    this.isEnabled = isEnabled;
    this.fireHeld = fireHeld;
    /** @type {Map<string, {workflowId: string, trigger: Object, schedule: Object, nextRunAt: number|null}>} */
    this.entries = new Map();
    this._etag = undefined;
    this._invalid = new Set();
    this.getPersonal = getPersonal;
    this.storeGeneration = storeGeneration;
    /** The schedules of personal workflows, apart from those of the workflow files. */
    this.personalEntries = new Map();
    this._personalReadAt = 0;
    this._personalGeneration = undefined;
  }

  /**
   * Bring the personal schedules in line with the trigger store: at most once
   * a minute, or at once after a write in this process.
   */
  async _syncPersonal(now) {
    const generation = await this.storeGeneration();
    const fresh =
      now - this._personalReadAt < PERSONAL_REFRESH_MS && generation === this._personalGeneration;
    if (fresh) return;
    let items;
    try {
      ({ items } = await this.getPersonal());
    } catch (error) {
      logger.warn('Personal workflow schedules could not be read', {
        component: COMPONENT,
        error: error.message
      });
      return;
    }
    this._personalReadAt = now;
    this._personalGeneration = generation;
    this.personalEntries = this._computeEntries(
      (items || []).map(item => ({ id: item.workflowId, triggers: item.triggers })),
      now,
      this.personalEntries
    );
  }

  /** Every schedule entry: the workflow files' and the personal workflows'. */
  _allEntries() {
    return [...this.entries.values(), ...this.personalEntries.values()];
  }

  /** Rebuild from the config cache. */
  async rebuild({ now }) {
    this._etag = undefined;
    this._personalReadAt = 0;
    this._sync(now);
  }

  clear() {
    this.entries.clear();
    this.personalEntries.clear();
    this._etag = undefined;
    this._personalReadAt = 0;
    this._personalGeneration = undefined;
  }

  /**
   * Bring the entries in line with the cached workflows. Entries whose
   * pattern did not change keep their next run; new or changed ones compute
   * it from now.
   */
  _sync(now) {
    const { data, etag } = this.getWorkflows() || {};
    if (etag && etag === this._etag) return;
    this._etag = etag || null;
    const next = this._computeEntries(data, now, this.entries);
    const added = [...next.keys()].filter(key => !this.entries.has(key));
    const removed = [...this.entries.keys()].filter(key => !next.has(key));
    if (added.length || removed.length) {
      logger.info('Workflow schedule triggers updated', {
        component: COMPONENT,
        active: next.size,
        added: added.length,
        removed: removed.length
      });
    }
    this.entries = next;
  }

  /**
   * The schedule entries of a set of workflows.
   *
   * @param {Object[]} workflows
   * @param {number} now
   * @param {Map} [previous] - Entries whose pattern is unchanged keep their next run.
   * @returns {Map}
   */
  _computeEntries(workflows, now, previous = new Map()) {
    const next = new Map();
    for (const workflow of Array.isArray(workflows) ? workflows : []) {
      if (!workflow?.id || !Array.isArray(workflow.triggers)) continue;
      for (const trigger of workflow.triggers) {
        if (trigger?.type !== 'schedule' || !trigger.id) continue;
        const key = triggerKey(workflow.id, trigger.id);
        const schedule = normalizeSchedule(
          { type: 'cron', cron: trigger.cron, timezone: trigger.timezone || 'UTC' },
          { timezone: 'UTC' }
        );
        const errors = validateSchedule(schedule, { now });
        if (errors.length > 0) {
          if (!this._invalid.has(key)) {
            this._invalid.add(key);
            logger.warn('Workflow schedule trigger ignored: invalid schedule', {
              component: COMPONENT,
              workflowId: workflow.id,
              triggerId: trigger.id,
              error: errors.map(e => e.message).join('; ')
            });
          }
          continue;
        }
        this._invalid.delete(key);
        const before = previous.get(key);
        const unchanged =
          before &&
          before.schedule.cron === schedule.cron &&
          before.schedule.timezone === schedule.timezone;
        next.set(key, {
          workflowId: workflow.id,
          trigger,
          schedule,
          nextRunAt: unchanged ? before.nextRunAt : this._nextAfter(schedule, now)
        });
      }
    }
    return next;
  }

  _nextAfter(schedule, now) {
    const slot = nextSlot(schedule, { after: now });
    return slot ? slot.getTime() : null;
  }

  async runDue({ now }) {
    if (!this.isEnabled()) return;
    // A resume made on another server reaches this one only through the
    // stored pause: the held triggers are fired here. Not awaited, like a fire.
    Promise.resolve()
      .then(() => this.fireHeld())
      .catch(error =>
        logger.error('Held workflow schedule triggers failed to fire', {
          component: COMPONENT,
          error: error.message
        })
      );
    this._sync(now);
    await this._syncPersonal(now);
    for (const entry of this._allEntries()) {
      if (entry.nextRunAt === null || entry.nextRunAt > now) continue;
      const late = now - entry.nextRunAt;
      entry.nextRunAt = this._nextAfter(entry.schedule, now);
      if (late > WORKFLOW_LATE_GRACE_MS) {
        logger.warn('Workflow schedule trigger slot missed; skipping to the next one', {
          component: COMPONENT,
          workflowId: entry.workflowId,
          triggerId: entry.trigger.id,
          lateMs: late
        });
        continue;
      }
      logger.info('Workflow schedule trigger due', {
        component: COMPONENT,
        workflowId: entry.workflowId,
        triggerId: entry.trigger.id
      });
      // Not awaited: a workflow run can take far longer than a tick.
      Promise.resolve()
        .then(() => this.fire(entry.workflowId, entry.trigger))
        .catch(error =>
          logger.error('Workflow schedule trigger failed to fire', {
            component: COMPONENT,
            workflowId: entry.workflowId,
            triggerId: entry.trigger.id,
            error: error.message
          })
        );
    }
  }

  describe() {
    return this._allEntries().map(entry => ({
      workflowId: entry.workflowId,
      triggerId: entry.trigger.id,
      cron: entry.schedule.cron,
      timezone: entry.schedule.timezone,
      nextRun: entry.nextRunAt ? new Date(entry.nextRunAt).toISOString() : null
    }));
  }

  /**
   * Schedule triggers as `TriggerManager.getActiveTriggers()` reports them.
   *
   * @returns {Array<Object>}
   */
  activeTriggers(now = Date.now()) {
    // Only the scheduler owner keeps entries; any other worker answers from
    // the config, with the next run computed from now.
    const entries =
      this.entries.size > 0 ? this.entries : this._computeEntries(this.getWorkflows()?.data, now);
    return [...entries.values(), ...this.personalEntries.values()].map(entry => ({
      workflowId: entry.workflowId,
      type: 'schedule',
      config: entry.trigger,
      nextRun: entry.nextRunAt ? new Date(entry.nextRunAt) : null
    }));
  }
}

export default WorkflowTriggerSource;
