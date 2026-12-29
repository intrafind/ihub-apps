// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The step state of a new-engine execution, kept per epoch of its job
 * (#3788, #3777 section 2.8).
 *
 * A new-engine execution runs as a job of the run executor. Every holder of
 * the job (a claim, a pickup after a restart, a takeover) has its own epoch,
 * and the engine keeps the state of the steps in one document per epoch
 * (namespace `workflow-step-states`, key `<executionId>__<epoch>`):
 *
 * - A holder writes only the document of its own epoch.
 * - A new holder starts from a copy of the highest document below its epoch,
 *   made once, when it opens its epoch.
 *
 * A holder that was taken over and goes on for a while (it stalled past the
 * takeover) writes into its own document only, which the new holder never
 * reads again: it cannot turn a step the new holder finished back into one
 * that did not finish. Epoch 0 is the document written at start, before any
 * job held the execution, and the one an execution that runs without a job
 * (started by a trigger) keeps for its whole life.
 *
 * Record:
 *
 * ```json
 * { "v": 1, "executionId": "…", "epoch": 2, "copiedFrom": 1,
 *   "steps": { "<stepId>": { "status", "output", "error", "startedAt", "completedAt",
 *                            "callId", "attempt", "wait" } },
 *   "updatedAt": "…" }
 * ```
 *
 * A step whose model waits for a person's approval keeps where it stands
 * (its transcript) in a document of its own, key `<executionId>__p<16 hex>`,
 * so the state of the steps stays small. It is deleted once the step is done.
 *
 * Documents are filed under the execution's owner and deleted with its state.
 *
 * @module services/workflow/v2/stepState
 */
import crypto from 'node:crypto';
import { getStorage } from '../../../storage/bootstrap.js';
import { EtagMismatchError } from '../../../storage/errors.js';
import { RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';
import { isValidId } from '../../../utils/pathSecurity.js';
import { epochKey, epochOfKey } from '../../run/jobs/lease.js';

/** The storage namespace of the step states. */
export const WORKFLOW_STEP_STATES_NAMESPACE = RUNTIME_NAMESPACES.workflowStepStates;

/** The epoch of the document written at start, before any job held the execution. */
export const START_EPOCH = 0;

/** An error with a code, as the routes map them. */
function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** The key of what a waiting step keeps. */
const pauseKey = (executionId, id) => `${executionId}__p${id}`;
const PAUSE_ID = /^[0-9a-f]{16}$/;

function isRecord(data) {
  return Boolean(data) && data.v === 1 && data.steps && typeof data.steps === 'object';
}

export class StepStateStore {
  /**
   * @param {Object} [options]
   * @param {Object|(() => Object)} [options.documents] - A document store, or a function that
   *   returns one (default the configured one).
   * @param {() => number} [options.now]
   */
  constructor({ documents, now = Date.now } = {}) {
    this._documentsOverride = documents || null;
    this._now = now;
  }

  _resolve() {
    const override = this._documentsOverride;
    if (typeof override === 'function') return override();
    return override || getStorage()?.documents || null;
  }

  _documents() {
    const documents = this._resolve();
    if (!documents) throw codedError('STORAGE_UNAVAILABLE', 'Workflow storage is unavailable');
    return documents;
  }

  _assertId(executionId) {
    if (!isValidId(executionId)) throw codedError('INVALID_EXECUTION_ID', 'Invalid executionId');
  }

  _record(executionId, epoch, steps, copiedFrom = null) {
    return {
      v: 1,
      executionId,
      epoch,
      copiedFrom,
      steps: structuredClone(steps || {}),
      updatedAt: new Date(this._now()).toISOString()
    };
  }

  /** Every epoch document of an execution, oldest first. @private */
  async _list(executionId) {
    const documents = this._documents();
    const out = [];
    let cursor = null;
    do {
      const page = await documents.list(WORKFLOW_STEP_STATES_NAMESPACE, {
        prefix: `${executionId}__`,
        limit: 1000,
        includeData: true,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) {
        const epoch = epochOfKey(executionId, doc.key);
        if (epoch !== null && isRecord(doc.data)) {
          out.push({ epoch, record: doc.data, ownerId: doc.ownerId ?? null });
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
    return out.sort((a, b) => a.epoch - b.epoch);
  }

  /**
   * Write the document of epoch 0 at start, create-only.
   *
   * @param {string} executionId
   * @param {Object} steps - The state entry of each step.
   * @param {Object} [options]
   * @param {string|null} [options.ownerId]
   * @returns {Promise<Object>} The record.
   */
  async create(executionId, steps, { ownerId = null } = {}) {
    this._assertId(executionId);
    const record = this._record(executionId, START_EPOCH, steps);
    try {
      await this._documents().put(
        WORKFLOW_STEP_STATES_NAMESPACE,
        epochKey(executionId, START_EPOCH),
        record,
        { etag: null, ownerId }
      );
    } catch (error) {
      if (error instanceof EtagMismatchError || error?.code === 'ETAG_MISMATCH') {
        throw codedError('CONFLICT', `Execution ${executionId} already has a step state`);
      }
      throw error;
    }
    return structuredClone(record);
  }

  /**
   * The highest epoch document of an execution, or null.
   *
   * @param {string} executionId
   * @returns {Promise<{epoch: number, record: Object, ownerId: string|null}|null>}
   */
  async latest(executionId) {
    this._assertId(executionId);
    const all = await this._list(executionId);
    return all.at(-1) ?? null;
  }

  /**
   * Open the document of a holder's epoch: the one there is, or a copy of the
   * highest one below it, created create-only. Two opens of one epoch (a
   * holder that came back to it) read the same document.
   *
   * @param {string} executionId
   * @param {number} epoch - The epoch of the job the caller holds.
   * @param {Object} [options]
   * @param {Object} [options.fallback] - The steps when no document is there at all (an
   *   execution stored before step states existed).
   * @param {string|null} [options.ownerId]
   * @returns {Promise<Object>} The record of the epoch.
   */
  async open(executionId, epoch, { fallback = {}, ownerId = null } = {}) {
    this._assertId(executionId);
    if (!Number.isInteger(epoch) || epoch < START_EPOCH) {
      throw codedError('INVALID_EPOCH', 'An epoch is a whole number');
    }
    const all = await this._list(executionId);
    const own = all.find(entry => entry.epoch === epoch);
    if (own) return structuredClone(own.record);
    const before = all.filter(entry => entry.epoch < epoch).at(-1) ?? null;
    const record = this._record(
      executionId,
      epoch,
      before ? before.record.steps : fallback,
      before ? before.epoch : null
    );
    try {
      await this._documents().put(
        WORKFLOW_STEP_STATES_NAMESPACE,
        epochKey(executionId, epoch),
        record,
        {
          etag: null,
          ownerId: before?.ownerId ?? ownerId
        }
      );
    } catch (error) {
      if (!(error instanceof EtagMismatchError || error?.code === 'ETAG_MISMATCH')) throw error;
      const doc = await this._documents().get(
        WORKFLOW_STEP_STATES_NAMESPACE,
        epochKey(executionId, epoch)
      );
      if (isRecord(doc?.data)) return structuredClone(doc.data);
      throw error;
    }
    return structuredClone(record);
  }

  /**
   * Write the steps of one epoch's document. Only the holder of that epoch
   * calls this (or, outside any job, the process that runs the execution).
   *
   * @param {string} executionId
   * @param {number} epoch
   * @param {Object} steps
   * @returns {Promise<Object>} The record written.
   */
  async write(executionId, epoch, steps) {
    this._assertId(executionId);
    const key = epochKey(executionId, epoch);
    const documents = this._documents();
    const existing = await documents.get(WORKFLOW_STEP_STATES_NAMESPACE, key);
    const record = {
      ...this._record(executionId, epoch, steps, existing?.data?.copiedFrom ?? null)
    };
    await documents.put(WORKFLOW_STEP_STATES_NAMESPACE, key, record, {
      ownerId: existing?.ownerId ?? null
    });
    return structuredClone(record);
  }

  /**
   * Change the steps of the highest document: a change made while nobody
   * holds the execution (an answer to a step that waits, a restart of an
   * execution that ended, "Run again").
   *
   * @param {string} executionId
   * @param {(steps: Object) => Object} change - Returns the new steps.
   * @param {Object} [options]
   * @param {Object} [options.fallback] - The steps when no document is there.
   * @param {string|null} [options.ownerId]
   * @returns {Promise<Object>} The record written.
   */
  async changeLatest(executionId, change, { fallback = {}, ownerId = null } = {}) {
    const latest = await this.latest(executionId);
    if (!latest) {
      const record = this._record(executionId, START_EPOCH, change(structuredClone(fallback)));
      await this._documents().put(
        WORKFLOW_STEP_STATES_NAMESPACE,
        epochKey(executionId, START_EPOCH),
        record,
        { ownerId }
      );
      return structuredClone(record);
    }
    return this.write(executionId, latest.epoch, change(structuredClone(latest.record.steps)));
  }

  /**
   * Keep where a step stands that waits for a person's approval.
   *
   * @param {string} executionId
   * @param {Object} state - Plain JSON.
   * @param {Object} [options]
   * @param {string|null} [options.ownerId]
   * @returns {Promise<string>} The id to read it by.
   */
  async keepPause(executionId, state, { ownerId = null } = {}) {
    this._assertId(executionId);
    const id = crypto.randomBytes(8).toString('hex');
    await this._documents().put(
      WORKFLOW_STEP_STATES_NAMESPACE,
      pauseKey(executionId, id),
      { v: 1, executionId, pause: state, updatedAt: new Date(this._now()).toISOString() },
      { etag: null, ownerId }
    );
    return id;
  }

  /** What {@link StepStateStore#keepPause} kept, or null. */
  async readPause(executionId, id) {
    this._assertId(executionId);
    if (!PAUSE_ID.test(String(id))) return null;
    const doc = await this._documents().get(
      WORKFLOW_STEP_STATES_NAMESPACE,
      pauseKey(executionId, id)
    );
    return doc?.data?.executionId === executionId ? (doc.data.pause ?? null) : null;
  }

  /** Delete what {@link StepStateStore#keepPause} kept. */
  async dropPause(executionId, id) {
    this._assertId(executionId);
    if (!PAUSE_ID.test(String(id))) return false;
    return this._documents().delete(WORKFLOW_STEP_STATES_NAMESPACE, pauseKey(executionId, id));
  }

  /** The keys of everything the waiting steps of an execution keep. @private */
  async _pauseKeys(executionId) {
    const prefix = `${executionId}__p`;
    const keys = [];
    let cursor = null;
    do {
      const page = await this._documents().list(WORKFLOW_STEP_STATES_NAMESPACE, {
        prefix,
        limit: 1000,
        ...(cursor ? { cursor } : {})
      });
      keys.push(
        ...page.items.map(doc => doc.key).filter(key => PAUSE_ID.test(key.slice(prefix.length)))
      );
      cursor = page.nextCursor;
    } while (cursor);
    return keys;
  }

  /**
   * Delete every document of an execution.
   *
   * @param {string} executionId
   * @returns {Promise<number>} How many were deleted.
   */
  async removeAll(executionId) {
    this._assertId(executionId);
    const documents = this._resolve();
    if (!documents) return 0;
    let removed = 0;
    for (const key of await this._pauseKeys(executionId)) {
      if (await documents.delete(WORKFLOW_STEP_STATES_NAMESPACE, key)) removed += 1;
    }
    for (const { epoch } of await this._list(executionId)) {
      if (await documents.delete(WORKFLOW_STEP_STATES_NAMESPACE, epochKey(executionId, epoch))) {
        removed += 1;
      }
    }
    return removed;
  }
}

/**
 * The execution id of a step-state key, or null.
 *
 * @param {string} key
 * @returns {string|null}
 */
export function executionIdOfKey(key) {
  const match = /^(.+)__(?:\d{8}|p[0-9a-f]{16})$/.exec(String(key));
  return match ? match[1] : null;
}

let instance = null;

/** The process-wide step state store. */
export function getStepStateStore() {
  if (!instance) instance = new StepStateStore();
  return instance;
}

/** Forget the process-wide store (tests only). */
export function resetStepStateStore() {
  instance = null;
}
