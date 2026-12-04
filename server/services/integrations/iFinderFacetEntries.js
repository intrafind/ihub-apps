// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The children of one folder of a folder (tree) facet, read from iFinder's
 * internal searchbar API (`getfacetentries`; implementation plan 4.7 and
 * 5.2 "S4b Folder children", backend.md 1.9). E4 (`browserFacets.js`) asks
 * here for a facet of kind `tree`; iFinder's public facet endpoint, which
 * E4 uses for a terms facet, has no folder levels.
 *
 * ## The call (read from the iFinder source)
 *
 * `GET {baseUrl}/internal-api/v2/search?action=getfacetentries&…`, as the
 * user (`iFinderTokenProvider`), through `throttledFetch` → `httpFetch`
 * (SSL whitelist, proxy, outbound metrics), under the caller's signal.
 *
 * - GET with a query string only: the servlet reads a body for `action`
 *   alone (`SearchbarInternalAPIServlet.java:99-107, 130-141`,
 *   `SearchbarServletRequest.java:33-80`), so a parameter in a body is lost.
 *   The parameters therefore travel in the URL, and the URL is never logged
 *   (`httpConfig.js` `hostForLog`, control C5) nor put on a span with its
 *   query (`spanRedaction.js`).
 * - The action is `FacetsMoreAction` (`SearchbarInternalAPIServlet.java:57`,
 *   `FacetsMoreAction.java:19-39`). Its facet comes from `sName`, its folder
 *   from `sPath` (levels joined by U+001F; blank is the root), its filters
 *   from every parameter whose name starts with `sFilter`
 *   (`FacetsConfiguration.java:51-97`, `ParameterHelper.java:137-176`).
 * - Never sent: `sFilter` (iFinder puts it raw into the engine query,
 *   `FacetsConfiguration.java:292-301`), `sSimDocId`, `start` and `limit`
 *   (iFinder answers at most the profile's `maxcount` values,
 *   `FacetsMoreAction.java:19-39`, `FacetHitsHandler.java:261-276`).
 * - `profileId` is the Base64 of the profile id (`Users.java:136-143`), and
 *   `searchprofile.applications` names the application the profile list
 *   was read for, as `getconfiguration` does (`Users.java:99-134`).
 *
 * ## The answer
 *
 * `{ results: [{ facetname, hierarchical, hasMore, facets: [{ term, count }] }],
 * systemData }` (`FacetHitsHandler.java:121-142, 218-245`; `BasicResult`).
 * `count` is a string. For a folder facet `term` is the last level only
 * (`Facet.removeNodesFromValue`, `FacetHitsHandler.java:334-343`). Date
 * facets add blocks of their own (`FacetHitsHandler.java:151-166`). A level
 * without children is `results: []` (`FacetHitsHandlerTest.java:213-219,
 * 254-275`). {@link parseFacetEntries} reads exactly this, and anything else
 * is a `shape` error.
 *
 * `hasMore` is not read: iFinder sets it only when the facet's own filter is
 * active (`FacetHitsHandler.java:84-94`), and the padding that would set it
 * otherwise is sliced away before. Whether a level is complete is decided by
 * {@link isLevelComplete}.
 *
 * ## Failures
 *
 * The folder view is optional: what says it cannot work at all is answered
 * `502 IFINDER_FACET_UNAVAILABLE` with a `details.reason`, and the browser
 * hides the folder facet ({@link facetEntriesFailure}):
 *
 * | iFinder                                          | `reason`      |
 * | ------------------------------------------------ | ------------- |
 * | an answer {@link parseFacetEntries} cannot read  | `unreadable`  |
 * | 403 (`IllegalAccessError`, `…Servlet.java:79-89`) | `forbidden`  |
 * | 404, or 400 "Invalid action [x]!" (an iFinder without the action, `SearchbarRequestType.java:21-29`, `ServletResponseUtil.java:34-54`) | `unsupported` |
 *
 * Every other failure (429, 5xx, a timeout, the caller leaving, TLS, network,
 * another 400) is an `IFinderError` for the route's one mapping
 * (`toServiceError` through `runIFinderRequest`). No message, detail or log
 * line holds the folder path, a filter value, the query or iFinder's text
 * (control C27); iFinder's error body is read only to tell "Invalid action"
 * apart, and dropped.
 *
 * ## Whether the folder view works (E1 `capabilities.tree`)
 *
 * {@link isTreeAvailable} reports the last outcome per iFinder installation
 * (base URL, never a user): `false` for {@link TREE_UNAVAILABLE_MS} after an
 * answer that made the folder facet unavailable, `true` otherwise and
 * before the first call. In memory only, at most
 * {@link MAX_TRACKED_INSTALLATIONS} installations, dropped when the
 * configuration is reloaded.
 *
 * @module services/integrations/iFinderFacetEntries
 */
import { throttledFetch } from '../../requestThrottler.js';
import iFinderTokenProvider from './iFinderTokenProvider.js';
import iFinderSearchProfiles, { CONFIGURATION_PATH } from './iFinderSearchProfiles.js';
import { IFinderError, fromFailure, fromResponse } from './ifinder/IFinderError.js';
import { FOLDER_LEVEL_SEPARATOR, toSFilters } from './ifinder/filterCompiler.js';
import { MAX_HIT_LABEL_LENGTH, displayTextOf } from './ifinder/hitView.js';
import { isIFinderFilterValue } from '../../validators/ifinderBrowserSchema.js';
import { ServiceError } from '../../utils/ServiceError.js';

/** The action of iFinder's internal searchbar API that lists the children of a folder. */
export const FACET_ENTRIES_ACTION = 'getfacetentries';

/** The application a profile list is read for when the installation names none. */
const DEFAULT_APPLICATION = 'ifinder';

/** The operation an `IFinderError` of this call names. */
const OPERATION = 'facet_entries';

/** The throttle bucket; its `iFinder` prefix counts it as dependency `ifinder`. */
const THROTTLE_ID = 'iFinderFacetEntries';

/** The deepest folder path E4 takes, in levels (plan 4.2). */
export const MAX_TREE_DEPTH = 32;

/** The longest folder level E4 sends or answers, in code points (control C24). */
export const MAX_TREE_LEVEL_LENGTH = 256;

/** How long the folder view stays hidden after iFinder could not list a folder (plan 4.7). */
export const TREE_UNAVAILABLE_MS = 10 * 60 * 1000;

/** How many iFinder installations {@link isTreeAvailable} remembers at most. */
export const MAX_TRACKED_INSTALLATIONS = 16;

/** The message of every `IFINDER_FACET_UNAVAILABLE`: iHub's text, never iFinder's. */
export const FOLDER_UNAVAILABLE_MESSAGE = 'The folder view of iFinder is not available.';

/** iFinder's message for an action it does not know (`SearchbarRequestType.java:21-29`). */
const UNKNOWN_ACTION_MESSAGE = /^Invalid action \[/;

/** How much of an error body is read to find {@link UNKNOWN_ACTION_MESSAGE}. */
const MAX_ERROR_BODY_CHARS = 2000;

/** A count as iFinder writes it: a string of digits (`Facet.toMap`). */
const COUNT = /^\d+$/;

/**
 * One child of a folder, as E4 answers it (plan 4.3 E4, the S6a contract
 * fixtures `tree-*.json`): the child's own level, never the path. The client
 * builds the child's path as `[...node, value]`.
 *
 * @typedef {Object} FolderChild
 * @property {string} value - The child's level, as iFinder sent it; sent back as the last level of a `node`.
 * @property {string} label - The level as the browser shows it ({@link displayTextOf}).
 * @property {number} count - The documents in the child and below it.
 * @property {false} [hasChildren] - Only `false`, for a child at {@link MAX_TREE_DEPTH}:
 *   iFinder does not say whether a folder has children.
 */

/**
 * The query parameters of a `getfacetentries` call, built with
 * `URLSearchParams` only. Every name and the facet come from the server: the
 * facet and the folder facets from the profile's configuration, the profile
 * id from the profile the user may use, the application from the
 * installation. The user's input is only `node`, the query and the filters,
 * each already checked.
 *
 * @param {Object} params
 * @param {string} params.application - `searchprofile.applications`.
 * @param {string} params.profileId - The profile id; sent as its Base64.
 * @param {string} params.facet - The folder facet's id (`sName`).
 * @param {string[]} params.treeFacets - The ids of the profile's folder facets (`hierarchicalFacets`).
 * @param {string[]} params.node - The folder; `[]` is the root.
 * @param {string} params.query - `sSearchTerm`; `*` for every document.
 * @param {string} params.language - `appLanguage`, e.g. `de`.
 * @param {Array<[string, string]>} params.filters - The `sFilter<N>` pairs ({@link toSFilters}).
 * @returns {URLSearchParams}
 *
 * @example
 * facetEntriesParameters({
 *   application: 'ifinder', profileId: 'contracts', facet: 'navigationTree',
 *   treeFacets: ['navigationTree'], node: ['Wiki', 'PSO'], query: '*', language: 'de',
 *   filters: [['sFilter0', '++application.keyword|[PDF]']]
 * }).toString();
 * // 'action=getfacetentries&searchprofile.applications=ifinder&profileId=Y29udHJhY3Rz
 * //  &sName=navigationTree&hierarchicalFacets=navigationTree&sPath=Wiki%1FPSO
 * //  &sSearchTerm=*&appLanguage=de&sFilter0=%2B%2Bapplication.keyword%7C%5BPDF%5D'
 */
export function facetEntriesParameters({
  application,
  profileId,
  facet,
  treeFacets,
  node,
  query,
  language,
  filters
}) {
  const parameters = new URLSearchParams({
    action: FACET_ENTRIES_ACTION,
    'searchprofile.applications': application || DEFAULT_APPLICATION,
    profileId: Buffer.from(profileId, 'utf8').toString('base64'),
    sName: facet,
    hierarchicalFacets: treeFacets.join(FOLDER_LEVEL_SEPARATOR),
    sPath: node.join(FOLDER_LEVEL_SEPARATOR),
    sSearchTerm: query,
    appLanguage: language
  });
  for (const [name, value] of filters) parameters.append(name, value);
  return parameters;
}

/** A `shape` error: iFinder answered something this module does not read. */
function shapeError(message) {
  return new IFinderError(`iFinder ${OPERATION} answered ${message}`, {
    kind: 'shape',
    operation: OPERATION
  });
}

/** Whether a value is an object and not a list. */
function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Whether a child's level can be shown and sent back as a level of `node`:
 * visible text, at most {@link MAX_TREE_LEVEL_LENGTH} code points, and no
 * character a filter refuses ({@link isIFinderFilterValue}).
 *
 * @param {string} term
 * @returns {boolean}
 */
function isUsableLevel(term) {
  return (
    term.trim() !== '' &&
    isIFinderFilterValue(term) &&
    Array.from(term).length <= MAX_TREE_LEVEL_LENGTH &&
    displayTextOf(term, MAX_HIT_LABEL_LENGTH) !== null
  );
}

/**
 * Reads iFinder's `getfacetentries` answer for one folder: the children of
 * `node` in the facet's block, most frequent first as iFinder sent them.
 * Fails closed: anything but the shape below throws a `shape`
 * `IFinderError`, and no other block is ever read in place of the facet's.
 *
 * - `results` is a list of objects with a string `facetname` each;
 * - no block of the facet (`results: []`, or date blocks only): no children;
 * - the facet's block (the first with its `facetname`) has
 *   `hierarchical: true`, a boolean `hasMore` (not read) and a list `facets`
 *   of objects with a string `term` without U+001F (a term is one level) and
 *   a `count` of digits that is a safe integer;
 * - a child whose level cannot be shown or sent back as a level
 *   ({@link isUsableLevel}: blank, a control or format character, longer than
 *   {@link MAX_TREE_LEVEL_LENGTH}) is left out and counted in `dropped`.
 *
 * @param {unknown} payload - The parsed JSON body.
 * @param {Object} options
 * @param {string} options.facet - The folder facet's id.
 * @param {string[]} [options.node=[]] - The folder asked for.
 * @returns {{items: FolderChild[], dropped: number}}
 * @throws {IFinderError} `kind: 'shape'` for any other answer.
 *
 * @example
 * parseFacetEntries(
 *   { results: [{ facetname: 'navigationTree', hierarchical: true, hasMore: false,
 *     facets: [{ term: 'PSO', count: '30' }] }] },
 *   { facet: 'navigationTree', node: ['Wiki'] }
 * );
 * // → { items: [{ value: 'PSO', label: 'PSO', count: 30 }], dropped: 0 }
 */
export function parseFacetEntries(payload, { facet, node = [] }) {
  if (!isRecord(payload) || !Array.isArray(payload.results)) {
    throw shapeError('without a results list');
  }
  if (!payload.results.every(block => isRecord(block) && typeof block.facetname === 'string')) {
    throw shapeError('a block without a facet name');
  }
  const block = payload.results.find(candidate => candidate.facetname === facet);
  if (!block) return { items: [], dropped: 0 };
  if (block.hierarchical !== true || typeof block.hasMore !== 'boolean') {
    throw shapeError('a block that is no folder facet');
  }
  if (!Array.isArray(block.facets)) throw shapeError('a block without entries');

  const atDepthLimit = node.length + 1 >= MAX_TREE_DEPTH;
  const items = [];
  let dropped = 0;
  for (const entry of block.facets) {
    if (!isRecord(entry) || typeof entry.term !== 'string' || typeof entry.count !== 'string') {
      throw shapeError('an entry without a term and a count');
    }
    if (entry.term.includes(FOLDER_LEVEL_SEPARATOR)) throw shapeError('a term of several levels');
    const count = COUNT.test(entry.count) ? Number(entry.count) : Number.NaN;
    if (!Number.isSafeInteger(count)) throw shapeError('a count that is no number');
    if (isUsableLevel(entry.term)) {
      items.push({
        value: entry.term,
        label: displayTextOf(entry.term, MAX_HIT_LABEL_LENGTH),
        count,
        ...(atDepthLimit ? { hasChildren: false } : {})
      });
    } else {
      dropped += 1;
    }
  }
  return { items, dropped };
}

/**
 * Whether the children E4 answers are every child of the folder (plan 4.7:
 * iFinder answers at most the profile's `maxcount` children and says nothing
 * when it cut; `hasMore` is not read). A level is complete when no child was
 * left out ({@link parseFacetEntries} `dropped`) and it holds fewer children
 * than `limit`, the most E4 answers. iHub cannot read the profile's
 * `maxcount` (`getconfiguration` does not list it, `SourcesHandler.java:105-141`),
 * so a level that iFinder cut at a `maxcount` below `limit` reads as
 * complete; one cut at `limit` or above does not.
 *
 * @param {{items: FolderChild[], dropped: number}} level
 * @param {number} limit - The most children E4 answers (`facetValuesLimit`).
 * @returns {boolean}
 *
 * @example
 * isLevelComplete({ items: new Array(100), dropped: 0 }, 100); // false
 * isLevelComplete({ items: new Array(12), dropped: 0 }, 100);  // true
 */
export function isLevelComplete(level, limit) {
  return level.dropped === 0 && level.items.length < limit;
}

/** The installations whose folder view failed: normalised base URL → until when (epoch ms). */
const unavailableUntil = new Map();

/** The key of an installation: its base URL without trailing slashes. */
function installationKey(baseUrl) {
  return typeof baseUrl === 'string' ? baseUrl.replace(/\/+$/, '') : '';
}

/**
 * Whether the folder view of an installation can be offered (E1
 * `capabilities.tree`): `false` for {@link TREE_UNAVAILABLE_MS} after a
 * `getfacetentries` answer that made the folder facet unavailable, `true`
 * before any call and once a call succeeded.
 *
 * @param {string} baseUrl - The installation's base URL.
 * @param {number} [now=Date.now()]
 * @returns {boolean}
 */
export function isTreeAvailable(baseUrl, now = Date.now()) {
  const key = installationKey(baseUrl);
  const until = unavailableUntil.get(key);
  if (until === undefined) return true;
  if (now < until) return false;
  unavailableUntil.delete(key);
  return true;
}

/**
 * Record the outcome of a `getfacetentries` call for {@link isTreeAvailable}.
 * Only an answer that makes the folder facet unavailable hides it; a
 * timeout, a 5xx or the caller leaving says nothing about the folder view.
 *
 * @param {string} baseUrl
 * @param {boolean} available - `true` after an answer that was read.
 * @param {number} [now=Date.now()]
 */
export function recordTreeOutcome(baseUrl, available, now = Date.now()) {
  const key = installationKey(baseUrl);
  unavailableUntil.delete(key);
  if (available) return;
  if (unavailableUntil.size >= MAX_TRACKED_INSTALLATIONS) {
    // The oldest entry goes: a Map keeps the order its keys were set in.
    unavailableUntil.delete(unavailableUntil.keys().next().value);
  }
  unavailableUntil.set(key, now + TREE_UNAVAILABLE_MS);
}

/** Forget every recorded outcome (a configuration reload, a test). */
export function resetTreeAvailability() {
  unavailableUntil.clear();
}

// A reloaded configuration may point at another iFinder, or a fixed one.
iFinderSearchProfiles.onReset(resetTreeAvailability);

/**
 * The `IFINDER_FACET_UNAVAILABLE` of a reason, with the iFinder failure as
 * its cause (for the outcome label; never in the answer).
 *
 * @param {'unreadable'|'forbidden'|'unsupported'} reason
 * @param {unknown} cause
 * @returns {ServiceError}
 */
export function facetEntriesFailure(reason, cause) {
  return new ServiceError('IFINDER_FACET_UNAVAILABLE', FOLDER_UNAVAILABLE_MESSAGE, {
    details: { reason },
    cause
  });
}

/**
 * Whether iFinder's 400 body says it does not know the action. The body is
 * read only for this and dropped.
 *
 * @param {Response} response
 * @returns {Promise<boolean>}
 */
async function saysUnknownAction(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    return false;
  }
  try {
    const body = JSON.parse(text.slice(0, MAX_ERROR_BODY_CHARS));
    return (
      isRecord(body) &&
      typeof body.message === 'string' &&
      UNKNOWN_ACTION_MESSAGE.test(body.message)
    );
  } catch {
    return false;
  }
}

/**
 * The error of an answer that is not 2xx: `IFINDER_FACET_UNAVAILABLE` for a
 * refusal and an unknown action, else the `IFinderError` of the status.
 *
 * @param {Response} response
 * @returns {Promise<Error>}
 */
async function failureOfResponse(response) {
  const failure = fromResponse(OPERATION, response, 'iFinder folder entries');
  if (response.status === 400) {
    return (await saysUnknownAction(response))
      ? facetEntriesFailure('unsupported', failure)
      : failure;
  }
  // The body is read to free the connection and dropped.
  await response.text().catch(() => '');
  if (response.status === 403) return facetEntriesFailure('forbidden', failure);
  if (response.status === 404) return facetEntriesFailure('unsupported', failure);
  return failure;
}

/**
 * The children of one folder of a folder facet, as `user`: one GET of
 * iFinder's `getfacetentries` ({@link facetEntriesParameters}), read with
 * {@link parseFacetEntries}. Records the outcome for
 * {@link isTreeAvailable}.
 *
 * @param {Object} params
 * @param {Object} params.user - The signed-in user; the call runs as them.
 * @param {{baseUrl: string, timeout?: number, searchProfileApplication?: string}} params.config -
 *   The installation (`iFinderService.getConfig()`).
 * @param {string} params.profileId - A profile of the user's list.
 * @param {string} params.facet - A folder facet of that profile.
 * @param {string[]} params.treeFacets - The profile's folder facets.
 * @param {string[]} params.node - The folder, checked ({@link MAX_TREE_DEPTH}, {@link MAX_TREE_LEVEL_LENGTH}).
 * @param {string} params.query - The checked query, `*` for every document.
 * @param {string} params.language - The language of the labels.
 * @param {Array<Object>} params.filters - The resolved filters without the facet's own.
 * @param {AbortSignal} [params.signal] - The request's signal (interactive deadline, client leaving).
 * @returns {Promise<{items: FolderChild[], dropped: number, filtered: boolean}>}
 *   `filtered` is `false` when a filter could not be sent ({@link toSFilters}).
 * @throws {ServiceError} `IFINDER_FACET_UNAVAILABLE` (502) with `details.reason`
 *   `unreadable`, `forbidden` or `unsupported`.
 * @throws {IFinderError} Any other failure, for `toServiceError`.
 *
 * @example
 * const level = await getFacetEntries({
 *   user, config: iFinderService.getConfig(), profileId: 'contracts',
 *   facet: 'navigationTree', treeFacets: ['navigationTree'], node: ['Wiki', 'PSO'],
 *   query: '*', language: 'de', filters: [], signal
 * });
 * level.items[0]; // { value: 'Verträge', label: 'Verträge', count: 12 }
 */
export async function getFacetEntries({
  user,
  config,
  profileId,
  facet,
  treeFacets,
  node,
  query,
  language,
  filters,
  signal
}) {
  const { parameters: sFilters, filtered } = toSFilters(filters);
  const url =
    `${installationKey(config.baseUrl)}${CONFIGURATION_PATH}?` +
    facetEntriesParameters({
      application: config.searchProfileApplication,
      profileId,
      facet,
      treeFacets,
      node,
      query,
      language,
      filters: sFilters
    });
  const authorization = await iFinderTokenProvider.getAuthorizationHeader(user);

  let response;
  try {
    response = await throttledFetch(THROTTLE_ID, url, {
      method: 'GET',
      headers: { Authorization: authorization, Accept: 'application/json' },
      ...(config.timeout ? { timeout: config.timeout } : {}),
      signal
    });
  } catch (error) {
    throw fromFailure(OPERATION, error, signal);
  }

  try {
    if (!response.ok) throw await failureOfResponse(response);
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      throw fromFailure(OPERATION, error, signal);
    }
    const level = parseFacetEntries(payload, { facet, node });
    recordTreeOutcome(config.baseUrl, true);
    return { ...level, filtered };
  } catch (error) {
    const unavailable =
      error instanceof IFinderError && error.kind === 'shape'
        ? facetEntriesFailure('unreadable', error)
        : error;
    if (unavailable instanceof ServiceError && unavailable.code === 'IFINDER_FACET_UNAVAILABLE') {
      recordTreeOutcome(config.baseUrl, false);
    }
    throw unavailable;
  }
}
