// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * UserWorkflowRepository — personal workflows: step-by-step workflows users
 * build themselves, on top of the storage abstraction. The design of user
 * skills (`services/skills/UserSkillRepository.js`):
 *
 *   `user-workflows/<workflowId>`                 the workflow: definition, shares, owner
 *   `user-workflow-versions/<workflowId>.<rev>`   one per saved revision
 *   `user-workflow-shares/<workflowId>.<h>`       one marker per share target
 *
 * A workflow document is filed under its **owner**, so "my workflows" is an
 * index read; a version under its workflow, so its history is an index read
 * and goes with it when it is deleted. Share markers are filed under the
 * principal they reach (`user:<id>`, `group:<name>`, `everyone`); they are an
 * index, never the authority: the share list on the workflow decides, and the
 * document is rewritten before markers are removed, so revoking is immediate.
 *
 * The revisioned content is `name`, `description` and `definition` (the
 * steps, results and settings of a version 2 workflow). Beside it the
 * document keeps a snapshot of the owner's groups (`ownerPrincipal`), so a
 * run started by someone else can be held to what the owner may use, and the
 * triggers that run it without a person (`triggers`: schedules and webhooks,
 * a webhook with its secret), which only the owner sets and which are not
 * revisioned.
 *
 * Every read-modify-write runs under `locks.withLock('user-workflow:<id>')`.
 *
 * @module services/userWorkflows/UserWorkflowRepository
 */
import { createHash, randomBytes } from 'node:crypto';
import logger from '../../utils/logger.js';
import { isValidId } from '../../utils/pathSecurity.js';
import { StorageError } from '../../storage/errors.js';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { shareTargetKey } from '../prompts/userPromptAccess.js';

const COMPONENT = 'UserWorkflowRepository';

/** Namespace holding the workflow documents. */
export const USER_WORKFLOWS_NAMESPACE = RUNTIME_NAMESPACES.userWorkflows;

/** Namespace holding the saved revisions. */
export const USER_WORKFLOW_VERSIONS_NAMESPACE = RUNTIME_NAMESPACES.userWorkflowVersions;

/** Namespace holding the share markers. */
export const USER_WORKFLOW_SHARES_NAMESPACE = RUNTIME_NAMESPACES.userWorkflowShares;

/** Schema version stamped on every document written here. */
export const USER_WORKFLOW_VERSION = 1;

/** Prefix on every personal workflow id: what tells one apart from a workflow of the installation. */
export const USER_WORKFLOW_ID_PREFIX = 'uwf_';

/**
 * Random bytes in a personal workflow id: 12 bytes, 24 lowercase hex
 * characters, so the id passes the workflow id pattern the engine checks.
 */
const ID_BYTES = 12;

/** The owner of a shared workflow whose owner's account was deleted (`userWorkflowOwnership.js`). */
export const NO_OWNER_ID = '__none__';

/** Documents per `list` call while walking an index. */
const PAGE_SIZE = 200;

/** Hard bound on documents walked for one listing. */
const MAX_SCANNED = 5000;

/** Lock lease for one workflow write. */
const LOCK_OPTIONS = { ttlMs: 15000, waitMs: 5000 };

/**
 * Code of the error a write throws when its `authorize` check fails on the
 * workflow loaded under the lock — the caller's access changed between the
 * route's own check and the write.
 */
export const ACCESS_CHANGED = 'USER_WORKFLOW_ACCESS_CHANGED';

function assertAuthorized(authorize, workflow) {
  if (typeof authorize === 'function' && !authorize(workflow)) {
    throw new StorageError('Your access to this workflow changed', { code: ACCESS_CHANGED });
  }
}

/**
 * Mint a personal workflow id.
 *
 * @returns {string}
 */
export function mintUserWorkflowId() {
  return `${USER_WORKFLOW_ID_PREFIX}${randomBytes(ID_BYTES).toString('hex')}`;
}

/**
 * Whether a string can be a personal workflow id: key-safe and shaped like one this
 * module mints. Checked before any lookup so an arbitrary path segment never
 * reaches the store, and so the id of an installed workflow is never looked up here.
 *
 * @param {unknown} id - Candidate.
 * @returns {boolean}
 */
export function isUserWorkflowId(id) {
  return (
    typeof id === 'string' &&
    id.startsWith(USER_WORKFLOW_ID_PREFIX) &&
    id.length > USER_WORKFLOW_ID_PREFIX.length &&
    isValidId(id)
  );
}

function digest(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
}

/**
 * Key of one share marker: the workflow id plus a digest of the target key.
 *
 * @param {string} workflowId - Workflow id.
 * @param {string} targetKey - `user:<id>`, `group:<name>` or `everyone`.
 * @returns {string}
 */
export function shareMarkerKey(workflowId, targetKey) {
  return `${workflowId}.${digest(targetKey)}`;
}

/**
 * Key of one saved revision. Zero-padded so the index lists them in order.
 *
 * @param {string} workflowId - Workflow id.
 * @param {number} revision - Revision number.
 * @returns {string}
 */
export function versionKey(workflowId, revision) {
  return `${workflowId}.${String(revision).padStart(8, '0')}`;
}

/** A localized text as stored: a string, or strings by language. */
function textOf(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const out = {};
    for (const [lang, text] of Object.entries(value)) {
      if (typeof text === 'string') out[lang] = text;
    }
    return out;
  }
  return {};
}

/**
 * Just the revisioned fields of a workflow.
 *
 * @param {Object} source - A workflow or a content payload.
 * @returns {{name: Object, description: Object, definition: Object}}
 */
export function pickContent(source = {}) {
  const definition =
    source.definition && typeof source.definition === 'object' ? source.definition : {};
  return {
    name: textOf(source.name),
    description: textOf(source.description),
    definition: structuredClone(definition)
  };
}

const sameContent = (a, b) => JSON.stringify(pickContent(a)) === JSON.stringify(pickContent(b));

const actorOf = actor => ({
  id: String(actor?.id ?? ''),
  name: String(actor?.name || actor?.id || '')
});

/** Every document of an index read, page by page, up to `max`. */
async function collect(documents, ns, options, max = MAX_SCANNED) {
  const wantsData = options?.includeData !== false;
  const found = [];
  let page = { nextCursor: null };
  for (let first = true; first || (page.nextCursor && found.length < max); first = false) {
    const cursor = page.nextCursor;
    page = await documents.list(ns, {
      limit: PAGE_SIZE,
      includeData: true,
      ...options,
      ...(cursor ? { cursor } : {})
    });
    found.push(...page.items.filter(doc => doc && (!wantsData || doc.data)));
  }
  return found;
}

/**
 * Durable personal workflow storage.
 */
export class UserWorkflowRepository {
  /**
   * @param {Object} [options]
   * @param {import('../../storage/DocumentStore.js').DocumentStore|null} [options.documents]
   *   Document facet; null makes every method a no-op.
   * @param {import('../../storage/LockManager.js').LockManager|null} [options.locks]
   *   Lock facet; null makes every method a no-op.
   * @param {Object} [options.logger] - Logger; defaults to the shared one.
   * @param {() => string} [options.mintId] - Id minter, for tests.
   */
  constructor({ documents = null, locks = null, logger: log, mintId = mintUserWorkflowId } = {}) {
    this.documents = documents || null;
    this.locks = locks || null;
    this.logger = log || logger;
    this._mintId = mintId;
  }

  /**
   * Whether this repository can actually store anything.
   *
   * @returns {boolean}
   */
  isAvailable() {
    return Boolean(this.documents && this.locks);
  }

  _withLock(workflowId, fn) {
    return this.locks.withLock(`user-workflow:${workflowId}`, fn, LOCK_OPTIONS);
  }

  async _load(workflowId) {
    const doc = await this.documents.get(USER_WORKFLOWS_NAMESPACE, workflowId);
    return { workflow: doc?.data || null, etag: doc ? doc.etag : null };
  }

  async _write(workflow, etag) {
    if (etag === undefined) {
      throw new StorageError('_write needs the etag the matching read returned', {
        code: 'INVALID_ARGUMENT'
      });
    }
    const doc = await this.documents.put(USER_WORKFLOWS_NAMESPACE, workflow.id, workflow, {
      ownerId: workflow.ownerId,
      etag
    });
    return doc.data;
  }

  async _writeVersion(workflow, maxVersions) {
    await this.documents.put(
      USER_WORKFLOW_VERSIONS_NAMESPACE,
      versionKey(workflow.id, workflow.revision),
      {
        version: USER_WORKFLOW_VERSION,
        workflowId: workflow.id,
        revision: workflow.revision,
        ...pickContent(workflow),
        savedAt: workflow.updatedAt,
        savedBy: workflow.updatedBy,
        ...(workflow.restoredFrom ? { restoredFrom: workflow.restoredFrom } : {})
      },
      { ownerId: workflow.id }
    );
    if (maxVersions > 0 && workflow.revision > maxVersions) {
      const docs = await collect(this.documents, USER_WORKFLOW_VERSIONS_NAMESPACE, {
        ownerId: workflow.id,
        includeData: false
      });
      const stale = docs.slice(0, Math.max(0, docs.length - maxVersions));
      for (const doc of stale) {
        await this.documents.delete(USER_WORKFLOW_VERSIONS_NAMESPACE, doc.key);
      }
    }
  }

  async _writeMarkers(workflow, targetKeys) {
    for (const targetKey of targetKeys) {
      await this.documents.put(
        USER_WORKFLOW_SHARES_NAMESPACE,
        shareMarkerKey(workflow.id, targetKey),
        { workflowId: workflow.id, target: targetKey },
        { ownerId: targetKey }
      );
    }
  }

  async _removeMarkers(workflowId, targetKeys) {
    for (const targetKey of targetKeys) {
      await this.documents.delete(
        USER_WORKFLOW_SHARES_NAMESPACE,
        shareMarkerKey(workflowId, targetKey)
      );
    }
  }

  /**
   * Create a workflow owned by `owner`, and its first revision.
   *
   * @param {Object} options
   * @param {{id: string, name?: string}} options.owner - Owning user.
   * @param {Object} options.content - Revisioned fields.
   * @param {Object|null} [options.copiedFrom] - `{ scope, id }` of the workflow this one copies.
   * @param {Object|null} [options.ownerPrincipal] - Snapshot of the owner's groups.
   * @param {number} [options.maxVersions] - Revisions kept per workflow.
   * @param {string} [options.now] - ISO clock, for tests.
   * @returns {Promise<Object|null>} The workflow, or null when it cannot be stored.
   */
  async create({
    owner,
    content,
    copiedFrom = null,
    ownerPrincipal = null,
    maxVersions = 0,
    now = new Date().toISOString()
  } = {}) {
    if (!this.isAvailable() || !owner?.id) return null;
    let id = this._mintId();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!(await this.documents.get(USER_WORKFLOWS_NAMESPACE, id))) break;
      id = this._mintId();
    }
    const actor = actorOf(owner);
    const workflow = {
      version: USER_WORKFLOW_VERSION,
      id,
      ownerId: actor.id,
      ownerName: actor.name,
      ...pickContent(content),
      shares: [],
      revision: 1,
      createdAt: now,
      createdBy: actor,
      updatedAt: now,
      updatedBy: actor,
      copiedFrom: copiedFrom || null,
      ownerPrincipal: ownerPrincipal || null,
      ownerPrincipalAt: ownerPrincipal ? now : null
    };
    const stored = await this._write(workflow, null);
    await this._writeVersion(stored, maxVersions);
    return stored;
  }

  /**
   * One workflow by id.
   *
   * @param {string} workflowId - Workflow id.
   * @returns {Promise<Object|null>}
   */
  async get(workflowId) {
    if (!this.isAvailable() || !isUserWorkflowId(workflowId)) return null;
    return (await this._load(workflowId)).workflow;
  }

  /**
   * Every workflow one user owns.
   *
   * @param {string} ownerId - Owner user id.
   * @returns {Promise<Object[]>}
   */
  async listOwned(ownerId) {
    if (!this.isAvailable() || !ownerId) return [];
    const docs = await collect(this.documents, USER_WORKFLOWS_NAMESPACE, {
      ownerId: String(ownerId)
    });
    return docs.map(doc => doc.data);
  }

  /**
   * How many workflows one user owns.
   *
   * @param {string} ownerId - Owner user id.
   * @returns {Promise<number>}
   */
  async countOwned(ownerId) {
    return (await this.listOwned(ownerId)).length;
  }

  /**
   * The workflows that have a share marker filed under any of `targetKeys`. The
   * caller's access check decides whether a share still holds; a marker whose
   * workflow is gone is pruned on the way.
   *
   * @param {string[]} targetKeys - `user:<id>`, `group:<name>`, `everyone`.
   * @returns {Promise<Object[]>}
   */
  async listSharedWith(targetKeys) {
    if (!this.isAvailable()) return [];
    const keys = new Set((targetKeys || []).filter(key => typeof key === 'string' && key));
    const workflowIds = new Set();
    for (const targetKey of keys) {
      if (workflowIds.size >= MAX_SCANNED) break;
      const docs = await collect(this.documents, USER_WORKFLOW_SHARES_NAMESPACE, {
        ownerId: targetKey
      });
      docs
        .map(doc => doc.data?.workflowId)
        .filter(isUserWorkflowId)
        .forEach(id => workflowIds.add(id));
    }
    const workflows = [];
    for (const workflowId of workflowIds) {
      const workflow = await this.get(workflowId);
      if (workflow) workflows.push(workflow);
      else await this._pruneMarkers(workflowId, keys);
    }
    return workflows;
  }

  async _pruneMarkers(workflowId, targetKeys) {
    for (const targetKey of targetKeys) {
      await this.documents
        .delete(USER_WORKFLOW_SHARES_NAMESPACE, shareMarkerKey(workflowId, targetKey))
        .catch(() => {});
    }
  }

  /**
   * Take one share target off every workflow shared with it, and remove the
   * markers filed under it: what deleting a user does to the workflows other
   * people shared with them. The workflows themselves stay with their owners.
   *
   * @param {string|null|undefined} targetKey - `user:<id>`; anything else removes nothing.
   * @param {Object} [options]
   * @param {{id: string, name?: string}} [options.actor] - Who changed it.
   * @returns {Promise<number>} How many workflows lost the share.
   */
  async dropShareTarget(targetKey, { actor = { id: 'system', name: 'user deletion' } } = {}) {
    if (!this.isAvailable() || typeof targetKey !== 'string' || !targetKey) return 0;
    let dropped = 0;
    for (const workflow of await this.listSharedWith([targetKey])) {
      const shares = (workflow.shares || []).filter(share => shareTargetKey(share) !== targetKey);
      if (shares.length === (workflow.shares || []).length) continue;
      if (await this.setShares(workflow.id, shares, { actor })) dropped += 1;
    }
    // Markers of workflows that no longer name the target, or whose workflow is gone.
    const leftovers = await collect(this.documents, USER_WORKFLOW_SHARES_NAMESPACE, {
      ownerId: targetKey,
      includeData: false
    });
    for (const doc of leftovers)
      await this.documents.delete(USER_WORKFLOW_SHARES_NAMESPACE, doc.key);
    return dropped;
  }

  /**
   * Save new content as the next revision. A save that changes nothing writes
   * nothing.
   *
   * @param {string} workflowId - Workflow id.
   * @param {Object} content - Revisioned fields.
   * @param {Object} options
   * @param {{id: string, name?: string}} options.actor - Who saved.
   * @param {number} [options.expectedRevision] - Refuse the save when the stored revision differs.
   * @param {number|null} [options.restoredFrom] - Revision this save restores.
   * @param {number} [options.maxVersions] - Revisions kept per workflow.
   * @param {(workflow: Object) => boolean} [options.authorize] - Access check under the lock.
   * @param {string} [options.now] - ISO clock, for tests.
   * @returns {Promise<Object|null>}
   * @throws {StorageError} `REVISION_CONFLICT`, `USER_WORKFLOW_ACCESS_CHANGED`.
   */
  async update(
    workflowId,
    content,
    { actor, expectedRevision, restoredFrom = null, maxVersions = 0, authorize, now } = {}
  ) {
    if (!this.isAvailable() || !isUserWorkflowId(workflowId)) return null;
    return this._withLock(workflowId, async () => {
      const { workflow, etag } = await this._load(workflowId);
      if (!workflow) return null;
      assertAuthorized(authorize, workflow);
      if (Number.isInteger(expectedRevision) && expectedRevision !== workflow.revision) {
        throw new StorageError('The workflow was changed by someone else', {
          code: 'REVISION_CONFLICT'
        });
      }
      if (sameContent(workflow, content) && restoredFrom === null) return workflow;
      const next = {
        ...workflow,
        ...pickContent(content),
        revision: (Number(workflow.revision) || 1) + 1,
        updatedAt: now || new Date().toISOString(),
        updatedBy: actorOf(actor)
      };
      delete next.restoredFrom;
      if (restoredFrom !== null) next.restoredFrom = restoredFrom;
      const stored = await this._write(next, etag);
      await this._writeVersion(stored, maxVersions);
      return stored;
    });
  }

  /**
   * Replace the share list — document first, then markers.
   *
   * @param {string} workflowId - Workflow id.
   * @param {Array<Object>} shares - The complete new list, already validated.
   * @param {Object} options
   * @param {{id: string, name?: string}} options.actor - Who changed it.
   * @param {(workflow: Object) => boolean} [options.authorize] - Access check under the lock.
   * @param {string} [options.now] - ISO clock, for tests.
   * @returns {Promise<{workflow: Object, added: string[], removed: string[]}|null>}
   */
  async setShares(workflowId, shares, { actor, authorize, now = new Date().toISOString() } = {}) {
    if (!this.isAvailable() || !isUserWorkflowId(workflowId)) return null;
    return this._withLock(workflowId, async () => {
      const { workflow, etag } = await this._load(workflowId);
      if (!workflow) return null;
      assertAuthorized(authorize, workflow);
      const before = new Set((workflow.shares || []).map(shareTargetKey));
      const after = new Set(shares.map(share => shareTargetKey(share)));
      const stored = await this._write(
        { ...workflow, shares, sharesUpdatedAt: now, sharesUpdatedBy: actorOf(actor) },
        etag
      );
      const added = [...after].filter(key => !before.has(key));
      const removed = [...before].filter(key => !after.has(key));
      await this._writeMarkers(stored, [...after]);
      await this._removeMarkers(workflowId, removed);
      return { workflow: stored, added, removed };
    });
  }

  /**
   * Hand a workflow to another user. A share to the new owner is dropped.
   *
   * @param {string} workflowId - Workflow id.
   * @param {{id: string, name?: string}} newOwner - The new owner.
   * @param {Object} options
   * @param {{id: string, name?: string}} options.actor - Who handed it over.
   * @param {(workflow: Object) => boolean} [options.authorize] - Access check under the lock.
   * @param {string} [options.now] - ISO clock, for tests.
   * @returns {Promise<Object|null>}
   */
  async transfer(workflowId, newOwner, { actor, authorize, now = new Date().toISOString() } = {}) {
    if (!this.isAvailable() || !isUserWorkflowId(workflowId) || !newOwner?.id) return null;
    return this._withLock(workflowId, async () => {
      const { workflow, etag } = await this._load(workflowId);
      if (!workflow) return null;
      assertAuthorized(authorize, workflow);
      const owner = actorOf(newOwner);
      const ownerKey = shareTargetKey({ type: 'user', id: owner.id });
      const shares = (workflow.shares || []).filter(share => shareTargetKey(share) !== ownerKey);
      const dropped = shares.length !== (workflow.shares || []).length;
      const { ownerLeft: _ownerLeft, ...kept } = workflow;
      const stored = await this._write(
        {
          ...kept,
          ownerId: owner.id,
          ownerName: owner.name,
          // The groups of the new owner are known on their first own request.
          ownerPrincipal: null,
          ownerPrincipalAt: null,
          // A trigger runs as the owner: the new owner sets their own.
          triggers: [],
          shares,
          transferredAt: now,
          transferredBy: actorOf(actor)
        },
        etag
      );
      if (dropped) await this._removeMarkers(workflowId, [ownerKey]);
      return stored;
    });
  }

  /**
   * The owner's account is deleted: the workflow stays for the people it is
   * shared with and is nobody's. It keeps no id or name of the owner, no
   * triggers and no older revisions, which only the owner's own saves may hold.
   *
   * @param {string} workflowId - Workflow id.
   * @param {Object} [options]
   * @param {string} [options.now] - ISO clock, for tests.
   * @returns {Promise<Object|null>}
   */
  async leaveOwnerless(workflowId, { now = new Date().toISOString() } = {}) {
    if (!this.isAvailable() || !isUserWorkflowId(workflowId)) return null;
    return this._withLock(workflowId, async () => {
      const { workflow, etag } = await this._load(workflowId);
      if (!workflow) return null;
      const owner = String(workflow.ownerId);
      const nobody = { id: NO_OWNER_ID, name: '' };
      // Who created, saved or shared it, where that was the owner.
      const withoutOwner = Object.fromEntries(
        Object.entries(workflow).map(([key, value]) => [
          key,
          key.endsWith('By') && String(value?.id) === owner ? nobody : value
        ])
      );
      // The history first: a run that failed here is repeated as a whole.
      const versions = await collect(this.documents, USER_WORKFLOW_VERSIONS_NAMESPACE, {
        ownerId: workflowId,
        includeData: false
      });
      for (const doc of versions) {
        await this.documents.delete(USER_WORKFLOW_VERSIONS_NAMESPACE, doc.key);
      }
      const next = {
        ...withoutOwner,
        ownerId: NO_OWNER_ID,
        ownerName: '',
        ownerPrincipal: null,
        ownerPrincipalAt: null,
        triggers: [],
        ownerLeft: { at: now }
      };
      await this._writeVersion(next, 0);
      return this._write(next, etag);
    });
  }

  /**
   * Replace the triggers of a workflow. Not a revision: what runs it is not
   * what it does.
   *
   * @param {string} workflowId - Workflow id.
   * @param {Object[]} triggers - The complete new list, already checked.
   * @param {Object} options
   * @param {{id: string, name?: string}} options.actor - Who changed it.
   * @param {(workflow: Object) => boolean} [options.authorize] - Access check under the lock.
   * @param {(stored: Object[]) => Object[]} [options.merge] - Builds the list from the stored
   *   one (keeps the secrets); without it `triggers` is stored as it is.
   * @param {string} [options.now] - ISO clock, for tests.
   * @returns {Promise<{workflow: Object, before: Object[]}|null>}
   */
  async setTriggers(
    workflowId,
    triggers,
    { actor, authorize, merge, afterWrite, now = new Date().toISOString() } = {}
  ) {
    if (!this.isAvailable() || !isUserWorkflowId(workflowId)) return null;
    return this._withLock(workflowId, async () => {
      const { workflow, etag } = await this._load(workflowId);
      if (!workflow) return null;
      assertAuthorized(authorize, workflow);
      const before = Array.isArray(workflow.triggers) ? workflow.triggers : [];
      const next = typeof merge === 'function' ? merge(before) : triggers;
      const stored = await this._write(
        { ...workflow, triggers: next, triggersUpdatedAt: now, triggersUpdatedBy: actorOf(actor) },
        etag
      );
      // Still under the lock: what follows from the write (the scheduler's
      // copy of the triggers) is brought in step before a second save writes.
      if (typeof afterWrite === 'function') await afterWrite(stored, before);
      return { workflow: stored, before };
    });
  }

  /**
   * Store a fresh snapshot of the owner's groups. Only the owner's own
   * request calls it; a snapshot of anyone else is never written.
   *
   * @param {string} workflowId - Workflow id.
   * @param {Object} snapshot - `userAppOwnerSnapshot` of the owner.
   * @param {Object} [options]
   * @param {string} [options.now] - ISO clock, for tests.
   * @returns {Promise<Object|null>}
   */
  async refreshOwnerSnapshot(workflowId, snapshot, { now = new Date().toISOString() } = {}) {
    if (!this.isAvailable() || !isUserWorkflowId(workflowId) || !snapshot) return null;
    return this._withLock(workflowId, async () => {
      const { workflow, etag } = await this._load(workflowId);
      if (!workflow || String(workflow.ownerId) !== String(snapshot.userId)) return null;
      return this._write({ ...workflow, ownerPrincipal: snapshot, ownerPrincipalAt: now }, etag);
    });
  }

  /**
   * Every saved revision of a workflow, newest first.
   *
   * @param {string} workflowId - Workflow id.
   * @returns {Promise<Object[]>}
   */
  async listVersions(workflowId) {
    if (!this.isAvailable() || !isUserWorkflowId(workflowId)) return [];
    const docs = await collect(this.documents, USER_WORKFLOW_VERSIONS_NAMESPACE, {
      ownerId: workflowId
    });
    return docs.map(doc => doc.data).sort((a, b) => b.revision - a.revision);
  }

  /**
   * One saved revision.
   *
   * @param {string} workflowId - Workflow id.
   * @param {number} revision - Revision number.
   * @returns {Promise<Object|null>}
   */
  async getVersion(workflowId, revision) {
    if (!this.isAvailable() || !isUserWorkflowId(workflowId)) return null;
    if (!Number.isInteger(revision) || revision < 1) return null;
    const doc = await this.documents.get(
      USER_WORKFLOW_VERSIONS_NAMESPACE,
      versionKey(workflowId, revision)
    );
    return doc?.data || null;
  }

  /**
   * Remove a workflow, its share markers and its history — document first.
   *
   * @param {string} workflowId - Workflow id.
   * @param {Object} [options]
   * @param {(workflow: Object) => boolean} [options.authorize] - Access check under the lock.
   * @returns {Promise<Object|null>} The workflow that was removed, or null.
   */
  async delete(workflowId, { authorize } = {}) {
    if (!this.isAvailable() || !isUserWorkflowId(workflowId)) return null;
    return this._withLock(workflowId, async () => {
      const { workflow } = await this._load(workflowId);
      if (!workflow) return null;
      assertAuthorized(authorize, workflow);
      await this.documents.delete(USER_WORKFLOWS_NAMESPACE, workflowId);
      try {
        await this._removeMarkers(workflowId, (workflow.shares || []).map(shareTargetKey));
        const versions = await collect(this.documents, USER_WORKFLOW_VERSIONS_NAMESPACE, {
          ownerId: workflowId,
          includeData: false
        });
        for (const doc of versions) {
          await this.documents.delete(USER_WORKFLOW_VERSIONS_NAMESPACE, doc.key);
        }
      } catch (error) {
        this.logger.error('Removed a personal workflow but not all of its markers and versions', {
          component: COMPONENT,
          workflowId,
          error: error.message
        });
      }
      return workflow;
    });
  }
}

let cachedRepository = null;
let cachedProvider = null;

/**
 * The process-wide repository over the bootstrapped storage provider.
 *
 * @returns {UserWorkflowRepository}
 */
export function getUserWorkflowRepository() {
  const provider = getStorage();
  if (!cachedRepository || cachedProvider !== provider) {
    cachedProvider = provider;
    cachedRepository = new UserWorkflowRepository({
      documents: readFacet(provider, 'documents'),
      locks: readFacet(provider, 'locks'),
      logger
    });
  }
  return cachedRepository;
}

export default UserWorkflowRepository;
