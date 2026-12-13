// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The projects API — `/api/projects` (#1036, spec 1 §5.1).
 *
 * A **project** is the one container for documents, instructions and chats.
 * User projects are user data, private until shared with users, groups or
 * everyone as *editor* or *user*; admin projects are configuration an admin
 * links to apps, workflows and agents, readable through those links. Both
 * come out of this API with the `permissions` the caller has on them; every
 * ownership and member check runs on the server, through
 * `projectAccessRequired`, and the client only uses `permissions` to show or
 * hide actions.
 *
 * @module routes/projectRoutes
 */
import configCache from '../configCache.js';
import { authenticatedOnly } from '../middleware/authRequired.js';
import {
  callerContext,
  ensurePrincipal,
  isActiveUser,
  permissionsFor,
  projectAccessRequired,
  assertIFinderWriteAllowed,
  usersDb
} from '../middleware/projectAccess.js';
import { requireFeature } from '../featureRegistry.js';
import { buildServerPath } from '../utils/basePath.js';
import { ServiceError } from '../utils/ServiceError.js';
import { assertValidId } from '../utils/pathSecurity.js';
import { logAudit } from '../services/AuditLogService.js';
import { auditItemName, auditPublished } from '../services/projects/projectAudit.js';
import { countedAdd } from '../services/projects/itemLinkTelemetry.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import { resolvePrincipal } from '../services/loop/runIdentity.js';
import runLog from '../services/loop/RunLog.js';
import { resolveShares } from './promptRoutes.js';
import { getProjectRepository, isUserProjectId } from '../services/projects/ProjectRepository.js';
import { ocrSettings } from '../services/ocr/textRecognition.js';
import { getProjectService } from '../services/projects/ProjectService.js';
import {
  addUploadedItem,
  isMultipart,
  receiveUpload,
  receiveImport,
  importItems,
  refreshItem,
  replaceItemText,
  registerProjectPickerRoutes,
  sendItemText,
  sendItemOriginal
} from './projectItemRoutes.js';
import {
  UNSHAREABLE_GROUPS,
  canHoldProjects,
  mayCreateProjects,
  mayShareProjects,
  isPublished,
  memberRoleFor,
  principalMemberKeys
} from '../services/projects/projectAccess.js';
import {
  PROJECTS_FEATURE,
  iFinderTierConfigured,
  isUserProjectsConfigured,
  projectSettings,
  projectsClientConfig
} from '../services/projects/projectSettings.js';
import { ifinderProjectIdOf, isIFinderProjectId } from '../services/projects/projectConstants.js';
import {
  availabilityFor,
  listCollectionProjects,
  loadCollectionProject
} from '../services/projects/ifinder/IFinderTier.js';
import {
  collectionWriteSupport,
  WRITE_DISABLED_REASONS
} from '../services/projects/ifinder/collectionLock.js';
import { MAX_DOCUMENTS } from '../services/projects/ifinder/IFinderCollectionWriter.js';
import {
  addIFinderDocuments,
  createIFinderProject,
  deleteStubCollection,
  forIFinderProject,
  importCollection,
  listCollections,
  removeIFinderDocument,
  renameIFinderProject
} from './projectIFinderHandlers.js';
import { batchRequestGuard, isBatchRequest, sendBatchAdd } from './projectBatchAdd.js';
import { enabledItemKinds } from '../services/projects/kinds/registry.js';
import { ACCEPTED_TYPES } from '../services/projects/extractText.js';
import { estimateBudgetOf, estimateProject } from '../services/projects/projectEstimate.js';
import { RESULT_BUDGET_TOKENS } from '../sources/documentRetrieval.js';
import { projectName, serializeItem, serializeProject } from '../services/projects/projectView.js';
import { linkStatesFor } from '../services/projects/projectItemLinks.js';
import {
  addItemSchema,
  adminProjectUpdateSchema,
  describeIssues,
  itemUpdateSchema,
  membersUpdateSchema,
  transferSchema,
  userProjectCreateSchema,
  userProjectUpdateSchema
} from '../validators/projectSchema.js';
import { sendCreated, sendWithLocation, segment } from '../utils/created.js';

/** Scopes `GET /api/projects?scope=` accepts. */
export const LIST_SCOPES = Object.freeze(['all', 'mine', 'shared', 'admin']);

const LOOKUP_LIMIT = 10;
const LOOKUP_MIN_CHARS = 2;
const LOOKUP_MAX_CHARS = 100;

function displayName(user) {
  return String(user?.name || user?.displayName || user?.username || user?.id || '');
}

function parseBody(schema, req) {
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    throw new ServiceError('BAD_REQUEST', `Invalid request: ${describeIssues(parsed.error)}`);
  }
  return parsed.data;
}

/**
 * Gate for every route that reads or writes user projects. Throws the refusal
 * (answered by the error middleware) when the request cannot go on.
 *
 * @param {Object} req
 * @param {Object} res
 * @param {{manage?: boolean}} [options] - The route manages an existing
 *   project; admins pass even when user projects are switched off.
 * @returns {{repo: import('../services/projects/ProjectRepository.js').ProjectRepository,
 *   service: import('../services/projects/ProjectService.js').ProjectService,
 *   settings: ReturnType<typeof projectSettings>}}
 * @throws {ServiceError} `PROJECTS_NOT_ALLOWED`, `USER_PROJECTS_DISABLED` or `STORAGE_UNAVAILABLE`
 */
function requireUserProjects(req, { manage = false } = {}) {
  ensurePrincipal(req);
  if (!canHoldProjects(req.user)) {
    throw new ServiceError('PROJECTS_NOT_ALLOWED', 'This sign-in cannot hold projects', {
      status: 403
    });
  }
  if (!isUserProjectsConfigured(configCache.getFeatures())) {
    if (!manage || !callerContext(req.user).isAdmin) {
      throw new ServiceError('USER_PROJECTS_DISABLED', 'User projects are switched off', {
        status: 403
      });
    }
  }
  const repo = getProjectRepository();
  if (!repo.isAvailable()) {
    throw new ServiceError('STORAGE_UNAVAILABLE', 'Projects are unavailable on this installation', {
      status: 503
    });
  }
  return {
    repo,
    service: getProjectService(),
    settings: projectSettings(configCache.getPlatform() || {})
  };
}

/** What a caller may share with right now. */
function allowedTargetsFor(settings, user) {
  const may = mayShareProjects(user);
  return {
    user: may && settings.sharing.allowUsers,
    group: may && settings.sharing.allowGroups,
    everyone: may && settings.sharing.allowEveryone
  };
}

function serializeFor(project, user, context, options = {}) {
  const permissions = permissionsFor(project, user, context);
  // The owner of a smart collection is the caller, known to iFinder, not to the
  // local users database the check reads.
  const ownerActive =
    project.ownership === 'user' && project.owner?.id && !isIFinderProjectId(project.id)
      ? isActiveUser(context.users, project.owner.id)
      : true;
  return serializeProject(project, permissions, {
    ownerActive,
    catalogOn: context.catalog === true,
    ...options
  });
}

/**
 * Whether the caller may add a project to their list from the catalog (and
 * whether a project in their list says if they did): a published user
 * project they reach only through the catalog — members have it in their
 * list already — or an admin project made available to everyone signed in.
 *
 * @param {Object} project - Stored project.
 * @param {ReturnType<typeof permissionsFor>} permissions - The caller's.
 * @returns {boolean}
 */
function subscribable(project, permissions) {
  if (!permissions.canUse) return false;
  if (project.ownership === 'admin') return isPublished(project) && project.enabled !== false;
  return permissions.role === 'catalog';
}

/**
 * The serialized projects of a list with what iFinder says about the smart
 * collections behind the caller's stubs: name, description and document
 * count from the collection list, and a collection that list does not hold
 * asked for by id (iFinder's list matches the owner case-sensitively, the
 * per-collection call does not), so a deleted one says so.
 *
 * @param {Object} user
 * @param {Object[]} serialized - `serializeFor` bodies.
 * @returns {Promise<{items: Object[], warnings: Object[]}>}
 */
async function withCollectionStates(user, serialized) {
  const stubs = serialized.filter(
    project => project.source?.type === 'smart-collection' && project.permissions?.isOwner
  );
  if (stubs.length === 0) return { items: serialized, warnings: [] };
  const listing = await listCollectionProjects(user);
  const listed = new Map(listing.projects.map(project => [project.source?.collectionId, project]));
  const states = new Map();
  await Promise.all(
    stubs.map(async stub => {
      const collectionId = stub.source.collectionId;
      const summary = listed.get(collectionId);
      if (summary) {
        const documents = summary.usage?.items ?? 0;
        states.set(stub.id, {
          collection: { id: collectionId, state: 'ok', name: summary.name },
          name: summary.name || stub.name,
          description: summary.description || '',
          // Documents of a smart collection weigh one each: the weight is the count.
          usage: { items: documents, weight: documents, bytes: 0 }
        });
        return;
      }
      if (!listing.offered) {
        states.set(stub.id, { collection: { id: collectionId, state: 'unavailable' } });
        return;
      }
      const loaded = await loadCollectionProject(user, ifinderProjectIdOf(collectionId), {
        titles: false
      });
      if (loaded.status === 'ok') {
        states.set(stub.id, {
          collection: { id: collectionId, state: 'ok', name: loaded.project.name },
          name: loaded.project.name || stub.name,
          description: loaded.project.description || '',
          usage: {
            items: loaded.project.items.length,
            weight: loaded.project.items.length,
            bytes: 0
          }
        });
      } else {
        states.set(stub.id, {
          collection: {
            id: collectionId,
            state: loaded.status === 'not-found' ? 'deleted' : 'unavailable'
          }
        });
      }
    })
  );
  return {
    items: serialized.map(project =>
      states.has(project.id) ? { ...project, ...states.get(project.id) } : project
    ),
    warnings: listing.warnings
  };
}

/**
 * The projects the caller may use: owned, shared with them, and admin
 * projects reached through their apps, workflows and agents. A project the
 * caller may add from the catalog says whether they did (`subscribed`).
 */
async function listProjects(user, repo, scope) {
  const context = callerContext(user);
  const subscribedProjects = canHoldProjects(user)
    ? await repo.listSubscribed(String(user.id))
    : [];
  const subscribedIds = new Set(subscribedProjects.map(project => project.id));
  const withSubscription = (project, body) =>
    subscribable(project, permissionsFor(project, user, context))
      ? { ...body, subscribed: subscribedIds.has(project.id) }
      : body;
  const items = [];
  if (scope === 'all' || scope === 'mine') {
    for (const project of await repo.listOwned(String(user.id))) {
      items.push(serializeFor(project, user, context, { includeItems: false }));
    }
  }
  if (scope === 'all' || scope === 'shared') {
    const seen = new Set();
    const candidates = await repo.listSharedWith(principalMemberKeys(user, context.groups));
    for (const project of candidates) {
      if (String(project.owner?.id) === String(user.id)) continue;
      // The membership is what earns a place in "shared with me".
      if (!memberRoleFor(project, user, context.groups)) continue;
      seen.add(project.id);
      items.push(serializeFor(project, user, context, { includeItems: false }));
    }
    // And the projects the caller took from the catalog, while they are in it.
    // Admin projects among them are listed with the admin scope below.
    for (const project of subscribedProjects) {
      if (seen.has(project.id) || project.ownership !== 'user') continue;
      if (permissionsFor(project, user, context).role !== 'catalog') continue;
      seen.add(project.id);
      items.push(
        withSubscription(project, serializeFor(project, user, context, { includeItems: false }))
      );
    }
  }
  if (scope === 'all' || scope === 'admin') {
    for (const project of await repo.listAdmin({ includeDisabled: false })) {
      // Published ones reach everyone signed in who may hold projects.
      const reaches =
        context.linked.has(project.id) ||
        context.isContentAdmin ||
        (isPublished(project) && canHoldProjects(user));
      if (!reaches) continue;
      items.push(
        withSubscription(project, serializeFor(project, user, context, { includeItems: false }))
      );
    }
  }
  return items.sort((a, b) =>
    String(b.lastActivityAt || '').localeCompare(String(a.lastActivityAt || ''))
  );
}

/** One chat as the project page lists it. */
function chatListItem(chat, ownerId, mine) {
  return {
    id: chat.id,
    title: chat.title || '',
    appId: chat.appId || null,
    createdAt: chat.createdAt,
    lastMessageAt: chat.lastMessageAt || chat.updatedAt || chat.createdAt,
    messageCount: chat.messageCount || 0,
    status: chat.status || 'active',
    owner: { id: mine ? ownerId : null, name: chat.ownerName || '', mine }
  };
}

/** Chats of a project per page: the default and the most one request may ask for. */
const CHATS_PAGE_DEFAULT = 20;
const CHATS_PAGE_MAX = 100;

/**
 * Register the `/api/projects` endpoints.
 *
 * @param {import('express').Application} app
 */
export default function registerProjectRoutes(app) {
  const gate = [requireFeature(PROJECTS_FEATURE)];
  const route = suffix => buildServerPath(`/api/projects${suffix}`);
  // A smart collection of the iFinder tier (`ifc_…`) takes three writes and no
  // other: rename (PATCH), add documents (POST items) and remove one (DELETE
  // item). No other write reaches any route below, whatever that route checks,
  // and routes added later inherit it. What passes goes on to
  // `projectAccessRequired`, which loads the collection with the caller's own
  // rights and needs `canEdit`, the owner's.
  app.use(route('/:projectId'), (req, res, next) => {
    assertIFinderWriteAllowed(req, req.params.projectId);
    next();
  });
  // `/api/projects/pickers/*` must be registered before `/:projectId`.
  registerProjectPickerRoutes(app);

  /**
   * @swagger
   * /api/projects/_config:
   *   get:
   *     summary: What projects this installation offers
   *     tags: [Projects]
   *     responses:
   *       200:
   *         description: Flags, limits, sharing audiences and the enabled item kinds
   */
  app.get(route('/_config'), ...gate, authenticatedOnly, async (req, res) => {
    ensurePrincipal(req);
    const platform = configCache.getPlatform() || {};
    const features = configCache.getFeatures();
    const repo = getProjectRepository();
    const settings = projectSettings(platform);
    const base = projectsClientConfig(features, platform, {
      storageAvailable: repo.isAvailable()
    });
    const used = base.userProjects ? await repo.countOwned(String(req.user.id)) : 0;
    // The iFinder tier is per user: the policy and the iFinder configuration
    // are the installation's, the principal and the Smart Collections API
    // (the capability call) are the caller's.
    // Whether collections can be changed from here is the installation's: a lock
    // must reach every iHub instance (`collectionLock.js`). When it does not,
    // the tier stays readable and `writable` says why it is not changeable.
    const support = collectionWriteSupport();
    const ifinder = {
      available: false,
      writable: false,
      maxDocuments: MAX_DOCUMENTS
    };
    if (base.userProjects && iFinderTierConfigured(platform)) {
      const availability = await availabilityFor(req.user);
      ifinder.available = availability.offered;
      ifinder.writable = availability.offered && support.writable;
      if (availability.offered && !support.writable) {
        ifinder.writeDisabledReason = support.reason || WRITE_DISABLED_REASONS.NO_LOCK;
      }
      if (!availability.offered) {
        ifinder.reason = availability.reason;
        if (availability.unavailable) ifinder.unavailable = true;
      }
    }
    const ocr = ocrSettings(platform);
    res.json({
      ...base,
      ifinder,
      userProjects: {
        enabled: base.userProjects,
        canCreate: base.userProjects && mayCreateProjects(req.user),
        canShare: base.userProjects && mayShareProjects(req.user),
        maxProjects: settings.limits.maxProjectsPerUser,
        used
      },
      kinds: enabledItemKinds({ platform, features, settings }),
      // Images and scanned PDF pages are read by the OCR engine when one is ready (#3986).
      textRecognition: { enabled: ocr.enabled, maxPages: ocr.maxPages, imageTypes: ocr.imageTypes },
      upload: {
        available: Boolean(getProjectService().ingest) && repo.hasBlobs(),
        accept: ocr.enabled
          ? [...ACCEPTED_TYPES.extensions, ...ocr.imageExtensions]
          : ACCEPTED_TYPES.extensions,
        mimeTypes: ocr.enabled
          ? [...ACCEPTED_TYPES.mimeTypes, ...ocr.imageTypes]
          : ACCEPTED_TYPES.mimeTypes,
        summary: ocr.enabled
          ? `${ACCEPTED_TYPES.summary}, and images (${ocr.imageTypes
              .map(type => type.slice('image/'.length).toUpperCase())
              .join(', ')}), whose text is recognized`
          : ACCEPTED_TYPES.summary
      }
    });
  });

  /**
   * @swagger
   * /api/projects/share-targets:
   *   get:
   *     summary: Users and groups a project can be shared with
   *     tags: [Projects]
   */
  app.get(route('/share-targets'), ...gate, authenticatedOnly, (req, res) => {
    const deps = requireUserProjects(req, { manage: true });
    const context = callerContext(req.user);
    const allowed = allowedTargetsFor(deps.settings, req.user);
    const raw = typeof req.query.q === 'string' ? req.query.q : '';
    const q = raw.trim().slice(0, LOOKUP_MAX_CHARS).toLowerCase();
    let users = [];
    if (allowed.user && q.length >= LOOKUP_MIN_CHARS) {
      const me = String(req.user.id);
      users = Object.entries(context.users)
        .map(([id, user]) => ({ ...user, id: String(user?.id ?? id) }))
        .filter(user => user && user.active !== false && user.id !== me)
        .filter(user =>
          [user.name, user.username, user.email].some(
            field => typeof field === 'string' && field.toLowerCase().includes(q)
          )
        )
        .map(user => ({
          id: user.id,
          name: displayName(user),
          email: user.email ? String(user.email) : null
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, LOOKUP_LIMIT);
    }
    let groups = [];
    if (allowed.group) {
      groups = Object.entries(context.config.groups || {})
        .filter(([id]) => !UNSHAREABLE_GROUPS.includes(id))
        .map(([id, group]) => ({
          id,
          name: String(group?.name || id),
          description: group?.description ? String(group.description) : ''
        }))
        .filter(
          group => !q || group.name.toLowerCase().includes(q) || group.id.toLowerCase().includes(q)
        )
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, LOOKUP_LIMIT);
    }
    res.json({ allowed, users, groups });
  });

  /**
   * @swagger
   * /api/projects/_collections:
   *   get:
   *     summary: The caller's iFinder smart collections, to add to their projects
   *     description: |
   *       Each collection says whether it is in the caller's projects already
   *       (`added`, with the `projectId` of its project). `available: false`
   *       while the iFinder tier is not offered to the caller.
   *     tags: [Projects]
   *   post:
   *     summary: Add a smart collection to the caller's projects
   *     description: |
   *       `{ collectionId, instructions?, defaultAppId? }`. Creates the project
   *       that keeps the collection's default app, instructions and chats; the
   *       documents stay in iFinder. 409 `COLLECTION_ALREADY_ADDED` when it is
   *       in the caller's projects already.
   *     tags: [Projects]
   */
  app.get(route('/_collections'), ...gate, authenticatedOnly, (req, res) => {
    ensurePrincipal(req);
    requireUserProjects(req);
    return listCollections(req, res);
  });

  app.post(route('/_collections'), ...gate, authenticatedOnly, (req, res) => {
    ensurePrincipal(req);
    requireUserProjects(req);
    if (!mayCreateProjects(req.user)) {
      throw new ServiceError('PERMISSION_DENIED', 'You may not create projects', { status: 403 });
    }
    return importCollection(req, res, { serialize: serializeFor });
  });

  /**
   * @swagger
   * /api/projects/_catalog:
   *   get:
   *     summary: The projects published to the catalog
   *     description: |
   *       Every user project an owner or editor published, for everyone signed
   *       in to browse and add to their list, and every admin project made
   *       available to everyone signed in (open to everyone; added to the list
   *       to find it among one's projects and in the chat input). Empty
   *       while the catalog is off (`platform.projects.sharing.allowCatalog`).
   *     tags: [Projects]
   *     parameters:
   *       - in: query
   *         name: q
   *         schema: { type: string }
   */
  app.get(route('/_catalog'), ...gate, authenticatedOnly, async (req, res) => {
    const deps = requireUserProjects(req);
    if (!deps.settings.sharing.allowCatalog) {
      return res.json({ enabled: false, items: [] });
    }
    const context = callerContext(req.user);
    const me = String(req.user.id);
    const raw = typeof req.query.q === 'string' ? req.query.q : '';
    const q = raw.trim().slice(0, LOOKUP_MAX_CHARS).toLowerCase();
    const subscribed = new Set((await deps.repo.listSubscribed(me)).map(project => project.id));
    // An admin project made available to everyone signed in is listed too:
    // open to everyone already, it is added to bring it into one's list.
    const adminPublished = (await deps.repo.listAdmin({ includeDisabled: false })).filter(
      isPublished
    );
    const items = [];
    for (const project of [...(await deps.repo.listCatalog()), ...adminPublished]) {
      const text = [project.name, project.description, project.owner?.name]
        .flatMap(value => (value && typeof value === 'object' ? Object.values(value) : [value]))
        .filter(value => typeof value === 'string')
        .join(' ')
        .toLowerCase();
      if (q && !text.includes(q)) continue;
      const permissions = permissionsFor(project, req.user, context);
      if (!permissions.canUse) continue;
      items.push({
        ...serializeFor(project, req.user, context, { includeItems: false }),
        subscribed: subscribed.has(project.id)
      });
    }
    const language = req.user?.language || 'en';
    items.sort((a, b) => projectName(a, language).localeCompare(projectName(b, language)));
    res.json({ enabled: true, items });
  });

  /**
   * @swagger
   * /api/projects:
   *   get:
   *     summary: The projects the caller may use
   *     tags: [Projects]
   *     parameters:
   *       - in: query
   *         name: scope
   *         schema: { type: string, enum: [all, mine, shared, admin] }
   */
  app.get(route(''), ...gate, authenticatedOnly, async (req, res) => {
    ensurePrincipal(req);
    const scope = LIST_SCOPES.includes(req.query.scope) ? req.query.scope : 'all';
    const repo = getProjectRepository();
    // A principal that holds no projects (an OAuth client, an agent, a
    // delegated token) still reads the admin projects its apps link, so
    // only the owned and shared scopes are off for it.
    const userProjectsOn =
      canHoldProjects(req.user) &&
      isUserProjectsConfigured(configCache.getFeatures()) &&
      repo.isAvailable();
    // Without user projects there is nothing owned or shared: those scopes
    // answer empty rather than the admin projects the caller did not ask for.
    if (!userProjectsOn && (scope === 'mine' || scope === 'shared')) {
      return res.json({ items: [], nextCursor: null });
    }
    const effectiveScope = userProjectsOn ? scope : 'admin';
    // The smart collections the user added are their projects (stubs, listed
    // with the owned ones); a collection they did not add is not listed, it
    // is offered by `GET /api/projects/_collections`. The stubs get the
    // collection's name and document count from iFinder's list, asked for
    // only when there is a stub: a slow iFinder costs its short timeout,
    // never the local projects.
    const local = await listProjects(req.user, repo, effectiveScope);
    const { items, warnings } = await withCollectionStates(req.user, local);
    res.json({ items, nextCursor: null, warnings });
  });

  /**
   * @swagger
   * /api/projects:
   *   post:
   *     summary: Create a project
   *     tags: [Projects]
   *     responses:
   *       201:
   *         description: The created project
   *       409:
   *         description: The per-user project limit is reached
   */
  app.post(route(''), ...gate, authenticatedOnly, async (req, res) => {
    const deps = requireUserProjects(req);
    if (!mayCreateProjects(req.user)) {
      throw new ServiceError('PERMISSION_DENIED', 'You may not create projects', { status: 403 });
    }
    const body = parseBody(userProjectCreateSchema, req);
    // A smart collection is created in iFinder, as the caller's own. The
    // local limits, quota and storage of user projects do not apply to it.
    if (body.tier === 'ifinder') {
      return createIFinderProject(req, res, { body, serialize: serializeFor });
    }
    const { tier: _tier, ...content } = body;
    const project = await deps.service.createUserProject({ owner: req.user, content });
    logAudit({
      req,
      action: 'create',
      resource: 'project',
      resourceId: project.id,
      summary: `Created project "${project.name}"`
    });
    const context = callerContext(req.user);
    sendCreated(
      res,
      `/api/projects/${segment(project.id)}`,
      serializeFor(project, req.user, context)
    );
  });

  app.get(
    route('/:projectId'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('use'),
    async (req, res) => {
      const body = serializeFor(req.project, req.user, req.projectContext);
      if (subscribable(req.project, req.projectPermissions)) {
        body.subscribed = await getProjectRepository().isSubscribed(
          req.project.id,
          String(req.user.id)
        );
      }
      // A document linked from another project says whether this viewer
      // can read it there, so a broken link shows before a chat needs it.
      const links = await linkStatesFor(req.project, req.user);
      if (links.size > 0 && Array.isArray(body.items)) {
        body.items = body.items.map(item =>
          links.has(item.id) ? { ...item, link: links.get(item.id) } : item
        );
      }
      res.json(body);
    }
  );

  app.patch(
    route('/:projectId'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('edit'),
    forIFinderProject(renameIFinderProject(serializeFor)),
    async (req, res) => {
      // An admin project keeps the admin document's shape (localized
      // names), whoever edits it.
      const schema =
        req.project.ownership === 'admin' ? adminProjectUpdateSchema : userProjectUpdateSchema;
      const body = parseBody(schema, req);
      const service = getProjectService();
      const project = await service.updateProject(req.project.id, body, {
        actor: req.user,
        authorize: req.projectContext.authorize('edit')
      });
      if (!project) throw new ServiceError('NOT_FOUND', 'Project not found');
      logAudit({
        req,
        action: 'update',
        resource: 'project',
        resourceId: project.id,
        summary: `Updated project "${projectName(project)}" (${Object.keys(body).join(', ')})`
      });
      auditPublished(req, req.project, project);
      res.json(serializeFor(project, req.user, req.projectContext));
    }
  );

  app.delete(
    route('/:projectId'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('own'),
    deleteStubCollection,
    async (req, res) => {
      const service = getProjectService();
      const chats = getChatRepository();
      const project = await service.deleteProject(req.project.id, {
        authorize: req.projectContext.authorize('own'),
        detachChat: chatId =>
          chats.isAvailable() ? chats.moveProjectIf(chatId, req.project.id, null) : null
      });
      if (!project) throw new ServiceError('NOT_FOUND', 'Project not found');
      logAudit({
        req,
        action: 'delete',
        resource: 'project',
        resourceId: project.id,
        summary: `Deleted ${project.ownership} project "${projectName(project)}" with ${(project.items || []).length} items`
      });
      res.status(204).end();
    }
  );

  // --- items --------------------------------------------------------------

  app.get(
    route('/:projectId/items'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('use'),
    (req, res) => {
      res.json({ items: (req.project.items || []).map(item => serializeItem(item, req.project)) });
    }
  );

  /**
   * @swagger
   * /api/projects/{projectId}/items:
   *   post:
   *     summary: Add an item, or up to 200 iFinder documents at once
   *     description: >-
   *       One item: JSON `{ kind, ref, name?, pinned? }`, or a file as multipart
   *       (`file`). Several iFinder documents (E5): JSON
   *       `{ "items": [{ "kind": "ifinder-document", "ref": { "documentId", "searchProfile"? } }] }`
   *       with 1 to 200 entries. A batch is validated as a whole (one invalid entry
   *       refuses it, nothing is written), each document is looked up in iFinder
   *       with the caller's rights and named by its iFinder title (a sent `name` is
   *       ignored), documents the project holds already are `alreadyMember`, and the
   *       project takes what fits its item limit (a saved iFinder search counts as
   *       its hits). A batch needs the iFinder grant, a JSON body and a request from
   *       iHub's own origin or one the CORS allow-list names. Needs the edit role.
   *     tags:
   *       - Projects
   *     parameters:
   *       - in: path
   *         name: projectId
   *         required: true
   *         schema: { type: string }
   *     responses:
   *       200:
   *         description: A batch with nothing new (every document already linked, or skipped)
   *       201:
   *         description: >-
   *           The item (single add), or for a batch `{ items, added, alreadyMember, skipped }`:
   *           `added` and `alreadyMember` hold document ids, `items` the items of both,
   *           `skipped` `[{ documentId, code }]` with `code` `NOT_FOUND` (iFinder does not
   *           return it for the caller), `QUOTA_FILES` (no room left) or
   *           `INTEGRATION_SCOPE_NOT_ALLOWED` (a search profile the caller may not use).
   *           `Location` is the item (single) or the project's items (batch).
   *       202:
   *         description: The item is being processed (an upload or a fetched document)
   *       400:
   *         description: >-
   *           The body is not valid (`VALIDATION_FAILED`; for a batch `errors[]` with a
   *           pointer per entry, e.g. `/items/3/ref/documentId`, or `/items` for more than 200)
   *       403:
   *         description: >-
   *           No edit role, the groups do not grant iFinder (`INTEGRATION_NOT_GRANTED`), or a
   *           batch from an origin that is not allowed (`FORBIDDEN`)
   *       404:
   *         description: No such project (`PROJECT_NOT_FOUND`)
   *       413:
   *         description: >-
   *           The project has no room (`QUOTA_FILES`, `details: { limit, used }`); for a batch,
   *           when not one document fits, and nothing is written
   *       415:
   *         description: A batch that is not a JSON body (`JSON_REQUIRED`)
   */
  app.post(
    route('/:projectId/items'),
    ...gate,
    authenticatedOnly,
    batchRequestGuard,
    projectAccessRequired('edit'),
    forIFinderProject(addIFinderDocuments),
    (req, res, next) => (isMultipart(req) ? receiveUpload(req, res, next) : next()),
    async (req, res) => {
      if (isMultipart(req)) {
        return addUploadedItem(req, res, {
          project: req.project,
          authorize: req.projectContext.authorize('edit')
        });
      }
      if (isBatchRequest(req)) {
        return sendBatchAdd(req, res, {
          project: req.project,
          authorize: req.projectContext.authorize('edit'),
          origin: 'batch',
          location: `/api/projects/${segment(req.project.id)}/items`
        });
      }
      const body = parseBody(addItemSchema, req);
      const service = getProjectService();
      const { item, project: stored } = await countedAdd(
        { kind: body.kind, origin: 'single' },
        () =>
          service.addItem(req.project.id, body, {
            user: req.user,
            authorize: req.projectContext.authorize('edit')
          })
      );
      logAudit({
        req,
        action: 'create',
        resource: 'projectItem',
        resourceId: req.project.id,
        summary: `Added ${item.kind} item "${auditItemName(item)}" (${item.provenance.origin}) to project "${projectName(req.project)}"`
      });
      sendWithLocation(
        res,
        item.status === 'ready' ? 201 : 202,
        `/api/projects/${segment(req.project.id)}/items/${segment(item.id)}`,
        serializeItem(item, stored)
      );
    }
  );

  /**
   * @swagger
   * /api/projects/{projectId}/items/_import:
   *   post:
   *     summary: Import a file or a chat artifact into a project
   *     description: >-
   *       Adds a file as an upload: multipart with the file in `file`, or JSON
   *       `{ "source": { "kind": "chat-artifact", "ref": { "chatId", "artifactId" } } }`
   *       (or `{ "shareId", "artifactId" }` for a chat shared with the caller) to copy a
   *       generated file of a chat ("Copy to project"). A ZIP archive becomes one document
   *       per file it holds. The copy does not depend on the chat. Needs the edit role.
   *     tags:
   *       - Projects
   *     parameters:
   *       - in: path
   *         name: projectId
   *         required: true
   *         schema: { type: string }
   *     responses:
   *       202:
   *         description: >-
   *           The documents added (being processed, like an upload) and the files skipped,
   *           each with a `code` and a `message`.
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 items: { type: array, items: { type: object } }
   *                 skipped:
   *                   type: array
   *                   items:
   *                     type: object
   *                     properties:
   *                       name: { type: string }
   *                       code: { type: string }
   *                       message: { type: string }
   *       400:
   *         description: A malformed request
   *       413:
   *         description: The file or the project is over a limit (`QUOTA_*`)
   *       415:
   *         description: >-
   *           Nothing could be added: an image or another type projects do not take, or an
   *           archive without one usable file (`UNSUPPORTED_TYPE`, `details.skipped`)
   *       404:
   *         description: No such project, or an artifact the caller cannot read (`NOT_FOUND`)
   */
  app.post(
    route('/:projectId/items/_import'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('edit'),
    (req, res, next) => (isMultipart(req) ? receiveImport(req, res, next) : next()),
    async (req, res) =>
      importItems(req, res, {
        project: req.project,
        authorize: req.projectContext.authorize('edit'),
        location: `/api/projects/${segment(req.project.id)}/items`
      })
  );

  app.get(
    route('/:projectId/items/:itemId'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('use'),
    (req, res) => {
      const { itemId } = req.params;
      assertValidId(itemId, 'item');
      const item = (req.project.items || []).find(entry => entry.id === itemId);
      if (!item) throw new ServiceError('NOT_FOUND', 'Item not found');
      res.json(serializeItem(item, req.project));
    }
  );

  app.patch(
    route('/:projectId/items/:itemId'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('edit'),
    async (req, res) => {
      const { itemId } = req.params;
      assertValidId(itemId, 'item');
      const body = parseBody(itemUpdateSchema, req);
      const result = await getProjectService().updateItem(req.project.id, itemId, body, {
        user: req.user,
        authorize: req.projectContext.authorize('edit')
      });
      if (!result) throw new ServiceError('NOT_FOUND', 'Project not found');
      logAudit({
        req,
        action: 'update',
        resource: 'projectItem',
        resourceId: req.project.id,
        summary: `Changed ${result.item.kind} "${auditItemName(result.item, itemId)}" (${Object.keys(body).join(', ')}) in project "${projectName(req.project)}"`
      });
      res.json(serializeItem(result.item, result.project));
    }
  );

  app.get(
    route('/:projectId/items/:itemId/text'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('use'),
    (req, res) => sendItemText(req, res, { project: req.project })
  );

  /**
   * @swagger
   * /api/projects/{projectId}/items/{itemId}/original:
   *   get:
   *     summary: The original file of a project document
   *     description: >-
   *       The file as it was uploaded, kept when `platform.uploads.storageMode` is
   *       `original_and_text` (the default). Inline unless `download=1`. HTML, SVG and XML
   *       are served sandboxed. `hasOriginal` on the item says whether there is one.
   *     tags:
   *       - Projects
   *     parameters:
   *       - in: path
   *         name: projectId
   *         required: true
   *         schema: { type: string }
   *       - in: path
   *         name: itemId
   *         required: true
   *         schema: { type: string }
   *       - in: query
   *         name: download
   *         schema: { type: string, enum: ['1'] }
   *     responses:
   *       200:
   *         description: The file
   *       404:
   *         description: No such project or item (`NOT_FOUND`)
   *       410:
   *         description: Only the text is stored (`ORIGINAL_DISCARDED`)
   */
  app.get(
    route('/:projectId/items/:itemId/original'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('use'),
    (req, res) => sendItemOriginal(req, res, { project: req.project })
  );

  // Load every document, count its tokens and say whether the text belongs
  // in the prompt; the same estimate as the admin page, for a project the
  // caller may use. The budget is that of a model the caller may use: the
  // permitted default, else the first permitted model (as `RequestBuilder`
  // picks one), never a model their groups exclude.
  app.post(
    route('/:projectId/estimate'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('use'),
    async (req, res) => {
      const settings = projectSettings(configCache.getPlatform() || {});
      const permittedModels = (await configCache.getModelsForUser(req.user))?.data;
      res.json(
        await estimateProject(req.project, {
          user: req.user,
          language: req.user?.language || 'en',
          ...estimateBudgetOf(permittedModels, settings, { firstAsFallback: true }),
          toolResultBudgetTokens: RESULT_BUDGET_TOKENS
        })
      );
    }
  );

  app.put(
    route('/:projectId/items/:itemId/text'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('edit'),
    (req, res) =>
      replaceItemText(req, res, {
        project: req.project,
        authorize: req.projectContext.authorize('edit')
      })
  );

  app.post(
    route('/:projectId/items/:itemId/_refresh'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('edit'),
    (req, res) =>
      refreshItem(req, res, {
        project: req.project,
        authorize: req.projectContext.authorize('edit')
      })
  );

  app.delete(
    route('/:projectId/items/:itemId'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('edit'),
    forIFinderProject((req, res) => {
      assertValidId(req.params.itemId, 'item');
      return removeIFinderDocument(req, res);
    }),
    async (req, res) => {
      const { itemId } = req.params;
      assertValidId(itemId, 'item');
      const before = (req.project.items || []).find(entry => entry.id === itemId);
      const project = await getProjectService().removeItem(req.project.id, itemId, {
        user: req.user,
        authorize: req.projectContext.authorize('edit')
      });
      if (!project) throw new ServiceError('NOT_FOUND', 'Project not found');
      logAudit({
        req,
        action: 'delete',
        resource: 'projectItem',
        resourceId: project.id,
        summary: `Removed ${before?.kind || 'item'} "${auditItemName(before, itemId)}" from project "${projectName(project)}"`
      });
      res.status(204).end();
    }
  );

  // --- members --------------------------------------------------------------

  /**
   * The members of a request body, resolved the way every share is: known active users, existing
   * groups, never the owner, only the audiences the settings and the caller allow.
   */
  const resolveMembers = (req, deps, requested) => {
    // `resolveShares` wants `permission`; members carry `role`. Same
    // resolution (known active users, existing groups, never the owner),
    // then the role is put back.
    const resolved = resolveShares(
      requested.map(member => ({
        ...member,
        permission: member.role === 'editor' ? 'edit' : 'use'
      })),
      {
        prompt: {
          ownerId: req.project.owner?.id,
          shares: (req.project.members || []).map(m => ({
            ...m,
            permission: m.role === 'editor' ? 'edit' : 'use'
          }))
        },
        allowed: allowedTargetsFor(deps.settings, req.user),
        users: usersDb(),
        groups: req.projectContext.config.groups || {},
        noun: 'projects'
      }
    );
    if (!resolved.ok) {
      // `resolveShares` may name the refusal (`SHARE_TARGET_NOT_ALLOWED` for an audience the
      // caller may not share with); it is the code of the response, the rest stays in `details`.
      const { code = 'SHARE_TARGET_INVALID', ...details } = resolved.details || {};
      throw new ServiceError(code, resolved.error, {
        status: resolved.status,
        details: Object.keys(details).length ? details : undefined
      });
    }
    return resolved.shares.map(({ permission, ...share }) => ({
      ...share,
      role: permission === 'edit' ? 'editor' : 'user'
    }));
  };

  /** The audit entry of a member change, when something changed. */
  const auditMembers = (req, result) => {
    const changed = result.changed || [];
    if (!result.added.length && !result.removed.length && !changed.length) return;
    const everyone = result.project.members.some(member => member.type === 'everyone');
    logAudit({
      req,
      action: 'share',
      resource: 'projectShare',
      resourceId: result.project.id,
      summary:
        `Changed members of project "${result.project.name}": ` +
        `${result.added.length} added, ${result.removed.length} removed, ` +
        `${changed.length} role${changed.length === 1 ? '' : 's'} changed` +
        `${everyone ? ' (shared with everyone)' : ''}`
    });
  };

  /**
   * The handler of a member change: the body is resolved like every share, `write` stores it
   * (replace or add), and a change gets an audit entry. Admin projects have no members.
   */
  const memberChange = write => async (req, res) => {
    const deps = requireUserProjects(req, { manage: true });
    if (!isUserProjectId(req.project.id)) {
      throw new ServiceError('PERMISSION_DENIED', 'Admin projects have no members', {
        status: 403
      });
    }
    const body = parseBody(membersUpdateSchema, req);
    const members = resolveMembers(req, deps, body.members);
    const result = await write(deps.service, req.project.id, members, {
      user: req.user,
      authorize: req.projectContext.authorize('share')
    });
    if (!result) throw new ServiceError('NOT_FOUND', 'Project not found');
    auditMembers(req, result);
    res.json(serializeFor(result.project, req.user, req.projectContext));
  };

  app.put(
    route('/:projectId/members'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('share'),
    memberChange((service, ...args) => service.setMembers(...args))
  );

  /**
   * @swagger
   * /api/projects/{projectId}/members/_add:
   *   post:
   *     summary: Add members to a user project
   *     description: >-
   *       Adds people, groups or everyone signed in to the members of a user project, to the list
   *       stored at the moment of the write: a member it already has keeps their role, and a change
   *       someone made since the caller read the project stays. The share dialog of a personal app
   *       uses it to share the app's linked projects with the app's audiences. Needs the sharing
   *       permission of the project.
   *     tags:
   *       - Projects
   *     parameters:
   *       - in: path
   *         name: projectId
   *         required: true
   *         schema: { type: string }
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [members]
   *             properties:
   *               members:
   *                 type: array
   *                 items:
   *                   type: object
   *                   properties:
   *                     type: { type: string, enum: [user, group, everyone] }
   *                     id: { type: string }
   *                     role: { type: string, enum: [user, editor] }
   *     responses:
   *       200:
   *         description: The project with its member list
   *       400:
   *         description: An unknown user or group, or more members than a project may have (`SHARE_TARGET_INVALID`, `BAD_REQUEST`)
   *       403:
   *         description: An admin project, an audience the settings do not allow, or no sharing permission (`PERMISSION_DENIED`, `SHARE_TARGET_NOT_ALLOWED`)
   *       404:
   *         description: No such project (`NOT_FOUND`)
   */
  app.post(
    route('/:projectId/members/_add'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('share'),
    memberChange((service, ...args) => service.addMembers(...args))
  );

  app.post(
    route('/:projectId/transfer'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('own'),
    async (req, res) => {
      const deps = requireUserProjects(req, { manage: true });
      const body = parseBody(transferSchema, req);
      const users = usersDb();
      const target = Object.hasOwn(users, body.ownerId) ? users[body.ownerId] : null;
      if (!target || target.active === false) {
        throw new ServiceError('BAD_REQUEST', 'The new owner is not a known, active user');
      }
      if (String(body.ownerId) === String(req.project.owner?.id)) {
        throw new ServiceError('BAD_REQUEST', 'This user already owns the project');
      }
      const project = await deps.service.transfer(
        req.project.id,
        { id: body.ownerId, name: displayName({ ...target, id: body.ownerId }) },
        { user: req.user, authorize: req.projectContext.authorize('own') }
      );
      if (!project) throw new ServiceError('NOT_FOUND', 'Project not found');
      logAudit({
        req,
        action: 'update',
        resource: 'projectShare',
        resourceId: project.id,
        summary: `Transferred project "${project.name}" to ${project.owner.name || project.owner.id}`
      });
      // The caller may no longer see it; answer with what they have left.
      const context = callerContext(req.user);
      const permissions = permissionsFor(project, req.user, context);
      res.json(
        permissions.canView
          ? serializeFor(project, req.user, context)
          : { id: project.id, transferred: true }
      );
    }
  );

  // --- catalog --------------------------------------------------------------

  /**
   * @swagger
   * /api/projects/{projectId}/catalog:
   *   put:
   *     summary: Publish a project to the catalog, or take it out
   *     description: |
   *       Owners and editors who may share. Publishing needs the catalog to be
   *       on (`platform.projects.sharing.allowCatalog`) and the `projectSharing`
   *       permission; taking a project out does not, and full admins may take
   *       out any project.
   *     tags: [Projects]
   */
  app.put(
    route('/:projectId/catalog'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('use'),
    async (req, res) => {
      const deps = requireUserProjects(req, { manage: true });
      if (!isUserProjectId(req.project.id)) {
        throw new ServiceError('BAD_REQUEST', 'Only user projects are published to the catalog');
      }
      if (typeof req.body?.published !== 'boolean') {
        throw new ServiceError('BAD_REQUEST', '"published" must be true or false');
      }
      const { published } = req.body;
      // Publishing takes owners and editors who may share, with the catalog
      // on. Taking a project out takes them too, or a full admin: a project
      // whose owner left would otherwise stay published.
      const allowed = loaded => {
        const permissions = permissionsFor(loaded, req.user, req.projectContext);
        return published
          ? permissions.canShare
          : permissions.canShare || req.projectContext.isAdmin;
      };
      if (!allowed(req.project)) {
        throw new ServiceError(
          'PERMISSION_DENIED',
          'You may not change this project in the catalog',
          { status: 403, details: { required: 'share' } }
        );
      }
      if (published && !(deps.settings.sharing.allowCatalog && mayShareProjects(req.user))) {
        throw new ServiceError(
          'PERMISSION_DENIED',
          'Publishing projects to the catalog is not allowed',
          { status: 403, details: { required: 'publish' } }
        );
      }
      const project = await deps.repo.setPublished(req.project.id, published, {
        actor: req.user,
        authorize: allowed
      });
      if (!project) throw new ServiceError('NOT_FOUND', 'Project not found');
      logAudit({
        req,
        action: 'share',
        resource: 'projectShare',
        resourceId: project.id,
        summary: `${published ? 'Published' : 'Took'} project "${project.name}" ${
          published ? 'to' : 'out of'
        } the catalog`
      });
      res.json(serializeFor(project, req.user, req.projectContext));
    }
  );

  /**
   * @swagger
   * /api/projects/{projectId}/subscription:
   *   post:
   *     summary: Add a published project to the caller's list
   *     description: |
   *       A user project published to the catalog that the caller is no member
   *       of, or an admin project available to everyone signed in.
   *       Anything else answers 400.
   *     tags: [Projects]
   *   delete:
   *     summary: Remove a project taken from the catalog from the caller's list
   *     tags: [Projects]
   */
  app.post(
    route('/:projectId/subscription'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('use'),
    async (req, res) => {
      const deps = requireUserProjects(req);
      // A member has the project in their list already, and an admin
      // project that comes with an app is not in the catalog.
      if (!subscribable(req.project, req.projectPermissions)) {
        throw new ServiceError(
          'BAD_REQUEST',
          'Only projects reached through the catalog are added'
        );
      }
      await deps.repo.setSubscribed(req.project.id, String(req.user.id), true);
      res.json({
        ...serializeFor(req.project, req.user, req.projectContext),
        subscribed: true
      });
    }
  );

  // No access check: a project taken out of the catalog can still be removed
  // from the list. Only the caller's own marker is touched.
  app.delete(route('/:projectId/subscription'), ...gate, authenticatedOnly, async (req, res) => {
    assertValidId(req.params.projectId, 'project');
    const deps = requireUserProjects(req);
    await deps.repo.setSubscribed(req.params.projectId, String(req.user.id), false);
    res.status(204).end();
  });

  // --- chats ----------------------------------------------------------------

  /**
   * @swagger
   * /api/projects/{projectId}/chats:
   *   get:
   *     summary: The chats inside a project; for someone who took it from the catalog, or a project that holds none, only the caller's own chats that use it
   *     tags: [Projects]
   *     parameters:
   *       - in: query
   *         name: filter
   *         schema: { type: string, enum: [all, mine, others] }
   *       - in: query
   *         name: limit
   *         description: Chats per page, newest first (default 20, at most 100).
   *         schema: { type: integer, minimum: 1, maximum: 100 }
   *       - in: query
   *         name: cursor
   *         description: The `nextCursor` of the previous page.
   *         schema: { type: string }
   *     responses:
   *       200:
   *         description: "`{ items, nextCursor, total }` — `nextCursor` is null on the last page."
   */
  app.get(
    route('/:projectId/chats'),
    ...gate,
    authenticatedOnly,
    projectAccessRequired('use'),
    async (req, res) => {
      const chats = getChatRepository();
      if (!chats.isAvailable()) return res.json({ items: [], nextCursor: null, total: 0 });
      // Someone who reads only their own chats here (the project is from the catalog, or
      // from the administrators) gets those that use the project: inside it, where it holds
      // chats (a chat of someone from the catalog is private to them), and attached to it.
      // Never anyone else's.
      if (req.projectPermissions.canHoldChats === false || !req.projectPermissions.readsAllChats) {
        const principal = await resolvePrincipal(req.user, { mode: runLog.identityMode() });
        const own = await chats.listChatsUsingProject(principal.id, req.project.id, {
          inside: req.projectPermissions.canHoldChats !== false
        });
        const limit = Math.min(
          CHATS_PAGE_MAX,
          Math.max(1, Number.parseInt(req.query.limit, 10) || CHATS_PAGE_DEFAULT)
        );
        const start = Math.max(0, Number.parseInt(req.query.cursor, 10) || 0);
        return res.json({
          items: own
            .slice(start, start + limit)
            .map(chat => chatListItem(chat, String(req.user.id), true)),
          nextCursor: start + limit < own.length ? String(start + limit) : null,
          total: own.length
        });
      }
      const filter = ['all', 'mine', 'others'].includes(req.query.filter)
        ? req.query.filter
        : 'all';
      const markers = await getProjectRepository().listChatMarkers(req.project.id);
      const me = String(req.user.id);
      // A chat records its owner in the identity mode of its day (a
      // pseudonymized chat keeps a fingerprint), so the caller is resolved
      // per chat the way `authorizeChat` does, not compared by raw id.
      const principals = new Map();
      const principalIdFor = async mode => {
        const key = mode || 'default';
        if (!principals.has(key)) {
          principals.set(key, (await resolvePrincipal(req.user, { mode: key })).id);
        }
        return principals.get(key);
      };
      const items = [];
      for (const marker of markers) {
        const chat = await chats.getChat(marker.chatId);
        // The chat decides; a marker it no longer backs is pruned on the
        // way, judged again under the chat's lock so a move that is still
        // settling (or has moved the chat back since) keeps its marker.
        if (!chat || chat.projectId !== req.project.id) {
          await chats
            .unlessInProject(marker.chatId, req.project.id, () =>
              getProjectRepository().removeChatMarker(req.project.id, marker.chatId)
            )
            .catch(() => {});
          continue;
        }
        const principalId = await principalIdFor(chat.identityMode);
        const mine = String(chat.ownerId) === principalId || String(marker.ownerId) === principalId;
        // A private chat (of someone who took the project from the catalog) is its owner's
        // alone; its marker sits apart from the members', so this is a guard.
        if (chat.projectPrivate === true && !mine) continue;
        if ((filter === 'mine' && !mine) || (filter === 'others' && mine)) continue;
        items.push(chatListItem(chat, me, mine));
      }
      // A chat of their own that stayed private from the days they only took the project from
      // the catalog: kept apart from the members' markers, but theirs to find here.
      if (filter !== 'others') {
        const principal = await resolvePrincipal(req.user, { mode: runLog.identityMode() });
        for (const chat of await chats.listChatsUsingProject(principal.id, req.project.id, {
          inside: true
        })) {
          if (chat.projectPrivate === true && chat.projectId === req.project.id) {
            items.push(chatListItem(chat, me, true));
          }
        }
      }
      items.sort((a, b) =>
        String(b.lastMessageAt || '').localeCompare(String(a.lastMessageAt || ''))
      );
      // A page of the newest first: `cursor` is the offset the page starts at.
      const limit = Math.min(
        CHATS_PAGE_MAX,
        Math.max(1, Number.parseInt(req.query.limit, 10) || CHATS_PAGE_DEFAULT)
      );
      const start = Math.max(0, Number.parseInt(req.query.cursor, 10) || 0);
      const page = items.slice(start, start + limit);
      res.json({
        items: page,
        nextCursor: start + limit < items.length ? String(start + limit) : null,
        total: items.length
      });
    }
  );
}
