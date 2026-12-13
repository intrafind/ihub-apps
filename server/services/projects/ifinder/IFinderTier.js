// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder tier of projects (#3024): the user's smart collections as
 * projects. This module is the **read side** (iteration 1) plus the cache
 * bookkeeping the write side (`IFinderCollectionWriter.js`, iteration 2) needs.
 *
 * A collection becomes a project with `tier: 'ifinder'`, the id `ifc_<uuid>`
 * (a namespace no stored project can carry) and one `ifinder-document` item
 * per document id. Those items are plain link items, so they are read by the
 * existing link-kind fetch (`ItemTextService`) with the reading user's rights,
 * cited and reported unavailable exactly like an iFinder document added to a
 * project by hand. The scope of a chat is the collection's id list; nothing
 * here depends on the iFinder retrieval scope of 6.9.
 *
 * What this module owns:
 *
 *  - **Availability.** The tier is offered to a user when the tier policy is
 *    `both` or `ifinder`, iFinder is configured, the user's groups grant the
 *    iFinder integration, the user has a stable principal (the JWT subject
 *    iHub signs for them) and the Smart Collections API answers. An older iFinder never shows the tier.
 *  - **Caches.** Everything cached here is keyed by tenant (the iFinder
 *    endpoint) **and principal** (the JWT subject, exactly as signed): an entry
 *    is never read for another principal. Only data iFinder sent is cached;
 *    every project handed out is **built again for the requesting user** from
 *    that data, so no name, id or owner of another user's entry can reach a
 *    response, cache hit or not.
 *  - **Failure.** iFinder being slow or down is an outcome, not an exception:
 *    the project list still answers with the local projects and a warning.
 *
 * Nothing here writes to iFinder. After a write, {@link noteCollectionWritten}
 * evicts what the write made stale (the principal's list and collection entries,
 * the titles of the documents it touched), so the next read sees the change.
 *
 * @module services/projects/ifinder/IFinderTier
 */
import { createHash } from 'node:crypto';
import configCache from '../../../configCache.js';
import logger from '../../../utils/logger.js';
import { ifinderDocumentIdQuery, isIFinderDocumentId } from '../../../utils/ifinderDocumentId.js';
import { mayUseIFinder } from '../../integrations/ifinderGrant.js';
import { resolveJwtSubject } from '../../../utils/iFinderJwt.js';
import iFinderService from '../../integrations/iFinderService.js';
import smartCollections, {
  SMART_COLLECTIONS_ERRORS,
  SmartCollectionsError
} from '../../integrations/SmartCollectionsService.js';
import { canHoldProjects } from '../projectAccess.js';
import { collectionIdOf, ifinderProjectIdOf } from '../projectConstants.js';
import { iFinderTierConfigured } from '../projectSettings.js';

const COMPONENT = 'IFinderTier';

/** How long what iFinder told us stays valid, in milliseconds. */
export const TTL = Object.freeze({
  /** A user's collection list. */
  list: 60_000,
  /** One collection with its document ids. */
  collection: 30_000,
  /** The titles of documents, per user. */
  title: 10 * 60_000,
  /**
   * What a write to a collection leaves behind for the list. The list is a search
   * and iFinder's index refreshes every ten seconds, so a new or renamed
   * collection can be missing or stale in it for that long; for this long the
   * caller's own list is overlaid with what the write saw.
   */
  overlay: 20_000,
  /** The Smart Collections API is there. */
  supported: 5 * 60_000,
  /** The Smart Collections API is not there (an older iFinder). */
  unsupported: 10 * 60_000,
  /** The user lacks the `fi_smartcollections` role. */
  forbidden: 5 * 60_000,
  /** iFinder did not answer. Short, so a down iFinder is not asked on every request. */
  unavailable: 15_000,
  /**
   * The last name a collection was seen with. Only used to name a collection
   * iFinder cannot be asked about right now, so it outlives every other entry.
   */
  name: 24 * 60 * 60_000
});

/** Documents per title lookup. iFinder search pages are capped at 100 hits. */
export const TITLE_BATCH = 100;

/** Why the tier is not offered to a user, or why a call could not be served. */
export const TIER_REASONS = Object.freeze({
  NOT_OFFERED: 'NOT_OFFERED',
  /** The user's groups do not grant the iFinder integration (`ifinderGrant.js`). */
  NOT_GRANTED: 'NOT_GRANTED',
  NO_PRINCIPAL: 'NO_PRINCIPAL',
  UNSUPPORTED: 'UNSUPPORTED',
  FORBIDDEN: 'FORBIDDEN',
  UNAVAILABLE: 'UNAVAILABLE'
});

/** The warning `GET /api/projects` carries when iFinder could not be asked. */
export const IFINDER_UNAVAILABLE_WARNING = Object.freeze({
  code: 'IFINDER_UNAVAILABLE',
  tier: 'ifinder'
});

/** A small insertion-ordered cache with a lifetime per entry. */
class TtlCache {
  constructor(max) {
    this.max = max;
    this.entries = new Map();
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key, value, ttlMs) {
    this.entries.delete(key);
    this.entries.set(key, { value, expires: Date.now() + ttlMs });
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value);
  }

  delete(key) {
    this.entries.delete(key);
  }

  /** The live values whose key starts with `prefix`. */
  valuesWithPrefix(prefix) {
    const now = Date.now();
    const found = [];
    for (const [key, entry] of this.entries) {
      if (key.startsWith(prefix) && entry.expires > now) found.push(entry.value);
    }
    return found;
  }

  clear() {
    this.entries.clear();
  }
}

const capabilities = new TtlCache(16); // per tenant
const lists = new TtlCache(1000); // per tenant and principal
const collections = new TtlCache(4000); // per tenant, principal and collection
const titles = new TtlCache(40_000); // per tenant, principal and document
const names = new TtlCache(4000); // per tenant, principal and collection
const overlays = new TtlCache(4000); // per tenant, principal and collection
const epochs = new TtlCache(4000); // per tenant and principal: the last write
const inflight = new Map();
let epochSeq = 0;

/** Test hook: forget everything cached. */
export function resetIFinderTier() {
  for (const cache of [capabilities, lists, collections, titles, names, overlays, epochs]) {
    cache.clear();
  }
  inflight.clear();
}

/** Run `load` once for `key` however many callers ask while it is out. */
function singleFlight(key, load) {
  if (inflight.has(key)) return inflight.get(key);
  const promise = Promise.resolve()
    .then(load)
    .finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}

// --- identity -----------------------------------------------------------------

/**
 * The principal iFinder knows a user by: the JWT subject iHub signs for them
 * (`jwtSubjectField`), as it is, case included, because iFinder's list call
 * matches the owner case-sensitively. Null for anyone who may not hold projects
 * (anonymous callers, OAuth clients, agents) and for a user the configured
 * field has no value for (local auth without an email): such a user gets no
 * iFinder tier, and no request is sent for them.
 *
 * @param {Object|null|undefined} user
 * @returns {string|null}
 */
export function principalOf(user) {
  if (!user || !canHoldProjects(user)) return null;
  try {
    const subject = resolveJwtSubject(user, iFinderService.getConfig());
    return subject.trim() ? subject : null;
  } catch {
    return null;
  }
}

/**
 * The iFinder installation tokens are minted for. A different endpoint, issuer
 * or audience is a different tenant, and nothing cached for one is read for
 * another.
 */
function tenantKey() {
  const settings = iFinderService.getConfig();
  const source = [settings.baseUrl, settings.issuer || '', settings.audience || ''].join('\u0000');
  return createHash('sha256').update(source).digest('hex').slice(0, 16);
}

/** The key of one principal's cache entry: tenant, principal, then what is cached. */
function keyFor(tenant, principal, ...parts) {
  return [tenant, principal, ...parts].join('\u0000');
}

/** The key of everything one principal holds in a tenant. */
function principalKey(tenant, principal) {
  return keyFor(tenant, principal, '');
}

const epochOf = key => epochs.get(key) ?? 0;

/**
 * The list of collections with what this principal's own writes saw laid over
 * it: a collection the search has not indexed yet is added, a stale name or
 * count is replaced. Newest first, like the list.
 *
 * @param {Object[]} listed - Summaries from iFinder's list.
 * @param {string} tenant
 * @param {string} principal
 * @returns {Object[]}
 */
function withOverlay(listed, tenant, principal) {
  const written = overlays.valuesWithPrefix(keyFor(tenant, principal, 'overlay', ''));
  if (written.length === 0) return listed;
  const merged = new Map(listed.map(summary => [summary.id, summary]));
  for (const summary of written) {
    // A collection deleted from iHub: gone at once, though the search lags.
    if (summary.deleted) merged.delete(summary.id);
    else merged.set(summary.id, summary);
  }
  return [...merged.values()].sort((a, b) =>
    String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
  );
}

/**
 * Forget what a write to a collection made stale, for the principal that wrote.
 * Called by the write side after every write, whether it succeeded or not (a
 * failed write may still have changed the collection).
 *
 *  - the principal's cached list (60 s) and collection entry (30 s);
 *  - a read of either that is in flight, so the next read starts afresh, and the
 *    result of such a read is not kept (the epoch);
 *  - the cached titles of the documents the write touched (a "not visible" entry
 *    must not hide a document that was just added);
 *  - the name the collection was last seen with, and the overlay for the list.
 *
 * Other principals' entries are not touched: a collection is one user's.
 *
 * @param {Object} user - The principal that wrote.
 * @param {string} collectionId
 * @param {{documentIds?: string[], summary?: Object|null, deleted?: boolean}} [options] -
 *   `summary` is the collection as it reads after the write; `deleted`: the write
 *   deleted it, so the list leaves it out until the search catches up.
 */
export function noteCollectionWritten(
  user,
  collectionId,
  { documentIds = [], summary = null, deleted = false } = {}
) {
  const principal = principalOf(user);
  if (!principal) return;
  const tenant = tenantKey();
  epochs.set(principalKey(tenant, principal), ++epochSeq, 5 * 60_000);
  const listKey = keyFor(tenant, principal, 'list');
  const collectionKey = keyFor(tenant, principal, 'collection', collectionId);
  lists.delete(listKey);
  collections.delete(collectionKey);
  inflight.delete(listKey);
  inflight.delete(collectionKey);
  for (const id of documentIds) titles.delete(keyFor(tenant, principal, 'title', id));
  if (deleted) {
    overlays.set(
      keyFor(tenant, principal, 'overlay', collectionId),
      { id: collectionId, deleted: true },
      TTL.overlay
    );
  } else if (summary) {
    names.set(
      keyFor(tenant, principal, 'name', collectionId),
      summary.name || collectionId,
      TTL.name
    );
    overlays.set(
      keyFor(tenant, principal, 'overlay', collectionId),
      { ...summary, id: collectionId },
      TTL.overlay
    );
  }
}

// --- the capability call --------------------------------------------------------

/**
 * @typedef {Object} Availability
 * @property {boolean} offered - The tier is offered to this user.
 * @property {keyof typeof TIER_REASONS} [reason] - Why not, or why it could not be told.
 * @property {boolean} [unavailable] - iFinder could not be asked: show a warning, not a missing tier.
 */

const HIDDEN = reason => ({ offered: false, reason });

function failureOf(error) {
  if (!(error instanceof SmartCollectionsError)) return TIER_REASONS.UNAVAILABLE;
  switch (error.code) {
    case SMART_COLLECTIONS_ERRORS.UNSUPPORTED:
      return TIER_REASONS.UNSUPPORTED;
    case SMART_COLLECTIONS_ERRORS.FORBIDDEN:
      return TIER_REASONS.FORBIDDEN;
    default:
      return TIER_REASONS.UNAVAILABLE;
  }
}

/** Remember what a failed call says about the tier, at the scope it holds for. */
function recordFailure(tenant, principal, reason) {
  if (reason === TIER_REASONS.UNSUPPORTED) {
    capabilities.set(tenant, { state: 'unsupported' }, TTL.unsupported);
  } else if (reason === TIER_REASONS.FORBIDDEN) {
    // The role is the user's, not the installation's.
    lists.set(keyFor(tenant, principal, 'list'), { forbidden: true }, TTL.forbidden);
  } else {
    capabilities.set(tenant, { state: 'unavailable' }, TTL.unavailable);
  }
}

/** The tier-wide state remembered for a tenant, as an availability, or null when unknown. */
function rememberedAvailability(tenant) {
  const known = capabilities.get(tenant);
  if (known?.state === 'unsupported') return HIDDEN(TIER_REASONS.UNSUPPORTED);
  if (known?.state === 'unavailable') {
    return { offered: false, reason: TIER_REASONS.UNAVAILABLE, unavailable: true };
  }
  return null;
}

/**
 * Whether the iFinder tier is offered to a user. The checks, cheapest first:
 * the tier policy and the iFinder configuration, a stable principal, then the
 * capability call, whose answer is remembered per installation (and per user
 * for a missing role). Never throws.
 *
 * No caller's `AbortSignal` goes into the capability call: it is shared by every
 * caller that asks while it is out (`singleFlight`), so one caller's abort would
 * fail the call for the others and mark iFinder unavailable for everyone.
 *
 * @param {Object} user - The requesting user.
 * @returns {Promise<Availability>}
 */
export async function availabilityFor(user) {
  const platform = configCache.getPlatform() || {};
  if (!iFinderTierConfigured(platform)) return HIDDEN(TIER_REASONS.NOT_OFFERED);
  // Before any iFinder call: a user whose groups do not grant iFinder never sees the tier.
  if (!mayUseIFinder(user)) return HIDDEN(TIER_REASONS.NOT_GRANTED);
  const principal = principalOf(user);
  if (!principal) return HIDDEN(TIER_REASONS.NO_PRINCIPAL);
  const tenant = tenantKey();
  // What this principal's own list already told comes first: it is current
  // data, and another user's failed call must not take it away.
  const listed = lists.get(keyFor(tenant, principal, 'list'));
  if (listed?.forbidden) return HIDDEN(TIER_REASONS.FORBIDDEN);
  if (listed) return { offered: true };
  const remembered = rememberedAvailability(tenant);
  if (remembered) return remembered;
  if (capabilities.get(tenant)?.state === 'supported') return { offered: true };
  try {
    await singleFlight(keyFor(tenant, principal, 'probe'), () => smartCollections.probe({ user }));
    capabilities.set(tenant, { state: 'supported' }, TTL.supported);
    return { offered: true };
  } catch (error) {
    const reason = failureOf(error);
    recordFailure(tenant, principal, reason);
    logger.info('The iFinder tier is not available', { component: COMPONENT, reason });
    return reason === TIER_REASONS.UNAVAILABLE
      ? { offered: false, reason, unavailable: true }
      : HIDDEN(reason);
  }
}

// --- the list ---------------------------------------------------------------------

/**
 * Handle a failed read of the collection list: remember the reason, so the
 * next callers do not ask iFinder again at once, log it, and say which
 * warnings the list answers with.
 *
 * @param {unknown} error - What `smartCollections.list` threw.
 * @param {string} tenant - {@link tenantKey}
 * @param {string} principal - {@link principalOf}
 * @returns {Object[]} `[IFINDER_UNAVAILABLE_WARNING]` when iFinder could not be
 *   reached; none when the tier is merely not for this user.
 */
function listFailureWarnings(error, tenant, principal) {
  const reason = failureOf(error);
  recordFailure(tenant, principal, reason);
  logger.info('The iFinder collections could not be listed', {
    component: COMPONENT,
    reason,
    code: error?.code
  });
  return reason === TIER_REASONS.UNAVAILABLE ? [IFINDER_UNAVAILABLE_WARNING] : [];
}

/**
 * The user's collections as read-only projects, for the list: document counts
 * only, no items. Never throws. As for {@link availabilityFor}, the shared request
 * takes no caller's signal.
 *
 * @param {Object} user
 * @returns {Promise<{offered: boolean, projects: Object[], warnings: Object[], truncated?: boolean}>}
 *   `offered`: the tier exists for this user (an empty list is a list, not a
 *   missing tier). `warnings` is non-empty when iFinder could not be asked.
 */
export async function listCollectionProjects(user) {
  const none = (offered, warnings = []) => ({ offered, projects: [], warnings });
  const platform = configCache.getPlatform() || {};
  if (!iFinderTierConfigured(platform)) return none(false);
  if (!mayUseIFinder(user)) return none(false);
  const principal = principalOf(user);
  if (!principal) return none(false);
  const tenant = tenantKey();
  const key = keyFor(tenant, principal, 'list');
  let entry = lists.get(key);
  if (!entry) {
    const remembered = rememberedAvailability(tenant);
    if (remembered) {
      return none(false, remembered.unavailable ? [IFINDER_UNAVAILABLE_WARNING] : []);
    }
    try {
      const epoch = epochOf(principalKey(tenant, principal));
      entry = await singleFlight(key, async () => {
        const result = await smartCollections.list({ user });
        // A write that finished while this was out made it stale: it answers the
        // callers that asked before the write and is not kept for the next ones.
        if (epochOf(principalKey(tenant, principal)) === epoch) lists.set(key, result, TTL.list);
        capabilities.set(tenant, { state: 'supported' }, TTL.supported);
        return result;
      });
    } catch (error) {
      return none(false, listFailureWarnings(error, tenant, principal));
    }
  }
  if (entry.forbidden) return none(false);
  const summaries = withOverlay(entry.collections, tenant, principal);
  for (const summary of summaries) {
    names.set(keyFor(tenant, principal, 'name', summary.id), summary.name || summary.id, TTL.name);
  }
  return {
    offered: true,
    // Built for this user now, from what iFinder said: never stored.
    projects: summaries.map(summary => projectOf(summary, user)),
    warnings: [],
    truncated: entry.truncated === true
  };
}

// --- one collection -----------------------------------------------------------------

/** The id an item gets: the same for the same document in the same collection, always. */
export function itemIdOf(collectionId, documentId) {
  const digest = createHash('sha256')
    .update(`${collectionId}\u0000${documentId}`)
    .digest('base64url')
    .slice(0, 22);
  return `itm_${digest}`;
}

function actorOf(user) {
  return {
    id: String(user?.id ?? ''),
    name: String(user?.name || user?.displayName || user?.username || user?.id || '')
  };
}

/**
 * A collection summary as a project, for the requesting user. The collection
 * is theirs in iFinder, which is why they are the owner here; the project is
 * read-only whoever asks (`projectPermissions` says so for every `ifc_` id).
 *
 * @param {import('../../integrations/SmartCollectionsService.js').SmartCollectionSummary} summary
 * @param {Object} user
 * @param {Object[]} [items]
 * @returns {Object}
 */
function projectOf(summary, user, items = []) {
  const owner = actorOf(user);
  return {
    id: ifinderProjectIdOf(summary.id),
    ownership: 'user',
    tier: 'ifinder',
    name: summary.name || summary.id,
    description: summary.description,
    instructions: '',
    owner,
    members: [],
    items,
    // Its documents weigh one each: the weight is the count.
    usage: { items: summary.documentCount, weight: summary.documentCount, bytes: 0 },
    source: { type: 'smart-collection', collectionId: summary.id },
    createdAt: summary.createdAt,
    createdBy: owner,
    updatedAt: summary.updatedAt,
    updatedBy: null,
    lastActivityAt: summary.updatedAt
  };
}

function itemOf(collection, documentId, title, user) {
  const at = collection.updatedAt || collection.createdAt;
  return {
    id: itemIdOf(collection.id, documentId),
    kind: 'ifinder-document',
    name: title || documentId,
    ref: { documentId },
    storage: 'link',
    pinned: false,
    status: 'ready',
    error: null,
    provenance: {
      origin: 'linked',
      by: actorOf(user),
      at,
      run: null,
      source: { site: 'iFinder' }
    },
    snapshotAt: null,
    createdAt: at,
    updatedAt: at,
    cache: { ttlSeconds: 7200 }
  };
}

/** One trimmed value of an iFinder field, which may hold a list. */
function textOf(value) {
  const first = Array.isArray(value)
    ? value.find(entry => typeof entry === 'string' && entry.trim())
    : value;
  return typeof first === 'string' ? first.trim() : '';
}

/**
 * The titles of documents, as the user may see them. One search per
 * {@link TITLE_BATCH} documents that are not cached for this principal, with
 * the user's own rights, so a document they may not see has no title (and is
 * named by its id). A document without a title is named by its file name.
 * Best effort: a failure leaves the ids as names, and is not cached.
 *
 * @param {Object} user
 * @param {string} principal
 * @param {string} tenant
 * @param {string} collectionId - Only to name the search in progress events.
 * @param {string[]} documentIds
 * @param {AbortSignal} [signal]
 * @returns {Promise<Map<string, string>>}
 */
async function titlesFor(user, principal, tenant, collectionId, documentIds, signal) {
  const found = new Map();
  const missing = [];
  for (const id of documentIds) {
    const cached = titles.get(keyFor(tenant, principal, 'title', id));
    if (cached === undefined) missing.push(id);
    else if (cached) found.set(id, cached);
  }
  // Ids go into a query, quoted and escaped as iFinder does
  // (`ifinderDocumentIdQuery`): only ids that follow the one iFinder id rule
  // are asked for, the rest keep their id as a name (such an id cannot be read
  // either). The rule, not `isValidId`: real ids carry `/`, `:`, `+` and spaces.
  const askable = missing.filter(id => isIFinderDocumentId(id));
  for (let start = 0; start < askable.length; start += TITLE_BATCH) {
    if (signal?.aborted) break;
    const batch = askable.slice(start, start + TITLE_BATCH);
    try {
      const result = await iFinderService.search({
        query: batch.map(id => ifinderDocumentIdQuery(id)).join(' OR '),
        chatId: `project-collection-${collectionId}`,
        user,
        maxResults: batch.length,
        returnFields: ['id', 'title', 'file.name'],
        returnFacets: [],
        queryLogging: false,
        signal
      });
      const answered = new Set();
      for (const hit of result?.results || []) {
        const id = hit?.id === undefined ? '' : String(hit.id);
        if (!id || !batch.includes(id)) continue;
        answered.add(id);
        // The document's title field, else its file name (#3539).
        const title = (textOf(hit.title) || textOf(hit.filename)).slice(0, 300);
        titles.set(keyFor(tenant, principal, 'title', id), title, TTL.title);
        if (title) found.set(id, title);
      }
      // Asked for and not returned: not visible to this user (or gone). Cached
      // for a short while, so opening the project again does not ask again.
      for (const id of batch) {
        if (!answered.has(id)) titles.set(keyFor(tenant, principal, 'title', id), '', TTL.title);
      }
    } catch (error) {
      logger.warn('Titles of a collection could not be fetched', {
        component: COMPONENT,
        collectionId,
        error: error?.message
      });
      break;
    }
  }
  return found;
}

/** The name a collection was last seen with by this principal, or '' when it never was. */
function lastKnownName(tenant, principal, collectionId) {
  return names.get(keyFor(tenant, principal, 'name', collectionId)) || '';
}

/**
 * One collection as a read-only project with its documents as items.
 *
 * Outcomes, none of them thrown:
 *  - `ok`: the project (`items` named with the titles the user may see);
 *  - `hidden`: the tier is not offered to this user (their groups do not grant
 *    iFinder, among other reasons), or the id is no collection;
 *  - `not-found`: no such collection, or not theirs (iFinder answers 404 for both);
 *  - `unavailable`: iFinder could not be asked; `name` is what this user last saw
 *    the collection called ('' if never), so a chat can say which one is missing.
 *
 * @param {Object} user
 * @param {string} projectId - `ifc_<uuid>`.
 * @param {{signal?: AbortSignal, titles?: boolean}} [options] - `titles: false`
 *   names the items by their ids and sends no search. `signal` goes to the title
 *   search of this caller only, never into the collection request: that one is
 *   shared by every caller that asks while it is out.
 * @returns {Promise<{status: 'ok', project: Object}|{status: 'hidden'|'not-found'}|{status: 'unavailable', name: string}>}
 */
export async function loadCollectionProject(
  user,
  projectId,
  { signal, titles: withTitles = true } = {}
) {
  const collectionId = collectionIdOf(projectId);
  if (!collectionId) return { status: 'hidden' };
  const platform = configCache.getPlatform() || {};
  if (!iFinderTierConfigured(platform)) return { status: 'hidden' };
  // Before the cache and any iFinder call: a user whose groups no longer grant
  // iFinder does not open a collection, not even one read for them earlier.
  if (!mayUseIFinder(user)) return { status: 'hidden' };
  const principal = principalOf(user);
  if (!principal) return { status: 'hidden' };
  const tenant = tenantKey();
  if (lists.get(keyFor(tenant, principal, 'list'))?.forbidden) return { status: 'hidden' };

  const key = keyFor(tenant, principal, 'collection', collectionId);
  let collection = collections.get(key);
  if (!collection) {
    const remembered = rememberedAvailability(tenant);
    if (remembered?.unavailable) {
      return { status: 'unavailable', name: lastKnownName(tenant, principal, collectionId) };
    }
    if (remembered) return { status: 'hidden' };
    try {
      const epoch = epochOf(principalKey(tenant, principal));
      collection = await singleFlight(key, async () => {
        const loaded = await smartCollections.get({ user, id: collectionId });
        if (epochOf(principalKey(tenant, principal)) === epoch) {
          collections.set(key, loaded, TTL.collection);
        }
        return loaded;
      });
    } catch (error) {
      const reason = error instanceof SmartCollectionsError ? error.code : null;
      if (reason === SMART_COLLECTIONS_ERRORS.NOT_FOUND) return { status: 'not-found' };
      if (reason === SMART_COLLECTIONS_ERRORS.FORBIDDEN) {
        recordFailure(tenant, principal, TIER_REASONS.FORBIDDEN);
        return { status: 'hidden' };
      }
      if (reason === SMART_COLLECTIONS_ERRORS.UNSUPPORTED) {
        recordFailure(tenant, principal, TIER_REASONS.UNSUPPORTED);
        return { status: 'hidden' };
      }
      recordFailure(tenant, principal, TIER_REASONS.UNAVAILABLE);
      logger.info('A collection could not be loaded', {
        component: COMPONENT,
        collectionId,
        code: reason
      });
      return { status: 'unavailable', name: lastKnownName(tenant, principal, collectionId) };
    }
  }
  return {
    status: 'ok',
    project: await buildProject(user, principal, tenant, collection, {
      signal,
      titles: withTitles
    })
  };
}

/**
 * A loaded collection as a project for its owner, its documents named with the
 * titles the user may see.
 */
async function buildProject(user, principal, tenant, collection, { signal, titles: withTitles }) {
  names.set(
    keyFor(tenant, principal, 'name', collection.id),
    collection.name || collection.id,
    TTL.name
  );
  const named = withTitles
    ? await titlesFor(user, principal, tenant, collection.id, collection.documentIds, signal)
    : new Map();
  const items = collection.documentIds.map(id => itemOf(collection, id, named.get(id), user));
  return projectOf(collection, user, items);
}

/**
 * A collection that was just read from iFinder (by a write) as the project the
 * caller sees, without asking for it again. `null` for a caller with no principal.
 *
 * @param {Object} user
 * @param {import('../../integrations/SmartCollectionsService.js').SmartCollection} collection
 * @returns {Promise<Object|null>}
 */
export async function projectOfCollection(user, collection) {
  const principal = principalOf(user);
  if (!principal) return null;
  return buildProject(user, principal, tenantKey(), collection, { titles: true });
}

export { tenantKey };

export default {
  availabilityFor,
  listCollectionProjects,
  loadCollectionProject,
  noteCollectionWritten,
  projectOfCollection,
  principalOf
};
