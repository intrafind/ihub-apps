// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * ProjectService — the rules on top of the repository: quotas, the item
 * kind registry, the delete cascade and chat membership.
 *
 * Every entry point takes the acting user and an `authorize` callback the
 * route built from the permissions it already checked; the repository
 * re-runs the callback under the lock. Errors are {@link ProjectError}s with
 * the codes of spec 1 §5.4, which the routes map to HTTP.
 *
 * @module services/projects/ProjectService
 */
import { randomUUID } from 'node:crypto';
import logger from '../../utils/logger.js';
import configCache from '../../configCache.js';
import { StorageError } from '../../storage/errors.js';
import {
  ACCESS_CHANGED,
  DELETING,
  PROJECT_FILES_NAMESPACE,
  getProjectRepository,
  isAdminProjectId,
  isUserProjectId,
  mintItemId
} from './ProjectRepository.js';
import {
  evictItemKeys,
  readOriginal,
  readText,
  storeOriginal,
  storeText
} from './ItemTextStore.js';
import { getItemKind, isItemKindEnabled } from './kinds/registry.js';
import { ProjectError } from './projectErrors.js';
import { zodIssueCode } from '../../utils/errorResponse.js';
import { applyItemInfo, cleanItemInfo } from './itemInfo.js';
import { PROJECT_ITEM_KIND } from './projectItemLinks.js';
// Registering the built-in kinds is a side effect of loading them.
import './kinds/linkKinds.js';
import './kinds/uploadKind.js';
import './kinds/cloudKinds.js';
import './kinds/projectItemKind.js';
import './kinds/webFileKind.js';
import {
  normalizeRefreshMode,
  normalizeRefreshTtl,
  refreshesOnSchedule,
  takesRefreshTtl
} from './refreshTtl.js';
import { fetchInput, isNamedAfterUrl } from './ProjectIngestService.js';
import { setProjectViewSettings } from './projectView.js';
import { projectSettings } from './projectSettings.js';
import { findDependencies } from './projectLinks.js';
import { relinkProjects } from './projectRelink.js';
import {
  MAX_ITEM_TEXT_CHARS,
  MAX_MEMBERS,
  SMART_COLLECTION_SOURCE,
  isCollectionStub,
  itemQuotaWeight,
  quotaWeightOf
} from './projectConstants.js';
import { memberTargetKey } from './projectAccess.js';
import { BATCH_ITEM_KIND, findDocuments, parseBatch } from './batchAdd.js';
import { IFINDER_NOT_GRANTED_MESSAGE, checkIFinderGrant } from '../integrations/ifinderGrant.js';
import { isIFinderFailure, toServiceError } from '../integrations/ifinder/IFinderError.js';
import { withBatchAddSpan } from '../../telemetry/traces.js';
import {
  notifyProjectDefaultAppChanged,
  notifyProjectDocumentsChanged,
  notifyProjectMembersAdded
} from '../notifications/producers.js';

const COMPONENT = 'ProjectService';

// The client view of an item names the refresh TTL it inherits from the platform.
setProjectViewSettings(() => projectSettings(configCache.getPlatform?.() || {}));
/** How often one project's activity is refreshed by chat turns at most. */
export const ACTIVITY_THROTTLE_MS = 5 * 60 * 1000;

/**
 * How often one worker records a use of one project at most (`lastUsedAt`,
 * #3622): idleness is counted in days, so an hour is exact enough and keeps a
 * busy project from being rewritten on every search.
 */
export const USE_THROTTLE_MS = 60 * 60 * 1000;

export { ProjectError, STATUS_BY_CODE } from './projectErrors.js';

/**
 * Tell the people of a user project what changed in it (the notification
 * center). Not awaited: a notification never fails the change.
 */
function tellMembers(project, send) {
  if (!project?.id || !isUserProjectId(project.id)) return;
  void send(project);
}

/** Tell the people a members write added, or gave another role, that they have the project. */
function tellNewMembers(result, user) {
  if (result?.project) {
    const added = result.added || [];
    const changed = result.changed || [];
    if (added.length > 0 || changed.length > 0) {
      tellMembers(result.project, project =>
        notifyProjectMembersAdded(project, added, actorOf(user), { changedKeys: changed })
      );
    }
  }
  return result;
}

function actorOf(user) {
  return {
    id: String(user?.id ?? ''),
    name: String(user?.name || user?.displayName || user?.username || user?.id || '')
  };
}

function nowIso() {
  return new Date().toISOString();
}

/**
 * Translate a repository error into a project error where one applies.
 *
 * @param {unknown} error
 * @returns {Error}
 */
export function translateError(error) {
  if (error instanceof ProjectError) return error;
  if (error instanceof StorageError) {
    if (error.code === ACCESS_CHANGED)
      return new ProjectError('PROJECT_ACCESS_CHANGED', error.message);
    // A project whose delete has begun is gone for every other purpose.
    if (error.code === DELETING) return new ProjectError('PROJECT_NOT_FOUND', error.message);
    if (error.code === 'PROJECT_EXISTS') return new ProjectError('PROJECT_EXISTS', error.message);
  }
  return error;
}

/**
 * What a kind says about a reference: its `describe`, then the name and
 * source its `prepare` found (a document linked from another project).
 *
 * @param {Object} kind
 * @param {Object} ref
 * @param {Object|null} prepared - The result of `kind.prepare`.
 * @param {string} [language]
 * @returns {{name?: string, url?: string, site?: string}}
 */
function describeItemRef(kind, ref, prepared, language) {
  return {
    ...kind.describe?.(ref, language),
    ...(prepared?.name ? { name: prepared.name } : {}),
    ...prepared?.source
  };
}

/**
 * Point a link item at a checked reference. An item still named after its old
 * reference takes the new one's name unless `keepName` (a name came with the
 * same request); what the item was read as is reset, since it has not been
 * read from the new reference yet.
 *
 * @param {Object} item - Changed in place.
 * @param {{kind: Object, ref: Object, prepared: Object|null}} checked
 * @param {{keepName: boolean, language?: string}} options
 * @returns {boolean} Whether the reference differs from the stored one.
 */
function applyItemRef(item, { kind, ref, prepared }, { keepName, language }) {
  if (JSON.stringify(ref) === JSON.stringify(item.ref)) return false;
  const before = kind.describe?.(item.ref, language);
  const after = describeItemRef(kind, ref, prepared, language);
  if (!keepName && (!item.name || item.name === before?.name)) {
    item.name = String(after.name || kind.id).slice(0, 300);
  }
  item.ref = ref;
  item.provenance = {
    ...item.provenance,
    source: after.url || after.site ? { site: after.site, url: after.url } : null
  };
  // What the item is about follows the reference: the new page's, or none
  // until its first read.
  applyItemInfo(item, prepared?.info);
  item.status = 'ready';
  item.error = null;
  return true;
}

/**
 * The service. One instance per process (see {@link getProjectService});
 * tests build their own over a repository of their choosing.
 */
export class ProjectService {
  /**
   * @param {Object} [options]
   * @param {import('./ProjectRepository.js').ProjectRepository} [options.repository]
   * @param {() => Object} [options.platform] - Returns the platform configuration.
   * @param {() => Object} [options.features] - Returns the saved feature flags.
   * @param {Object|null} [options.ingest] - The ingest pipeline for text kinds
   *   (spec 3); `null` until slice 3 wires it, so a text kind is refused with
   *   `INGEST_UNAVAILABLE`.
   * @param {Object} [options.logger]
   */
  constructor({ repository, platform, features, ingest = null, logger: log } = {}) {
    this.repository = repository || getProjectRepository();
    this._platform = platform || (() => ({}));
    this._features = features || (() => ({}));
    this.ingest = ingest;
    this.logger = log || logger;
    /** Hooks a later slice registers: called after a project is deleted. */
    this.onDeleted = [];
    /** Hooks called with `(projectId, itemId, item)` after an item's text is gone or replaced. */
    this.onItemRemoved = [];
    /** Hooks called with `(projectId, itemId, item)` after an item arrived by a copy or move. */
    this.onItemAdded = [];
    /** projectId -> when a chat turn last refreshed its activity. */
    this.activityTouched = new Map();
    this.useNoted = new Map();
  }

  settings() {
    return projectSettings(this._platform());
  }

  kindContext() {
    return { platform: this._platform(), features: this._features(), settings: this.settings() };
  }

  // --- projects -------------------------------------------------------------

  /**
   * Create a user project, within the per-user cap.
   *
   * @param {Object} options
   * @param {Object} options.owner - The creating user.
   * @param {{name: string, description?: string, instructions?: string}} options.content
   * @returns {Promise<Object>}
   */
  async createUserProject({ owner, content }) {
    if (!this.repository.isAvailable()) {
      throw new ProjectError(
        'STORAGE_UNAVAILABLE',
        'Projects are unavailable on this installation'
      );
    }
    const { limits } = this.settings();
    // The count and the write share the owner's lock: two creates with one
    // slot left cannot both see it free.
    return this.repository.withOwnerLock(String(owner.id), async () => {
      if (limits.maxProjectsPerUser > 0) {
        const owned = await this.repository.countOwned(String(owner.id));
        if (owned >= limits.maxProjectsPerUser) {
          throw new ProjectError(
            'QUOTA_PROJECTS',
            `You can keep at most ${limits.maxProjectsPerUser} projects — delete one to make room`,
            { limit: limits.maxProjectsPerUser, used: owned }
          );
        }
      }
      const project = await this.repository.createUser({ owner: actorOf(owner), content });
      if (!project) {
        throw new ProjectError('STORAGE_UNAVAILABLE', 'The project could not be stored');
      }
      return project;
    });
  }

  /**
   * Create the stub of one of the owner's smart collections: a project that
   * keeps the default app, the instructions and the chats of the collection,
   * whose documents stay in iFinder. One stub per collection and owner; a stub
   * takes no project slot (`countOwned`). Whether the collection is the
   * owner's is the caller's to check (it asks iFinder with the owner's rights).
   *
   * @param {Object} options
   * @param {Object} options.owner
   * @param {string} options.collectionId
   * @param {{name: string, description?: string, instructions?: string, defaultAppId?: string}} options.content
   * @returns {Promise<Object>}
   * @throws {ProjectError} `COLLECTION_ALREADY_ADDED` (details `projectId`).
   */
  async createCollectionStub({ owner, collectionId, content }) {
    if (!this.repository.isAvailable()) {
      throw new ProjectError(
        'STORAGE_UNAVAILABLE',
        'Projects are unavailable on this installation'
      );
    }
    return this.repository.withOwnerLock(String(owner.id), async () => {
      const existing = (await this.repository.listOwned(String(owner.id))).find(
        project => isCollectionStub(project) && project.source.collectionId === collectionId
      );
      if (existing) {
        throw new ProjectError(
          'COLLECTION_ALREADY_ADDED',
          'This smart collection is in your projects already',
          { projectId: existing.id }
        );
      }
      const project = await this.repository.createUser({
        owner: actorOf(owner),
        content: { ...content, source: { type: SMART_COLLECTION_SOURCE, collectionId } }
      });
      if (!project) {
        throw new ProjectError('STORAGE_UNAVAILABLE', 'The project could not be stored');
      }
      return project;
    });
  }

  /**
   * The stubs of smart collections one user holds, by collection id.
   *
   * @param {string} ownerId
   * @returns {Promise<Map<string, Object>>}
   */
  async collectionStubsOf(ownerId) {
    const stubs = new Map();
    for (const project of await this.repository.listOwned(String(ownerId))) {
      if (isCollectionStub(project)) stubs.set(project.source.collectionId, project);
    }
    return stubs;
  }

  /**
   * Create an admin project from a validated document.
   *
   * @param {Object} project
   * @param {{actor: Object}} options
   * @returns {Promise<Object>}
   */
  async createAdminProject(project, { actor }) {
    const { limits } = this.settings();
    // A saved search counts as its hits (D-4), whatever kind check follows.
    if (quotaWeightOf(project.items) > limits.maxFiles) {
      throw new ProjectError('QUOTA_FILES', `A project holds at most ${limits.maxFiles} items`, {
        limit: limits.maxFiles
      });
    }
    // A new project is made of new items, built here exactly as the item
    // endpoints build them: the request names the kind, the reference, a
    // name and whether it is pinned; storage, status and provenance are the
    // kind's. Content that has to be fetched and extracted (uploads, picked
    // documents) goes through the item endpoints, which run the ingestion.
    // A web page is fetched by its own ingest job once the project exists
    // (#3622): it is created waiting for that fetch (see `fetchWaiting`).
    const items = [];
    for (const [index, input] of (project.items || []).entries()) {
      const { kind, ref } = this._checkKindRef(input.kind, input.ref, {
        path: ['items', index, 'ref']
      });
      if (kind.storage.ihub !== 'link' && !refreshesOnSchedule(kind)) {
        throw new ProjectError(
          'INVALID_REF',
          `Items of kind "${kind.id}" are added through the item endpoints after the project exists`
        );
      }
      // The same check as an item endpoint: a document linked from another
      // project is resolved to its original, with the creator's access.
      const prepared =
        typeof kind.prepare === 'function'
          ? await kind.prepare(ref, {
              user: actor,
              projectId: project.id,
              name: input.name,
              // Items created with the project are links; a file from a
              // website is added through the item endpoints afterwards.
              kindChange: false
            })
          : null;
      items.push(
        buildItem(kind, prepared?.ref || ref, input, {
          user: actor,
          // A fetched snapshot is `picked`, as when it is added later.
          origin: kind.storage.ihub === 'link' ? 'linked' : 'picked',
          prepared
        })
      );
    }
    let created = null;
    try {
      created = await this.repository.createAdmin({ ...project, items }, { actor: actorOf(actor) });
    } catch (error) {
      throw translateError(error);
    }
    if (this.ingest && items.some(item => item.status === 'pending')) {
      // Its pages are fetched now: a first snapshot is fetched in any refresh mode.
      await attempt(() => this.ingest.fetchWaiting([created]), 'the first fetch of its pages', {
        component: COMPONENT,
        projectId: created.id
      });
    }
    return created;
  }

  /**
   * Change name, description, instructions (and, on user projects, the default
   * app — `null` clears it; on admin projects too, plus enabled, category and tags).
   *
   * @param {string} projectId
   * @param {Object} patch
   * @param {{actor: Object, authorize?: Function}} options
   * @returns {Promise<Object|null>}
   */
  async updateProject(projectId, patch, { actor, authorize }) {
    const allowed = isAdminProjectId(projectId)
      ? [
          'name',
          'description',
          'instructions',
          'enabled',
          'published',
          'category',
          'tags',
          'defaultAppId',
          'knowledgeMode',
          'refreshTtl',
          'refreshMode'
        ]
      : [
          'name',
          'description',
          'instructions',
          'defaultAppId',
          'knowledgeMode',
          'refreshTtl',
          'refreshMode'
        ];
    let defaultAppChanged = false;
    try {
      const stored = await this.repository.mutate(
        projectId,
        project => {
          let changed = false;
          defaultAppChanged = false;
          for (const key of allowed) {
            if (patch[key] === undefined) continue;
            const was = JSON.stringify(project[key]);
            // A cleared optional field is absent from the stored document.
            if (patch[key] === null) {
              if (project[key] !== undefined) {
                delete project[key];
                changed = true;
              }
            } else if (JSON.stringify(patch[key]) !== JSON.stringify(project[key])) {
              project[key] = patch[key];
              changed = true;
            }
            if (key === 'defaultAppId' && JSON.stringify(project[key]) !== was) {
              defaultAppChanged = true;
            }
          }
          return changed ? project : null;
        },
        { actor: actorOf(actor), authorize, touchActivity: true }
      );
      if (stored && defaultAppChanged) {
        tellMembers(stored, project => notifyProjectDefaultAppChanged(project, actorOf(actor)));
      }
      return stored;
    } catch (error) {
      throw translateError(error);
    }
  }

  /**
   * Delete a project and everything it owns (spec 1 §9.1): the document and
   * member markers, every text blob, the chat markers (with `projectId`
   * cleared on each chat), then whatever later slices registered.
   *
   * @param {string} projectId
   * @param {{authorize?: Function, detachChat?: (chatId: string) => Promise<unknown>}} [options]
   * @returns {Promise<Object|null>} The project as it was, or null.
   */
  async deleteProject(projectId, { authorize, detachChat } = {}) {
    // An admin project that apps, workflows or agents link stays: the links
    // would dangle. Checked here, not only in the admin API, so every route
    // that may delete one keeps the invariant.
    if (isAdminProjectId(projectId)) {
      const dependencies = findDependencies(projectId);
      if (dependencies.length > 0) {
        throw new ProjectError(
          'PROJECT_IN_USE',
          'Cannot delete a project that apps, workflows or agents link',
          { dependencies }
        );
      }
    }
    // The delete begins under the project's lock: `authorize` is judged
    // there and the project is marked `deleting`, so from here on no chat can
    // join it and no edit or transfer can land. The chats are detached while
    // the project still exists (outside its lock: the lock order is chat,
    // then project, see `ChatRepository.moveProjectIf`); a detach that fails keeps the
    // marked project, its marker and the chat's association, and the same
    // delete can be retried. The document goes only once every chat is gone.
    let project = null;
    try {
      project = await this.repository.markDeleting(projectId, { authorize });
    } catch (error) {
      throw translateError(error);
    }
    if (!project) return null;
    const where = { component: COMPONENT, projectId };
    const failed = await this._detachChats(projectId, detachChat, where);
    if (failed.length > 0) {
      throw new ProjectError(
        'CASCADE_INCOMPLETE',
        `The project is kept: ${failed.length} chat(s) could not be detached from it`,
        { project: { id: projectId, ownership: project.ownership }, deleted: false, chats: failed }
      );
    }
    let removed = null;
    try {
      removed = await this.repository.delete(projectId, { authorize });
    } catch (error) {
      throw translateError(error);
    }
    // Gone meanwhile: another delete of the same project finished first.
    if (!removed) return null;
    await attempt(() => this.repository.deleteBlobs(projectId), 'text blobs', where);
    for (const hook of this.onDeleted) {
      await attempt(() => hook(removed), 'a delete hook', where);
    }
    return removed;
  }

  /**
   * Detach every chat the project's markers name; a marker goes only once its
   * chat is detached, so a failure leaves the record of what is still to do.
   * Only the chat id is reported: the storage error is in the log.
   *
   * @returns {Promise<Array<{chatId: string}>>} The chats still attached.
   */
  async _detachChats(projectId, detachChat, where) {
    let markers = [];
    try {
      markers = await this.repository.listChatMarkers(projectId, {
        all: true,
        includePrivate: true
      });
    } catch (error) {
      throw translateError(error);
    }
    const failed = [];
    for (const marker of markers) {
      try {
        if (typeof detachChat === 'function') await detachChat(marker.chatId);
        await this.repository.removeChatMarker(projectId, marker.chatId);
      } catch (error) {
        logger.error('Failed to detach a chat from a project being deleted', {
          ...where,
          chatId: marker.chatId,
          error: error.message
        });
        failed.push({ chatId: marker.chatId });
      }
    }
    return failed;
  }

  // --- items ----------------------------------------------------------------

  _checkKindRef(kindId, ref, { admin = false, path = ['ref'] } = {}) {
    const kind = getItemKind(kindId);
    if (!kind) throw new ProjectError('KIND_UNKNOWN', `Unknown item kind: ${kindId}`);
    // An admin editing an existing item of a kind that is switched off may
    // still save the project; a new item of that kind is refused for everyone.
    if (!admin && !isItemKindEnabled(kindId, this.kindContext())) {
      throw new ProjectError('KIND_DISABLED', `Item kind "${kindId}" is not available`);
    }
    const parsed = kind.refSchema.safeParse(ref || {});
    if (!parsed.success) {
      // The issues also become the answer's `errors[]`, each with the code
      // the schema set (`params.code`, e.g. UNSUPPORTED_CHARACTERS) or Zod's,
      // pointing at where the request holds the ref (`path`). A ref the
      // request did not send (a stored item's, one the server built) has
      // no place in it: `path: null` leaves the pointers out.
      const issueList = parsed.error.issues
        .map(issue => `${issue.path.join('.') || 'ref'}: ${issue.message}`)
        .join('; ');
      const details = path
        ? {
            issues: parsed.error.issues.map(issue => ({
              path: [...path, ...issue.path],
              code: zodIssueCode(issue),
              message: issue.message
            }))
          }
        : undefined;
      throw new ProjectError(
        'INVALID_REF',
        `Invalid reference for ${kindId}: ${issueList}`,
        details
      );
    }
    return { kind, ref: parsed.data };
  }

  /**
   * Refuse an item the project has no room for: its {@link itemQuotaWeight}
   * on top of what the project's items weigh exceeds `limits.maxFiles` (D-4:
   * a saved search counts as its hits), or its bytes exceed the file or
   * project limit.
   *
   * @param {Object} project - The project as it is stored now (under its lock
   *   for the binding check).
   * @param {{bytes?: number, weight?: number}} [options] - `weight`: the item's
   *   {@link itemQuotaWeight}, 1 for anything but a saved search.
   * @throws {ProjectError} `QUOTA_FILES` (`details: { limit, used }`),
   *   `QUOTA_FILE_BYTES`, `QUOTA_PROJECT_BYTES`
   */
  _checkItemQuota(project, { bytes = 0, weight = 1 } = {}) {
    const { limits } = this.settings();
    const weighed = quotaWeightOf(project.items);
    if (weighed + weight > limits.maxFiles) {
      throw new ProjectError('QUOTA_FILES', `A project holds at most ${limits.maxFiles} items`, {
        limit: limits.maxFiles,
        used: weighed
      });
    }
    if (bytes > limits.maxFileBytes) {
      throw new ProjectError(
        'QUOTA_FILE_BYTES',
        `A file may be at most ${Math.floor(limits.maxFileBytes / (1024 * 1024))} MB`,
        { limit: limits.maxFileBytes, size: bytes }
      );
    }
    const used = project.usage?.bytes || 0;
    if (bytes > 0 && used + bytes > limits.maxProjectBytes) {
      throw new ProjectError(
        'QUOTA_PROJECT_BYTES',
        `This project may hold at most ${Math.floor(limits.maxProjectBytes / (1024 * 1024))} MB`,
        { limit: limits.maxProjectBytes, used, size: bytes }
      );
    }
  }

  /**
   * Add an item. A link kind is `ready` as soon as its reference validates;
   * a text kind goes through the ingest pipeline (spec 3): an upload hands
   * in `file` (the temp file multer wrote), a workflow or an admin hands in
   * `text`, and a cloud kind is fetched with the caller's token. The route
   * answers `202` with the `pending` item; `text` runs inline and returns
   * the finished item.
   *
   * @param {string} projectId
   * @param {{kind: string, ref?: Object, name?: string, pinned?: boolean, text?: string,
   *   crawlId?: string,
   *   file?: {path?: string, buffer?: Buffer, contentType?: string, name?: string, bytes?: number,
   *     cleanupDir?: string}}} input
   *   `file.buffer`: the file's bytes when the caller holds them already (a
   *   chat artifact, an entry of a ZIP) instead of a temp file at `file.path`.
   *   `from`: where an imported file came from, kept as `provenance.from`.
   *   `crawlId`: the site crawl that listed a web page; the page it read is stored
   *   instead of a new fetch (`crawlHandover.js`).
   * @param {{user: Object, authorize?: Function, origin?: string, run?: Object, wait?: boolean}} options
   *   `wait`: `true` waits for any text kind, `false` never waits (not even for
   *   `text`), omitted waits for `text` only (see `ProjectIngestService.start`).
   * @returns {Promise<{project: Object, item: Object}>}
   */
  async addItem(projectId, input, { user, authorize, origin, run = null, wait }) {
    const checked = this._checkKindRef(input.kind, input.ref);
    let { kind } = checked;
    const prepared =
      typeof kind.prepare === 'function'
        ? await kind.prepare(checked.ref, {
            user,
            projectId,
            name: input.name,
            ...(input.crawlId ? { crawlId: input.crawlId } : {})
          })
        : null;
    let ref = prepared?.ref || checked.ref;
    if (prepared?.kind && prepared.kind !== kind.id) {
      // What the reference turned out to be (#3536): a URL that serves a
      // document becomes a downloaded file. Checked like a new item of that
      // kind, so a kind the admin switched off stays off.
      ({ kind, ref } = this._checkKindRef(prepared.kind, ref, { path: null }));
    }
    const isText = kind.storage.ihub === 'text';
    const file = isText && input.file && typeof input.file === 'object' ? input.file : null;
    const text = isText && typeof input.text === 'string' ? input.text : null;
    if (isText && !file && text === null && typeof kind.fetch !== 'function') {
      throw new ProjectError('INVALID_REF', `An item of kind ${kind.id} needs a file or text`);
    }
    const described = describeItemRef(kind, ref, prepared, user?.language);
    const now = nowIso();
    if (file && !file.path && !Buffer.isBuffer(file.buffer)) {
      throw new ProjectError('INVALID_REF', 'A file needs a path or its bytes');
    }
    const declaredBytes = file
      ? Buffer.isBuffer(file.buffer)
        ? file.buffer.length
        : Number(file.bytes) || 0
      : text !== null
        ? Buffer.byteLength(text, 'utf8')
        : Number(ref.size) || 0;
    const item = {
      id: mintItemId(),
      kind: kind.id,
      name: String(input.name || file?.name || described.name || kind.id).slice(0, 300),
      ref,
      storage: kind.storage.ihub,
      pinned: input.pinned === true,
      ...(input.excludedFromAi === true && input.pinned !== true ? { excludedFromAi: true } : {}),
      status: isText ? 'pending' : 'ready',
      error: null,
      provenance: {
        origin:
          origin || (!isText ? 'linked' : file ? 'uploaded' : text !== null ? 'written' : 'picked'),
        by: actorOf(user),
        at: now,
        run,
        source:
          described.url || described.site ? { site: described.site, url: described.url } : null,
        // Where an imported file came from (a chat's artifact, an archive):
        // a record, never a link the item depends on.
        ...(input.from && typeof input.from === 'object' ? { from: input.from } : {})
      },
      snapshotAt: null,
      createdAt: now,
      updatedAt: now
    };
    if (prepared?.info) applyItemInfo(item, prepared.info);
    if (!isText) {
      item.cache = { ttlSeconds: 7200 };
    } else {
      // The job of this item: only the run holding this attempt may record
      // its outcome (see `ProjectIngestService._run`).
      item.ingestAttempt = randomUUID();
    }
    let stored = null;
    try {
      stored = await this.repository.mutate(
        projectId,
        project => {
          this._checkItemQuota(project, { bytes: declaredBytes, weight: itemQuotaWeight(item) });
          project.items = [...(project.items || []), item];
          return project;
        },
        { actor: actorOf(user), authorize }
      );
    } catch (error) {
      throw translateError(error);
    }
    if (!stored) throw new ProjectError('PROJECT_NOT_FOUND', 'Project not found');
    let storedItem = stored.items.find(entry => entry.id === item.id) || item;
    if (isText) {
      if (!this.ingest) {
        await this.removeItem(projectId, item.id, { user, authorize, quiet: true }).catch(() => {
          // The INGEST_UNAVAILABLE error below is what the caller needs to see.
        });
        throw new ProjectError(
          'INGEST_UNAVAILABLE',
          'Uploads and picked documents are not available on this installation'
        );
      }
      const ingestInput = file
        ? {
            path: file.path,
            cleanupDir: file.cleanupDir,
            contentType: file.contentType,
            // The file's own name decides the type; the item's name is the
            // display title the uploader chose.
            name: file.name || storedItem.name,
            // The bytes themselves when the caller handed them in, else the
            // declared size of the temp file.
            bytes: Buffer.isBuffer(file.buffer) ? file.buffer : declaredBytes,
            attempt: storedItem.ingestAttempt,
            purpose: 'upload'
          }
        : text !== null
          ? {
              text,
              contentType: ref.contentType || 'text/markdown',
              name: storedItem.name,
              attempt: storedItem.ingestAttempt,
              purpose: origin === 'written' ? 'write' : 'text'
            }
          : fetchInput(kind, storedItem, {
              user,
              prefetched: prepared?.prefetched,
              nameFromTitle: prepared?.nameFromTitle === true
            });
      const result = await this.ingest.start(stored, storedItem, ingestInput, { user, wait });
      if (result) {
        if (!result.item) {
          // An inline job failed: nothing to keep, the caller gets the error.
          await this.removeItem(projectId, item.id, { user, authorize, quiet: true }).catch(() => {
            // The failure the job recorded is what the caller gets.
          });
          throw new ProjectError(result.error.code, result.error.message);
        }
        storedItem = result.item;
      }
    }
    tellMembers(stored, project => notifyProjectDocumentsChanged(project, actorOf(user)));
    return { project: stored, item: storedItem };
  }

  /**
   * Add up to 200 iFinder documents at once (E5 and E6, slice S5 of the
   * iFinder project browser). In order:
   *
   * 1. the adder's groups grant iFinder, else 403 `INTEGRATION_NOT_GRANTED`
   *    (counted as a security event) before any iFinder call;
   * 2. the body, all or nothing ({@link parseBatch}): one invalid entry is a
   *    400 `VALIDATION_FAILED` with every issue, and nothing is written;
   * 3. duplicates within the batch collapse; documents the project holds
   *    already (`ifinder-document` with that id, whatever its profile) are
   *    `alreadyMember` and not asked for again;
   * 4. each distinct search profile is checked once, as for a single add (a
   *    pinned profile replaces the one sent); entries of a profile the adder
   *    may not use are skipped with `INTEGRATION_SCOPE_NOT_ALLOWED`;
   * 5. the existence check as the adder ({@link findDocuments}), before the
   *    lock: the item's name is iFinder's title (a client-sent name is
   *    ignored), an id iFinder does not return is skipped with `NOT_FOUND`;
   * 6. one write: what is new is added while the project has room by
   *    {@link itemQuotaWeight}, the rest is skipped with `QUOTA_FILES`. With
   *    no room for any, 413 `QUOTA_FILES` (`details: { limit, used }`) and
   *    nothing is written.
   *
   * Runs in the span `projects.items.add_batch` (counts only).
   *
   * @param {string} projectId
   * @param {unknown} body - The request body, `{ items: [{ kind, ref }] }`
   * @param {Object} options
   * @param {Object} options.user - The adder; iFinder is asked with their rights
   * @param {Function} [options.authorize] - The project's write check (user projects)
   * @param {'batch'|'admin'} [options.origin='batch'] - The route, for the span
   * @param {AbortSignal} [options.signal] - Fires when the client went away
   * @returns {Promise<{project: Object, items: Object[], added: string[],
   *   alreadyMember: string[], skipped: Array<{documentId: string, code: string}>}>}
   *   `items`: the stored items of `added` and `alreadyMember`, in that order;
   *   `project`: the project after the write (or as it is, when nothing was new)
   * @throws {ProjectError|ServiceError} `INTEGRATION_NOT_GRANTED`, `KIND_DISABLED`,
   *   `VALIDATION_FAILED`, `QUOTA_FILES`, `PROJECT_NOT_FOUND`, a mapped iFinder failure
   *
   * @example
   * const result = await service.addItems(project.id, req.body, { user, origin: 'batch' });
   * // { added: ['doc-1'], alreadyMember: [], skipped: [{ documentId: 'doc-9', code: 'NOT_FOUND' }], ... }
   */
  async addItems(projectId, body, { user, authorize, origin = 'batch', signal } = {}) {
    const count = Array.isArray(body?.items) ? body.items.length : 0;
    return withBatchAddSpan({ origin, count }, async span => {
      if (!checkIFinderGrant(user)) {
        throw new ProjectError('INTEGRATION_NOT_GRANTED', IFINDER_NOT_GRANTED_MESSAGE);
      }
      const kind = getItemKind(BATCH_ITEM_KIND);
      if (!kind || !isItemKindEnabled(BATCH_ITEM_KIND, this.kindContext())) {
        throw new ProjectError('KIND_DISABLED', `Item kind "${BATCH_ITEM_KIND}" is not available`);
      }
      const entries = parseBatch(body, kind);

      // 3. One entry per document, the first one sent wins.
      const wanted = new Map();
      for (const ref of entries) {
        if (!wanted.has(ref.documentId)) wanted.set(ref.documentId, ref);
      }
      const current = await this.repository.get(projectId);
      if (!current) throw new ProjectError('PROJECT_NOT_FOUND', 'Project not found');
      const skipped = new Map();

      // 4 and 5. Each profile once, then its documents, as the adder.
      const found = await findBatchDocuments({
        kind,
        byProfile: groupNewByProfile(wanted, documentIdsIn(current)),
        skipped,
        user,
        projectId,
        signal
      });

      // 6. One write, against what the project holds now.
      const { maxFiles } = this.settings().limits;
      let plan = null;
      let stored = null;
      try {
        stored = await this.repository.mutate(
          projectId,
          project => {
            // From scratch on every call: storage may run this more than once.
            plan = planBatchWrite(project, { kind, wanted, found, skipped, user, maxFiles });
            if (plan.fresh.length === 0) return null;
            project.items = [...(project.items || []), ...plan.fresh];
            return project;
          },
          { actor: actorOf(user), authorize }
        );
      } catch (error) {
        throw translateError(error);
      }
      // `mutate` answers the project as it is when there was nothing to write.
      if (!stored) throw new ProjectError('PROJECT_NOT_FOUND', 'Project not found');
      const result = batchResult(stored, { wanted, skipped, ...plan });
      span.setAttributes({
        'ihub.item.added': result.added.length,
        'ihub.item.already_member': result.alreadyMember.length,
        'ihub.item.skipped': result.skipped.length
      });
      if (result.added.length > 0) {
        tellMembers(stored, project => notifyProjectDocumentsChanged(project, actorOf(user)));
      }
      return result;
    });
  }

  /**
   * Fetch a picked item again (spec 3 §4): the kind downloads with the
   * caller's token, the old text stays readable until the new one is
   * stored, and a source that did not change since `snapshotAt` leaves the
   * item as it was.
   *
   * A web page (`url`) is a stored snapshot like a file from a website
   * (#3622): its refresh asks the website with the stored version, and an
   * unchanged page is not converted again. An item whose first fetch failed
   * is fetched as a new one.
   *
   * @param {string} projectId
   * @param {string} itemId
   * @param {{user?: Object, authorize?: Function, wait?: boolean, scheduled?: boolean,
   *   urgent?: boolean}} options
   *   `scheduled`: the reconciler refreshes an expired file (#3536); there is
   *   no user, and the project's change stamps stay as they are. `urgent`: a
   *   reader waits for the scheduled refresh; it goes ahead of the background.
   * @returns {Promise<{project: Object, item: Object}>} Without `wait`, the
   *   item as reserved — carrying `refreshingAt` — while the job runs
   * @throws {ProjectError} `PROJECT_MISMATCH` while the item is being
   *   processed, a refresh included
   */
  async refreshItem(
    projectId,
    itemId,
    { user, authorize, wait = false, scheduled = false, urgent = false }
  ) {
    if (!this.ingest) {
      throw new ProjectError(
        'INGEST_UNAVAILABLE',
        'Refreshing items is not available on this installation'
      );
    }
    let stored = null;
    let target = null;
    try {
      stored = await this.repository.mutate(
        projectId,
        project => {
          const item = (project.items || []).find(entry => entry.id === itemId);
          if (!item) throw new ProjectError('ITEM_NOT_FOUND', 'Item not found');
          const kind = getItemKind(item.kind);
          if (!kind || kind.storage.ihub !== 'text' || typeof kind.fetch !== 'function') {
            throw new ProjectError(
              'INVALID_REF',
              'Only picked documents, files from websites and web pages can be refreshed'
            );
          }
          // A page waiting for its first fetch (pending, no job reserved)
          // is not being processed: a refresh fetches it now.
          if (isBeingProcessed(item)) {
            throw new ProjectError('PROJECT_MISMATCH', 'The item is still being processed');
          }
          this._checkKindRef(item.kind, item.ref, { admin: true, path: null });
          // A web page link not converted yet becomes the snapshot it now is.
          if (item.storage !== 'text') {
            item.storage = 'text';
            delete item.cache;
          }
          // The old snapshot stays readable until the new one is stored, so
          // the status is left alone. `refreshingAt` is reserved here, under
          // the project's lock and before the job is queued: a second refresh
          // is refused while it is set, so two queued downloads can never
          // race to install an older snapshot over a newer one. The job
          // clears it when it finishes, fails or finds nothing changed.
          // `ingestAttempt` names this run: the job must still find it on
          // the item to install its text or record its failure.
          const now = nowIso();
          item.error = null;
          item.refreshingAt = now;
          item.ingestAttempt = randomUUID();
          item.updatedAt = now;
          target = { item, kind };
          return project;
        },
        scheduled
          ? { touchActivity: false, touchUpdated: false }
          : { actor: actorOf(user), authorize }
      );
    } catch (error) {
      throw translateError(error);
    }
    if (!stored) throw new ProjectError('PROJECT_NOT_FOUND', 'Project not found');
    const storedItem = stored.items.find(entry => entry.id === itemId);
    const result = await this.ingest.start(
      stored,
      storedItem,
      {
        fetch: ({ signal } = {}) =>
          target.kind.fetch(storedItem, { user, purpose: 'refresh', signal }),
        contentType: storedItem.ref?.mimeType,
        name: storedItem.name,
        previousBlobKey: storedItem.text?.blobKey || null,
        previousSnapshotAt: storedItem.snapshotAt || null,
        // The version the last fetch saw, so a change between that fetch
        // and the end of extraction is not mistaken for "unchanged".
        previousLastModified: storedItem.provenance?.source?.lastModified || null,
        previousEtag: storedItem.provenance?.source?.etag || null,
        // A hash of what was fetched last, for a source that names no version.
        previousSha256: storedItem.provenance?.source?.sha256 || null,
        attempt: storedItem.ingestAttempt,
        purpose: 'refresh',
        scheduled,
        // A reader waits for it (`refreshForRead`): ahead of the background.
        ...(urgent ? { urgent: true } : {})
      },
      { user, wait }
    );
    if (result?.error) throw new ProjectError(result.error.code, result.error.message);
    return { project: stored, item: result?.item || storedItem };
  }

  /**
   * Replace the stored text of a document the user wrote, uploaded or that
   * the migration imported: the successor of editing a source file in the
   * admin editor. The new text runs through the pipeline like written text
   * (scan, normalize, encrypt), the old blob goes once the new one is
   * installed, and the item is marked as written by the caller.
   *
   * @param {string} projectId
   * @param {string} itemId
   * @param {string} text
   * @param {{user: Object, authorize?: Function}} options
   * @returns {Promise<{project: Object, item: Object}>}
   * @throws {ProjectError} `INVALID_REF` for an item whose text is not
   *   editable (a link, a picked document) or an empty text,
   *   `PROJECT_MISMATCH` while the item is being processed
   */
  async replaceItemText(projectId, itemId, text, { user, authorize }) {
    if (!this.ingest) {
      throw new ProjectError(
        'INGEST_UNAVAILABLE',
        'Editing text is not available on this installation'
      );
    }
    if (typeof text !== 'string' || !text.trim()) {
      throw new ProjectError('INVALID_REF', 'The text is empty');
    }
    let stored = null;
    try {
      stored = await this.repository.mutate(
        projectId,
        project => {
          const item = (project.items || []).find(entry => entry.id === itemId);
          if (!item) throw new ProjectError('ITEM_NOT_FOUND', 'Item not found');
          if (!isItemTextEditable(item)) {
            throw new ProjectError(
              'INVALID_REF',
              'Only the text of an uploaded, written or imported document can be edited'
            );
          }
          // An imported text may be longer than an edit may be (20 000 000 against
          // 10 000 000 characters): saving a cut text would silently drop its end.
          if (Number(item.text?.chars) > MAX_ITEM_TEXT_CHARS) {
            throw new ProjectError(
              'INVALID_REF',
              'This text is longer than the editor takes; replace the document instead'
            );
          }
          if (item.status === 'pending' || item.status === 'extracting' || item.refreshingAt) {
            throw new ProjectError('PROJECT_MISMATCH', 'The item is still being processed');
          }
          // Reserved under the project's lock like a refresh: a second edit
          // or a refresh is refused until the job has installed the text.
          const now = nowIso();
          item.error = null;
          item.refreshingAt = now;
          item.ingestAttempt = randomUUID();
          item.updatedAt = now;
          return project;
        },
        { actor: actorOf(user), authorize, touchActivity: true }
      );
    } catch (error) {
      throw translateError(error);
    }
    if (!stored) throw new ProjectError('PROJECT_NOT_FOUND', 'Project not found');
    const storedItem = stored.items.find(entry => entry.id === itemId);
    const result = await this.ingest.start(
      stored,
      storedItem,
      {
        text,
        contentType: 'text/markdown',
        name: storedItem.name,
        previousBlobKey: storedItem.text?.blobKey || null,
        provenance: { origin: 'written', by: actorOf(user), at: nowIso() },
        attempt: storedItem.ingestAttempt,
        purpose: 'write'
      },
      { user, wait: true }
    );
    if (!result) throw new ProjectError('ITEM_NOT_FOUND', 'Item not found');
    if (result.error) throw new ProjectError(result.error.code, result.error.message);
    return { project: stored, item: result.item };
  }

  /**
   * Rename or pin an item, or — for a link item (iHub page, iFinder document
   * or search) or a web page — change what it points at. The new reference is
   * checked like a new item's; an item still named after its old reference
   * takes the new one's name. A web page then holds no text until the new page
   * is fetched: its old snapshot goes, and a job fetches the new one (#3622).
   * The kind never changes, and neither does the reference of an uploaded,
   * written or cloud document or of a document linked from another project
   * (`INVALID_REF`).
   *
   * @param {string} projectId
   * @param {string} itemId
   * @param {{name?: string, pinned?: boolean, excludedFromAi?: boolean, ref?: Object}} patch
   * @param {{user: Object, authorize?: Function}} options
   * @returns {Promise<{project: Object, item: Object}|null>}
   */
  async updateItem(projectId, itemId, patch, { user, authorize }) {
    // A new reference is checked (and, for iFinder, authorised) before the
    // project is locked, like the one of a new item in `addItem`.
    const checkedRef =
      patch.ref === undefined
        ? null
        : await this._checkItemRefChange(projectId, itemId, patch.ref, user);
    let stored = null;
    /** A web page pointed elsewhere: its new page is fetched, its old text dropped. */
    let refetch = null;
    let dropped = null;
    try {
      stored = await this.repository.mutate(
        projectId,
        project => {
          const item = (project.items || []).find(entry => entry.id === itemId);
          if (!item) throw new ProjectError('ITEM_NOT_FOUND', 'Item not found');
          let changed = false;
          if (patch.name !== undefined && patch.name !== item.name) {
            item.name = patch.name;
            changed = true;
          }
          // Pinned, normal and "Not for AI" are three states of one setting: choosing
          // one leaves the others. Both set at once is refused.
          if (patch.pinned === true && patch.excludedFromAi === true) {
            throw new ProjectError('INVALID_REF', 'An item cannot be pinned and not for AI');
          }
          if (patch.pinned !== undefined && patch.pinned !== item.pinned) {
            item.pinned = patch.pinned;
            if (patch.pinned && item.excludedFromAi) delete item.excludedFromAi;
            changed = true;
          }
          if (patch.excludedFromAi !== undefined) {
            if (patch.excludedFromAi && !item.excludedFromAi) {
              item.excludedFromAi = true;
              item.pinned = false;
              changed = true;
            } else if (!patch.excludedFromAi && item.excludedFromAi) {
              delete item.excludedFromAi;
              changed = true;
            }
          }
          if (patch.refreshTtl !== undefined) {
            if (!takesRefreshTtl(item)) {
              throw new ProjectError(
                'INVALID_REF',
                `Items of kind "${item.kind}" have no refresh schedule`
              );
            }
            // null goes back to the project's setting.
            const next = patch.refreshTtl === null ? null : normalizeRefreshTtl(patch.refreshTtl);
            if (next === null && item.refreshTtl !== undefined) {
              delete item.refreshTtl;
              changed = true;
            } else if (next !== null && next !== item.refreshTtl) {
              item.refreshTtl = next;
              changed = true;
            }
          }
          if (patch.refreshMode !== undefined) {
            if (!takesRefreshTtl(item)) {
              throw new ProjectError(
                'INVALID_REF',
                `Items of kind "${item.kind}" have no refresh schedule`
              );
            }
            // null goes back to the project's setting.
            const mode =
              patch.refreshMode === null ? null : normalizeRefreshMode(patch.refreshMode);
            if (mode === null && item.refreshMode !== undefined) {
              delete item.refreshMode;
              changed = true;
            } else if (mode !== null && mode !== item.refreshMode) {
              item.refreshMode = mode;
              changed = true;
            }
          }
          if (patch.ref !== undefined) {
            // The item changed kind or was replaced between the check and the lock.
            if (!checkedRef || checkedRef.kind.id !== item.kind) {
              throw new ProjectError('PROJECT_MISMATCH', 'The item changed while it was edited');
            }
            const stored = checkedRef.kind.storage.ihub === 'text';
            // Judged before the reference changes anything: an item still
            // being processed takes no other address.
            const busy = isBeingProcessed(item);
            const otherRef = JSON.stringify(checkedRef.ref) !== JSON.stringify(item.ref);
            if (stored && busy && otherRef) {
              throw new ProjectError('PROJECT_MISMATCH', 'The item is still being processed');
            }
            // Without the ingest pipeline the new page could not be fetched:
            // the old snapshot stays.
            if (stored && otherRef && !this.ingest) {
              throw new ProjectError(
                'INGEST_UNAVAILABLE',
                'Changing the address of a stored page is not available on this installation'
              );
            }
            // A saved search pointed at more hits takes more of the limit
            // (D-4): checked when it grows only, so a project over the limit
            // since the rule came in can still edit what it holds.
            const weight = itemQuotaWeight({ kind: item.kind, ref: checkedRef.ref });
            if (weight > itemQuotaWeight(item)) {
              this._checkItemQuota(
                { items: project.items.filter(entry => entry.id !== item.id) },
                { weight }
              );
            }
            // A name the old page's title gave follows the new page's title.
            const titleNamed =
              stored && patch.name === undefined && Boolean(item.title) && item.name === item.title;
            const moved = applyItemRef(item, checkedRef, {
              keepName: patch.name !== undefined,
              language: user?.language
            });
            if (moved && stored) {
              if (titleNamed) item.name = String(item.ref.url || item.name).slice(0, 300);
              // A link not converted yet becomes the snapshot it now is.
              item.storage = 'text';
              delete item.cache;
              // The snapshot was of the old page: it goes, the new page is fetched.
              if (item.text?.blobKey) dropped = item.text.blobKey;
              delete item.text;
              delete item.checkedAt;
              item.snapshotAt = null;
              item.status = 'pending';
              item.ingestAttempt = randomUUID();
              refetch = checkedRef;
            }
            changed = moved || changed;
          }
          if (!changed) return null;
          item.updatedAt = nowIso();
          return project;
        },
        // Someone renaming, pinning or editing a document is using the project:
        // retention must not count the project as abandoned.
        { actor: actorOf(user), authorize, touchActivity: true }
      );
    } catch (error) {
      throw translateError(error);
    }
    if (!stored) return null;
    let item = stored.items.find(entry => entry.id === itemId);
    if (dropped) {
      await attempt(
        () => this.repository.blobs?.delete(PROJECT_FILES_NAMESPACE, dropped),
        'the old snapshot',
        { component: COMPONENT, projectId, itemId }
      );
      evictItemKeys(dropped);
    }
    if (refetch && item && this.ingest) {
      await this.ingest.start(
        stored,
        item,
        fetchInput(refetch.kind, item, {
          user,
          prefetched: refetch.prepared?.prefetched,
          // A name sent with the new address is the user's, whatever it reads.
          nameFromTitle: patch.name === undefined && isNamedAfterUrl(item)
        }),
        { user, wait: false }
      );
      item =
        (await this.repository.get(projectId))?.items?.find(entry => entry.id === itemId) || item;
    }
    return { project: stored, item };
  }

  /**
   * Check a new reference for an existing item: its kind's schema, that the
   * kind is a link kind, and the kind's `prepare` (an iFinder profile is
   * authorised there).
   *
   * @param {string} projectId
   * @param {string} itemId
   * @param {Object} ref
   * @param {Object} user
   * @returns {Promise<{kind: Object, ref: Object, prepared: Object|null}|null>} `null` when
   *   the project does not exist (the caller answers that).
   * @throws {ProjectError} `ITEM_NOT_FOUND`, `INVALID_REF`, `SOURCE_FORBIDDEN`.
   */
  async _checkItemRefChange(projectId, itemId, ref, user) {
    const current = await this.repository.get(projectId);
    if (!current) return null;
    const existing = (current.items || []).find(entry => entry.id === itemId);
    if (!existing) throw new ProjectError('ITEM_NOT_FOUND', 'Item not found');
    // Not `admin: true`: that exemption lets an admin re-save an item of a kind
    // that was switched off. A new reference works like a new item and is
    // refused the same way, or an editor could point a URL item at any host
    // after the admin turned URL fetching off.
    const checked = this._checkKindRef(existing.kind, ref);
    const editable = checked.kind.storage.ihub === 'link' || checked.kind.refEditable === true;
    if (!editable || checked.kind.id === PROJECT_ITEM_KIND) {
      throw new ProjectError(
        'INVALID_REF',
        `The reference of an item of kind "${existing.kind}" cannot be changed`
      );
    }
    const prepared =
      typeof checked.kind.prepare === 'function'
        ? await checked.kind.prepare(checked.ref, { user, projectId })
        : null;
    if (prepared?.kind && prepared.kind !== checked.kind.id) {
      // A web page pointed at a document: the kind of an item never changes.
      throw new ProjectError(
        'INVALID_REF',
        'This address is a file, not a web page: add it as a new item to download it'
      );
    }
    return { kind: checked.kind, ref: prepared?.ref || checked.ref, prepared };
  }

  /**
   * Remove an item and its text blob.
   *
   * @param {string} projectId
   * @param {string} itemId
   * @param {{user: Object, authorize?: Function, expectUpdatedAt?: string, quiet?: boolean}} options
   *   `quiet`: the members are not told (an add that failed takes its item back)
   *   `expectUpdatedAt`: remove only an item still stamped so (`PROJECT_MISMATCH` otherwise).
   * @returns {Promise<Object|null>} The project after the removal, or null.
   */
  async removeItem(projectId, itemId, { user, authorize, expectUpdatedAt, quiet = false }) {
    let stored = null;
    let found = false;
    let removed = null;
    try {
      stored = await this.repository.mutate(
        projectId,
        project => {
          const before = (project.items || []).length;
          removed = (project.items || []).find(entry => entry.id === itemId) || null;
          // A move removes the item it copied: if it was changed meanwhile
          // (a refresh, an edit, a rename) the copy is stale and the item stays.
          if (expectUpdatedAt !== undefined && removed && removed.updatedAt !== expectUpdatedAt) {
            throw new ProjectError('PROJECT_MISMATCH', 'The item changed while it was being moved');
          }
          project.items = (project.items || []).filter(entry => entry.id !== itemId);
          found = project.items.length !== before;
          return found ? project : null;
        },
        { actor: actorOf(user), authorize }
      );
    } catch (error) {
      throw translateError(error);
    }
    if (!stored) return null;
    if (!found) throw new ProjectError('ITEM_NOT_FOUND', 'Item not found');
    await attempt(() => this.repository.deleteBlobs(projectId, itemId), 'item blob', {
      component: COMPONENT,
      projectId,
      itemId
    });
    for (const hook of this.onItemRemoved) {
      await attempt(() => hook(projectId, itemId, removed), 'an item hook', {
        component: COMPONENT,
        projectId,
        itemId
      });
    }
    if (!quiet)
      tellMembers(stored, project => notifyProjectDocumentsChanged(project, actorOf(user)));
    return stored;
  }

  /**
   * Change an item's status from the ingest pipeline or a refresh.
   *
   * @param {string} projectId
   * @param {string} itemId
   * @param {(item: Object) => void|false} update - Mutates the item in place;
   *   returning `false` leaves the project unwritten (the item is not what the
   *   caller expected any more).
   * @returns {Promise<Object|null>} The item as stored, or null when gone.
   */
  async patchItem(
    projectId,
    itemId,
    update,
    { check, touchActivity = true, touchUpdated = true } = {}
  ) {
    const stored = await this.repository.mutate(
      projectId,
      project => {
        const item = (project.items || []).find(entry => entry.id === itemId);
        if (!item) return null;
        // A check against the project as stored right now (a quota), under
        // the lock the write holds; what it throws aborts the write.
        if (typeof check === 'function') check(project, item);
        if (update(item) === false) return null;
        item.updatedAt = nowIso();
        return project;
      },
      { touchActivity, touchUpdated }
    );
    return stored?.items?.find(entry => entry.id === itemId) || null;
  }

  /**
   * Record what a link item is about when it was first read (#3539): an item
   * added before titles were captured, or whose page could not be read when
   * it was added. Only an item that has neither yet is changed, so a later
   * read never overwrites what is there; the project's change stamps stay as
   * they are, since nobody changed the project.
   *
   * @param {string} projectId
   * @param {string} itemId
   * @param {{title?: string, description?: string}} info
   * @returns {Promise<boolean>} Whether the item was changed.
   */
  async recordItemInfo(projectId, itemId, info) {
    const clean = cleanItemInfo(info);
    if (!clean.title && !clean.description) return false;
    let changed = false;
    await this.repository.mutate(
      projectId,
      project => {
        const item = (project.items || []).find(entry => entry.id === itemId);
        if (!item || item.storage !== 'link' || item.title || item.description) return null;
        applyItemInfo(item, clean);
        changed = true;
        return project;
      },
      { touchActivity: false, touchUpdated: false }
    );
    return changed;
  }

  // --- moving items ---------------------------------------------------------

  /**
   * Copy or move items of one project into another of the same ownership.
   *
   * A stored text is bound to its project and item by its encryption's
   * associated data, so the blob cannot simply change owner: the text is
   * decrypted, then encrypted again under the target (a fresh data key), with
   * everything else about the item (kind, reference, pin, provenance, the
   * original file's metadata) carried over. A link item is copied as is.
   *
   * Items go one at a time and each is independent: one that cannot go (not
   * ready yet, over the target's quota, unreadable text) is reported in
   * `failed` and the rest continue. A move writes the target first and
   * removes the source's item afterwards, so an interruption leaves a copy
   * rather than nothing; a source that cannot be changed rolls the target's
   * copy back.
   *
   * @param {string} sourceId
   * @param {string[]} itemIds
   * @param {string} targetId
   * @param {Object} options
   * @param {'copy'|'move'} [options.mode='copy']
   * @param {Object} options.user - The acting user.
   * @param {Function} [options.authorizeSource]
   * @param {Function} [options.authorizeTarget]
   * @returns {Promise<{mode: string, source: Object, target: Object,
   *   transferred: Array<{itemId: string, newItemId: string, name: string}>,
   *   failed: Array<{itemId: string, name?: string, code: string, message: string}>}>}
   * @throws {ProjectError} `PROJECT_NOT_FOUND`, `PROJECT_MISMATCH` (same
   *   project, or an admin and a user project)
   */
  async transferItems(
    sourceId,
    itemIds,
    targetId,
    { mode = 'copy', user, authorizeSource, authorizeTarget } = {}
  ) {
    if (mode !== 'copy' && mode !== 'move') {
      throw new ProjectError('INVALID_REF', `Unknown transfer mode: ${mode}`);
    }
    if (sourceId === targetId) {
      throw new ProjectError('PROJECT_MISMATCH', 'Choose a different project as the target');
    }
    const [source, target] = await Promise.all([
      this.repository.get(sourceId),
      this.repository.get(targetId)
    ]);
    if (!source || !target) throw new ProjectError('PROJECT_NOT_FOUND', 'Project not found');
    if (source.ownership !== target.ownership) {
      throw new ProjectError(
        'PROJECT_MISMATCH',
        'Items move between admin projects or between user projects, not across'
      );
    }
    const transferred = [];
    const failed = [];
    for (const itemId of new Set(itemIds || [])) {
      const name = (source.items || []).find(entry => entry.id === itemId)?.name;
      try {
        transferred.push(
          await this._transferItem(sourceId, itemId, targetId, {
            mode,
            user,
            authorizeSource,
            authorizeTarget
          })
        );
      } catch (error) {
        const translated = translateError(error);
        if (!(translated instanceof ProjectError)) {
          logger.warn('A project item could not be transferred', {
            component: COMPONENT,
            sourceId,
            targetId,
            itemId,
            code: translated.code,
            error: translated.message
          });
        }
        failed.push({
          itemId,
          ...(name ? { name } : {}),
          code: translated.code || 'ERROR',
          message: translated.message
        });
      }
    }
    const [after, targetAfter] = await Promise.all([
      this.repository.get(sourceId),
      this.repository.get(targetId)
    ]);
    return { mode, source: after || source, target: targetAfter || target, transferred, failed };
  }

  async _transferItem(
    sourceId,
    itemId,
    targetId,
    { mode, user, authorizeSource, authorizeTarget }
  ) {
    // Read again: an earlier item of the same call changed both projects.
    const source = await this.repository.get(sourceId);
    const target = await this.repository.get(targetId);
    if (!source || !target) throw new ProjectError('PROJECT_NOT_FOUND', 'Project not found');
    const item = (source.items || []).find(entry => entry.id === itemId);
    if (!item) throw new ProjectError('ITEM_NOT_FOUND', 'Item not found');
    const isText = item.storage === 'text';
    if (
      item.refreshingAt ||
      (isText && !item.text?.blobKey) ||
      !['ready', 'stale'].includes(item.status)
    ) {
      throw new ProjectError(
        'ITEM_NOT_READY',
        'The item is still being processed or failed; wait for it or retry it first'
      );
    }
    const newId = (target.items || []).some(entry => entry.id === item.id) ? mintItemId() : item.id;
    // Refuse before the text is decrypted and encrypted again: a full target
    // would otherwise cost every item a round trip through the blob store.
    // The binding check runs again under the target's lock below.
    this._checkItemQuota(target, {
      bytes: Number(item.text?.original?.bytes) || 0,
      weight: itemQuotaWeight(item)
    });
    const now = nowIso();

    let block = null;
    if (isText) {
      const text = await readText(source, item, {
        platform: this._platform(),
        repository: this.repository
      });
      block = await storeText({
        projectId: targetId,
        itemId: newId,
        text,
        original: item.text.original || {},
        truncated: item.text.truncated === true,
        platform: this._platform(),
        repository: this.repository,
        tenant: item.text.tenant || 'default'
      });
      // The text is the same text: it keeps the age of the extraction.
      if (item.text.extractedAt) block.extractedAt = item.text.extractedAt;
    }
    // The original goes with the text. Encrypted under the item's ids like
    // the text, so it is decrypted and encrypted again for the target.
    let originalBlock = null;
    if (item.originalFile?.blobKey) {
      try {
        const bytes = await readOriginal(source, item, {
          platform: this._platform(),
          repository: this.repository
        });
        originalBlock = await storeOriginal({
          projectId: targetId,
          itemId: newId,
          bytes,
          contentType: item.originalFile.contentType,
          name: item.originalFile.name,
          platform: this._platform(),
          repository: this.repository,
          tenant: item.originalFile.tenant || 'default'
        });
        originalBlock.storedAt = item.originalFile.storedAt || originalBlock.storedAt;
      } catch (error) {
        if (block) {
          await this.repository.blobs
            .delete(PROJECT_FILES_NAMESPACE, block.blobKey)
            .catch(() => false);
        }
        throw error;
      }
    }

    const copy = structuredClone(item);
    copy.id = newId;
    delete copy.ingestAttempt;
    delete copy.refreshingAt;
    delete copy.import;
    // The shipped documentation keeps syncing wherever it lives; a copy of it
    // is an independent document.
    if (mode === 'copy') {
      delete copy.managedFile;
      delete copy.managedSha256;
    }
    if (block) copy.text = block;
    if (originalBlock) copy.originalFile = originalBlock;
    else delete copy.originalFile;
    copy.provenance = {
      ...(copy.provenance || {}),
      transferredFrom: { projectId: sourceId, itemId, mode, by: actorOf(user), at: now }
    };
    copy.updatedAt = now;

    const dropBlob = async () => {
      for (const dropped of [block, originalBlock]) {
        if (!dropped) continue;
        await this.repository.blobs
          .delete(PROJECT_FILES_NAMESPACE, dropped.blobKey)
          .catch(() => false);
        evictItemKeys(dropped.blobKey);
      }
    };
    let stored = null;
    try {
      stored = await this.repository.mutate(
        targetId,
        project => {
          if ((project.items || []).some(entry => entry.id === newId)) {
            throw new ProjectError('PROJECT_MISMATCH', 'The target project changed; try again');
          }
          this._checkItemQuota(project, {
            bytes: Number(item.text?.original?.bytes) || 0,
            weight: itemQuotaWeight(item)
          });
          project.items = [...(project.items || []), copy];
          return project;
        },
        { actor: actorOf(user), authorize: authorizeTarget }
      );
    } catch (error) {
      await dropBlob();
      throw translateError(error);
    }
    if (!stored) {
      await dropBlob();
      throw new ProjectError('PROJECT_NOT_FOUND', 'Project not found');
    }
    for (const hook of this.onItemAdded) {
      await attempt(() => hook(targetId, newId, copy), 'an item hook', {
        component: COMPONENT,
        projectId: targetId,
        itemId: newId
      });
    }
    tellMembers(stored, project => notifyProjectDocumentsChanged(project, actorOf(user)));

    if (mode === 'move') {
      let removed = null;
      try {
        removed = await this.removeItem(sourceId, itemId, {
          user,
          authorize: authorizeSource,
          expectUpdatedAt: item.updatedAt
        });
      } catch (error) {
        await this.removeItem(targetId, newId, { user, quiet: true }).catch(() => null);
        throw translateError(error);
      }
      if (!removed) {
        await this.removeItem(targetId, newId, { user, quiet: true }).catch(() => null);
        throw new ProjectError('PROJECT_NOT_FOUND', 'Project not found');
      }
    }
    return { itemId, newItemId: newId, name: copy.name };
  }

  /**
   * Merge admin projects into one: every item of each source is moved into
   * the target, the apps, workflows and agents that linked the source link
   * the target instead, and, when asked, the emptied source is deleted.
   *
   * A source whose items did not all move (an item still being processed, a
   * quota) is left as it is, with its links: its remaining items stay
   * reachable where they were, and the same merge can be run again.
   *
   * @param {string[]} sourceIds
   * @param {string} targetId
   * @param {Object} options
   * @param {Object} options.user
   * @param {boolean} [options.deleteSources=false]
   * @returns {Promise<{target: Object, sources: Array<Object>}>} One entry per
   *   source: `{id, moved, failed, relinked, merged, deleted}`.
   */
  async mergeProjects(sourceIds, targetId, { user, deleteSources = false } = {}) {
    if (!isAdminProjectId(targetId)) {
      throw new ProjectError('PROJECT_MISMATCH', 'Only admin projects can be merged');
    }
    const ids = [...new Set(sourceIds || [])];
    if (ids.includes(targetId)) {
      throw new ProjectError('PROJECT_MISMATCH', 'The target cannot also be a source');
    }
    for (const id of ids) {
      if (!isAdminProjectId(id)) {
        throw new ProjectError('PROJECT_MISMATCH', 'Only admin projects can be merged');
      }
      if (!(await this.repository.get(id))) {
        throw new ProjectError('PROJECT_NOT_FOUND', `Project not found: ${id}`);
      }
    }
    if (!(await this.repository.get(targetId))) {
      throw new ProjectError('PROJECT_NOT_FOUND', 'Project not found');
    }
    const sources = [];
    for (const id of ids) {
      let result;
      try {
        const source = await this.repository.get(id);
        result = await this.transferItems(
          id,
          (source?.items || []).map(entry => entry.id),
          targetId,
          { mode: 'move', user }
        );
      } catch (cause) {
        // A source deleted meanwhile, a storage error: this source is
        // reported and the others are still merged.
        const translated = translateError(cause);
        logger.error('Merging a project could not start', {
          component: COMPONENT,
          sourceId: id,
          targetId,
          error: translated.message
        });
        sources.push({
          id,
          moved: 0,
          failed: [],
          relinked: [],
          merged: false,
          deleted: false,
          error: translated.message
        });
        continue;
      }
      const merged = result.failed.length === 0 && (result.source.items || []).length === 0;
      let relinked = [];
      let deleted = false;
      let error = null;
      if (merged) {
        try {
          relinked = await relinkProjects([id], targetId);
          // An emptied source nothing links any more is only clutter.
          if (deleteSources) deleted = Boolean(await this.deleteProject(id));
        } catch (cause) {
          // The items are in the target already; what is left is the links
          // (or the delete), which the same merge can finish.
          logger.error('Merging a project could not finish', {
            component: COMPONENT,
            sourceId: id,
            targetId,
            error: cause.message
          });
          error = cause.message;
        }
      }
      sources.push({
        id,
        moved: result.transferred.length,
        failed: result.failed,
        relinked,
        merged,
        deleted,
        ...(error ? { error } : {})
      });
    }
    return { target: await this.repository.get(targetId), sources };
  }

  // --- members --------------------------------------------------------------

  /**
   * Replace the member list of a user project.
   *
   * @param {string} projectId
   * @param {Array<Object>} members - Validated and resolved (names filled in).
   * @param {{user: Object, authorize?: Function}} options
   * @returns {Promise<{project: Object, added: string[], removed: string[]}|null>}
   */
  async setMembers(projectId, members, { user, authorize }) {
    if (!isUserProjectId(projectId)) {
      throw new ProjectError('PERMISSION_DENIED', 'Admin projects have no members');
    }
    try {
      return tellNewMembers(
        await this.repository.setMembers(projectId, members, {
          actor: actorOf(user),
          authorize
        }),
        user
      );
    } catch (error) {
      throw translateError(error);
    }
  }

  /**
   * Add members to a user project, to the list stored at the moment of the write: a member
   * already in it keeps their role, and a change made since the caller read the project stays.
   *
   * @param {string} projectId
   * @param {Array<Object>} added - Members to add, already validated.
   * @param {{user: Object, authorize?: Function}} options
   * @returns {Promise<{project: Object, added: string[], removed: string[], changed: string[]}|null>}
   */
  async addMembers(projectId, added, { user, authorize }) {
    if (!isUserProjectId(projectId)) {
      throw new ProjectError('PERMISSION_DENIED', 'Admin projects have no members');
    }
    try {
      const result = await this.repository.setMembers(
        projectId,
        current => {
          const present = new Set(current.map(memberTargetKey));
          const next = [...current];
          for (const member of added) {
            const key = memberTargetKey(member);
            if (present.has(key)) continue;
            present.add(key);
            next.push(member);
          }
          if (next.length > MAX_MEMBERS) {
            throw new ProjectError('BAD_REQUEST', `A project has at most ${MAX_MEMBERS} members`);
          }
          return next;
        },
        { actor: actorOf(user), authorize }
      );
      return tellNewMembers(result, user);
    } catch (error) {
      throw translateError(error);
    }
  }

  /**
   * Hand a user project to another user, within that user's cap.
   *
   * @param {string} projectId
   * @param {Object} newOwner - `{ id, name }` of a known, active user.
   * @param {{user: Object, authorize?: Function}} options
   * @returns {Promise<Object|null>}
   */
  async transfer(projectId, newOwner, { user, authorize }) {
    if (!isUserProjectId(projectId)) {
      throw new ProjectError('PERMISSION_DENIED', 'Admin projects cannot be transferred');
    }
    const { limits } = this.settings();
    // The new owner's count and the hand-over share that owner's lock, with
    // the creates that count against the same cap.
    return this.repository.withOwnerLock(String(newOwner.id), async () => {
      if (limits.maxProjectsPerUser > 0) {
        const owned = await this.repository.countOwned(String(newOwner.id));
        if (owned >= limits.maxProjectsPerUser) {
          throw new ProjectError(
            'QUOTA_PROJECTS',
            `${newOwner.name || newOwner.id} already keeps ${limits.maxProjectsPerUser} projects`,
            { limit: limits.maxProjectsPerUser, used: owned }
          );
        }
      }
      try {
        return await this.repository.transfer(projectId, newOwner, {
          actor: actorOf(user),
          authorize
        });
      } catch (error) {
        throw translateError(error);
      }
    });
  }

  // --- chats ----------------------------------------------------------------

  /**
   * Record a chat inside a project and bump the project's activity.
   *
   * @param {string} projectId
   * @param {string} chatId
   * @param {{ownerId?: string|null, private?: boolean}} [options] - `private`: the chat is
   *   one of someone who took the project from the catalog. It is recorded without taking
   *   the project's lock and without touching its activity, so subscribers' chats never
   *   queue behind each other on a popular project.
   */
  async attachChat(
    projectId,
    chatId,
    { ownerId = null, authorize, private: isPrivate = false } = {}
  ) {
    if (isPrivate) {
      // A project that is gone or being deleted takes no chat, as on the locked path.
      const project = await this.repository.get(projectId);
      // A delete that lists the markers just before this one leaves the chat with a
      // container that no longer exists, which a chat's scope skips like any missing project.
      if (!project || project.deleting === true) return false;
      const added = await this.repository.addChatMarker(projectId, chatId, {
        ownerId,
        private: true
      });
      // Attaching a project to a chat is a use (#3622).
      if (added) this.noteUse(projectId).catch(() => {});
      return added;
    }
    // Under the project's lock, so a deletion that lists the markers cannot
    // slip between the existence check and the marker; a project that is
    // gone answers null and gets no marker, and `authorize` is judged again
    // against the project as it is now (PROJECT_ACCESS_CHANGED).
    let stored;
    try {
      stored = await this.repository.mutate(
        projectId,
        async project => {
          await this.repository.addChatMarker(projectId, chatId, { ownerId });
          // Attaching a project to a chat is a use (#3622).
          return { ...project, lastUsedAt: nowIso() };
        },
        { authorize, touchActivity: true, touchUpdated: false }
      );
    } catch (error) {
      const translated = translateError(error);
      // A project whose delete has begun takes no chat: gone, like a missing one.
      if (translated.code === 'PROJECT_NOT_FOUND') return false;
      throw translated;
    }
    return Boolean(stored);
  }

  /** Forget a chat's membership. */
  async detachChat(projectId, chatId) {
    return this.repository.removeChatMarker(projectId, chatId);
  }

  /**
   * Touch a project's `lastActivityAt` (a chat turn ran inside it), which is
   * also a use (`lastUsedAt`).
   */
  touchActivity(projectId) {
    return attempt(
      () =>
        this.repository.mutate(projectId, project => ({ ...project, lastUsedAt: nowIso() }), {
          touchActivity: true,
          touchUpdated: false
        }),
      'project activity',
      { component: COMPONENT, projectId }
    );
  }

  /**
   * A chat turn ran inside the project: refresh its activity, at most once
   * per {@link ACTIVITY_THROTTLE_MS} per project so a busy chat does not
   * rewrite the project document on every message. Never throws; the turn
   * must not fail because the project could not be touched.
   *
   * @param {string} projectId
   * @returns {Promise<boolean>} Whether the project was touched.
   */
  async noteChatTurn(projectId) {
    if (!projectId || !this.repository.isAvailable()) return false;
    const last = this.activityTouched.get(projectId) || 0;
    const at = Date.now();
    if (at - last < ACTIVITY_THROTTLE_MS) return false;
    this.activityTouched.set(projectId, at);
    const touched = await this.touchActivity(projectId);
    if (!touched) this.activityTouched.delete(projectId);
    else this.useNoted.set(projectId, at);
    return Boolean(touched);
  }

  /**
   * The project's knowledge is being used — a chat, a search, a workflow, an
   * app or an MCP client read it (`projectUse.js`): record it as `lastUsedAt`,
   * which keeps a project in refresh mode `auto` refreshed in the background
   * (#3622). At most once per {@link USE_THROTTLE_MS} per project and worker.
   * Neither `updatedAt` nor `lastActivityAt` change: a use is not an edit.
   * Never throws.
   *
   * @param {string} projectId
   * @returns {Promise<boolean>} Whether the use was recorded.
   */
  async noteUse(projectId) {
    if (!projectId || !this.repository.isAvailable()) return false;
    const last = this.useNoted.get(projectId) || 0;
    const at = Date.now();
    if (at - last < USE_THROTTLE_MS) return false;
    this.useNoted.set(projectId, at);
    let stored = null;
    try {
      stored = await this.repository.mutate(
        projectId,
        project => ({ ...project, lastUsedAt: new Date(at).toISOString() }),
        { touchActivity: false, touchUpdated: false }
      );
    } catch (error) {
      logger.warn('Could not record a project use', {
        component: COMPONENT,
        projectId,
        error: error.message
      });
    }
    if (!stored) this.useNoted.delete(projectId);
    return Boolean(stored);
  }
}

/**
 * Run one cascade step without letting it strand the rest.
 */
/**
 * Whether a job is working on an item: extracting, being refreshed, or
 * pending with its job reserved (`ingestAttempt`). A page waiting for its
 * first fetch is pending without one: nothing works on it yet (#3622).
 *
 * @param {Object} item
 * @returns {boolean}
 */
function isBeingProcessed(item) {
  return (
    (item.status === 'pending' && Boolean(item.ingestAttempt)) ||
    item.status === 'extracting' ||
    Boolean(item.refreshingAt)
  );
}

/** The origins whose stored text an editor may replace in the dialog. */
export const EDITABLE_TEXT_ORIGINS = Object.freeze(['written', 'uploaded', 'imported']);

/**
 * Whether the text of an item can be edited in place: a stored text that
 * came from the user (written, uploaded) or from the sources migration, not
 * a link and not a document picked from a cloud drive or iFinder, whose text
 * is the source's.
 *
 * @param {Object} item
 * @returns {boolean}
 */
export function isItemTextEditable(item) {
  return (
    item?.storage === 'text' &&
    Boolean(item.text?.blobKey) &&
    EDITABLE_TEXT_ORIGINS.includes(item.provenance?.origin)
  );
}

/**
 * The batch entries a project does not hold yet, by the search profile they
 * were sent with (`''` for none), for {@link ProjectService#addItems}.
 *
 * @param {Map<string, Object>} wanted - One ref per document id
 * @param {Set<string>} memberIds - The iFinder document ids the project holds
 * @returns {Map<string, Object[]>}
 */
function groupNewByProfile(wanted, memberIds) {
  const byProfile = new Map();
  for (const [documentId, ref] of wanted) {
    if (memberIds.has(documentId)) continue;
    const profile = ref.searchProfile || '';
    if (!byProfile.has(profile)) byProfile.set(profile, []);
    byProfile.get(profile).push(ref);
  }
  return byProfile;
}

/**
 * The search profile a batch's documents are asked in: the one sent, or the
 * app's pinned one that replaces it, checked as for a single add.
 *
 * @returns {Promise<{searchProfile: string|undefined}|null>} `null` when the
 *   adder may not use the profile
 */
async function resolveBatchProfile(kind, profile, firstRef, { user, projectId }) {
  if (!profile) return { searchProfile: undefined };
  try {
    const prepared = await kind.prepare({ ...firstRef }, { user, projectId });
    return { searchProfile: prepared?.ref?.searchProfile || profile };
  } catch (error) {
    if (error?.code !== 'SOURCE_FORBIDDEN') throw error;
    return null;
  }
}

/**
 * The documents of one profile that iFinder returns for the adder.
 *
 * @returns {Promise<Map<string, Object>|null>} `null` when iFinder refuses the
 *   profile; any other failure is thrown
 */
async function findProfileDocuments(iFinderService, { user, refs, searchProfile, signal }) {
  try {
    return await findDocuments({
      iFinderService,
      user,
      documentIds: refs.map(ref => ref.documentId),
      searchProfile,
      signal
    });
  } catch (error) {
    if (signal?.aborted || !isIFinderFailure(error)) throw error;
    const mapped = toServiceError(error, { target: 'profile' });
    if (mapped.code !== 'INTEGRATION_SCOPE_NOT_ALLOWED') throw mapped;
    return null;
  }
}

/**
 * Steps 4 and 5 of {@link ProjectService#addItems}: each profile once, then
 * its documents, as the adder. Entries of a profile the adder may not use are
 * skipped with `INTEGRATION_SCOPE_NOT_ALLOWED`, ids iFinder does not return
 * with `NOT_FOUND` (both written into `skipped`).
 *
 * @returns {Promise<Map<string, {ref: Object, name: string, title?: string}>>}
 *   The documents found, by id, each with the ref it is stored under
 */
async function findBatchDocuments({ kind, byProfile, skipped, user, projectId, signal }) {
  const { default: iFinderService } = await import('../integrations/iFinderService.js');
  const found = new Map();
  // Sequential on purpose: a batch from the browser has one profile, rarely two,
  // so parallel calls would save little and only fan out the load on iFinder;
  // `skipped` and `found` also fill in the order of the batch.
  for (const [profile, refs] of byProfile) {
    const resolved = await resolveBatchProfile(kind, profile, refs[0], { user, projectId });
    const documents =
      resolved &&
      (await findProfileDocuments(iFinderService, {
        user,
        refs,
        searchProfile: resolved.searchProfile,
        signal
      }));
    for (const ref of refs) {
      const document = documents?.get(ref.documentId);
      if (!document) {
        skipped.set(ref.documentId, documents ? 'NOT_FOUND' : 'INTEGRATION_SCOPE_NOT_ALLOWED');
        continue;
      }
      const stored = { ...ref };
      delete stored.searchProfile;
      if (resolved.searchProfile) stored.searchProfile = resolved.searchProfile;
      found.set(ref.documentId, { ref: stored, ...document });
    }
  }
  return found;
}

/**
 * Step 6 of {@link ProjectService#addItems}, inside the project's write: what
 * the project holds already is `alreadyMember`, what is new is added while the
 * project has room by {@link itemQuotaWeight}, the rest is skipped with
 * `QUOTA_FILES`. Starts from scratch on every call (storage may retry it) and
 * updates `skipped` to match.
 *
 * @returns {{fresh: Object[], added: string[], alreadyMember: string[]}}
 * @throws {ProjectError} `QUOTA_FILES` when nothing is new and some had no room
 */
function planBatchWrite(project, { kind, wanted, found, skipped, user, maxFiles }) {
  for (const [documentId, code] of skipped) {
    if (code === 'QUOTA_FILES') skipped.delete(documentId);
  }
  const members = documentIdsIn(project);
  let weighed = quotaWeightOf(project.items);
  const plan = { fresh: [], added: [], alreadyMember: [] };
  for (const documentId of wanted.keys()) {
    if (members.has(documentId)) {
      plan.alreadyMember.push(documentId);
      skipped.delete(documentId);
      continue;
    }
    const document = found.get(documentId);
    if (!document) continue;
    const item = buildItem(
      kind,
      document.ref,
      { name: document.name },
      {
        user,
        origin: 'linked',
        prepared: document.title ? { info: { title: document.title } } : null
      }
    );
    const weight = itemQuotaWeight(item);
    if (weighed + weight > maxFiles) {
      skipped.set(documentId, 'QUOTA_FILES');
      continue;
    }
    weighed += weight;
    plan.fresh.push(item);
    plan.added.push(documentId);
  }
  if (plan.fresh.length === 0 && [...skipped.values()].includes('QUOTA_FILES')) {
    throw new ProjectError('QUOTA_FILES', `A project holds at most ${maxFiles} items`, {
      limit: maxFiles,
      used: quotaWeightOf(project.items)
    });
  }
  return plan;
}

/**
 * The answer of {@link ProjectService#addItems}: the stored items of `added`
 * and `alreadyMember`, in that order, and `skipped` in the order the batch
 * sent them.
 */
function batchResult(project, { wanted, skipped, added, alreadyMember }) {
  const itemOf = new Map();
  for (const item of project.items || []) {
    if (item.kind === BATCH_ITEM_KIND && !itemOf.has(item.ref?.documentId)) {
      itemOf.set(item.ref?.documentId, item);
    }
  }
  return {
    project,
    items: [...added, ...alreadyMember].map(id => itemOf.get(id)).filter(Boolean),
    added,
    alreadyMember,
    skipped: [...wanted.keys()]
      .filter(documentId => skipped.has(documentId))
      .map(documentId => ({ documentId, code: skipped.get(documentId) }))
  };
}

/**
 * The iFinder document ids a project links (`ifinder-document` items), whatever
 * profile each is read in: what a batch add counts as `alreadyMember`.
 *
 * @param {{items?: Object[]}} project
 * @returns {Set<string>}
 */
function documentIdsIn(project) {
  const ids = new Set();
  for (const item of project?.items || []) {
    if (item?.kind === BATCH_ITEM_KIND && typeof item.ref?.documentId === 'string') {
      ids.add(item.ref.documentId);
    }
  }
  return ids;
}

/**
 * A new item of `kind`, as every creation path stores it.
 *
 * @param {Object} kind
 * @param {Object} ref
 * @param {{id?: string, name?: string, pinned?: boolean, cache?: Object}} input
 * @param {{user: Object, origin?: string, run?: string|null, prepared?: Object|null}} context
 *   `prepared`: what the kind's `prepare` settled (name, provenance source).
 * @returns {Object}
 */
function buildItem(kind, ref, input, { user, origin, run = null, prepared = null }) {
  const described = {
    ...(typeof kind.describe === 'function' ? kind.describe(ref, user?.language) : {}),
    ...(prepared?.name ? { name: prepared.name } : {}),
    ...(prepared?.source || {})
  };
  const now = nowIso();
  const link = kind.storage.ihub === 'link';
  const source =
    described.url || described.site ? { site: described.site, url: described.url } : null;
  return {
    id: input.id || mintItemId(),
    kind: kind.id,
    name: String(input.name || described.name || kind.id).slice(0, 300),
    ref,
    storage: kind.storage.ihub,
    pinned: input.pinned === true,
    ...(input.excludedFromAi === true && input.pinned !== true ? { excludedFromAi: true } : {}),
    status: link ? 'ready' : 'pending',
    error: null,
    provenance: {
      origin: origin || (link ? 'linked' : 'picked'),
      by: actorOf(user),
      at: now,
      run,
      source
    },
    snapshotAt: null,
    createdAt: now,
    updatedAt: now,
    ...(link ? { cache: input.cache || { ttlSeconds: 7200 } } : {}),
    ...(prepared?.info?.title ? { title: prepared.info.title } : {}),
    ...(prepared?.info?.description ? { description: prepared.info.description } : {})
  };
}

async function attempt(step, what, where) {
  try {
    return await step();
  } catch (error) {
    logger.error(`Failed to cascade a project change into ${what}`, {
      ...where,
      error: error.message
    });
    return undefined;
  }
}

let cachedService = null;
let cachedRepository = null;

/**
 * The process-wide service over the process-wide repository.
 *
 * @returns {ProjectService}
 */
export function getProjectService() {
  const repository = getProjectRepository();
  if (!cachedService || cachedRepository !== repository) {
    cachedRepository = repository;
    const previous = cachedService;
    cachedService = new ProjectService({
      repository,
      platform: () => platformOf(),
      features: () => featuresOf(),
      ingest: previous?.ingest || null,
      logger
    });
    if (previous) {
      cachedService.onDeleted = previous.onDeleted;
      cachedService.onItemRemoved = previous.onItemRemoved;
      cachedService.onItemAdded = previous.onItemAdded;
    }
  }
  return cachedService;
}

function platformOf() {
  return configCache.getPlatform?.() || {};
}
function featuresOf() {
  return configCache.getFeatures?.() || {};
}

export default ProjectService;
