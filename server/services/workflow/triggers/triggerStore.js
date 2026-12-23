// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The state of the triggers that start a workflow without a person.
 *
 * One document per trigger in the `workflow-triggers` namespace, keyed
 * `<workflowId>__<triggerId>` and filed under the trigger's owner, the person
 * a triggered run acts as:
 *
 * ```
 * { version, workflowId, triggerId, kind, personal, ownerId, ownerName,
 *   cron?, timezone?,                      // a personal schedule, for the scheduler
 *   paused: null | { reason, at, by? },    // why it starts nothing now
 *   lastFiredAt, lastOutcome, lastRunId,   // what came of the last fire
 *   webhookWindow: { start, count },       // the webhook calls of the hour
 *   mailCheck? }                           // what a mail trigger handled (`mailCheck.js`)
 * }
 * ```
 *
 * The workflow decides what a trigger is: an admin workflow's file, a personal
 * workflow's document. This store keeps what happens to it, so the editor can
 * say why a trigger is paused and the admin overview can show the last outcome.
 * A personal workflow's schedules are also written here, on every save
 * ({@link WorkflowTriggerStore#syncWorkflow}), because the scheduler cannot read
 * every personal workflow on every tick. Secrets never are.
 *
 * Every read-modify-write runs under `locks.withLock('workflow-trigger:<key>')`.
 *
 * @module services/workflow/triggers/triggerStore
 */
import { mailSourceOf, newMailCheck } from './mailState.js';
import logger from '../../../utils/logger.js';
import { isValidId } from '../../../utils/pathSecurity.js';
import { getStorage, readFacet } from '../../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';

const COMPONENT = 'WorkflowTriggerStore';

/** Namespace holding one document per trigger. */
export const WORKFLOW_TRIGGERS_NAMESPACE = RUNTIME_NAMESPACES.workflowTriggers;

/** Schema version stamped on every document written here. */
export const WORKFLOW_TRIGGER_STATE_VERSION = 1;

/** Owner of a trigger that has none: one set before triggers had owners. */
export const NO_OWNER = 'system';

/**
 * Why a trigger starts nothing.
 * - `admin`: an admin paused it; only an admin resumes it.
 * - `owner_inactive`: its owner's account is deleted, deactivated or cannot be checked.
 * - `owner_no_access`: its owner may no longer run the workflow.
 * - `not_allowed`: its owner may no longer let workflows run by themselves.
 * - `too_often`: a personal schedule runs more often than the admin allows.
 * - `changed_by_editor`: someone the owner shared a personal workflow with
 *   changed its steps; it starts nothing until the owner saves its triggers.
 * Every other reason clears itself on the first fire that finds it gone.
 */
export const PAUSE_REASONS = Object.freeze([
  'admin',
  'owner_inactive',
  'owner_no_access',
  'not_allowed',
  'too_often',
  'changed_by_editor'
]);

/** Pauses that only a person lifts: no fire clears them. */
export const MANUAL_PAUSE_REASONS = new Set(['admin', 'changed_by_editor']);

const PAGE_SIZE = 200;
const MAX_SCANNED = 20000;
const LOCK_OPTIONS = { ttlMs: 10000, waitMs: 5000 };
const HOUR_MS = 60 * 60 * 1000;
const KEY_SEPARATOR = '__';

/**
 * The key of a trigger's document, or null when the ids cannot make one.
 *
 * @param {string} workflowId
 * @param {string} triggerId
 * @returns {string|null}
 */
export function triggerStateKey(workflowId, triggerId) {
  if (!isValidId(workflowId) || !isValidId(triggerId)) return null;
  const key = `${workflowId}${KEY_SEPARATOR}${triggerId}`;
  return key.length <= 200 ? key : null;
}

/** The parts of a trigger the scheduler needs; never its secret. */
function scheduleOf(trigger) {
  return trigger?.type === 'schedule'
    ? { cron: String(trigger.cron || ''), timezone: String(trigger.timezone || 'UTC') }
    : { cron: null, timezone: null };
}

async function collect(documents, options) {
  const found = [];
  let cursor = null;
  do {
    const page = await documents.list(WORKFLOW_TRIGGERS_NAMESPACE, {
      limit: PAGE_SIZE,
      includeData: true,
      ...options,
      ...(cursor ? { cursor } : {})
    });
    found.push(...page.items.filter(doc => doc?.data));
    cursor = page.nextCursor;
  } while (cursor && found.length < MAX_SCANNED);
  return found;
}

export class WorkflowTriggerStore {
  /**
   * @param {Object} [options]
   * @param {import('../../../storage/DocumentStore.js').DocumentStore|null} [options.documents]
   * @param {import('../../../storage/LockManager.js').LockManager|null} [options.locks]
   * @param {() => number} [options.clock]
   */
  constructor({ documents = null, locks = null, clock = () => Date.now() } = {}) {
    this.documents = documents;
    this.locks = locks;
    this.clock = clock;
    /** Bumped on every write in this process: the scheduler re-reads personal schedules then. */
    this.generation = 0;
  }

  isAvailable() {
    return Boolean(this.documents && this.locks);
  }

  _withLock(key, fn) {
    return this.locks.withLock(`workflow-trigger:${key}`, fn, LOCK_OPTIONS);
  }

  /**
   * The state of one trigger.
   *
   * @returns {Promise<Object|null>}
   */
  async get(workflowId, triggerId) {
    const key = triggerStateKey(workflowId, triggerId);
    if (!this.isAvailable() || !key) return null;
    return (await this.documents.get(WORKFLOW_TRIGGERS_NAMESPACE, key))?.data || null;
  }

  /**
   * Every trigger state, or those of one workflow.
   *
   * @param {Object} [options]
   * @param {string} [options.workflowId]
   * @param {string} [options.ownerId]
   * @returns {Promise<Object[]>}
   */
  async list({ workflowId, ownerId } = {}) {
    if (!this.isAvailable()) return [];
    const options = {};
    if (workflowId) {
      if (!isValidId(workflowId)) return [];
      options.prefix = `${workflowId}${KEY_SEPARATOR}`;
    }
    if (ownerId) options.ownerId = String(ownerId);
    const docs = await collect(this.documents, options);
    return docs.map(doc => doc.data).filter(data => !workflowId || data.workflowId === workflowId);
  }

  /**
   * Change one trigger's state under its lock. `change` gets the stored state
   * (or a new one) and returns the next state, or null to write nothing.
   *
   * @param {string} workflowId
   * @param {string} triggerId
   * @param {(state: Object, info: {created: boolean}) => Object|null} change
   * @param {Object} [base] - Fields of a new document: `kind`, `ownerId`, `ownerName`, `personal`.
   * @returns {Promise<Object|null>} The state as stored, or null when nothing was written.
   */
  async update(workflowId, triggerId, change, base = {}) {
    const key = triggerStateKey(workflowId, triggerId);
    if (!this.isAvailable() || !key) return null;
    return this._withLock(key, async () => {
      const doc = await this.documents.get(WORKFLOW_TRIGGERS_NAMESPACE, key);
      const current = doc?.data || {
        version: WORKFLOW_TRIGGER_STATE_VERSION,
        workflowId,
        triggerId,
        kind: base.kind || null,
        personal: base.personal === true,
        ownerId: base.ownerId ? String(base.ownerId) : NO_OWNER,
        ownerName: base.ownerName ? String(base.ownerName) : null,
        cron: null,
        timezone: null,
        paused: null,
        lastFiredAt: null,
        lastOutcome: null,
        lastRunId: null,
        webhookWindow: null
      };
      const next = change(structuredClone(current), { created: !doc });
      if (!next) return null;
      const stored = await this.documents.put(WORKFLOW_TRIGGERS_NAMESPACE, key, next, {
        ownerId: next.ownerId || NO_OWNER,
        etag: doc ? doc.etag : null
      });
      this.generation += 1;
      return stored.data;
    });
  }

  /**
   * Bring the documents of one workflow in line with its triggers: each
   * trigger gets its kind, owner and (for a personal workflow) its schedule;
   * a trigger the workflow no longer has loses its document. The state
   * (paused, last outcome) of a trigger that stays is kept, and an owner
   * change clears an automatic pause.
   *
   * @param {Object} workflow - `{ id, triggers }`.
   * @param {Object} options
   * @param {boolean} options.personal - A personal workflow: its schedules are written too.
   * @param {(trigger: Object) => {id: string, name?: string}|null} options.ownerOf - The owner of
   *   a trigger, or null for one that has none.
   * @returns {Promise<void>}
   */
  async syncWorkflow(workflow, { personal, ownerOf }) {
    if (!this.isAvailable() || !isValidId(workflow?.id)) return;
    const triggers = (Array.isArray(workflow.triggers) ? workflow.triggers : []).filter(
      trigger => trigger && ['schedule', 'webhook', 'mail'].includes(trigger.type)
    );
    const keep = new Set();
    for (const trigger of triggers) {
      if (!triggerStateKey(workflow.id, trigger.id)) continue;
      keep.add(trigger.id);
      const owner = ownerOf(trigger);
      const ownerId = owner?.id ? String(owner.id) : NO_OWNER;
      const schedule = personal ? scheduleOf(trigger) : { cron: null, timezone: null };
      await this.update(
        workflow.id,
        trigger.id,
        (state, { created }) => {
          const ownerChanged = state.ownerId !== ownerId;
          // Another mailbox, or another person's: only mail from now on counts.
          const mailChanged =
            trigger.type === 'mail' &&
            (ownerChanged || state.mailCheck?.source !== mailSourceOf(trigger));
          const same =
            !created &&
            !ownerChanged &&
            !mailChanged &&
            state.kind === trigger.type &&
            state.personal === (personal === true) &&
            state.cron === schedule.cron &&
            state.timezone === schedule.timezone &&
            state.ownerName === (owner?.name ? String(owner.name) : state.ownerName);
          if (same) return null;
          return {
            ...state,
            kind: trigger.type,
            personal: personal === true,
            ownerId,
            ownerName: owner?.name ? String(owner.name) : null,
            ...schedule,
            ...(mailChanged ? { mailCheck: newMailCheck(trigger, this.clock()) } : {}),
            paused: ownerChanged && state.paused?.reason !== 'admin' ? null : state.paused
          };
        },
        { kind: trigger.type, personal, ownerId, ownerName: owner?.name }
      );
    }
    for (const state of await this.list({ workflowId: workflow.id })) {
      if (!keep.has(state.triggerId)) await this.remove(workflow.id, state.triggerId);
    }
  }

  /** Remove the document of one trigger. */
  async remove(workflowId, triggerId) {
    const key = triggerStateKey(workflowId, triggerId);
    if (!this.isAvailable() || !key) return;
    await this.documents.delete(WORKFLOW_TRIGGERS_NAMESPACE, key);
    this.generation += 1;
  }

  /** Remove the documents of every trigger of a workflow: it was deleted. */
  async removeWorkflow(workflowId) {
    for (const state of await this.list({ workflowId })) {
      await this.remove(workflowId, state.triggerId);
    }
  }

  /**
   * Remove every document filed under a person: what deleting a user does.
   * The triggers of admin workflows they set start nothing after that (their
   * owner no longer exists) until an admin saves the trigger again.
   *
   * @param {string} userId
   * @returns {Promise<number>} How many were removed.
   */
  async forgetOwner(userId) {
    if (!this.isAvailable() || !userId || userId === NO_OWNER) return 0;
    let removed = 0;
    for (const state of await this.list({ ownerId: String(userId) })) {
      await this.remove(state.workflowId, state.triggerId);
      removed += 1;
    }
    return removed;
  }

  /**
   * Record what came of a fire. A pause whose reason is gone is cleared; an
   * admin's pause is never cleared here.
   *
   * @param {string} workflowId
   * @param {string} triggerId
   * @param {Object} fire
   * @param {string} fire.outcome - `started`, `held`, `paused`, `skipped` or `failed`.
   * @param {string} [fire.kind]
   * @param {string|null} [fire.runId]
   * @param {Object|null} [fire.pause] - `{ reason }` to pause it, for an automatic reason.
   * @param {{id: string, name?: string}|null} [fire.owner]
   * @returns {Promise<Object|null>}
   */
  async recordFire(workflowId, triggerId, { outcome, kind, runId = null, pause, owner } = {}) {
    const at = new Date(this.clock()).toISOString();
    // A fire that started nothing may name an owner who no longer exists (a
    // deleted user): a document it creates is filed under nobody.
    const base =
      outcome === 'started' ? { kind, ownerId: owner?.id, ownerName: owner?.name } : { kind };
    try {
      return await this.update(
        workflowId,
        triggerId,
        state => {
          let paused = state.paused;
          const manual = MANUAL_PAUSE_REASONS.has(paused?.reason);
          if (pause?.reason && !manual) paused = { reason: pause.reason, at };
          else if (outcome === 'started' && !manual) paused = null;
          return {
            ...state,
            kind: state.kind || kind || null,
            paused,
            lastFiredAt: at,
            lastOutcome: outcome,
            lastRunId: runId || null
          };
        },
        base
      );
    } catch (error) {
      logger.warn('The outcome of a workflow trigger could not be recorded', {
        component: COMPONENT,
        error: error.message
      });
      return null;
    }
  }

  /**
   * Pause or resume a trigger by hand (an admin).
   *
   * @param {string} workflowId
   * @param {string} triggerId
   * @param {boolean} paused
   * @param {Object} options
   * @param {{id: string, name?: string}} options.actor
   * @param {Object} [options.base] - Fields of a new document.
   * @returns {Promise<Object|null>}
   */
  async setPaused(workflowId, triggerId, paused, { actor, base = {} } = {}) {
    const at = new Date(this.clock()).toISOString();
    return this.update(
      workflowId,
      triggerId,
      state => ({
        ...state,
        paused: paused
          ? { reason: 'admin', at, by: { id: String(actor?.id ?? ''), name: actor?.name || null } }
          : null
      }),
      base
    );
  }

  /**
   * Count one webhook call against the trigger's hourly limit.
   *
   * @param {string} workflowId
   * @param {string} triggerId
   * A call that then starts no run gives its count back ({@link releaseWebhookCall}).
   *
   * @param {number} limit - Runs per hour; 0 or less counts without a limit.
   * @returns {Promise<{allowed: boolean, count: number, retryAfterSeconds?: number}>}
   */
  async countWebhookCall(workflowId, triggerId, limit) {
    const now = this.clock();
    let result = { allowed: true, count: 0 };
    await this.update(workflowId, triggerId, state => {
      const window = state.webhookWindow;
      const fresh = !window || now - Date.parse(window.start) >= HOUR_MS;
      const count = fresh ? 0 : Number(window.count) || 0;
      if (limit > 0 && count >= limit) {
        const left = Date.parse(window.start) + HOUR_MS - now;
        result = { allowed: false, count, retryAfterSeconds: Math.max(1, Math.ceil(left / 1000)) };
        return null;
      }
      result = { allowed: true, count: count + 1 };
      return {
        ...state,
        webhookWindow: {
          start: fresh ? new Date(now).toISOString() : window.start,
          count: count + 1
        }
      };
    });
    return result;
  }

  /**
   * Give back a webhook call counted by {@link countWebhookCall} that started
   * no run (unattended runs held, the trigger paused, the start failed).
   *
   * @param {string} workflowId
   * @param {string} triggerId
   * @returns {Promise<void>}
   */
  async releaseWebhookCall(workflowId, triggerId) {
    const now = this.clock();
    try {
      await this.update(workflowId, triggerId, (state, { created }) => {
        const window = state.webhookWindow;
        if (created || !window || now - Date.parse(window.start) >= HOUR_MS) return null;
        const count = Number(window.count) || 0;
        if (count <= 0) return null;
        return { ...state, webhookWindow: { ...window, count: count - 1 } };
      });
    } catch (error) {
      logger.warn('A webhook call could not be given back', {
        component: COMPONENT,
        error: error.message
      });
    }
  }

  /**
   * Pause the triggers of a personal workflow whose steps someone other than
   * its owner changed, until the owner saves the triggers again.
   *
   * @param {string} workflowId
   * @param {{id: string, name?: string}} actor - Who changed the steps.
   * @returns {Promise<number>} How many were paused.
   */
  async pauseForEditorChange(workflowId, actor) {
    if (!this.isAvailable()) return 0;
    const at = new Date(this.clock()).toISOString();
    let paused = 0;
    for (const state of await this.list({ workflowId })) {
      if (!state.personal) continue;
      const stored = await this.update(workflowId, state.triggerId, current => {
        if (MANUAL_PAUSE_REASONS.has(current.paused?.reason)) return null;
        return {
          ...current,
          paused: {
            reason: 'changed_by_editor',
            at,
            by: { id: String(actor?.id ?? ''), name: actor?.name || null }
          }
        };
      });
      if (stored) paused += 1;
    }
    return paused;
  }

  /**
   * Lift the `changed_by_editor` pause of a personal workflow's triggers: its
   * owner saved the workflow or its triggers, and so has seen the change.
   *
   * @param {string} workflowId
   * @returns {Promise<number>} How many were resumed.
   */
  async clearEditorPause(workflowId) {
    if (!this.isAvailable()) return 0;
    let resumed = 0;
    for (const state of await this.list({ workflowId })) {
      if (state.paused?.reason !== 'changed_by_editor') continue;
      const stored = await this.update(workflowId, state.triggerId, current =>
        current.paused?.reason === 'changed_by_editor' ? { ...current, paused: null } : null
      );
      if (stored) resumed += 1;
    }
    return resumed;
  }

  /**
   * The owner of admin workflow triggers was seen (an authenticated request):
   * note their current groups and the time on every admin trigger they own,
   * so the owner's snapshot does not grow old while they keep signing in.
   *
   * @param {Object} user - `req.user`
   * @param {Object} [options]
   * @param {number} [options.now]
   * @returns {Promise<number>} How many were noted.
   */
  async noteOwnerSeen(user, { now = this.clock() } = {}) {
    if (!this.isAvailable() || !user?.id || String(user.id) === NO_OWNER) return 0;
    const ownerId = String(user.id);
    const at = new Date(now).toISOString();
    const groups = Array.isArray(user.groups) ? user.groups.map(String) : [];
    let noted = 0;
    for (const state of await this.list({ ownerId })) {
      if (state.personal || state.ownerId !== ownerId) continue;
      const stored = await this.update(state.workflowId, state.triggerId, (current, { created }) =>
        created || current.ownerId !== ownerId ? null : { ...current, ownerSeen: { at, groups } }
      );
      if (stored) noted += 1;
    }
    return noted;
  }
}

let cachedStore = null;
let cachedProvider = null;

/**
 * The process-wide store over the bootstrapped storage provider.
 *
 * @returns {WorkflowTriggerStore}
 */
export function getWorkflowTriggerStore() {
  const provider = getStorage();
  if (!cachedStore || cachedProvider !== provider) {
    cachedProvider = provider;
    cachedStore = new WorkflowTriggerStore({
      documents: readFacet(provider, 'documents'),
      locks: readFacet(provider, 'locks')
    });
  }
  return cachedStore;
}

export default WorkflowTriggerStore;
