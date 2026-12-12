// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Constants of the project model shared by the validators and the access
 * policy. Dependency-free on purpose: the validators are imported by the app
 * schema, which the config cache loads, which the authorization layer reads
 * — a constant that lived beside the policy would close that cycle.
 *
 * @module services/projects/projectConstants
 */

/**
 * The most characters one item keeps (about 10 MB of text, 2.5 million tokens).
 * The BM25 search indexes a text this long in about two seconds, once, and
 * answers from the index in milliseconds. Longer text is cut, and the item is
 * marked `truncated`.
 */
export const MAX_ITEM_TEXT_CHARS = 10_000_000;

/** Most projects a chat may have attached besides its own container. */
export const MAX_ATTACHED_PROJECTS = 10;

/** Member target types. */
export const MEMBER_TARGET_TYPES = Object.freeze(['user', 'group', 'everyone']);

/** The roles a member can hold; the owner is not a member. */
export const MEMBER_ROLES = Object.freeze(['editor', 'user']);

/** Access levels a route can require. */
export const ACCESS_LEVELS = Object.freeze(['use', 'edit', 'share', 'own']);

/**
 * The tier policies the setting accepts. `ihub` offers local projects only;
 * `both` and `ifinder` also offer the user's iFinder smart collections as
 * projects (the iFinder tier, #3024): readable, and changeable by their owner.
 */
export const TIER_POLICIES = Object.freeze(['ihub', 'both', 'ifinder']);

/** The storage tiers a project can live in. `ifinder` projects are smart collections: their owner renames them and adds or removes documents. */
export const PROJECT_TIERS = Object.freeze(['ihub', 'ifinder']);

/**
 * Prefix of the id an iFinder smart collection gets as a project (`ifc_` plus
 * the collection's UUID). Like `prj_` it is reserved: no admin project may
 * carry it, so the two namespaces never collide.
 */
export const IFINDER_PROJECT_ID_PREFIX = 'ifc_';

const COLLECTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Whether a string is the project id of an iFinder smart collection. Strict on
 * purpose: the collection id goes into an iFinder URL, so only a UUID passes.
 *
 * @param {unknown} id
 * @returns {boolean}
 */
export function isIFinderProjectId(id) {
  return (
    typeof id === 'string' &&
    id.startsWith(IFINDER_PROJECT_ID_PREFIX) &&
    COLLECTION_ID.test(id.slice(IFINDER_PROJECT_ID_PREFIX.length))
  );
}

/**
 * The project id of a smart collection, or null when `collectionId` is no UUID.
 *
 * @param {unknown} collectionId
 * @returns {string|null}
 */
export function ifinderProjectIdOf(collectionId) {
  const id = typeof collectionId === 'string' ? collectionId.toLowerCase() : '';
  return COLLECTION_ID.test(id) ? `${IFINDER_PROJECT_ID_PREFIX}${id}` : null;
}

/**
 * The smart collection id behind an iFinder project id, or null.
 *
 * @param {unknown} projectId
 * @returns {string|null}
 */
export function collectionIdOf(projectId) {
  return isIFinderProjectId(projectId) ? projectId.slice(IFINDER_PROJECT_ID_PREFIX.length) : null;
}

/** The `source.type` of a project that stands for an iFinder smart collection. */
export const SMART_COLLECTION_SOURCE = 'smart-collection';

/**
 * Whether a stored project is the stub of an iFinder smart collection: a user
 * project the owner added from the catalog (or created as a collection) that
 * keeps the default app, the instructions and the chats, while the documents
 * stay in the collection. It stores no items of its own.
 *
 * @param {Object|null|undefined} project
 * @returns {boolean}
 */
export function isCollectionStub(project) {
  return (
    Boolean(project) &&
    !isIFinderProjectId(project.id) &&
    project.source?.type === SMART_COLLECTION_SOURCE &&
    typeof project.source.collectionId === 'string' &&
    COLLECTION_ID.test(project.source.collectionId)
  );
}

/**
 * The smart collection behind a project: the id of a collection project
 * (`ifc_…`) or the collection a stub stands for. Null for any other project.
 *
 * @param {Object|null|undefined} project
 * @returns {string|null}
 */
export function smartCollectionIdOf(project) {
  if (!project) return null;
  if (isCollectionStub(project)) return project.source.collectionId;
  return collectionIdOf(project.id);
}

/**
 * Most items one project may hold, whatever an admin configures
 * (`platform.projects.limits.maxFiles`). 200 is the document cap of an iFinder
 * smart collection (`MAX_COLLECTION_DOCUMENTS`), so both tiers share one
 * ceiling. The bulk endpoints accept at most this many items or ids at once.
 */
export const MAX_FILES_CEILING = 200;

/**
 * The hits a saved iFinder search (`ifinder-query`) reads when its reference
 * names no `maxResults`: the default of the tool and the reader.
 */
export const DEFAULT_IFINDER_QUERY_RESULTS = 10;

/**
 * How much of a project's item limit (`limits.maxFiles`) one item takes
 * (D-4, "a saved search counts as its hits"): a saved iFinder search counts as
 * the documents it reads (`ref.maxResults`, {@link DEFAULT_IFINDER_QUERY_RESULTS}
 * when unset), every other item as one. The one rule of every quota check:
 * adding, uploading, importing, moving or copying an item, creating an admin
 * project with items, and pointing a saved search at more hits.
 *
 * A project that holds more than its limit after this rule came in keeps every
 * item; only what would add weight is refused.
 *
 * @param {{kind?: string, ref?: {maxResults?: unknown}}|null|undefined} item - A
 *   stored item or an item to add (`{ kind, ref }`).
 * @returns {number} a whole number of at least 1
 *
 * @example
 * itemQuotaWeight({ kind: 'ifinder-query', ref: { maxResults: 20 } }); // 20
 * itemQuotaWeight({ kind: 'ifinder-query', ref: {} });                 // 10
 * itemQuotaWeight({ kind: 'upload' });                                  // 1
 */
export function itemQuotaWeight(item) {
  if (item?.kind !== 'ifinder-query') return 1;
  const results = Number(item.ref?.maxResults);
  return Number.isInteger(results) && results >= 1 ? results : DEFAULT_IFINDER_QUERY_RESULTS;
}

/**
 * The share of the item limit a list of items takes: the sum of their
 * {@link itemQuotaWeight}s.
 *
 * @param {Array<Object>|null|undefined} items
 * @returns {number}
 *
 * @example
 * quotaWeightOf(project.items); // 85
 */
export function quotaWeightOf(items) {
  return (items || []).reduce((sum, item) => sum + itemQuotaWeight(item), 0);
}

/** Most members one project may carry. */
export const MAX_MEMBERS = 100;

/**
 * The knowledge modes a link on an app, workflow or profile, a project and a
 * chat may declare (`shared/knowledgeModes.js`, one list for server and client).
 */
export { KNOWLEDGE_MODES } from '../../../shared/knowledgeModes.js';

/** Search indexes kept per process unless `projects.indexCache.maxEntries` says otherwise. */
export const DEFAULT_INDEX_CACHE_ENTRIES = 32;
/** Upper bound of `projects.indexCache.maxEntries`. */
export const MAX_INDEX_CACHE_ENTRIES = 10000;
/** Bounds of `projects.indexCache.maxHeapShare` and `projects.textCache.maxHeapShare`. */
export const MIN_CACHE_HEAP_SHARE = 0.01;
export const MAX_CACHE_HEAP_SHARE = 0.5;

/** `projects.search.threads`: threads per server process that build and search project indexes. */
export const DEFAULT_SEARCH_THREADS = 2;
export const MAX_SEARCH_THREADS = 8;

/** `projects.extraction`: the threads that read uploaded files off the event loop (#3649). */
export const DEFAULT_EXTRACTION_TIMEOUT_MS = 60_000;
export const MIN_EXTRACTION_TIMEOUT_MS = 1_000;
export const MAX_EXTRACTION_TIMEOUT_MS = 600_000;
export const DEFAULT_EXTRACTION_MEMORY_MB = 1024;
export const MIN_EXTRACTION_MEMORY_MB = 128;
export const MAX_EXTRACTION_MEMORY_MB = 8192;
