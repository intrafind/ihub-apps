// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Linked items: a project item that stands for an item of another project
 * (kind `project-item`). Nothing is copied: the link holds the source
 * project and item id, and every read goes to the source item as it is now.
 *
 *  - **Adding** a link takes a source the caller may link from: one of their
 *    own projects, or a published one (a user project in the catalog while
 *    the catalog is on, an admin project switched to published). Into an
 *    admin project, an admin also links from the admin projects they manage.
 *    Being a member of someone else's project, or reaching an admin project
 *    through an app, is not enough, nor is a full admin's compliance read.
 *    A link to a link is stored as a link to the original, so a chain never
 *    forms.
 *  - **Reading** a link checks the *reading* user against the source, like
 *    an iFinder item: a member of the linking project who may not use the
 *    source gets `SOURCE_FORBIDDEN` for that item, never its text. A link is
 *    no way round the source project's members.
 *
 * @module services/projects/projectItemLinks
 */
import configCache from '../../configCache.js';
import { callerContext, permissionsFor } from '../../middleware/projectAccess.js';
import { KnowledgeError } from '../knowledge/types.js';
import { mayReadItemOf, mayUseIFinder } from '../integrations/ifinderGrant.js';
import { ProjectError } from './projectErrors.js';
import { isPublished } from './projectAccess.js';
import { getProjectRepository, isUserProjectId } from './ProjectRepository.js';
import { isProjectsConfigured, isUserProjectsConfigured } from './projectSettings.js';

import { PROJECT_ITEM_KIND } from './projectItemKindId.js';

export { PROJECT_ITEM_KIND };

function nameOf(project) {
  const name = project?.name;
  if (typeof name === 'string') return name;
  return name?.en || Object.values(name || {})[0] || project?.id || '';
}

/** Where a link points, for the item's provenance: the source project's page. */
export function linkSource(project) {
  return {
    site: nameOf(project),
    ...(isUserProjectId(project?.id) ? { url: `/projects/${project.id}` } : {})
  };
}

/** Whether the projects a link may point into are switched on. */
function sourceFeatureOn(project) {
  const features = configCache.getFeatures();
  if (!isProjectsConfigured(features)) return false;
  return project.ownership !== 'user' || isUserProjectsConfigured(features);
}

/**
 * Whether the caller may link documents of `project` into `targetId`.
 *
 * @param {Object} project - The source project.
 * @param {Object} permissions - The caller's permissions on it.
 * @param {{catalogOn: boolean, targetId: string}} options
 * @returns {boolean}
 */
export function mayLinkFrom(project, permissions, { catalogOn, targetId }) {
  if (permissions.isOwner) return true;
  if (project.ownership === 'admin') {
    if (isPublished(project) && project.enabled !== false) return true;
    return !isUserProjectId(targetId) && permissions.role === 'admin';
  }
  return catalogOn && isPublished(project);
}

/**
 * Check a new link and resolve it to the original item.
 *
 * @param {{projectId: string, itemId: string}} ref - As the caller sent it.
 * @param {{user: Object, projectId: string}} options - The caller and the project the
 *   link goes into.
 * @returns {Promise<{ref: {projectId: string, itemId: string}, name: string,
 *   source: {site: string, url?: string}}>}
 * @throws {ProjectError} `INVALID_REF` (the same project), `PROJECT_NOT_FOUND`,
 *   `ITEM_NOT_FOUND`, `PERMISSION_DENIED` (a project the caller may use but
 *   neither owns nor finds published).
 */
export async function resolveProjectItemLink(ref, { user, projectId }) {
  const repository = getProjectRepository();
  const context = callerContext(user);
  let sourceProjectId = ref.projectId;
  let sourceItemId = ref.itemId;
  // One hop at most: links are stored as links to the original.
  for (let hop = 0; hop < 2; hop += 1) {
    if (sourceProjectId === projectId) {
      throw new ProjectError('INVALID_REF', 'A project cannot link its own documents');
    }
    const project = await repository.get(sourceProjectId);
    const permissions = project ? permissionsFor(project, user, context) : null;
    // A compliance read is not a membership: an admin links what they use.
    if (
      !project ||
      !sourceFeatureOn(project) ||
      !permissions.canUse ||
      (project.ownership === 'user' && permissions.role === 'admin')
    ) {
      throw new ProjectError('PROJECT_NOT_FOUND', 'The source project was not found');
    }
    // The project picked, and the one of the original a link of it stands
    // for: linking through a link reaches no project the caller could not
    // link from directly.
    if (!mayLinkFrom(project, permissions, { catalogOn: context.catalog, targetId: projectId })) {
      throw new ProjectError(
        'PERMISSION_DENIED',
        'Documents can be linked only from your own projects and published ones'
      );
    }
    const item = (project.items || []).find(entry => entry.id === sourceItemId);
    if (!item) throw new ProjectError('ITEM_NOT_FOUND', 'The source document was not found');
    if (item.kind !== PROJECT_ITEM_KIND) {
      return {
        ref: { projectId: project.id, itemId: item.id },
        name: item.name,
        source: linkSource(project)
      };
    }
    sourceProjectId = item.ref?.projectId;
    sourceItemId = item.ref?.itemId;
  }
  throw new ProjectError('INVALID_REF', 'The source document is a link to another link');
}

const contexts = new WeakMap();

/** The reader's project context, once per reader object. */
function readerContext(user) {
  if (!contexts.has(user)) contexts.set(user, callerContext(user));
  return contexts.get(user);
}

/** Reads a stored project from the repository, every time it is asked. */
function readProject(projectId) {
  return getProjectRepository().get(projectId);
}

/**
 * A project reader that reads each distinct project once and answers later
 * calls for the same id with the same promise, for the links of one listing
 * or one turn: many links into one project read that project once.
 *
 * A failed read is kept too, so every link into that project fails the same
 * way. Use a fresh reader per listing or turn: it never sees later changes.
 *
 * @returns {(projectId: string) => Promise<Object|null>}
 *
 * @example
 * const readProject = projectReaderOnce();
 * await mayNameItems(project, project.items, user, { readProject });
 */
export function projectReaderOnce() {
  const reads = new Map();
  return projectId => {
    if (!reads.has(projectId)) reads.set(projectId, readProject(projectId));
    return reads.get(projectId);
  };
}

/**
 * A project the reader may use, to read its documents (a whole project as the
 * input of a workflow), with the checks a link to one of its documents runs.
 *
 * @param {string} projectId
 * @param {Object|null|undefined} user - The reader.
 * @returns {Promise<Object>} The project.
 * @throws {KnowledgeError} `SOURCE_FORBIDDEN` without a reader or when the reader may not
 *   use the project, `SOURCE_GONE` when it is gone or projects are off.
 */
export async function loadUsableProject(projectId, user) {
  const where = { projectId };
  if (!user) {
    throw new KnowledgeError('SOURCE_FORBIDDEN', 'A project needs a signed-in reader', where);
  }
  const project = projectId ? await readProject(projectId) : null;
  if (!project || !sourceFeatureOn(project)) {
    throw new KnowledgeError('SOURCE_GONE', 'The project is gone', where);
  }
  if (!permissionsFor(project, user, readerContext(user)).canUse) {
    throw new KnowledgeError('SOURCE_FORBIDDEN', 'The reader may not use this project', where);
  }
  return project;
}

/**
 * The source project and item a link reads, for the reading user.
 *
 * @param {Object} project - The project holding the link.
 * @param {Object} item - The link item.
 * @param {Object|null|undefined} user - The reader.
 * @param {{readProject?: (projectId: string) => Promise<Object|null>}} [options] -
 *   `readProject`: how the source project is read ({@link projectReaderOnce}
 *   to share reads between links); the repository by default.
 * @returns {Promise<{project: Object, item: Object}>}
 * @throws {KnowledgeError} `SOURCE_FORBIDDEN` when the reader may not use the
 *   source, `SOURCE_GONE` when the source project or item is gone, `INVALID_REF`
 *   for a link to a link.
 */
export async function loadLinkedItem(
  project,
  item,
  user,
  { readProject: read = readProject } = {}
) {
  const where = { projectId: project?.id, itemId: item?.id };
  const { projectId, itemId } = item?.ref || {};
  if (!user) {
    throw new KnowledgeError(
      'SOURCE_FORBIDDEN',
      'A linked document needs a signed-in reader',
      where
    );
  }
  const source = projectId ? await read(projectId) : null;
  if (!source || !sourceFeatureOn(source)) {
    throw new KnowledgeError('SOURCE_GONE', 'The project of this linked document is gone', where);
  }
  if (!permissionsFor(source, user, readerContext(user)).canUse) {
    throw new KnowledgeError(
      'SOURCE_FORBIDDEN',
      'This document is linked from a project the reader may not use',
      where
    );
  }
  const linked = (source.items || []).find(entry => entry.id === itemId);
  if (!linked) {
    throw new KnowledgeError('SOURCE_GONE', 'The linked document was removed', where);
  }
  if (linked.kind === PROJECT_ITEM_KIND) {
    throw new KnowledgeError('INVALID_REF', 'A link to a link is not read', where);
  }
  return { project: source, item: linked };
}

/**
 * Whether a reader may be shown an item's stored name when a link's original
 * is not loaded (an item that is not ready is reported without being read).
 *
 * A link stores the name of its original (`resolveProjectItemLink`), so a link
 * to an iFinder document is named after the document, and the link does not
 * record its original's kind. Unread, it is named only to a reader whose
 * groups grant iFinder: for anyone else it fails closed, as an iFinder item
 * does (slice S1a). Every other item follows {@link mayReadItemOf}.
 *
 * @param {Object} item - A stored item.
 * @param {Object|null|undefined} user - The reader.
 * @returns {boolean}
 */
export function mayNameUnreadItem(item, user) {
  if (item?.kind === PROJECT_ITEM_KIND) return mayUseIFinder(user);
  return mayReadItemOf(item, user);
}

/**
 * Whether a reader may be shown an item's stored name, as far as the iFinder
 * grant goes (slice S1a): every item that is not an iFinder item or a link,
 * an iFinder item for a reader whose groups grant iFinder, and a link for such
 * a reader too.
 *
 * For a reader without the grant, a link's original is loaded with their own
 * rights: its name is shown when the original is not an iFinder item. When
 * the original cannot be loaded (its project gone or switched off, a project
 * the reader may not open, the document removed, a link to a link), the name
 * is withheld: the link does not record its original's kind, so it fails
 * closed rather than risk naming an iFinder document. A granted reader is
 * never asked to load anything.
 *
 * @param {Object} project - The project holding the item.
 * @param {Object} item - A stored item.
 * @param {Object|null|undefined} user - The reader.
 * @param {{readProject?: (projectId: string) => Promise<Object|null>}} [options] -
 *   How a link's source project is read ({@link loadLinkedItem}).
 * @returns {Promise<boolean>}
 */
export async function mayNameItem(project, item, user, options) {
  if (item?.kind !== PROJECT_ITEM_KIND || mayUseIFinder(user)) return mayReadItemOf(item, user);
  try {
    const { item: original } = await loadLinkedItem(project, item, user, options);
    return mayReadItemOf(original, user);
  } catch {
    return false;
  }
}

/**
 * {@link mayNameItem} for several items of one project, checked concurrently,
 * in the order of `items`. The source projects of its links are read once
 * each ({@link projectReaderOnce}); pass `readProject` to share those reads
 * with other projects' items, as the plan of a turn does.
 *
 * @param {Object} project - The project holding the items.
 * @param {Object[]} items - Stored items of that project.
 * @param {Object|null|undefined} user - The reader.
 * @param {{readProject?: (projectId: string) => Promise<Object|null>}} [options]
 * @returns {Promise<boolean[]>} Whether each item may be named, by index.
 *
 * @example
 * const named = await mayNameItems(project, usable, user);
 * const catalog = usable.filter((_item, index) => named[index]);
 */
export function mayNameItems(project, items, user, { readProject = projectReaderOnce() } = {}) {
  return Promise.all(items.map(item => mayNameItem(project, item, user, { readProject })));
}

/**
 * How each link of a project reads for one viewer, for the project page:
 * `ok`, `forbidden` (the viewer may not use the source project) or `gone`
 * (the source project or document was removed). Other items are left out.
 *
 * @param {Object} project - Stored project.
 * @param {Object} user - The viewer.
 * @returns {Promise<Map<string, {state: 'ok'|'forbidden'|'gone', projectName?: string,
 *   status?: string}>>} `status` is the original's item status.
 */
export async function linkStatesFor(project, user) {
  const states = new Map();
  const links = (project?.items || []).filter(item => item.kind === PROJECT_ITEM_KIND);
  await Promise.all(
    links.map(async item => {
      try {
        const linked = await loadLinkedItem(project, item, user);
        states.set(item.id, {
          state: 'ok',
          projectName: nameOf(linked.project),
          // The original may still be extracting, or have failed.
          status: linked.item.status
        });
      } catch (error) {
        states.set(item.id, {
          state:
            error instanceof KnowledgeError && error.code === 'SOURCE_FORBIDDEN'
              ? 'forbidden'
              : 'gone'
        });
      }
    })
  );
  return states;
}
