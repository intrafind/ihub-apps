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
 *   (`urlForLog.js` `hostForLog`, control C5) nor put on a span with its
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
 * The folder view is optional: what says it cannot work is answered
 * `502 IFINDER_FACET_UNAVAILABLE` with a `details.reason`, and the browser
 * hides the folder facet ({@link facetEntriesFailure}):
 *
 * | iFinder                                                     | `reason`      | Recorded |
 * | ----------------------------------------------------------- | ------------- | -------- |
 * | 200 JSON whose envelope {@link parseFacetEntries} does not know | `unreadable` | yes   |
 * | 200 JSON with the facet's block `hierarchical: false`       | `unreadable`  | no       |
 * | 400 "Invalid action [x]!" (`SearchbarRequestType.java:21-29`, `ServletResponseUtil.java:34-54`) | `unsupported` | yes |
 * | 403 (`IllegalAccessError`, `…Servlet.java:79-89`): this user | `forbidden`  | no       |
 * | 404                                                         | `unsupported` | no       |
 *
 * A redirect (the call sends `redirect: 'manual'`), any other 400 (never a
 * query iFinder cannot read: `SearchHandler.java:142-157` answers that with
 * 200 and an empty level) and a 2xx body that is no JSON (by its
 * `content-type`, or because it does not parse) are `502 UPSTREAM_ERROR`
 * (`details.reason: 'upstream'`), recorded nowhere. Every other failure (429,
 * 5xx, a timeout, the caller leaving, TLS, network) is an `IFinderError` for
 * the route's one mapping
 * (`toServiceError` through `runIFinderRequest`). No message, detail or log
 * line holds the folder path, a filter value, the query or iFinder's text
 * (control C27); iFinder's error body is read only to tell "Invalid action"
 * apart (at most its first 2,000 characters), and dropped.
 *
 * ## Whether the folder view works (E1 `capabilities.tree`)
 *
 * {@link isTreeAvailable} reports the last outcome per iFinder installation
 * (base URL, never a user): `false` for {@link TREE_UNAVAILABLE_MS} after an
 * answer that is evidence about the installation ("Recorded" above), `true`
 * otherwise and before the first call. An answer read after a configuration
 * reload records nothing (the reload's generation, as
 * `iFinderSearchProfiles` guards its own reads). In memory only, at most
 * {@link MAX_TRACKED_INSTALLATIONS} installations, dropped when the
 * configuration is reloaded.
 *
 * @module services/integrations/iFinderFacetEntries
 */
import iFinderSearchProfiles from './iFinderSearchProfiles.js';
import { IFinderError, fromResponse } from './ifinder/IFinderError.js';
import {
  DEFAULT_APPLICATION,
  discardBody,
  fetchInternalApi,
  internalApiUrl,
  withoutTrailingSlashes,
  readErrorText,
  readJsonBody,
  requestTargetBytes
} from './ifinder/internalApi.js';
import { FOLDER_LEVEL_SEPARATOR, toSFilters } from './ifinder/filterCompiler.js';
import { MAX_HIT_LABEL_LENGTH, displayTextOf } from './ifinder/hitView.js';
import {
  IFINDER_MAX_FILTER_VALUE_LENGTH,
  isFolderViewLevel,
  isIFinderFilterValue
} from '../../validators/ifinderBrowserSchema.js';
import { ServiceError } from '../../utils/ServiceError.js';

/** The action of iFinder's internal searchbar API that lists the children of a folder. */
export const FACET_ENTRIES_ACTION = 'getfacetentries';

/** The operation an `IFinderError` of this call names. */
const OPERATION = 'facet_entries';

/** The throttle bucket; its `iFinder` prefix counts it as dependency `ifinder`. */
const THROTTLE_ID = 'iFinderFacetEntries';

/** The deepest folder path E4 takes, in levels (plan 4.2). */
export const MAX_TREE_DEPTH = 32;

/**
 * The longest folder level E4 sends or answers, in code points (plan 4.2 and
 * 4.5, control C24): a filter's level and value length, so a child answered
 * here can be sent back as a level of `node` and of a folder filter.
 */
export const MAX_TREE_LEVEL_LENGTH = IFINDER_MAX_FILTER_VALUE_LENGTH;

/**
 * The largest request target (path and query, UTF-8, percent-encoded) of the
 * folder call, in bytes: 6.5 KiB. A larger request is refused by iHub
 * (`too_big` at `/node`) before iFinder is asked.
 *
 * - The folder, the query and the filters travel in the URL. iFinder's Tomcat
 *   refuses a request whose request line and headers together pass
 *   `server.max-http-request-header-size` (8 KB by default), and the user's
 *   JWT in `Authorization` counts against the same 8 KB. The budget leaves
 *   about 1.5 KB for the headers; a larger token needs a larger header size
 *   on iFinder's side (iFinder's JWT documentation says so), and until then
 *   Tomcat's 400 answers as `UPSTREAM_ERROR` for that request.
 * - It is not smaller, because the plan lets one level hold 500 characters
 *   (plan 4.2): 500 characters of four UTF-8 bytes are 6,000 bytes
 *   percent-encoded, and the rest of a call takes about 200 bytes. The
 *   review's 4,096 bytes would refuse such a level on its own.
 */
export const MAX_REQUEST_TARGET_BYTES = 6656;

/** The message of a folder call too large to send; it names no level or value. */
export const REQUEST_TOO_LARGE_MESSAGE =
  'The folder path, the query and the filters are too long for the folder view';

/** How long the folder view stays hidden after iFinder could not list a folder (plan 4.7). */
export const TREE_UNAVAILABLE_MS = 10 * 60 * 1000;

/** How many iFinder installations {@link isTreeAvailable} remembers at most. */
export const MAX_TRACKED_INSTALLATIONS = 16;

/** The message of every `IFINDER_FACET_UNAVAILABLE`: iHub's text, never iFinder's. */
export const FOLDER_UNAVAILABLE_MESSAGE = 'The folder view of iFinder is not available.';

/**
 * iFinder's message for an action it does not know (`SearchbarRequestType.java:21-29`),
 * which `ServletResponseUtil.responseErrorSilent` writes as `{ "message": … }`
 * from 6.9 on (2026-09, `ServletResponseUtil.java:34-54`). Until then (6.7,
 * 6.8 and the first 6.9 builds) it called `sendError`, and Spring Boot's error
 * body carries no `message` unless `server.error.include-message` is set. The
 * check stays this exact one: every one of those versions knows
 * `getfacetentries` (`SearchbarInternalAPIServlet.java:57` on `release-6.7`
 * to `release-6.9`), so none of them answers "Invalid action" to it, and a
 * body without `message` is also what an invalid parameter
 * (`InvalidParameterException`, `SearchbarClientRuntimeException`) answers.
 */
const UNKNOWN_ACTION_PREFIX = 'Invalid action [';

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
 * @property {false} [hasChildren] - Only `false`, for a child at {@link MAX_TREE_DEPTH}: a
 *   `node` of that many levels is taken, but its children would be one level deeper, which E4
 *   refuses. iFinder does not say whether a folder has children.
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

/**
 * The `shape` errors of a facet block in iFinder's known form whose
 * `hierarchical` is `false`: iFinder answers so for a facet the profile does
 * not list as hierarchical (`FacetsConfiguration.java:282-285`,
 * `FacetHitsHandler.java:121-142`). That says something about this profile,
 * not about the installation ({@link getFacetEntries} records nothing).
 */
const notHierarchicalErrors = new WeakSet();

/**
 * Whether a `shape` error of {@link parseFacetEntries} is a known facet block
 * with `hierarchical: false`, not an answer the parser does not know.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isNotHierarchicalAnswer(error) {
  return notHierarchicalErrors.has(error);
}

/** Whether a value is an object and not a list. */
function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Whether a child's level can be shown and sent back as a level of `node`:
 * visible text, at most {@link MAX_TREE_LEVEL_LENGTH} code points, no
 * character a filter refuses ({@link isIFinderFilterValue}), and a level
 * iFinder reads back as itself when it is opened ({@link isFolderViewLevel}:
 * no blank or character up to U+0020 at either end, not `__ROOT__`).
 *
 * @param {string} term
 * @returns {boolean}
 */
function isUsableLevel(term) {
  return (
    isFolderViewLevel(term) &&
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
 *   `hierarchical: true` (a block in this form with `hierarchical: false`
 *   throws a `shape` error {@link isNotHierarchicalAnswer} tells apart), a
 *   boolean `hasMore` (not read) and a list `facets`
 *   of objects with a string `term` without U+001F (a term is one level) and
 *   a `count` of digits that is a safe integer;
 * - a child whose level cannot be shown or sent back as a level
 *   ({@link isUsableLevel}: blank, a blank at either end, `__ROOT__`, a
 *   control or format character, longer than {@link MAX_TREE_LEVEL_LENGTH})
 *   is left out and counted in `dropped`.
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
  const block = facetBlockOf(payload, facet);
  if (!block) return { items: [], dropped: 0 };
  assertFolderBlock(block);

  const atDepthLimit = node.length + 1 >= MAX_TREE_DEPTH;
  const items = [];
  let dropped = 0;
  for (const entry of block.facets) {
    const count = countOfEntry(entry);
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
 * The block of `facet` in a `getfacetentries` answer: the first with its
 * `facetname`, or `null` when there is none (`results: []`, or date blocks
 * only). See {@link parseFacetEntries}.
 *
 * @param {unknown} payload - The parsed JSON body.
 * @param {string} facet - The folder facet's id.
 * @returns {Object|null}
 * @throws {IFinderError} `kind: 'shape'` when `results` is no list of blocks
 *   with a string `facetname` each.
 */
function facetBlockOf(payload, facet) {
  if (!isRecord(payload) || !Array.isArray(payload.results)) {
    throw shapeError('without a results list');
  }
  if (!payload.results.every(block => isRecord(block) && typeof block.facetname === 'string')) {
    throw shapeError('a block without a facet name');
  }
  return payload.results.find(candidate => candidate.facetname === facet) ?? null;
}

/**
 * Checks that the facet's block is a folder facet's: `hierarchical: true`, a
 * boolean `hasMore` and a list `facets`. A block in this form with
 * `hierarchical: false` throws the error {@link isNotHierarchicalAnswer} tells
 * apart. See {@link parseFacetEntries}.
 *
 * @param {Object} block
 * @throws {IFinderError} `kind: 'shape'` for any other block.
 */
function assertFolderBlock(block) {
  if (
    block.hierarchical === false &&
    typeof block.hasMore === 'boolean' &&
    Array.isArray(block.facets)
  ) {
    const error = shapeError('a block of the facet that is not hierarchical');
    notHierarchicalErrors.add(error);
    throw error;
  }
  if (block.hierarchical !== true || typeof block.hasMore !== 'boolean') {
    throw shapeError('a block that is no folder facet');
  }
  if (!Array.isArray(block.facets)) throw shapeError('a block without entries');
}

/**
 * The count of one entry of the facet's block, once the entry is checked: an
 * object with a string `term` without U+001F (a term is one level) and a
 * `count` of digits that is a safe integer. See {@link parseFacetEntries}.
 *
 * @param {unknown} entry
 * @returns {number}
 * @throws {IFinderError} `kind: 'shape'` for any other entry.
 */
function countOfEntry(entry) {
  if (!isRecord(entry) || typeof entry.term !== 'string' || typeof entry.count !== 'string') {
    throw shapeError('an entry without a term and a count');
  }
  if (entry.term.includes(FOLDER_LEVEL_SEPARATOR)) throw shapeError('a term of several levels');
  const count = COUNT.test(entry.count) ? Number(entry.count) : Number.NaN;
  if (!Number.isSafeInteger(count)) throw shapeError('a count that is no number');
  return count;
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
  return typeof baseUrl === 'string' ? withoutTrailingSlashes(baseUrl) : '';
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
 * Only evidence about the installation hides the folder view
 * ({@link getFacetEntries}: iFinder does not know the action, or answers JSON
 * the parser does not know); one user's refusal, a timeout, a 5xx or the
 * caller leaving says nothing about it.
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
 * The `IFINDER_FACET_UNAVAILABLE` errors that are evidence about the
 * installation, not about one request: {@link getFacetEntries} records the
 * folder view as unavailable for them, and for no other failure.
 */
const installationFailures = new WeakSet();

/**
 * An `IFINDER_FACET_UNAVAILABLE` that says the installation cannot offer the
 * folder view ({@link installationFailures}).
 *
 * @param {'unreadable'|'unsupported'} reason
 * @param {unknown} cause
 * @returns {ServiceError}
 */
function installationFailure(reason, cause) {
  const failure = facetEntriesFailure(reason, cause);
  installationFailures.add(failure);
  return failure;
}

/**
 * The `502 UPSTREAM_ERROR` (`details.reason: 'upstream'`) of an answer that
 * fails this request only: a redirect, a 400 other than "Invalid action",
 * or a 2xx body that is no JSON. A
 * `ServiceError` already, so the route's mapping (`queryPointer`) never
 * applies.
 *
 * @param {unknown} [cause] - An `IFinderError` of the status, when there is one.
 * @returns {ServiceError}
 */
function upstreamFailure(cause) {
  return new ServiceError('UPSTREAM_ERROR', 'iFinder could not answer the request', {
    details: { reason: 'upstream' },
    ...(cause ? { cause } : {})
  });
}

/** Whether a response says its body is JSON (`application/json`, `…+json`). */
function isJsonResponse(response) {
  const type = String(response.headers?.get?.('content-type') ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  return type === 'application/json' || type.endsWith('+json');
}

/**
 * Whether iFinder's 400 body says it does not know the action. The body is
 * read only for this and dropped.
 *
 * @param {Response} response
 * @returns {Promise<boolean>}
 */
async function saysUnknownAction(response) {
  try {
    const body = JSON.parse(await readErrorText(response));
    return (
      isRecord(body) &&
      typeof body.message === 'string' &&
      body.message.startsWith(UNKNOWN_ACTION_PREFIX)
    );
  } catch {
    return false;
  }
}

/**
 * The error of an answer that is not 2xx:
 *
 * - a redirect (the call sends `redirect: 'manual'`): `upstreamFailure`;
 * - 400 "Invalid action [": `unsupported`, evidence about the installation;
 * - any other 400: `upstreamFailure`. iFinder never answers a query it cannot
 *   read with 400 (`SearchHandler.java:142-157` catches it and answers 200
 *   with an empty level), so a 400 here is no `QUERY_SYNTAX`: a
 *   `ServiceError` already, which the route's `queryPointer` does not touch;
 * - 403 (this user's grant or profile): `forbidden`, this request only;
 * - 404: `unsupported`, this request only (a proxy or a path in front of
 *   iFinder can answer it as well as iFinder);
 * - anything else: the `IFinderError` of the status, for the route's mapping.
 *
 * @param {Response} response
 * @returns {Promise<Error>}
 */
async function failureOfResponse(response) {
  const failure = fromResponse(OPERATION, response, 'iFinder folder entries');
  if (response.status === 400) {
    return (await saysUnknownAction(response))
      ? installationFailure('unsupported', failure)
      : upstreamFailure(failure);
  }
  // The body is read to free the connection and dropped.
  await discardBody(response);
  if (response.status >= 300 && response.status < 400) return upstreamFailure(failure);
  if (response.status === 403) return facetEntriesFailure('forbidden', failure);
  if (response.status === 404) return facetEntriesFailure('unsupported', failure);
  return failure;
}

/**
 * The level a 2xx answer holds. A body that is no JSON (by its
 * `content-type`, or because it does not parse) fails this request only
 * (`upstreamFailure`); a known facet block with `hierarchical: false` is
 * `unreadable` for this request only; JSON the parser does not know is
 * `unreadable` and evidence about the installation.
 *
 * @param {Response} response
 * @param {{url: string, signal?: AbortSignal, facet: string, node: string[]}} params
 * @returns {Promise<{items: FolderChild[], dropped: number}>}
 */
async function levelOfAnswer(response, { url, signal, facet, node }) {
  if (!isJsonResponse(response)) {
    await discardBody(response);
    throw upstreamFailure();
  }
  let payload;
  try {
    payload = await readJsonBody(response, { operation: OPERATION, url, signal });
  } catch (error) {
    if (error instanceof IFinderError && error.kind === 'shape') throw upstreamFailure();
    throw error;
  }
  try {
    return parseFacetEntries(payload, { facet, node });
  } catch (error) {
    if (!(error instanceof IFinderError && error.kind === 'shape')) throw error;
    throw isNotHierarchicalAnswer(error)
      ? facetEntriesFailure('unreadable', error)
      : installationFailure('unreadable', error);
  }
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
 * @throws {ServiceError} `VALIDATION_FAILED` (400, `too_big` at `/node`) when the
 *   request target would pass {@link MAX_REQUEST_TARGET_BYTES}; iFinder is not asked.
 * @throws {ServiceError} `IFINDER_FACET_UNAVAILABLE` (502) with `details.reason`
 *   `unreadable`, `forbidden` or `unsupported`; `UPSTREAM_ERROR` (502,
 *   `reason: upstream`) for a redirect, another 400 or a body that is no JSON.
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
  const url = internalApiUrl(
    config.baseUrl,
    facetEntriesParameters({
      application: config.searchProfileApplication,
      profileId,
      facet,
      treeFacets,
      node,
      query,
      language,
      filters: sFilters
    })
  );
  if (requestTargetBytes(url) > MAX_REQUEST_TARGET_BYTES) {
    throw new ServiceError('VALIDATION_FAILED', REQUEST_TOO_LARGE_MESSAGE, {
      details: [{ path: ['node'], code: 'too_big', message: REQUEST_TOO_LARGE_MESSAGE }]
    });
  }
  // An answer read after a configuration reload says nothing about the
  // installation the reload may point at now (as `iFinderSearchProfiles`
  // writes its reads only under the generation they started in).
  const generation = iFinderSearchProfiles.generation;
  const current = () => iFinderSearchProfiles.generation === generation;
  const response = await fetchInternalApi({
    url,
    user,
    operation: OPERATION,
    throttleId: THROTTLE_ID,
    timeout: config.timeout,
    signal,
    // A redirect fails the call: the user's token is never sent on to another address.
    redirect: 'manual'
  });

  try {
    if (!response.ok) throw await failureOfResponse(response);
    const level = await levelOfAnswer(response, { url, signal, facet, node });
    if (current()) recordTreeOutcome(config.baseUrl, true);
    return { ...level, filtered };
  } catch (error) {
    if (installationFailures.has(error) && current()) recordTreeOutcome(config.baseUrl, false);
    throw error;
  }
}
