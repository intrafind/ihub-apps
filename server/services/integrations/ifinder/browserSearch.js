// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The document search of the iFinder project browser (E3,
 * `POST /api/integrations/ifinder/documents/_search`; plan 4.2–4.5, 4.7,
 * backend.md 1.3–1.6, slice S3b). The route runs it through
 * `runIFinderRequest`, which adds the interactive deadline, the abort on a
 * closed connection, the error mapping and the metrics.
 *
 * What one search does, in this order:
 *
 * 1. checks the body (`ifinderSearchBodySchema`, strict) and, against the
 *    search profile's facets (E2, fallback set included), its filters
 *    (`resolveSearchFilters`): every issue at once, `400 VALIDATION_FAILED`;
 * 2. resolves the profile: the one named, or the user's default, and only one
 *    of the user's own list (`iFinderScopes.listScopes`), else
 *    `403 INTEGRATION_SCOPE_NOT_ALLOWED`, as E2;
 * 3. reads the cursor, which must belong to this search of this user, else
 *    `400 INVALID_CURSOR` (`searchCursor.js`);
 * 4. with a `projectId`, checks that the caller may use the project
 *    (`mayUseProject`, as `projectAccessRequired('use')`), else
 *    `404 NOT_FOUND` for the whole request and no mark at all (control C17);
 * 5. asks `iFinderService.search` as the user, with the compiled filters
 *    (never a raw string, `filterCompiler.js`), the sort order and the
 *    offset; facet counts only on page 1, only for the profile's terms facets
 *    (at most ten), and not when the request says `facets: false`;
 * 6. answers the hits as `hitView.toHitView` builds them (text snippets, no
 *    iFinder HTML, no other field), each marked `inProject` when its document
 *    is already in the project, matched by document id whatever its profile.
 *
 * Paging: `limit` defaults to 20 and is cut to 50; no page reaches past
 * {@link MAX_SEARCH_OFFSET} hits. The page that ends there has no
 * `nextCursor` and `truncated: true` when iFinder has more.
 *
 * An empty `q` browses the profile: iFinder is asked for `*`, newest first
 * unless the request names another order.
 *
 * A body with `documentIds` restores a stored selection instead (plan 4.2,
 * security C35, {@link restoreDocuments}): steps 1, 2 and 4 as above, then one
 * `_id:(…)` lookup per {@link RESTORE_BATCH_SIZE} ids as the caller, and the
 * hits in the order of `documentIds`. Ids iFinder does not return are left
 * out; the answer does not say which.
 *
 * Nothing about the search goes on a log line, a span or a metric here: no
 * query, filter or facet value, profile, document or project id, title or
 * user. The query reaches iFinder in the body of a POST, never in a URL, and
 * iFinder's query log is left as `iFinderService.search` sets it (backend.md Q8).
 *
 * @module services/integrations/ifinder/browserSearch
 */
import iFinderService from '../iFinderService.js';
import { profileRefusal, resolveBrowserProfile } from './browserProfile.js';
import { interactiveTimeoutMs } from '../ifinderConfig.js';
import { getProfileConfig } from './profileConfig.js';
import {
  compileSearchFilters,
  compileSort,
  quotePhrase,
  resolveSearchFilters
} from './filterCompiler.js';
import { fromFailure, isIFinderFailure, toServiceError } from './IFinderError.js';
import { MAX_HIT_LABEL_LENGTH, displayTextOf, toHitView } from './hitView.js';
import { MAX_SEARCH_OFFSET, decodeCursor, encodeCursor, searchHash } from './searchCursor.js';
import { mayUseProject } from '../../projects/projectAccess.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { zodIssueCode } from '../../../utils/errorResponse.js';
import {
  IFINDER_DEFAULT_PAGE_SIZE,
  IFINDER_MAX_PAGE_SIZE,
  ifinderProfileIdSchema,
  ifinderSearchBodySchema,
  isIFinderFilterValue,
  isRestoreBody,
  restoreConflicts
} from '../../../validators/ifinderBrowserSchema.js';

/**
 * Most ids one restore lookup names (plan G12, backend.md 2.3 step 2a: one
 * `_id:(…)` search per ≤ 50 ids). A restore of 200 ids makes four calls.
 */
export const RESTORE_BATCH_SIZE = 50;

/**
 * Most hits one restore lookup asks for: twice the ids it names, at most the
 * service's page cap of 100. iFinder can answer one document more than once
 * (one hit per indexed copy); asked for exactly as many hits as ids, a
 * duplicate would take the place of an id asked for, which would then not be
 * restored. The duplicates are dropped after the answer.
 *
 * @param {number} ids - The ids of the lookup.
 * @returns {number}
 */
export function restoreLookupSize(ids) {
  return Math.min(ids * 2, 100);
}

/** Most facets one page carries (plan 4.5). */
export const MAX_SEARCH_FACETS = 10;

/** Most values of one facet block (plan 4.5: facet sizes at most 1000). */
export const MAX_FACET_BLOCK_VALUES = 1000;

/** What iFinder is asked for when the user browses without a query. */
export const BROWSE_QUERY = '*';

/** The order of a search without a query, unless the request names one. */
export const BROWSE_SORT = '-modificationDate';

/** The order of a search with a query, unless the request names one. */
export const QUERY_SORT = 'relevance';

/**
 * The document fields a search asks iFinder for: those `toHitView` reads, and
 * no other (the service's default list would bring two dozen more).
 */
export const BROWSER_RETURN_FIELDS = Object.freeze([
  'id',
  'title',
  'file.name',
  'file.size',
  'mediaType',
  'modificationDate',
  'creators',
  'sourceName',
  'navigationTree',
  'sourceLocations.label',
  'accessInfo.deepLink',
  'url'
]);

/**
 * Only checked for presence by `iFinderService` (`validateCommon`); with
 * `progress: false` no event is emitted under it.
 */
const BROWSER_CHAT_ID = 'ifinder-browser';

/** The message of a refused body; the `errors[]` entries say what and where. */
const INVALID_BODY_MESSAGE = 'The search request is not valid';

/** The message of an unknown or unusable project: the same for both (control C17). */
const PROJECT_NOT_FOUND_MESSAGE = 'Project not found';

/**
 * A failure of an iFinder call of E3 as the route should answer it: iFinder
 * refusing the profile (403 or 404 on the search, which `toServiceError` maps
 * to `INTEGRATION_SCOPE_NOT_ALLOWED`) becomes the same refusal as iHub's own
 * profile check, with `details.available` from the caller's list (plan 4.4:
 * "Profile not in the caller's list, or iFinder refuses it"). Any other
 * failure is passed on as it is, for the route to map.
 *
 * @param {unknown} error - What `iFinderService.search` rejected with.
 * @param {{scopes: Array<{id: string}>}} listing - The caller's profile list.
 * @returns {unknown}
 */
function withAvailableProfiles(error, listing) {
  if (error instanceof ServiceError || !isIFinderFailure(error)) return error;
  const mapped = toServiceError(error, { target: 'profile' });
  if (mapped.code !== 'INTEGRATION_SCOPE_NOT_ALLOWED') return error;
  return profileRefusal(listing, { message: mapped.message, cause: error });
}

/**
 * One search of iFinder as E3 asks it, with iFinder's refusal of the profile
 * answered as {@link withAvailableProfiles} says.
 *
 * @param {Object} params - `iFinderService.search` parameters.
 * @param {Object} listing - The caller's profile list.
 * @returns {Promise<Object>}
 */
async function searchIFinder(params, listing) {
  try {
    return await iFinderService.search(params);
  } catch (error) {
    throw withAvailableProfiles(error, listing);
  }
}

/**
 * The issues of a refused body, in the form `ServiceError` turns into
 * `errors[]`: the path becomes the pointer, the code is the one the schema
 * set or Zod's own, the message is iHub's or Zod's, which never repeat a value.
 *
 * @param {import('zod').ZodError} error
 * @returns {Array<{path: Array<string|number>, code: string, message: string}>}
 */
function bodyIssues(error) {
  return error.issues.map(issue => ({
    path: issue.path,
    code: zodIssueCode(issue),
    message: typeof issue.message === 'string' && issue.message ? issue.message : 'Invalid value'
  }));
}

/**
 * The profile a search runs in ({@link resolveBrowserProfile}, as E2) and,
 * for a search, its browser configuration. A restore reads no configuration:
 * it takes no filters to judge and asks for no facets.
 *
 * @param {Object} params
 * @param {Object} params.user
 * @param {string|undefined} params.requested - The body's `profileId`.
 * @param {string|undefined} params.lang
 * @param {boolean} params.restore - Whether the body restores a selection.
 * @param {AbortSignal} params.signal
 * @returns {Promise<{profile: {id: string, name: string}, listing: Object, config: Object|null}>}
 * @throws {ServiceError} `INTEGRATION_SCOPE_NOT_ALLOWED` (403) with `details.available`.
 */
async function resolveProfile({ user, requested, lang, restore, signal }) {
  const { profile, listing } = await resolveBrowserProfile({ user, requested, signal });
  if (restore) return { profile, listing, config: null };
  const config = await getProfileConfig({
    user,
    profile,
    listing,
    lang,
    signal,
    timeout: interactiveTimeoutMs(),
    // E2 counts a fallback; a search reads the same configuration on every page.
    countFallback: false
  });
  return { profile, listing, config };
}

/**
 * Checks the body and its filters against the profile, every issue at once,
 * and resolves the profile. The filters can only be judged against a profile:
 * with a `profileId` that is no profile id, the body's own issues are
 * answered alone. When the body has issues and the profile cannot be read
 * (refused, iFinder down), the body's issues are answered, not iFinder's.
 *
 * @param {Object} params
 * @param {Object} params.user
 * @param {unknown} params.body
 * @param {AbortSignal} params.signal
 * @returns {Promise<{data: Object, profile: Object, listing: Object, config: Object|null, resolved: Array<Object>}>}
 * @throws {ServiceError} `VALIDATION_FAILED` (400) with one `errors[]` entry per issue,
 *   the members a restore does not take (`restoreConflicts`) among them.
 */
async function checkRequest({ user, body, signal }) {
  const parsed = ifinderSearchBodySchema.safeParse(body);
  const restore = isRestoreBody(body);
  const conflicts = restoreConflicts(body);
  // A member a restore does not take is one issue, `NOT_WITH_DOCUMENT_IDS`:
  // what the schema thinks of its value (`sort: null` is no sort order) does
  // not matter, since it may not be there at all.
  const conflicting = new Set(conflicts.map(conflict => conflict.path[0]));
  const issues = (parsed.success ? [] : bodyIssues(parsed.error)).filter(
    issue => !conflicting.has(issue.path[0])
  );
  issues.push(...conflicts);
  const raw = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const requested = parsed.success ? parsed.data.profileId : raw.profileId;
  const profileUsable =
    requested === undefined || ifinderProfileIdSchema.safeParse(requested).success;

  let context = null;
  if (profileUsable) {
    const lang = parsed.success ? parsed.data.lang : undefined;
    try {
      context = await resolveProfile({ user, requested, lang, restore, signal });
    } catch (error) {
      if (issues.length === 0 || signal?.aborted) throw error;
    }
  }
  // A restore takes no filters (`restoreConflicts`): none to judge against the profile.
  const filters =
    context && !restore
      ? resolveSearchFilters(raw.filters, { facets: context.config.facets })
      : { issues: [], resolved: [] };
  issues.push(...filters.issues);
  if (issues.length > 0) {
    throw new ServiceError('VALIDATION_FAILED', INVALID_BODY_MESSAGE, { details: issues });
  }
  return { data: parsed.data, ...context, resolved: filters.resolved };
}

/**
 * The document ids of the project's iFinder documents, with their item ids.
 *
 * @param {Object} project
 * @returns {Map<string, string>} document id → item id
 */
function documentItemsOf(project) {
  const byDocument = new Map();
  for (const item of Array.isArray(project?.items) ? project.items : []) {
    const documentId = item?.kind === 'ifinder-document' ? item.ref?.documentId : undefined;
    if (
      typeof documentId === 'string' &&
      typeof item.id === 'string' &&
      !byDocument.has(documentId)
    ) {
      byDocument.set(documentId, item.id);
    }
  }
  return byDocument;
}

/**
 * The project's iFinder documents when the request names a project the caller
 * may use; nothing when it names none.
 *
 * @param {Object} user
 * @param {string|undefined} projectId
 * @param {AbortSignal} signal
 * @returns {Promise<Map<string, string>|null>}
 * @throws {ServiceError} `NOT_FOUND` (404) for a project that does not exist or
 *   that the caller may not use: one answer for both.
 */
async function projectDocuments(user, projectId, signal) {
  if (projectId === undefined) return null;
  const usable = await mayUseProject(user, projectId, 'use', { signal });
  if (!usable) throw new ServiceError('NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
  return documentItemsOf(usable.project);
}

/** A facet value as text, or `null` for one that is none. */
function facetValueText(value) {
  if (typeof value === 'string') return value.trim() ? value : null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** A facet count: a whole number of at least 0, else 0. */
function facetCount(count) {
  const number = typeof count === 'string' && /^\d+$/.test(count) ? Number(count) : count;
  return Number.isSafeInteger(number) && number >= 0 ? number : 0;
}

/**
 * The facet blocks of page 1 (backend.md 1.3 "Facet block"): one per terms
 * facet of the profile that iFinder answered with at least one value, in the
 * profile's order, labelled as E2 labels it. A value's `label` is display text
 * (`displayTextOf`); its `value` is iFinder's, and a value a filter would
 * refuse (`isIFinderFilterValue`) is left out. A value is `selected` when a
 * value filter of the request (not an excluding one) names it. iFinder's
 * facet answer is the public API's `FacetsResult`
 * (`{ results: [{ id, type, has_more, values: [{ value, count }] }] }`).
 *
 * @param {unknown} answer - `iFinderService.search(...).facets`.
 * @param {Array<{id: string, label: string, kind: string}>} asked - The facets asked for.
 * @param {Array<Object>} resolved - The request's resolved filters.
 * @returns {Array<Object>}
 */
function facetBlocks(answer, asked, resolved) {
  const results = Array.isArray(answer?.results) ? answer.results : [];
  return asked.flatMap(facet => {
    const found = results.find(result => result?.id === facet.id);
    const selected = new Set(
      resolved
        .filter(entry => entry.field === facet.id && entry.shape === 'values')
        .filter(entry => !entry.filter.exclude)
        .flatMap(entry => entry.filter.values)
    );
    const values = (Array.isArray(found?.values) ? found.values : [])
      .map(entry => ({ value: facetValueText(entry?.value), count: facetCount(entry?.count) }))
      // `value` stays as iFinder sent it, for the round trip into a filter; a
      // value the filter would refuse (a zero-width or bidi character, more
      // than 500 characters) cannot be picked, so it is not offered.
      .filter(entry => entry.value !== null && isIFinderFilterValue(entry.value))
      .slice(0, MAX_FACET_BLOCK_VALUES)
      .map(({ value, count }) => ({
        value,
        label: displayTextOf(value, MAX_HIT_LABEL_LENGTH) ?? value,
        count,
        selected: selected.has(value)
      }));
    if (values.length === 0) return [];
    return [
      {
        id: facet.id,
        label: facet.label,
        kind: facet.kind,
        values,
        // Passed on as iFinder says it, but iFinder compares the number of
        // values with the hit page size, not the facet size (iFinder
        // `ifinder/webapp/app/src/main/java/com/intrafind/ifinder/publicapi/
        // SearchController.java:42-65`: `new Facet(facetId, TERMS, facetTerms.size() > size)`):
        // with ten values and 20 hits a page it reads false while more values
        // exist. Do not build "show more" on it (traceability note, known limitations).
        hasMore: found.has_more === true
      }
    ];
  });
}

/**
 * The `_id:(…)` query of one restore lookup: each id as one quoted phrase
 * (`quotePhrase`, the filter compiler's quoting), never a raw string. The ids
 * have passed the one document id rule, so they hold no quote, backslash,
 * parenthesis, `|` or whitespace; the quoting is the second line of defence.
 *
 * @param {string[]} ids - At most {@link RESTORE_BATCH_SIZE}.
 * @returns {string}
 *
 * @example
 * restoreQuery(['sharepoint:8798f082', 'fs:a/b']); // '_id:("sharepoint:8798f082" OR "fs:a/b")'
 */
export function restoreQuery(ids) {
  return `_id:(${ids.map(id => quotePhrase(id)).join(' OR ')})`;
}

/**
 * Look up a stored selection again as `user` (plan 4.2 `documentIds`,
 * frontend.md "Restore", security C35): one `_id:(…)` search per
 * {@link RESTORE_BATCH_SIZE} ids, one after another, each under the request's
 * signal (the interactive deadline and the client's disconnect), in the
 * request's profile. iFinder searches as the caller, so it returns only what
 * the caller may open now; the titles come from that answer, never from
 * storage.
 *
 * The answer keeps the order of `ids`. An id iFinder does not return (gone, or
 * no longer readable) is simply absent, and nothing says which: the client
 * counts what is missing. A hit whose id was not asked for is dropped. No
 * cursor, no facets, never truncated; `total` is the number of items.
 *
 * The lookups ask for no query logging (`queryLogging: false`), as the title
 * and existence checks of project items do: a restore is no search the user
 * typed. Note that `iFinderService.search` leaves the `query_logging`
 * parameter out for `false`, and iFinder logs by default when it is absent
 * (iFinder `publicapi/SearchController.java:188`, `openapi.yaml:1676`): until
 * the service sends `disable`, iFinder still logs these lookups.
 *
 * @param {Object} params
 * @param {Object} params.user
 * @param {{id: string}} params.profile - The resolved search profile.
 * @param {Object} params.listing - The caller's profile list, for iFinder's refusal of the profile.
 * @param {string[]} params.ids - The checked, distinct `documentIds`.
 * @param {Map<string, string>|null} params.inProject - document id → item id.
 * @param {AbortSignal} params.signal
 * @returns {Promise<{body: Object, outcome: 'ok'|'empty'}>}
 * @throws Any failure of iFinder as it comes, for the route to map; a later
 *   batch is not asked once one failed or the signal fired.
 */
async function restoreDocuments({ user, profile, listing, ids, inProject, signal }) {
  const found = new Map();
  for (let start = 0; start < ids.length; start += RESTORE_BATCH_SIZE) {
    // Not `throwIfAborted()`: its bare `AbortError`/`TimeoutError` carries no
    // iFinder facts, and the route would answer it as iHub's own fault (500,
    // outcome `other`). Mapped as the iFinder call itself maps a fired signal:
    // a deadline is `timeout` (504), a client that left `aborted`.
    if (signal?.aborted) throw fromFailure('search', signal.reason, signal);
    const batch = ids.slice(start, start + RESTORE_BATCH_SIZE);
    const asked = new Set(batch);
    const results = await searchIFinder(
      {
        query: restoreQuery(batch),
        chatId: BROWSER_CHAT_ID,
        user,
        maxResults: restoreLookupSize(batch.length),
        from: 0,
        searchProfile: profile.id,
        returnFields: [...BROWSER_RETURN_FIELDS],
        returnFacets: [],
        queryLogging: false,
        signal,
        progress: false
      },
      listing
    );
    for (const hit of (Array.isArray(results?.results) ? results.results : []).map(toHitView)) {
      if (hit && asked.has(hit.documentId) && !found.has(hit.documentId)) {
        found.set(hit.documentId, hit);
      }
    }
  }
  const items = ids
    .filter(id => found.has(id))
    .map(id => {
      const hit = found.get(id);
      const itemId = inProject?.get(id);
      return itemId ? { ...hit, inProject: { itemId } } : hit;
    });
  return {
    body: {
      items,
      nextCursor: null,
      total: items.length,
      truncated: false,
      facets: null,
      profileId: profile.id
    },
    outcome: items.length === 0 ? 'empty' : 'ok'
  };
}

/**
 * Run one document search of the browser as `user`.
 *
 * @param {Object} params
 * @param {Object} params.user - The signed-in user (`req.user`).
 * @param {unknown} params.body - The request body (E3, plan 4.2); with
 *   `documentIds` a restore of a stored selection ({@link restoreDocuments}).
 * @param {AbortSignal} params.signal - Fires when the client leaves or the interactive deadline runs out.
 * @returns {Promise<{body: Object, outcome: 'ok'|'empty'}>} `body` is E3's answer
 *   (`{ items, nextCursor, total, truncated, facets, profileId }`); `outcome`
 *   is `empty` when the page has no hit.
 * @throws {ServiceError} `VALIDATION_FAILED`, `INVALID_CURSOR`,
 *   `INTEGRATION_SCOPE_NOT_ALLOWED` (iHub's check, or iFinder refusing the
 *   profile; `details.available` either way), `NOT_FOUND`; any other failure
 *   of iFinder as it comes (an `IFinderError`), for the route to map.
 *
 * @example
 * const { body } = await searchDocuments({
 *   user: req.user,
 *   body: { profileId: 'contracts', q: 'rahmenvertrag', limit: 20 },
 *   signal
 * });
 * body.items[0]; // { documentId, title, fileType: 'pdf', snippets: [[…]], … }
 */
export async function searchDocuments({ user, body, signal }) {
  const { data, profile, listing, config, resolved } = await checkRequest({ user, body, signal });
  if (data.documentIds !== undefined) {
    const inProject = await projectDocuments(user, data.projectId, signal);
    return restoreDocuments({ user, profile, listing, ids: data.documentIds, inProject, signal });
  }
  const q = data.q ?? '';
  const sort = data.sort ?? (q ? QUERY_SORT : BROWSE_SORT);
  const hash = searchHash({
    profileId: profile.id,
    q,
    filters: resolved.map(entry => entry.filter),
    sort,
    userId: user.id
  });
  const cursor = data.cursor ?? null;
  const offset = cursor === null ? 0 : decodeCursor(cursor, hash);
  const limit = Math.min(
    data.limit ?? IFINDER_DEFAULT_PAGE_SIZE,
    IFINDER_MAX_PAGE_SIZE,
    MAX_SEARCH_OFFSET - offset
  );
  const inProject = await projectDocuments(user, data.projectId, signal);

  const withFacets = cursor === null && data.facets !== false;
  const asked = withFacets
    ? config.facets.filter(facet => facet.kind === 'terms').slice(0, MAX_SEARCH_FACETS)
    : [];
  const results = await searchIFinder(
    {
      query: q || BROWSE_QUERY,
      chatId: BROWSER_CHAT_ID,
      user,
      maxResults: limit,
      from: offset,
      searchProfile: profile.id,
      returnFields: [...BROWSER_RETURN_FIELDS],
      // `[]` asks for no facets at all (the service's default list would be sent otherwise).
      returnFacets: asked.map(facet => facet.id),
      sort: compileSort(sort),
      filter: compileSearchFilters(data.filters, { facets: config.facets }),
      signal,
      progress: false
    },
    listing
  );

  const hits = (Array.isArray(results?.results) ? results.results : []).slice(0, limit);
  const items = hits
    .map(toHitView)
    .filter(Boolean)
    .map(hit => {
      const itemId = inProject?.get(hit.documentId);
      return itemId ? { ...hit, inProject: { itemId } } : hit;
    });
  const total = Number.isSafeInteger(results?.totalFound) ? results.totalFound : items.length;
  // The next page starts behind every hit iFinder returned, not behind the
  // ones kept: a hit without a document id is dropped from `items`, and
  // counting only the kept ones would repeat the last hit on the next page.
  const end = offset + hits.length;
  const reachable = Math.min(total, MAX_SEARCH_OFFSET);
  return {
    body: {
      items,
      nextCursor: hits.length > 0 && end < reachable ? encodeCursor(end, hash) : null,
      total,
      truncated: total > MAX_SEARCH_OFFSET && end >= MAX_SEARCH_OFFSET,
      facets: withFacets ? facetBlocks(results?.facets, asked, resolved) : null,
      profileId: profile.id
    },
    outcome: items.length === 0 ? 'empty' : 'ok'
  };
}
