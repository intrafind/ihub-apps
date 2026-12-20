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
 * its own plan) changes by whole-plan revisions (`amend`). The record itself
 * is never written again: it holds revision 1, and each later revision is a
 * create-only document in `workflow-definition-revisions`, key
 * `<executionId>__<nnnn>`, filed under the same owner:
 *
 * ```json
 * { "v": 1, "executionId": "…", "revision": 2, "definitionHash": "sha256:…",
 *   "definition": { … }, "cause": { "callId": "…", "toolId": "…", "reason"?: "…" },
 *   "changes": { "added": [], "changed": [], "removed": [], "kept": [] },
 *   "createdAt": "…" }
 * ```
 *
 * The create decides which change is revision n (claim by create): a change
 * that lost the race is refused with `VERSION_CONFLICT` and stores nothing.
 * The plan a run follows is its newest revision. A call answered as
 * unchanged leaves a create-only receipt in the same namespace, key
 * `<executionId>__u-<hash of the call id>`, so a replay of it after a later
 * change is not taken as a new plan. Nothing here is written over a version
 * it read: such a write is compared under an advisory lease, which a stalled
 * writer can outlive (`tests/run/jobs/conditionalPuts.test.js`).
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

/** The longest reason a revision keeps for its change. */
export const MAX_REASON_CHARS = 500;

/** @param {unknown} error @returns {boolean} A failed create-only write. */
function isEtagMismatch(error) {
  return error instanceof EtagMismatchError || error?.code === 'ETAG_MISMATCH';
}

/** The key of the receipt of a call answered as unchanged. */
export function receiptKeyOf(executionId, callId) {
  const digest = crypto.createHash('sha256').update(String(callId), 'utf8').digest('hex');
  return `${executionId}__u-${digest.slice(0, 32)}`;
}

/** @returns {boolean} A stored revision of that execution (a receipt is none). */
function isRevisionOf(data, executionId) {
  return (
    data?.v === 1 &&
    data.executionId === executionId &&
    Number.isInteger(data.revision) &&
    data.kind !== 'unchanged'
  );
}

/** @returns {boolean} The receipt of a call of that execution answered as unchanged. */
function isReceiptOf(data, executionId) {
  return data?.v === 1 && data.executionId === executionId && data.kind === 'unchanged';
}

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
   */
  constructor({ documents } = {}) {
    this._documents = documents || (() => getStorage()?.documents);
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
   *   own plan: its definition then changes by revisions (`amend`), and the
   *   record is its revision 1, checked as every later revision is.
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
    try {
      await this._store().put(WORKFLOW_DEFINITIONS_NAMESPACE, executionId, record, {
        ownerId: owner,
        etag: null
      });
    } catch (error) {
      if (!isEtagMismatch(error)) throw error;
      throw codedError('CONFLICT', `Execution ${executionId} already has a definition`);
    }
    // A plan that changes is read from storage each time (`get`).
    if (record.source.locked) this._cache.set(executionId, record);
    return structuredClone(record);
  }

  /**
   * The definition record of an execution; for a plan that changes, with the
   * newest revision as its definition.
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
      const base = await this._base(executionId);
      if (base?.source?.locked !== false) {
        record = base;
        if (record && cache) this._cache.set(executionId, record);
      } else {
        // Another writer may change an unlocked plan at any time: never cached.
        record = currentOf(base, (await this._stored(executionId)).revisions);
      }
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
   * The revisions of an execution's plan, oldest first: revision 1 is the
   * plan the run started with. Empty for a locked definition, which has none.
   *
   * @param {string} executionId
   * @returns {Promise<Object[]>}
   */
  async revisions(executionId) {
    this._assertId(executionId);
    if (!this._documents()) return [];
    const base = await this._base(executionId);
    if (base?.source?.locked !== false) return [];
    return [firstRevisionOf(base), ...(await this._stored(executionId)).revisions];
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
    if (revision === 1) {
      const base = await this._base(executionId);
      return base?.source?.locked === false ? firstRevisionOf(base) : null;
    }
    const doc = await this._store().get(
      WORKFLOW_DEFINITION_REVISIONS_NAMESPACE,
      revisionKeyOf(executionId, revision)
    );
    return isRevisionOf(doc?.data, executionId) && doc.data.revision === revision ? doc.data : null;
  }

  /**
   * Change the plan of an execution whose definition is not locked: the
   * whole new plan, checked against the newest revision (`planAmend.js`) and
   * stored as the next revision, which the engine reads at its next step.
   *
   * A call that was answered already (the same `cause.callId`) returns its
   * revision again and stores nothing. A plan equal to the newest revision
   * stores no revision either (`unchanged`), only the receipt of the call.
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

  /** @private */
  async _amend(executionId, plan, { cause, expectedRevision, stepStates, limits }) {
    const base = await this._base(executionId);
    if (!base) {
      throw codedError(
        'WORKFLOW_DEFINITION_MISSING',
        `The definition of execution ${executionId} is missing`
      );
    }
    if (base.source?.locked !== false) {
      throw new ServiceError(
        'PLAN_LOCKED',
        'This run follows a fixed definition: its plan cannot change'
      );
    }
    const ownerId = base.ownerId;
    const { revisions, receipts } = await this._stored(executionId);
    const record = currentOf(base, revisions);
    const repeated = answerOf(record, revisions, receipts, cause.callId);
    if (repeated) return repeated;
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
      // The receipt keeps a replay of this call, after a later change, from
      // being taken as a plan that goes back. Create-only: a receipt already
      // there is the same call answered by another writer.
      const receipt = {
        v: 1,
        kind: 'unchanged',
        executionId,
        callId: cause.callId,
        revision: record.revision,
        createdAt: new Date().toISOString()
      };
      try {
        await this._store().put(
          WORKFLOW_DEFINITION_REVISIONS_NAMESPACE,
          receiptKeyOf(executionId, cause.callId),
          receipt,
          { ownerId, etag: null }
        );
      } catch (error) {
        if (!isEtagMismatch(error)) throw error;
        const again = await this._stored(executionId);
        const answer = answerOf(
          currentOf(base, again.revisions),
          again.revisions,
          again.receipts,
          cause.callId
        );
        if (answer) return answer;
        throw error;
      }
      return {
        revision: record.revision,
        record: structuredClone(record),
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
      await this._store().put(
        WORKFLOW_DEFINITION_REVISIONS_NAMESPACE,
        revisionKeyOf(executionId, entry.revision),
        entry,
        { ownerId, etag: null }
      );
    } catch (error) {
      if (!isEtagMismatch(error)) throw error;
      throw new ServiceError(
        'VERSION_CONFLICT',
        `Revision ${next.revision} of the plan was written by another change`,
        { details: { revision: next.revision } }
      );
    }
    return {
      revision: next.revision,
      record: structuredClone(next),
      changes,
      repeated: false,
      unchanged: false
    };
  }

  /**
   * The stored record as the execution started, with the owner it is filed
   * under (`ownerId`, not part of the record), or null.
   * @private
   */
  async _base(executionId) {
    const doc = await this._store().get(WORKFLOW_DEFINITIONS_NAMESPACE, executionId);
    if (!(doc?.data?.v === 1)) return null;
    const record = structuredClone(doc.data);
    Object.defineProperty(record, 'ownerId', { value: doc.ownerId ?? null, enumerable: false });
    return record;
  }

  /**
   * The revisions after the first (oldest first) and the receipts of the
   * calls answered as unchanged, as stored.
   * @private
   */
  async _stored(executionId) {
    const revisions = [];
    const receipts = [];
    for await (const doc of walkDocuments(this._store(), WORKFLOW_DEFINITION_REVISIONS_NAMESPACE, {
      prefix: `${executionId}__`
    })) {
      if (isReceiptOf(doc?.data, executionId)) receipts.push(doc.data);
      else if (isRevisionOf(doc?.data, executionId) && doc.data.revision > 1) {
        revisions.push(doc.data);
      }
    }
    revisions.sort((a, b) => a.revision - b.revision);
    return { revisions, receipts };
  }
}

/**
 * The record a run follows: the stored one, with the newest revision as its
 * plan.
 */
function currentOf(base, revisions) {
  if (!base) return null;
  const latest = revisions.at(-1);
  if (!latest || latest.revision <= base.revision) return base;
  return {
    ...base,
    revision: latest.revision,
    definitionHash: latest.definitionHash,
    definition: latest.definition,
    updatedAt: latest.createdAt
  };
}

/** The answer given to a call before, or null for a call not seen yet. */
function answerOf(record, revisions, receipts, callId) {
  const receipt = receipts.find(entry => entry.callId === callId);
  if (receipt) {
    return {
      revision: receipt.revision,
      record: structuredClone(record),
      changes: null,
      repeated: true,
      unchanged: true
    };
  }
  const answered = revisions.find(entry => entry.cause?.callId === callId);
  if (answered) {
    return {
      revision: answered.revision,
      record: structuredClone(record),
      changes: answered.changes ?? null,
      repeated: true,
      unchanged: false
    };
  }
  return null;
}

/** Revision 1: the plan the run started with, as its record holds it. */
function firstRevisionOf(record) {
  return revisionOf(
    { ...record, revision: 1, updatedAt: record.createdAt },
    { cause: null, changes: null }
  );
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
