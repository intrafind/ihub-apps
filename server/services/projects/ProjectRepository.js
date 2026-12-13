// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * ProjectRepository — projects of both ownerships behind one class.
 *
 * Four kinds of documents (spec 1 §8.1):
 *
 *   `projects/<id>.json`                      admin projects: configuration under `contents/`,
 *                                             read and written through `ConfigStore`
 *   `user-projects/<prj_…>`                   user projects, filed under the owner
 *   `user-project-shares/<prj_…>.<h(target)>` one marker per member target, filed under the
 *                                             principal it reaches (the prompt-share pattern)
 *   `project-chats/<projectId>__<chatId>`     one marker per chat inside a project, filed under
 *                                             the project id
 *
 * and the `project-files` blob namespace, keyed `<projectId>__<itemId>__<version>`.
 *
 * The markers are an index, never the authority: the member list on the
 * project and the `projectId` on the chat decide, and a marker the document
 * no longer backs is ignored and pruned. Every read-modify-write of a user
 * project runs under `locks.withLock('project:<id>')` with the etag of the
 * read; an admin project goes through `ConfigStore.updateJson`, which is
 * compare-and-set across workers.
 *
 * Authorization is the caller's: a mutation takes an `authorize(project)`
 * callback that is re-run on the project as loaded under the lock, as
 * `UserPromptRepository` does.
 *
 * @module services/projects/ProjectRepository
 */
import { createHash, randomBytes } from 'node:crypto';
import logger from '../../utils/logger.js';
import { isValidId } from '../../utils/pathSecurity.js';
import { StorageError } from '../../storage/errors.js';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { BLOB_NAMESPACES, RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { walkBlobs, walkDocuments } from '../../storage/walk.js';
import configStore from '../config/ConfigStore.js';
import configCache from '../../configCache.js';
import { memberTargetKey } from './projectAccess.js';
import { isKnowledgeMode } from '../../../shared/knowledgeModes.js';
import { isReservedAdminProjectId } from '../../validators/projectSchema.js';
import { SMART_COLLECTION_SOURCE, isCollectionStub, quotaWeightOf } from './projectConstants.js';

const COMPONENT = 'ProjectRepository';

/** Namespace holding user projects. */
export const USER_PROJECTS_NAMESPACE = RUNTIME_NAMESPACES.userProjects;

/** Namespace holding the member markers of user projects. */
export const USER_PROJECT_SHARES_NAMESPACE = RUNTIME_NAMESPACES.userProjectShares;

/** Namespace holding the chat markers of projects. */
export const PROJECT_CHATS_NAMESPACE = RUNTIME_NAMESPACES.projectChats;

/** Blob namespace holding the encrypted item text. */
export const PROJECT_FILES_NAMESPACE = BLOB_NAMESPACES.projectFiles;

/** Directory under `contents/` holding admin projects. */
export const ADMIN_PROJECTS_DIR = 'projects';

/** Schema version stamped on every project document written here. */
export const PROJECT_VERSION = 1;

/** Prefix on every user project id — what tells one apart from an admin project id. */
export const USER_PROJECT_ID_PREFIX = 'prj_';

/** Prefix on every item id. */
export const ITEM_ID_PREFIX = 'itm_';

/** Random bytes in a minted id: 16 bytes, 22 URL-safe characters. */
const ID_BYTES = 16;

/** Documents per `list` call while walking an index. */
const PAGE_SIZE = 200;

/** Hard bound on documents walked for one listing. */
const MAX_SCANNED = 5000;

/**
 * Lock lease for one project write — the shape the chat repositories use. No
 * fencing token: no section reads it, and a write already guards itself with
 * the document's etag.
 */
const LOCK_OPTIONS = { ttlMs: 15000, waitMs: 5000, fence: false };

/**
 * Code of the error a write throws when its `authorize` check fails on the
 * project loaded under the lock — the caller's access changed between the
 * route's own check and the write.
 */
export const ACCESS_CHANGED = 'PROJECT_ACCESS_CHANGED';

function assertAuthorized(authorize, project) {
  if (typeof authorize === 'function' && !authorize(project)) {
    throw new StorageError('Your access to this project changed', { code: ACCESS_CHANGED });
  }
}

/**
 * Code of the error a write throws on a project whose delete has begun
 * (`markDeleting`): nothing may join or change it until the delete finishes.
 */
export const DELETING = 'PROJECT_DELETING';

function assertWritable(authorize, project) {
  assertAuthorized(authorize, project);
  if (project.deleting === true) {
    throw new StorageError('The project is being deleted', { code: DELETING });
  }
}

/** Mint a user project id. */
/**
 * `__` joins the parts of a blob key (`<project>__<item>__<version>`), so no
 * id may contain it: a minted id that does is minted again, a configured one
 * is refused (`isAdminProjectId`, the item schema).
 */
export const ID_SEPARATOR = '__';

function mintSafeId(prefix) {
  for (;;) {
    const id = `${prefix}${randomBytes(ID_BYTES).toString('base64url')}`;
    if (!id.includes(ID_SEPARATOR)) return id;
  }
}

export function mintProjectId() {
  return mintSafeId(USER_PROJECT_ID_PREFIX);
}

/** Mint an item id. */
export function mintItemId() {
  return mintSafeId(ITEM_ID_PREFIX);
}

/**
 * Whether a string can be a user project id: key-safe and shaped like one
 * this module mints.
 *
 * @param {unknown} id
 * @returns {boolean}
 */
export function isUserProjectId(id) {
  return (
    typeof id === 'string' &&
    id.startsWith(USER_PROJECT_ID_PREFIX) &&
    id.length > USER_PROJECT_ID_PREFIX.length &&
    isValidId(id)
  );
}

/**
 * Whether a string can be an admin project id: a safe id that is not shaped
 * like a user project id, at most 50 characters (the source id rule).
 *
 * @param {unknown} id
 * @returns {boolean}
 */
export function isAdminProjectId(id) {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 50 &&
    isValidId(id) &&
    !id.startsWith(USER_PROJECT_ID_PREFIX) &&
    !id.includes(ID_SEPARATOR) &&
    !isReservedAdminProjectId(id)
  );
}

/** Whether a string is a possible project id of either ownership. */
export function isProjectId(id) {
  return isUserProjectId(id) || isAdminProjectId(id);
}

function digest(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
}

/** The marker target that lists a project in the catalog. */
export const CATALOG_TARGET_KEY = 'catalog';

/**
 * The marker target of one user's catalog additions (projects they took from
 * the catalog into their list). Prefixed apart from the member targets.
 *
 * @param {string} userId
 * @returns {string}
 */
export function subscriptionTargetKey(userId) {
  return `catalog-user:${String(userId)}`;
}

/**
 * Key of one member marker: the project id plus a digest of the target key.
 *
 * @param {string} projectId
 * @param {string} targetKey - `user:<id>`, `group:<name>`, `everyone`, or a
 *   catalog target ({@link CATALOG_TARGET_KEY}, {@link subscriptionTargetKey}).
 * @returns {string}
 */
export function memberMarkerKey(projectId, targetKey) {
  return `${projectId}.${digest(targetKey)}`;
}

/**
 * Key of one chat marker.
 *
 * @param {string} projectId
 * @param {string} chatId
 * @returns {string}
 */
/**
 * The index partition of the private chat markers of a project: the chats of
 * people who took it from the catalog. A different partition than the members'
 * chats keeps a popular catalog project from crowding the members' list, which
 * reads its own partition only.
 *
 * @param {string} projectId
 * @returns {string}
 */
export function privateChatPartition(projectId) {
  return `${projectId}:private`;
}

export function chatMarkerKey(projectId, chatId) {
  // Both digested: a project id plus a chat id can exceed the store's key
  // length (`isValidId`, 100 characters), and the raw ids stay in the data.
  return `${digest(projectId)}.${digest(chatId)}`;
}

/**
 * Prefix of every blob key of one project: `<project>__<item>__<version>`.
 * No id contains `__` ({@link ID_SEPARATOR}), so the prefix of one project
 * never matches the keys of another.
 */
export function blobPrefix(projectId) {
  return `${projectId}${ID_SEPARATOR}`;
}

function actorOf(actor) {
  return { id: String(actor?.id ?? ''), name: String(actor?.name || actor?.id || '') };
}

function adminPath(id) {
  return `${ADMIN_PROJECTS_DIR}/${id}.json`;
}

/**
 * Every document of one index walk, bounded.
 */
async function collect(documents, ns, options, max = MAX_SCANNED) {
  const items = [];
  const withData = options?.includeData !== false;
  for await (const doc of walkDocuments(documents, ns, {
    limit: PAGE_SIZE,
    includeData: true,
    ...options
  })) {
    if (items.length >= max) break;
    if (doc && (!withData || doc.data)) items.push(doc);
  }
  return items;
}

/**
 * Durable project storage.
 */
export class ProjectRepository {
  /**
   * @param {Object} [options]
   * @param {import('../../storage/DocumentStore.js').DocumentStore|null} [options.documents]
   * @param {import('../../storage/BlobStore.js').BlobStore|null} [options.blobs]
   * @param {import('../../storage/LockManager.js').LockManager|null} [options.locks]
   * @param {Object} [options.config] - Config store for admin projects; defaults to `configStore`.
   * @param {() => Promise<void>} [options.onAdminChange] - Called after an admin project write.
   * @param {Object} [options.logger]
   * @param {() => string} [options.mintId]
   */
  constructor({
    documents = null,
    blobs = null,
    locks = null,
    config = configStore,
    onAdminChange = null,
    logger: log,
    mintId = mintProjectId
  } = {}) {
    this.documents = documents || null;
    this.blobs = blobs || null;
    this.locks = locks || null;
    this.config = config;
    this.onAdminChange = onAdminChange;
    this.logger = log || logger;
    this._mintId = mintId;
  }

  /** Whether user projects can be stored. Admin projects need only the config store. */
  isAvailable() {
    return Boolean(this.documents && this.locks);
  }

  /** Whether item text can be stored. */
  hasBlobs() {
    return Boolean(this.blobs);
  }

  _withLock(projectId, fn) {
    if (!this.locks) return fn();
    return this.locks.withLock(`project:${projectId}`, fn, LOCK_OPTIONS);
  }

  /**
   * Run `fn` holding the lock of one owner: what serializes the per-user
   * project count with the create or transfer it gates. Taken before any
   * project lock, never inside one.
   *
   * @param {string} ownerId
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   * @template T
   */
  withOwnerLock(ownerId, fn) {
    if (!this.locks) return fn();
    return this.locks.withLock(`project-owner:${ownerId}`, fn, LOCK_OPTIONS);
  }

  async _loadUser(projectId) {
    const doc = await this.documents.get(USER_PROJECTS_NAMESPACE, projectId);
    return { project: withUsageWeight(doc?.data || null), etag: doc ? doc.etag : null };
  }

  async _writeUser(project, etag) {
    if (etag === undefined) {
      throw new StorageError('_writeUser needs the etag the matching read returned', {
        code: 'INVALID_ARGUMENT'
      });
    }
    const doc = await this.documents.put(USER_PROJECTS_NAMESPACE, project.id, project, {
      ownerId: project.owner?.id ?? null,
      etag
    });
    return doc.data;
  }

  async _loadAdmin(projectId) {
    const data = await this.config.readJson(adminPath(projectId));
    return { project: data && typeof data === 'object' ? withUsageWeight(data) : null };
  }

  async _afterAdminChange() {
    if (typeof this.onAdminChange === 'function') {
      try {
        await this.onAdminChange();
      } catch (error) {
        this.logger.warn('Admin project cache refresh failed', {
          component: COMPONENT,
          error: error.message
        });
      }
    }
  }

  /**
   * One project by id, whichever ownership.
   *
   * @param {string} projectId
   * @returns {Promise<Object|null>}
   */
  async get(projectId) {
    if (isUserProjectId(projectId)) {
      if (!this.isAvailable()) return null;
      return (await this._loadUser(projectId)).project;
    }
    if (isAdminProjectId(projectId)) return (await this._loadAdmin(projectId)).project;
    return null;
  }

  /**
   * Create a user project owned by `owner`.
   *
   * @param {Object} options
   * @param {{id: string, name?: string}} options.owner
   * @param {{name: string, description?: string, instructions?: string, defaultAppId?: string,
   *   source?: {type: 'smart-collection', collectionId: string}}} options.content - With a
   *   `source`, the project is the stub of that smart collection (tier `ifinder`).
   * @param {string} [options.now]
   * @returns {Promise<Object|null>}
   */
  async createUser({ owner, content, now = new Date().toISOString() } = {}) {
    if (!this.isAvailable() || !owner?.id) return null;
    let id = this._mintId();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!(await this.documents.get(USER_PROJECTS_NAMESPACE, id))) break;
      id = this._mintId();
    }
    const actor = actorOf(owner);
    const stubSource =
      content?.source?.type === SMART_COLLECTION_SOURCE && content.source.collectionId
        ? { type: SMART_COLLECTION_SOURCE, collectionId: String(content.source.collectionId) }
        : null;
    const project = {
      version: PROJECT_VERSION,
      id,
      ownership: 'user',
      tier: stubSource ? 'ifinder' : 'ihub',
      ...(stubSource ? { source: stubSource } : {}),
      name: String(content?.name || ''),
      description: String(content?.description || ''),
      instructions: String(content?.instructions || ''),
      ...(content?.defaultAppId ? { defaultAppId: String(content.defaultAppId) } : {}),
      ...(isKnowledgeMode(content?.knowledgeMode) ? { knowledgeMode: content.knowledgeMode } : {}),
      owner: actor,
      members: [],
      items: [],
      usage: { items: 0, weight: 0, bytes: 0 },
      createdAt: now,
      createdBy: actor,
      updatedAt: now,
      updatedBy: actor,
      lastActivityAt: now
    };
    return this._writeUser(project, null);
  }

  /**
   * Create an admin project (create-only: an existing id is refused).
   *
   * @param {Object} project - Validated admin project document.
   * @param {Object} [options]
   * @param {{id: string, name?: string}} [options.actor]
   * @param {string} [options.now]
   * @returns {Promise<Object>}
   * @throws {StorageError} Code `PROJECT_EXISTS`.
   */
  async createAdmin(project, { actor = null, now = new Date().toISOString() } = {}) {
    // `new` is the admin route of the create form: a project of that id could
    // not be opened. Projects that already carry it keep loading.
    if (!isAdminProjectId(project?.id) || String(project.id).toLowerCase() === 'new') {
      throw new StorageError('Invalid admin project id', { code: 'INVALID_KEY' });
    }
    const stored = {
      version: PROJECT_VERSION,
      tier: 'ihub',
      instructions: '',
      enabled: true,
      tags: [],
      items: [],
      ...project,
      id: project.id,
      ownership: 'admin',
      usage: usageOf(project.items || []),
      createdAt: project.createdAt || now,
      createdBy: actor ? actorOf(actor) : project.createdBy || null,
      updatedAt: now,
      updatedBy: actor ? actorOf(actor) : null,
      lastActivityAt: now
    };
    try {
      await this.config.createJson(adminPath(project.id), stored);
    } catch (error) {
      if (error?.code === 'EEXIST') {
        throw new StorageError(`Project "${project.id}" already exists`, {
          code: 'PROJECT_EXISTS'
        });
      }
      throw error;
    }
    await this._afterAdminChange();
    return stored;
  }

  /**
   * Every user project one user owns.
   *
   * @param {string} ownerId
   * @returns {Promise<Object[]>}
   */
  async listOwned(ownerId) {
    if (!this.isAvailable() || !ownerId) return [];
    // Every page: the quota check and the user-deletion cascade both need the
    // whole set, and a user's projects are bounded by that quota.
    const docs = await collect(
      this.documents,
      USER_PROJECTS_NAMESPACE,
      { ownerId: String(ownerId) },
      Infinity
    );
    return docs.map(doc => withUsageWeight(doc.data));
  }

  /** How many projects one user owns. */
  async countOwned(ownerId) {
    // The stub of a smart collection holds no documents of its own: it does
    // not take one of the owner's project slots.
    return (await this.listOwned(ownerId)).filter(project => !isCollectionStub(project)).length;
  }

  /**
   * The user projects that have a member marker filed under any of
   * `targetKeys`. Whether the project still carries that member is for the
   * caller's access check to decide. A marker whose project is gone is pruned.
   *
   * @param {string[]} targetKeys
   * @param {Object} [options]
   * @param {boolean} [options.anyOwnership=false] - Admin projects too: a user's
   *   catalog additions may name one an admin made available to everyone.
   * @returns {Promise<Object[]>}
   */
  async listSharedWith(targetKeys, { anyOwnership = false } = {}) {
    if (!this.isAvailable()) return [];
    const projectIds = new Set();
    for (const targetKey of [...new Set(targetKeys || [])]) {
      if (typeof targetKey !== 'string' || !targetKey) continue;
      const docs = await collect(this.documents, USER_PROJECT_SHARES_NAMESPACE, {
        ownerId: targetKey
      });
      for (const doc of docs) {
        const projectId = doc.data?.projectId;
        if (anyOwnership ? isProjectId(projectId) : isUserProjectId(projectId)) {
          projectIds.add(projectId);
        }
      }
      if (projectIds.size >= MAX_SCANNED) break;
    }
    const projects = [];
    for (const projectId of projectIds) {
      const project = await this.get(projectId);
      if (project) {
        projects.push(project);
        continue;
      }
      for (const targetKey of targetKeys) {
        await this.documents
          .delete(USER_PROJECT_SHARES_NAMESPACE, memberMarkerKey(projectId, targetKey))
          .catch(() => {});
      }
    }
    return projects;
  }

  /**
   * Every admin project, from the configuration store.
   *
   * @param {Object} [options]
   * @param {boolean} [options.includeDisabled=true]
   * @param {boolean} [options.strict=false] - Throw instead of skipping a
   *   project file that cannot be read, or whose record has no valid id or an
   *   id other than its file name: the caller needs the whole set (the
   *   orphan-blob sweep), and a skipped project still names its blobs.
   * @returns {Promise<Object[]>}
   */
  async listAdmin({ includeDisabled = true, strict = false } = {}) {
    const docs = await this.config.listDocuments(ADMIN_PROJECTS_DIR, { strict });
    const projects = [];
    for (const doc of docs) {
      const project = doc?.data;
      if (!project || typeof project !== 'object' || !isAdminProjectId(project.id)) {
        if (strict) throw new Error(`Admin project file ${doc?.key} holds no valid project`);
        continue;
      }
      if (project.id !== doc.key) {
        if (strict) {
          throw new Error(`Admin project id ${project.id} differs from its file name ${doc.key}`);
        }
        this.logger.warn('Admin project id differs from its file name; skipping', {
          component: COMPONENT,
          key: doc.key,
          id: project.id
        });
        continue;
      }
      if (!includeDisabled && project.enabled === false) continue;
      projects.push(withUsageWeight(project));
    }
    return projects;
  }

  /**
   * Walk every user project — for the admin compliance view and the
   * retention sweep. Bounded by documents read and projects returned.
   *
   * @param {Object} [options]
   * @param {(project: Object) => boolean} [options.filter]
   * @param {number} [options.max]
   * @param {number} [options.maxScanned]
   * @param {string|null} [options.cursor]
   * @returns {Promise<{projects: Object[], truncated: boolean, nextCursor: string|null,
   *   skipped: number}>} `skipped` counts project documents that are present
   *   but could not be read; a caller that needs the whole set treats any as
   *   an incomplete scan
   */
  async scanUser({
    filter = () => true,
    max = MAX_SCANNED,
    maxScanned = MAX_SCANNED,
    cursor = null
  } = {}) {
    if (!this.isAvailable())
      return { projects: [], truncated: false, nextCursor: null, skipped: 0 };
    const projects = [];
    let scanned = 0;
    let skipped = 0;
    let next = cursor;
    do {
      // Each read is capped by what is left of both budgets, so a scan only
      // ever stops at a page boundary and `nextCursor` continues after the
      // last document read, never at the start of a page already seen.
      const remaining = Math.min(PAGE_SIZE, maxScanned - scanned, max - projects.length);
      if (remaining <= 0) return { projects, truncated: true, nextCursor: next, skipped };
      const page = await this.documents.list(USER_PROJECTS_NAMESPACE, {
        limit: remaining,
        includeData: true,
        ...(next ? { cursor: next } : {})
      });
      skipped += page.skipped || 0;
      for (const doc of page.items) {
        scanned += 1;
        if (doc?.data && filter(doc.data)) projects.push(withUsageWeight(doc.data));
      }
      next = page.nextCursor;
      if (next && (scanned >= maxScanned || projects.length >= max)) {
        return { projects, truncated: true, nextCursor: next, skipped };
      }
    } while (next);
    return { projects, truncated: false, nextCursor: null, skipped };
  }

  /**
   * Every user project that passes `filter`, following the scan's cursor
   * page by page. For the sweeps and statistics that must see the whole
   * installation, not the first page of it.
   *
   * @param {Object} [options]
   * @param {(project: Object) => boolean} [options.filter]
   * @param {number} [options.pageSize] - Projects per page (tests).
   * @returns {Promise<Object[]>}
   */
  async scanUserAll({ filter = () => true, pageSize = MAX_SCANNED } = {}) {
    const projects = [];
    let cursor = null;
    do {
      const page = await this.scanUser({ filter, cursor, max: pageSize, maxScanned: pageSize });
      projects.push(...page.projects);
      const next = page.truncated ? page.nextCursor : null;
      cursor = next && next !== cursor ? next : null;
    } while (cursor);
    return projects;
  }

  /**
   * Change one project under its lock.
   *
   * `fn` receives a copy of the project as loaded and returns the next
   * document, or `null` to write nothing. `updatedAt`, `updatedBy`, `usage`
   * and `lastActivityAt` are stamped here, so a caller only changes what it
   * means to.
   *
   * @param {string} projectId
   * @param {(project: Object) => Object|null|Promise<Object|null>} fn
   * @param {Object} [options]
   * @param {{id: string, name?: string}} [options.actor]
   * @param {(project: Object) => boolean} [options.authorize]
   * @param {string} [options.now]
   * @param {boolean} [options.touchActivity=true]
   * @param {boolean} [options.touchUpdated=true] - False for a write that
   *   only records activity: `updatedAt` and `updatedBy` keep naming the last
   *   edit, so a chat turn does not read as an edit by the last editor.
   * @returns {Promise<Object|null>} The stored project, or null when there is none.
   * @throws {StorageError} Code `PROJECT_ACCESS_CHANGED` when `authorize` refuses.
   */
  async mutate(
    projectId,
    fn,
    { actor, authorize, now, touchActivity = true, touchUpdated = true } = {}
  ) {
    const stamp = project => {
      const next = { ...project, usage: usageOf(project.items || []) };
      const at = now || new Date().toISOString();
      if (touchUpdated) {
        next.updatedAt = at;
        if (actor) next.updatedBy = actorOf(actor);
      }
      if (touchActivity) next.lastActivityAt = at;
      return next;
    };
    if (isUserProjectId(projectId)) {
      if (!this.isAvailable()) return null;
      return this._withLock(projectId, async () => {
        const { project, etag } = await this._loadUser(projectId);
        if (!project) return null;
        assertWritable(authorize, project);
        const next = await fn(structuredClone(project));
        if (!next) return project;
        return this._writeUser(stamp(next), etag);
      });
    }
    if (!isAdminProjectId(projectId)) return null;
    let result = null;
    let missing = false;
    const run = async () => {
      const { data } = await this.config.updateJson(adminPath(projectId), async current => {
        if (!current || typeof current !== 'object') {
          missing = true;
          return undefined;
        }
        assertWritable(authorize, current);
        const next = await fn(structuredClone(current));
        if (!next) {
          result = withUsageWeight(current);
          return undefined;
        }
        result = stamp(next);
        return result;
      });
      return data;
    };
    await this._withLock(projectId, run);
    if (missing) return null;
    await this._afterAdminChange();
    return result;
  }

  /**
   * Replace the member list of a user project and its markers.
   *
   * The project document is written first: it is the authority, so a member
   * dropped from the list loses access the moment this write lands.
   *
   * @param {string} projectId
   * @param {Array<Object>|((current: Array<Object>) => Array<Object>)} members - Complete new
   *   list, already validated; or a function that derives it from the list stored right now,
   *   under the project's lock (an addition that must not undo a change made since it was read).
   * @param {Object} [options]
   * @param {{id: string, name?: string}} [options.actor]
   * @param {(project: Object) => boolean} [options.authorize]
   * @param {string} [options.now]
   * @returns {Promise<{project: Object, added: string[], removed: string[]}|null>}
   */
  async setMembers(projectId, members, { actor, authorize, now } = {}) {
    if (!this.isAvailable() || !isUserProjectId(projectId)) return null;
    return this._withLock(projectId, async () => {
      const { project, etag } = await this._loadUser(projectId);
      if (!project) return null;
      assertWritable(authorize, project);
      if (typeof members === 'function') members = members(project.members || []);
      const roleBefore = new Map(
        (project.members || []).map(member => [memberTargetKey(member), member.role || 'user'])
      );
      const before = new Set(roleBefore.keys());
      const roleAfter = new Map(
        members.map(member => [memberTargetKey(member), member.role || 'user'])
      );
      const after = new Set(roleAfter.keys());
      const stamp = now || new Date().toISOString();
      const stored = await this._writeUser(
        {
          ...project,
          members,
          membersUpdatedAt: stamp,
          membersUpdatedBy: actor ? actorOf(actor) : project.membersUpdatedBy || null,
          updatedAt: stamp,
          updatedBy: actor ? actorOf(actor) : project.updatedBy
        },
        etag
      );
      await this._writeMemberMarkers(projectId, [...after]);
      await this._removeMemberMarkers(
        projectId,
        [...before].filter(key => !after.has(key))
      );
      return {
        project: stored,
        added: [...after].filter(key => !before.has(key)),
        removed: [...before].filter(key => !after.has(key)),
        // A member kept with another role: no key moved, but what they may
        // do did, which the audit trail has to show as much as a new member.
        changed: [...after].filter(
          key => before.has(key) && roleBefore.get(key) !== roleAfter.get(key)
        )
      };
    });
  }

  /**
   * Drop one member from a user project, under the project's lock and against
   * the list stored right now (a deleted user's cleanup; the members route
   * replaces the whole list).
   *
   * @param {string} projectId
   * @param {string} targetKey - `memberTargetKey` of the member to drop.
   * @param {Object} [options]
   * @param {{id: string, name?: string}} [options.actor]
   * @param {string} [options.now]
   * @returns {Promise<Object|null>} The stored project, or null when there is
   *   no such project or member.
   */
  async removeMember(projectId, targetKey, { actor, now } = {}) {
    if (!this.isAvailable() || !isUserProjectId(projectId)) return null;
    return this._withLock(projectId, async () => {
      const { project, etag } = await this._loadUser(projectId);
      if (!project) return null;
      const members = (project.members || []).filter(m => memberTargetKey(m) !== targetKey);
      if (members.length === (project.members || []).length) return null;
      const stamp = now || new Date().toISOString();
      const stored = await this._writeUser(
        {
          ...project,
          members,
          membersUpdatedAt: stamp,
          membersUpdatedBy: actor ? actorOf(actor) : project.membersUpdatedBy || null,
          updatedAt: stamp,
          updatedBy: actor ? actorOf(actor) : project.updatedBy
        },
        etag
      );
      await this._removeMemberMarkers(projectId, [targetKey]);
      return stored;
    });
  }

  /**
   * Publish a user project to the catalog, or take it out. The project
   * document records it (`catalog`), a marker under {@link CATALOG_TARGET_KEY}
   * lists it. Publishing again keeps the first date.
   *
   * @param {string} projectId
   * @param {boolean} published
   * @param {Object} [options]
   * @param {{id: string, name?: string}} [options.actor]
   * @param {(project: Object) => boolean} [options.authorize]
   * @param {string} [options.now]
   * @returns {Promise<Object|null>} The stored project, or null.
   */
  async setPublished(projectId, published, { actor, authorize, now } = {}) {
    if (!this.isAvailable() || !isUserProjectId(projectId)) return null;
    return this._withLock(projectId, async () => {
      const { project, etag } = await this._loadUser(projectId);
      if (!project) return null;
      assertWritable(authorize, project);
      const stamp = now || new Date().toISOString();
      const catalog = published
        ? project.catalog?.publishedAt
          ? project.catalog
          : { publishedAt: stamp, publishedBy: actor ? actorOf(actor) : null }
        : null;
      const stored = await this._writeUser(
        {
          ...project,
          catalog,
          updatedAt: stamp,
          updatedBy: actor ? actorOf(actor) : project.updatedBy
        },
        etag
      );
      if (published) await this._writeMemberMarkers(projectId, [CATALOG_TARGET_KEY]);
      else await this._removeMemberMarkers(projectId, [CATALOG_TARGET_KEY]);
      return stored;
    });
  }

  /**
   * The projects in the catalog. A marker whose project was taken out is
   * dropped on the way.
   *
   * @returns {Promise<Object[]>}
   */
  async listCatalog() {
    const projects = await this.listSharedWith([CATALOG_TARGET_KEY]);
    const published = [];
    for (const project of projects) {
      if (project.catalog?.publishedAt) published.push(project);
      else await this._removeMemberMarkers(project.id, [CATALOG_TARGET_KEY]).catch(() => {});
    }
    return published;
  }

  /**
   * Take a project from the catalog into one user's list, or drop it again:
   * a published user project, or an admin project available to everyone.
   * Only the marker records it: the access comes from the catalog itself.
   *
   * @param {string} projectId
   * @param {string} userId
   * @param {boolean} subscribed
   * @returns {Promise<void>}
   */
  async setSubscribed(projectId, userId, subscribed) {
    if (!this.isAvailable() || !isProjectId(projectId)) return;
    const targetKey = subscriptionTargetKey(userId);
    if (subscribed) await this._writeMemberMarkers(projectId, [targetKey]);
    else await this._removeMemberMarkers(projectId, [targetKey]);
  }

  /**
   * The projects one user took from the catalog, whether or not they are
   * still published (the caller's access check decides).
   *
   * @param {string} userId
   * @returns {Promise<Object[]>}
   */
  listSubscribed(userId) {
    return this.listSharedWith([subscriptionTargetKey(userId)], { anyOwnership: true });
  }

  /**
   * Whether one user took a project from the catalog.
   *
   * @param {string} projectId
   * @param {string} userId
   * @returns {Promise<boolean>}
   */
  async isSubscribed(projectId, userId) {
    if (!this.isAvailable()) return false;
    const doc = await this.documents.get(
      USER_PROJECT_SHARES_NAMESPACE,
      memberMarkerKey(projectId, subscriptionTargetKey(userId))
    );
    return Boolean(doc);
  }

  async _writeMemberMarkers(projectId, targetKeys) {
    for (const targetKey of targetKeys) {
      await this.documents.put(
        USER_PROJECT_SHARES_NAMESPACE,
        memberMarkerKey(projectId, targetKey),
        { projectId, target: targetKey },
        { ownerId: targetKey }
      );
    }
  }

  async _removeMemberMarkers(projectId, targetKeys) {
    for (const targetKey of targetKeys) {
      await this.documents.delete(
        USER_PROJECT_SHARES_NAMESPACE,
        memberMarkerKey(projectId, targetKey)
      );
    }
  }

  /**
   * Hand a user project to another user. A membership of the new owner is
   * dropped — an owner does not need one.
   *
   * @param {string} projectId
   * @param {{id: string, name?: string}} newOwner
   * @param {Object} [options]
   * @returns {Promise<Object|null>}
   */
  async transfer(projectId, newOwner, { actor, authorize, now } = {}) {
    if (!this.isAvailable() || !isUserProjectId(projectId)) return null;
    return this._withLock(projectId, async () => {
      const { project, etag } = await this._loadUser(projectId);
      if (!project) return null;
      assertWritable(authorize, project);
      const owner = actorOf(newOwner);
      const ownerKey = memberTargetKey({ type: 'user', id: owner.id });
      const members = (project.members || []).filter(m => memberTargetKey(m) !== ownerKey);
      const dropped = members.length !== (project.members || []).length;
      const stamp = now || new Date().toISOString();
      const stored = await this._writeUser(
        {
          ...project,
          owner,
          members,
          updatedAt: stamp,
          updatedBy: actor ? actorOf(actor) : project.updatedBy
        },
        etag
      );
      // The owner index moved: the old etag-bound write above already carried
      // the new owner id through `put`, so only the dropped marker is left.
      if (dropped) await this._removeMemberMarkers(projectId, [ownerKey]);
      return stored;
    });
  }

  /**
   * Remove a project document and its member markers. Chat markers and
   * blobs are removed by the service's cascade, which calls back here.
   *
   * @param {string} projectId
   * @param {Object} [options]
   * @param {(project: Object) => boolean} [options.authorize]
   * @returns {Promise<Object|null>} The project as it was, or null.
   */
  /**
   * Begin a delete: under the project's lock, judge `authorize` and record
   * `deleting` on the document. From then on every other write (`mutate`,
   * `setMembers`, `transfer`, and so a chat joining the project) is refused
   * with {@link DELETING}, so the caller's cascade runs on a project nobody
   * can change, and a cascade that fails can be retried against the same
   * mark. Idempotent.
   *
   * @param {string} projectId
   * @param {Object} [options]
   * @param {(project: Object) => boolean} [options.authorize]
   * @returns {Promise<Object|null>} The project as marked, or null.
   * @throws {StorageError} Code `PROJECT_ACCESS_CHANGED` when `authorize` refuses.
   */
  markDeleting(projectId, { authorize } = {}) {
    if (isUserProjectId(projectId)) {
      if (!this.isAvailable()) return Promise.resolve(null);
      return this._withLock(projectId, async () => {
        const { project, etag } = await this._loadUser(projectId);
        if (!project) return null;
        assertAuthorized(authorize, project);
        if (project.deleting === true) return project;
        return this._writeUser({ ...project, deleting: true }, etag);
      });
    }
    if (!isAdminProjectId(projectId)) return Promise.resolve(null);
    return this._withLock(projectId, async () => {
      let marked = null;
      await this.config.updateJson(adminPath(projectId), current => {
        if (!current || typeof current !== 'object') return undefined;
        assertAuthorized(authorize, current);
        marked = current.deleting === true ? current : { ...current, deleting: true };
        return marked === current ? undefined : marked;
      });
      if (marked) await this._afterAdminChange();
      return marked;
    });
  }

  delete(projectId, { authorize } = {}) {
    if (isUserProjectId(projectId)) {
      if (!this.isAvailable()) return Promise.resolve(null);
      return this._withLock(projectId, async () => {
        const { project } = await this._loadUser(projectId);
        if (!project) return null;
        assertAuthorized(authorize, project);
        await this.documents.delete(USER_PROJECTS_NAMESPACE, projectId);
        // The document is gone; a marker left behind is pruned by
        // `listSharedWith`, while the caller's cascade (blobs, chat markers,
        // chats) must still run.
        try {
          await this._removeMemberMarkers(projectId, [
            ...(project.members || []).map(member => memberTargetKey(member)),
            ...(project.catalog?.publishedAt ? [CATALOG_TARGET_KEY] : [])
          ]);
        } catch (error) {
          this.logger.warn('Member marker cleanup failed after project delete', {
            component: 'ProjectRepository',
            projectId,
            error: error.message
          });
        }
        return project;
      });
    }
    if (!isAdminProjectId(projectId)) return Promise.resolve(null);
    // Under the project lock like every admin mutation, and the removal is
    // queued behind the updates of the same file by the config store, so a
    // PATCH in flight cannot write the project back after the delete.
    return this._withLock(projectId, async () => {
      const { project } = await this._loadAdmin(projectId);
      if (!project) return null;
      assertAuthorized(authorize, project);
      const removed = await this.config.remove(adminPath(projectId));
      if (!removed) return null;
      await this._afterAdminChange();
      return project;
    });
  }

  // --- chat markers ---------------------------------------------------------

  /**
   * Record that a chat lives inside a project. A private chat (of someone who
   * took the project from the catalog) is recorded apart from the members' chats,
   * for the delete cascade to find; no listing of the members reads it.
   */
  async addChatMarker(projectId, chatId, { ownerId = null, private: isPrivate = false } = {}) {
    if (!this.documents || !isProjectId(projectId) || !isValidId(chatId)) return false;
    await this.documents.put(
      PROJECT_CHATS_NAMESPACE,
      chatMarkerKey(projectId, chatId),
      { projectId, chatId, ownerId, ...(isPrivate ? { private: true } : {}) },
      { ownerId: isPrivate ? privateChatPartition(projectId) : projectId }
    );
    return true;
  }

  /** Forget a chat's membership in a project. */
  async removeChatMarker(projectId, chatId) {
    if (!this.documents || !isProjectId(projectId) || !isValidId(chatId)) return false;
    return this.documents.delete(PROJECT_CHATS_NAMESPACE, chatMarkerKey(projectId, chatId));
  }

  /**
   * The chat markers of one project.
   *
   * @param {string} projectId
   * @param {{all?: boolean, includePrivate?: boolean}} [options] - `all` follows every
   *   page (for a cascade); the default stops at the scan budget (for a listing).
   *   `includePrivate` adds the private chats of people from the catalog, which no
   *   listing of the members shows: only a cascade asks for them.
   * @returns {Promise<Array<{chatId: string, ownerId: string|null, private: boolean}>>}
   */
  async listChatMarkers(projectId, { all = false, includePrivate = false } = {}) {
    if (!this.documents || !isProjectId(projectId)) return [];
    const partitions = includePrivate ? [projectId, privateChatPartition(projectId)] : [projectId];
    const markers = [];
    for (const ownerId of partitions) {
      const docs = await collect(
        this.documents,
        PROJECT_CHATS_NAMESPACE,
        { ownerId },
        all ? Infinity : MAX_SCANNED
      );
      for (const { data } of docs) {
        if (!data || !isValidId(data.chatId)) continue;
        markers.push({
          chatId: data.chatId,
          ownerId: data.ownerId ?? null,
          private: data.private === true
        });
      }
    }
    return markers;
  }

  /** Remove every chat marker of a project; returns the chat ids it had. */
  async removeAllChatMarkers(projectId) {
    const markers = await this.listChatMarkers(projectId, { all: true, includePrivate: true });
    for (const marker of markers) await this.removeChatMarker(projectId, marker.chatId);
    return markers.map(marker => marker.chatId);
  }

  // --- blobs ----------------------------------------------------------------

  /**
   * Delete every blob of a project (or of one item). Best-effort and
   * idempotent: a blob that is already gone counts as removed.
   *
   * @param {string} projectId
   * @param {string} [itemId]
   * @returns {Promise<number>} Blobs removed.
   */
  async deleteBlobs(projectId, itemId) {
    if (!this.blobs || !isProjectId(projectId)) return 0;
    if (itemId !== undefined && (!isValidId(itemId) || itemId.includes(ID_SEPARATOR))) return 0;
    const prefix = itemId
      ? `${blobPrefix(projectId)}${itemId}${ID_SEPARATOR}`
      : blobPrefix(projectId);
    // What follows the prefix: `<item>__<version>` for a project, `<version>`
    // for one item. A key with more parts belongs to no item of this project
    // (ids never contain `__`) and is left alone rather than deleted on a
    // prefix match.
    const parts = itemId ? 1 : 2;
    let removed = 0;
    for await (const blob of walkBlobs(this.blobs, PROJECT_FILES_NAMESPACE, { prefix })) {
      const rest = blob.key.slice(prefix.length);
      if (!rest || rest.split(ID_SEPARATOR).length !== parts) continue;
      if (await this.blobs.delete(PROJECT_FILES_NAMESPACE, blob.key)) removed += 1;
    }
    return removed;
  }
}

/**
 * The denormalised usage of a project: how many items it holds, what they
 * weigh against `limits.maxFiles` ({@link quotaWeightOf}: a saved iFinder
 * search counts as its hits), and the original bytes of the text items.
 *
 * `items` is the count the cards show ("12 documents"); `weight` is what the
 * usage bar and every quota check measure.
 *
 * @param {Object[]} items
 * @returns {{items: number, weight: number, bytes: number}}
 *
 * @example
 * usageOf([{ kind: 'ifinder-query', ref: { maxResults: 20 } }, { kind: 'upload' }]);
 * // { items: 2, weight: 21, bytes: 0 }
 */
export function usageOf(items = []) {
  let bytes = 0;
  for (const item of items) {
    const original = Number(item?.text?.original?.bytes);
    if (Number.isFinite(original) && original > 0) bytes += original;
  }
  return { items: items.length, weight: quotaWeightOf(items), bytes };
}

/**
 * The project as read, with `usage.weight` filled in when the stored usage
 * has none: a project written before the weight was recorded carries it only
 * from its next write. The stored document is not changed; a project that has
 * a weight, or no `usage` at all, is returned as it is.
 *
 * @param {Object|null} project - A stored project document.
 * @returns {Object|null}
 *
 * @example
 * withUsageWeight({ items: [{ kind: 'ifinder-query', ref: { maxResults: 20 } }],
 *   usage: { items: 1, bytes: 0 } }).usage; // { items: 1, bytes: 0, weight: 20 }
 */
export function withUsageWeight(project) {
  const usage = project?.usage;
  if (!usage || typeof usage !== 'object' || Number.isFinite(usage.weight)) return project;
  return { ...project, usage: { ...usage, weight: quotaWeightOf(project.items) } };
}

let cachedRepository = null;
let cachedProvider = null;

/**
 * The process-wide repository over the configured storage provider. Rebuilt
 * when the provider changes (tests bring providers up and down).
 *
 * @returns {ProjectRepository}
 */
export function getProjectRepository() {
  const provider = getStorage();
  if (!cachedRepository || cachedProvider !== provider) {
    cachedProvider = provider;
    cachedRepository = new ProjectRepository({
      documents: readFacet(provider, 'documents'),
      blobs: readFacet(provider, 'blobs'),
      locks: readFacet(provider, 'locks'),
      logger,
      onAdminChange: () => configCache.refreshProjectsCache()
    });
  }
  return cachedRepository;
}

export default ProjectRepository;
