// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The definition each new-engine execution runs on (#3788 PR 1).
 *
 * At start the engine stores a copy of the workflow definition under the
 * execution id, with the SHA-256 of its canonical JSON. From then on the
 * engine reads only this copy: at every step, after a pause and after a
 * restart. An admin who edits the workflow changes what new runs do, never a
 * run that already started.
 *
 * Record (namespace `workflow-definitions`, key `executionId`, filed under the
 * execution's owner):
 *
 * ```json
 * { "v": 1, "executionId": "…", "revision": 1, "definitionHash": "sha256:…",
 *   "definition": { "id", "name", "schemaVersion", "config", "steps", "results", "delegation" },
 *   "source": { "kind": "workflow", "workflowId": "…", "workflowVersionHash": "sha256:…", "locked": true },
 *   "createdAt": "…", "updatedAt": "…" }
 * ```
 *
 * A record is at most 256 KB. It is deleted with the execution's state by the
 * retention sweep, the execution delete and the user deletion.
 *
 * A definition that is not locked (`source.locked: false`, a run that writes
 * its own plan) changes by whole-plan revisions (`amend`). Each revision is a
 * create-only document in `workflow-definition-revisions`, key
 * `<executionId>__<nnnn>`, filed under the same owner:
 *
 * ```json
 * { "v": 1, "executionId": "…", "revision": 2, "definitionHash": "sha256:…",
 *   "definition": { … }, "cause": { "callId": "…", "toolId": "…", "reason"?: "…" } | null,
 *   "changes": { "added": [], "changed": [], "removed": [], "kept": [] },
 *   "createdAt": "…" }
 * ```
 *
 * The create decides which change is revision n (claim by create): a change
 * that lost the race is refused with `VERSION_CONFLICT` and stores nothing.
 * The revision is written before the definition record; a reader that finds a
 * revision ahead of the record rolls the record forward, so the revisions win.
 *
 * @module services/workflow/v2/DefinitionStore
 */
import crypto from 'node:crypto';
import { canonicalJson } from '../../../storage/canonicalJson.js';
import { getStorage } from '../../../storage/bootstrap.js';
import { EtagMismatchError } from '../../../storage/errors.js';
import { RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';
import { walkDocuments } from '../../../storage/walk.js';
import { recordPlanAmend } from '../../../telemetry/metrics.js';
import { isValidId } from '../../../utils/pathSecurity.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { checkFirstPlan, checkPlanChange } from './planAmend.js';
import { currentPlanLimits } from './planLimits.js';

/** The storage namespace of the definitions. */
export const WORKFLOW_DEFINITIONS_NAMESPACE = RUNTIME_NAMESPACES.workflowDefinitions;

/** The storage namespace of the plan revisions of definitions that are not locked. */
export const WORKFLOW_DEFINITION_REVISIONS_NAMESPACE =
  RUNTIME_NAMESPACES.workflowDefinitionRevisions;

/** The key of revision n of an execution's plan: `<executionId>__<nnnn>`. */
export function revisionKeyOf(executionId, revision) {
  return `${executionId}__${String(revision).padStart(4, '0')}`;
}

/** The execution id a revision key belongs to. */
export function executionIdOfRevisionKey(key) {
  const at = String(key).lastIndexOf('__');
  return at > 0 ? key.slice(0, at) : key;
}

/** The refusals of a plan change, as `ihub.plan.outcome` counts them. */
const AMEND_OUTCOME_OF_CODE = Object.freeze({
  PLAN_LOCKED: 'locked',
  PLAN_LIMIT_REACHED: 'limit',
  PLAN_INVALID: 'invalid',
  PLAN_STEP_IMMUTABLE: 'immutable',
  VERSION_CONFLICT: 'conflict'
});

/** The largest record stored, in bytes of its JSON. */
export const MAX_DEFINITION_BYTES = 256 * 1024;

/**
 * The calls answered as unchanged that a record remembers, newest last. A
 * replay of an older one is checked again like a new call.
 */
const MAX_UNCHANGED_RECEIPTS = 50;

/**
 * How old a definition without its first revision must be before a new start
 * with the same id clears it: a start still writing its revision is younger.
 */
const UNFINISHED_CREATE_AFTER_MS = 60 * 1000;

/** The longest reason a revision keeps for its change. */
export const MAX_REASON_CHARS = 500;

/** @param {unknown} error @returns {boolean} A failed conditional write. */
function isEtagMismatch(error) {
  return error instanceof EtagMismatchError || error?.code === 'ETAG_MISMATCH';
}

/**
 * A stored revision of that execution; the `abandoned` marker a cleared
 * start leaves in revision 1's place is none.
 * @returns {boolean}
 */
function isRevisionOf(data, executionId) {
  return data?.v === 1 && data.executionId === executionId && data.abandoned !== true;
}

/** How often a change is checked again when other writers keep changing the record. */
const MAX_AMEND_ATTEMPTS = 3;

/** {@link DefinitionStore#_amendOnce}: another writer came first, read again. */
const RETRY_AMEND = Symbol('retry amend');

/** The fields of a workflow file that make up the definition a run executes. */
const DEFINITION_FIELDS = Object.freeze([
  'id',
  'name',
  'schemaVersion',
  'config',
  'steps',
  'results',
  'delegation'
]);

/** An error with a code, as the routes map them. */
function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * `sha256:<hex>` of the canonical JSON of a value.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function hashOf(value) {
  return `sha256:${crypto.createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')}`;
}

/**
 * The part of a workflow file an execution runs on, deep-copied.
 *
 * @param {Object} workflow - The stored workflow file.
 * @returns {Object}
 */
export function definitionOf(workflow) {
  const definition = {};
  for (const field of DEFINITION_FIELDS) {
    if (workflow?.[field] !== undefined) definition[field] = structuredClone(workflow[field]);
  }
  return definition;
}

export class DefinitionStore {
  /**
   * @param {Object} [options]
   * @param {() => import('../../../storage/DocumentStore.js').DocumentStore} [options.documents]
   *   The document facet of the storage provider (default: the bootstrapped one).
   * @param {() => number} [options.now] - The clock, in milliseconds (tests pass their own).
   */
  constructor({ documents, now = () => Date.now() } = {}) {
    this._documents = documents || (() => getStorage()?.documents);
    /** The clock, in milliseconds. @type {() => number} */
    this._now = now;
    /**
     * The records of the executions this process is running. An entry is
     * dropped when the run ends; reads with `{ cache: false }` never add one.
     * @type {Map<string, Object>}
     */
    this._cache = new Map();
    /** The plan change of each execution in progress in this process. @type {Map<string, Promise>} */
    this._amends = new Map();
  }

  /** @private */
  _store() {
    const documents = this._documents();
    if (!documents) throw new Error('Storage is not available for workflow definitions');
    return documents;
  }

  /** @private */
  _assertId(executionId) {
    if (!isValidId(executionId) || executionId.includes('..')) {
      throw codedError('INVALID_EXECUTION_ID', 'Invalid executionId for a workflow definition');
    }
  }

  /**
   * Store the definition an execution starts with. Create-only: an execution
   * has one definition from its start.
   *
   * @param {string} executionId
   * @param {Object} workflow - The workflow file as it is at the start.
   * @param {Object} [options]
   * @param {string|null} [options.ownerId] - Who the execution is filed under.
   * @param {boolean} [options.locked=true] - False for a run that writes its
   *   own plan: its definition then changes by revisions (`amend`), and
   *   revision 1 is stored with it, checked as every later revision is.
   * @param {Object|null} [options.plan] - The plan context of a planned agent
   *   run (`agents/planMode.js#planContextOf`), kept as `source.plan`: what
   *   the server adds to each revision. Only with `locked: false`.
   * @param {ReturnType<import('./planLimits.js').planLimits>} [options.limits] - The plan
   *   limits for an unlocked run; the platform's when not given.
   * @returns {Promise<Object>} The record.
   * @throws {ServiceError} `PLAN_INVALID` or `PLAN_LIMIT_REACHED` for an unlocked run's
   *   first plan.
   */
  async create(
    executionId,
    workflow,
    { ownerId = null, locked = true, plan = null, limits = null } = {}
  ) {
    this._assertId(executionId);
    const definition =
      locked === false
        ? checkFirstPlan(definitionOf(workflow), { limits: limits || currentPlanLimits() })
        : definitionOf(workflow);
    const now = new Date().toISOString();
    const record = {
      v: 1,
      executionId,
      revision: 1,
      definitionHash: hashOf(definition),
      definition,
      source: {
        kind: 'workflow',
        workflowId: String(workflow?.id || 'unknown'),
        workflowVersionHash: hashOf(workflow ?? null),
        locked: locked !== false,
        ...(locked === false && plan && typeof plan === 'object'
          ? { plan: structuredClone(plan) }
          : {})
      },
      createdAt: now,
      updatedAt: now
    };
    assertSize(record);
    const owner = typeof ownerId === 'string' && ownerId ? ownerId : null;
    let stored;
    for (let attempt = 0; ; attempt += 1) {
      try {
        stored = await this._store().put(WORKFLOW_DEFINITIONS_NAMESPACE, executionId, record, {
          ownerId: owner,
          etag: null
        });
        break;
      } catch (error) {
        if (!isEtagMismatch(error)) throw error;
        // A start that stored its definition but neither its first revision
        // nor the take-back left an unfinished definition: clear it once.
        if (attempt === 0 && (await this._clearUnfinishedCreate(executionId))) continue;
        throw codedError('CONFLICT', `Execution ${executionId} already has a definition`);
      }
    }
    if (!record.source.locked) {
      try {
        await this._createFirstRevision(
          executionId,
          revisionOf(record, { cause: null, changes: null }),
          owner,
          stored?.etag
        );
      } catch (error) {
        // Without its first revision the start failed: take back the
        // definition this call wrote, so the start can be tried again. Only
        // that version, never one written since.
        await this._store()
          .delete(
            WORKFLOW_DEFINITIONS_NAMESPACE,
            executionId,
            typeof stored?.etag === 'string' ? { etag: stored.etag } : {}
          )
          .catch(() => {});
        throw error;
      }
    }
    // A plan that changes is read from storage each time (`get`).
    if (record.source.locked) this._cache.set(executionId, record);
    return structuredClone(record);
  }

  /**
   * Delete the definition a failed start left: one that writes its own plan
   * and has no first revision. A complete definition is never touched.
   * @private
   * @returns {Promise<boolean>} Whether one was cleared.
   */
  async _clearUnfinishedCreate(executionId) {
    const doc = await this._store().get(WORKFLOW_DEFINITIONS_NAMESPACE, executionId);
    const record = doc?.data;
    if (!(record?.v === 1) || record.source?.locked !== false || record.revision !== 1)
      return false;
    // A start that is still on its way writes its first revision within
    // moments: only a definition older than that counts as left behind.
    const age = this._now() - Date.parse(record.createdAt);
    if (!(age >= UNFINISHED_CREATE_AFTER_MS)) return false;
    // Take the first revision's place before the definition goes: a start
    // that is in fact still on its way then cannot store its first revision
    // after this check (its create-only write fails, and it never replaces a
    // marker that names its own definition). When its first revision is
    // already there, nothing is cleared.
    const key = revisionKeyOf(executionId, 1);
    const marker = {
      v: 1,
      executionId,
      revision: 1,
      abandoned: true,
      clearedEtag: doc.etag,
      createdAt: new Date().toISOString()
    };
    try {
      await this._store().put(WORKFLOW_DEFINITION_REVISIONS_NAMESPACE, key, marker, {
        ownerId: doc.ownerId ?? null,
        etag: null
      });
    } catch (error) {
      if (!isEtagMismatch(error)) throw error;
      const held = await this._store().get(WORKFLOW_DEFINITION_REVISIONS_NAMESPACE, key);
      if (held?.data?.abandoned !== true || typeof held.etag !== 'string') return false;
      // A marker for this same definition: a clear that stopped before its
      // delete, which this one finishes. A marker for an earlier one: a start
      // that cleared it stopped before it replaced the marker; the marker now
      // names this definition, so that start cannot replace it either.
      if (held.data.clearedEtag !== doc.etag) {
        try {
          await this._store().put(WORKFLOW_DEFINITION_REVISIONS_NAMESPACE, key, marker, {
            ownerId: doc.ownerId ?? null,
            etag: held.etag
          });
        } catch (retake) {
          if (isEtagMismatch(retake)) return false;
          throw retake;
        }
      }
    }
    try {
      // Gone already counts as cleared: the start took back its own, and a
      // conditional delete of a missing document reports a mismatch.
      await this._store().delete(WORKFLOW_DEFINITIONS_NAMESPACE, executionId, {
        etag: doc.etag
      });
      return true;
    } catch (error) {
      if (!isEtagMismatch(error)) throw error;
      return !(await this._store().get(WORKFLOW_DEFINITIONS_NAMESPACE, executionId));
    }
  }

  /**
   * Create revision 1 of a definition this call has just stored. The place
   * may hold the `abandoned` marker of a cleared start
   * ({@link DefinitionStore#_clearUnfinishedCreate}). The marker names the
   * definition it cleared: a later start replaces it (only that version of
   * it), and the cleared start itself never does.
   * @private
   */
  async _createFirstRevision(executionId, entry, ownerId, definitionEtag) {
    try {
      await this._createRevision(executionId, entry, ownerId);
    } catch (error) {
      if (!isEtagMismatch(error)) throw error;
      const key = revisionKeyOf(executionId, 1);
      const held = await this._store().get(WORKFLOW_DEFINITION_REVISIONS_NAMESPACE, key);
      const marker = held?.data;
      if (
        marker?.abandoned !== true ||
        typeof held.etag !== 'string' ||
        typeof definitionEtag !== 'string' ||
        marker.clearedEtag === definitionEtag
      ) {
        throw error;
      }
      await this._store().put(WORKFLOW_DEFINITION_REVISIONS_NAMESPACE, key, entry, {
        ownerId,
        etag: held.etag
      });
    }
  }

  /**
   * The definition record of an execution.
   *
   * @param {string} executionId
   * @param {Object} [options]
   * @param {boolean} [options.cache=true] - Keep the record for later reads.
   *   A read for a page passes false, so the cache holds only running executions.
   * @returns {Promise<Object>} A copy of the record.
   * @throws {Error} `WORKFLOW_DEFINITION_MISSING` when the execution has none.
   */
  async get(executionId, { cache = true } = {}) {
    this._assertId(executionId);
    let record = this._cache.get(executionId);
    if (!record) {
      const doc = await this._store().get(WORKFLOW_DEFINITIONS_NAMESPACE, executionId);
      record = doc?.data && doc.data.v === 1 ? doc.data : null;
      if (record) record = await this._rolledForward(record, doc.ownerId ?? null, doc.etag);
      // Only a locked definition is cached: another writer may change an
      // unlocked one at any time, and a late writer must not keep an older plan.
      if (record && cache && record.source?.locked !== false) this._cache.set(executionId, record);
    }
    if (!record) {
      throw codedError(
        'WORKFLOW_DEFINITION_MISSING',
        `The definition of execution ${executionId} is missing`
      );
    }
    return structuredClone(record);
  }

  /**
   * Forget the cached record, so the next read goes to storage: the run ended,
   * or a worker does not own the execution any more.
   *
   * @param {string} executionId
   */
  forget(executionId) {
    this._cache.delete(executionId);
  }

  /**
   * Delete the definition of an execution.
   *
   * @param {string} executionId
   * @returns {Promise<boolean>} Whether there was one.
   */
  async remove(executionId) {
    this._assertId(executionId);
    this._cache.delete(executionId);
    const documents = this._documents();
    if (!documents) return false;
    // The revisions first, so no revision outlives its definition.
    await documents.deletePrefix(WORKFLOW_DEFINITION_REVISIONS_NAMESPACE, `${executionId}__`);
    return documents.delete(WORKFLOW_DEFINITIONS_NAMESPACE, executionId);
  }

  /**
   * The revisions of an execution's plan, oldest first. Empty for a locked
   * definition, which has none.
   *
   * @param {string} executionId
   * @returns {Promise<Object[]>}
   */
  async revisions(executionId) {
    this._assertId(executionId);
    const documents = this._documents();
    if (!documents) return [];
    const out = [];
    for await (const doc of walkDocuments(documents, WORKFLOW_DEFINITION_REVISIONS_NAMESPACE, {
      prefix: `${executionId}__`
    })) {
      if (isRevisionOf(doc?.data, executionId)) out.push(doc.data);
    }
    return out.sort((a, b) => a.revision - b.revision);
  }

  /**
   * One revision of an execution's plan, or null.
   *
   * @param {string} executionId
   * @param {number} revision
   * @returns {Promise<Object|null>}
   */
  async revision(executionId, revision) {
    this._assertId(executionId);
    if (!Number.isInteger(revision) || revision < 1) return null;
    const doc = await this._store().get(
      WORKFLOW_DEFINITION_REVISIONS_NAMESPACE,
      revisionKeyOf(executionId, revision)
    );
    return isRevisionOf(doc?.data, executionId) ? doc.data : null;
  }

  /**
   * Change the plan of an execution whose definition is not locked: the
   * whole new plan, checked against the last revision (`planAmend.js`) and
   * stored as the next revision, then as the definition the engine reads at
   * its next step.
   *
   * A call that was answered already (the same `cause.callId`) returns its
   * revision again and stores nothing. A plan equal to the last revision
   * stores nothing either (`unchanged`).
   *
   * @param {string} executionId
   * @param {{steps: Object[], results?: Object}} plan - The whole new plan.
   * @param {Object} options
   * @param {{callId: string, toolId?: string, reason?: string}} options.cause - The call
   *   that asks, and why in its words (kept up to {@link MAX_REASON_CHARS}).
   * @param {number} [options.expectedRevision] - The revision the plan was written against.
   * @param {Object<string, Object>} [options.stepStates] - The run's step entries.
   * @param {Object} [options.limits] - Default: `platform.workflows.plan`.
   * @returns {Promise<{revision: number, record: Object, changes: Object|null,
   *   repeated: boolean, unchanged: boolean}>}
   * @throws {ServiceError} `PLAN_LOCKED`, `PLAN_LIMIT_REACHED`, `PLAN_INVALID`,
   *   `PLAN_STEP_IMMUTABLE`, `VERSION_CONFLICT`
   */
  async amend(executionId, plan, { cause, expectedRevision, stepStates = {}, limits } = {}) {
    this._assertId(executionId);
    if (typeof cause?.callId !== 'string' || !cause.callId) {
      throw new TypeError('A plan change names the call that asks for it (cause.callId)');
    }
    // Honest callers in this process wait for each other; the create of the
    // revision decides between processes.
    const previous = this._amends.get(executionId) || Promise.resolve();
    const run = previous
      .catch(() => {})
      .then(() =>
        this._amend(executionId, plan, {
          cause,
          expectedRevision,
          stepStates,
          limits: limits || currentPlanLimits()
        })
      );
    this._amends.set(executionId, run);
    try {
      const result = await run;
      recordPlanAmend(result.repeated ? 'repeated' : result.unchanged ? 'unchanged' : 'stored');
      return result;
    } catch (error) {
      if (AMEND_OUTCOME_OF_CODE[error?.code]) recordPlanAmend(AMEND_OUTCOME_OF_CODE[error.code]);
      throw error;
    } finally {
      if (this._amends.get(executionId) === run) this._amends.delete(executionId);
    }
  }

  /**
   * {@link DefinitionStore#_amendOnce}, again when another writer changed the
   * record between its read and its write.
   * @private
   */
  async _amend(executionId, plan, options) {
    for (let attempt = 0; attempt < MAX_AMEND_ATTEMPTS; attempt += 1) {
      const result = await this._amendOnce(executionId, plan, options);
      if (result !== RETRY_AMEND) return result;
    }
    throw new ServiceError(
      'VERSION_CONFLICT',
      'The plan was changed by other calls while this one was checked'
    );
  }

  /** @private */
  async _amendOnce(executionId, plan, { cause, expectedRevision, stepStates, limits }) {
    const doc = await this._store().get(WORKFLOW_DEFINITIONS_NAMESPACE, executionId);
    if (!(doc?.data?.v === 1)) {
      throw codedError(
        'WORKFLOW_DEFINITION_MISSING',
        `The definition of execution ${executionId} is missing`
      );
    }
    const ownerId = doc.ownerId ?? null;
    const { record, etag } = await this._rolledForwardWithEtag(doc.data, ownerId, doc.etag);
    if (record.source?.locked !== false) {
      throw new ServiceError(
        'PLAN_LOCKED',
        'This run follows a fixed definition: its plan cannot change'
      );
    }
    // A call answered as unchanged stored no revision: its receipt is on the
    // record, so a replay after a later change does not store its old plan.
    const sameAgain = (record.unchangedCalls || []).find(entry => entry.callId === cause.callId);
    if (sameAgain) {
      return {
        revision: sameAgain.revision,
        record: structuredClone(record),
        changes: null,
        repeated: true,
        unchanged: true
      };
    }
    const answered = (await this.revisions(executionId)).find(
      entry => entry.cause?.callId === cause.callId
    );
    if (answered) {
      return {
        revision: answered.revision,
        record: structuredClone(record),
        changes: answered.changes ?? null,
        repeated: true,
        unchanged: false
      };
    }
    if (expectedRevision !== undefined && expectedRevision !== record.revision) {
      throw new ServiceError(
        'VERSION_CONFLICT',
        `The plan is at revision ${record.revision}, not ${expectedRevision}`,
        { details: { revision: record.revision } }
      );
    }
    const { definition, changes } = checkPlanChange(record.definition, plan, {
      limits,
      stepStates
    });
    const definitionHash = hashOf(definition);
    if (definitionHash === record.definitionHash) {
      const receipts = [
        ...(record.unchangedCalls || []),
        { callId: cause.callId, revision: record.revision }
      ].slice(-MAX_UNCHANGED_RECEIPTS);
      const kept = { ...record, unchangedCalls: receipts };
      // The receipt is stored over the version this call read, or the call is
      // checked again against the version another writer stored meanwhile.
      if (!(await this._putIfCurrent(executionId, kept, ownerId, etag))) return RETRY_AMEND;
      return {
        revision: record.revision,
        record: structuredClone(kept),
        changes: null,
        repeated: false,
        unchanged: true
      };
    }
    if (record.revision >= limits.maxRevisions) {
      throw new ServiceError(
        'PLAN_LIMIT_REACHED',
        `The plan has reached ${limits.maxRevisions} revisions`,
        { details: { limit: 'maxRevisions', value: record.revision + 1, max: limits.maxRevisions } }
      );
    }
    const now = new Date().toISOString();
    const next = {
      ...record,
      revision: record.revision + 1,
      definitionHash,
      definition,
      updatedAt: now
    };
    assertSize(next);
    const entry = revisionOf(next, {
      cause: {
        callId: cause.callId,
        toolId: cause.toolId ?? null,
        // Why, in the model's words: shown with the revision in the chat.
        ...(typeof cause.reason === 'string' && cause.reason.trim()
          ? { reason: cause.reason.trim().slice(0, MAX_REASON_CHARS) }
          : {})
      },
      changes
    });
    try {
      await this._createRevision(executionId, entry, ownerId);
    } catch (error) {
      if (error instanceof EtagMismatchError || error?.code === 'ETAG_MISMATCH') {
        this._cache.delete(executionId);
        throw new ServiceError(
          'VERSION_CONFLICT',
          `Revision ${next.revision} of the plan was written by another change`,
          { details: { revision: next.revision } }
        );
      }
      throw error;
    }
    // The revision is stored either way. When the write fails or another
    // writer stored a later revision first, the next read from storage rolls
    // forward to the newest one. A plan that changes is never cached (`get`).
    await this._putIfCurrent(executionId, next, ownerId, etag);
    return {
      revision: next.revision,
      record: structuredClone(next),
      changes,
      repeated: false,
      unchanged: false
    };
  }

  /**
   * Create a revision document; create-only, so the create decides which
   * change is revision n.
   * @private
   */
  async _createRevision(executionId, entry, ownerId) {
    await this._store().put(
      WORKFLOW_DEFINITION_REVISIONS_NAMESPACE,
      revisionKeyOf(executionId, entry.revision),
      entry,
      { ownerId, etag: null }
    );
  }

  /**
   * The record, rolled forward to the newest revision when one is ahead of it
   * (a change stopped between its revision and its definition write).
   * @private
   */
  async _rolledForward(record, ownerId, etag) {
    return (await this._rolledForwardWithEtag(record, ownerId, etag)).record;
  }

  /**
   * {@link DefinitionStore#_rolledForward}, with the etag of the stored
   * record it returns, or null when another writer changed it meanwhile.
   * @private
   */
  async _rolledForwardWithEtag(record, ownerId, etag) {
    const known = typeof etag === 'string' ? etag : null;
    if (record.source?.locked !== false) return { record, etag: known };
    const all = await this.revisions(record.executionId);
    const latest = all.at(-1);
    if (!latest || latest.revision <= record.revision) return { record, etag: known };
    const next = {
      ...record,
      revision: latest.revision,
      definitionHash: latest.definitionHash,
      definition: latest.definition,
      updatedAt: latest.createdAt
    };
    const stored = await this._putIfCurrent(record.executionId, next, ownerId, known, {
      withDoc: true
    });
    return { record: next, etag: typeof stored?.etag === 'string' ? stored.etag : null };
  }

  /**
   * Write the definition record only over the version this writer read
   * (`etag`), so a writer that is late never puts an older plan over a newer
   * one. Without a known etag nothing is written.
   * @private
   * @returns {Promise<boolean|Object>} Whether it was written (the stored
   *   document with `withDoc`), false when another writer came first.
   */
  async _putIfCurrent(executionId, record, ownerId, etag, { withDoc = false } = {}) {
    if (typeof etag !== 'string') return false;
    try {
      const stored = await this._store().put(WORKFLOW_DEFINITIONS_NAMESPACE, executionId, record, {
        ownerId,
        etag
      });
      return withDoc ? stored : true;
    } catch (error) {
      if (error instanceof EtagMismatchError || error?.code === 'ETAG_MISMATCH') return false;
      throw error;
    }
  }
}

/** Refuse a record over {@link MAX_DEFINITION_BYTES}. */
function assertSize(record) {
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') > MAX_DEFINITION_BYTES) {
    throw codedError(
      'WORKFLOW_DEFINITION_TOO_LARGE',
      `A workflow definition may be at most ${MAX_DEFINITION_BYTES / 1024} KB`
    );
  }
}

/** The revision document of a definition record. */
function revisionOf(record, { cause, changes }) {
  return {
    v: 1,
    executionId: record.executionId,
    revision: record.revision,
    definitionHash: record.definitionHash,
    definition: record.definition,
    cause,
    changes,
    createdAt: record.updatedAt
  };
}

let instance = null;

/** The process-wide definition store. */
export function getDefinitionStore() {
  if (!instance) instance = new DefinitionStore();
  return instance;
}

/** Forget the process-wide store (tests only). */
export function resetDefinitionStore() {
  instance = null;
}
