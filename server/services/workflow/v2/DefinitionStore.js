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
 * @module services/workflow/v2/DefinitionStore
 */
import crypto from 'node:crypto';
import { canonicalJson } from '../../../storage/canonicalJson.js';
import { getStorage } from '../../../storage/bootstrap.js';
import { EtagMismatchError } from '../../../storage/errors.js';
import { RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';
import { isValidId } from '../../../utils/pathSecurity.js';

/** The storage namespace of the definitions. */
export const WORKFLOW_DEFINITIONS_NAMESPACE = RUNTIME_NAMESPACES.workflowDefinitions;

/** The largest record stored, in bytes of its JSON. */
export const MAX_DEFINITION_BYTES = 256 * 1024;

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
   * @returns {Promise<Object>} The record.
   */
  async create(executionId, workflow, { ownerId = null } = {}) {
    this._assertId(executionId);
    const definition = definitionOf(workflow);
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
        locked: true
      },
      createdAt: now,
      updatedAt: now
    };
    if (Buffer.byteLength(JSON.stringify(record), 'utf8') > MAX_DEFINITION_BYTES) {
      throw codedError(
        'WORKFLOW_DEFINITION_TOO_LARGE',
        `A workflow definition may be at most ${MAX_DEFINITION_BYTES / 1024} KB`
      );
    }
    try {
      await this._store().put(WORKFLOW_DEFINITIONS_NAMESPACE, executionId, record, {
        ownerId: typeof ownerId === 'string' && ownerId ? ownerId : null,
        etag: null
      });
    } catch (error) {
      if (error instanceof EtagMismatchError || error?.code === 'ETAG_MISMATCH') {
        throw codedError('CONFLICT', `Execution ${executionId} already has a definition`);
      }
      throw error;
    }
    this._cache.set(executionId, record);
    return structuredClone(record);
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
      if (record && cache) this._cache.set(executionId, record);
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
    return documents.delete(WORKFLOW_DEFINITIONS_NAMESPACE, executionId);
  }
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
