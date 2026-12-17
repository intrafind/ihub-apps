// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The contract between the iFinder browser and the server: the shapes of the
 * routes E1–E6 (implementation plan, section 4) as JSDoc typedefs, the
 * normalisers that turn a server answer into what the hooks hold, and the
 * error helpers the hooks branch on.
 *
 * The server decides, the client renders: every label, file type and snippet
 * segment comes from the server. Nothing here infers one from another field.
 * The normalisers only keep what the contract names, with the type it names:
 * a member the contract does not list is dropped, a string where a string is
 * expected, a finite number where a number is. The shared fixtures in
 * `tests/fixtures/ifinder-browser/` are the contract in data; a change to a
 * shape here is a change to those files, and to the server routes that import
 * them.
 *
 * The one import is `isAbort` of `api/utils/apiErrors.js`, the client's single
 * test for a cancelled request, re-exported here. The module stays free of
 * React and axios: the API client (`api/endpoints/ifinderBrowser.js`) and the
 * test mocks use it.
 *
 * @module features/ifinder-browser/contract
 */

import { isAbort } from '../../api/utils/apiErrors';

export { isAbort };

// ─────────────────────────── closed value sets ───────────────────────────

/** Kinds of a facet (E2 `facets[].kind`, E3 `facets[].kind`). */
export const FACET_KINDS = Object.freeze(['terms', 'tree', 'date']);

/** The kinds of a field "+ Add filter" offers (E8 `items[].kind`, plan S14). */
export const ADDABLE_FIELD_KINDS = Object.freeze(['terms', 'date']);

/** Most fields E8 lists (`MAX_ADDABLE_FIELDS` on the server). */
export const MAX_ADDABLE_FIELDS = 300;

/** Sort ids the server accepts (E3 `sort`, E2 `sortOptions[].id`). */
export const SORT_IDS = Object.freeze(['relevance', '-modificationDate', 'modificationDate']);

/**
 * File types of a hit (E3 `items[].fileType`), decided by the server. The
 * client maps each to a tile colour and a translated label; anything else
 * reads as `other`.
 */
export const FILE_TYPES = Object.freeze([
  'pdf',
  'word',
  'excel',
  'powerpoint',
  'email',
  'web',
  'image',
  'other'
]);

/** Why the profile list is short or only the configured default (E1 `hint`; `null` when none). */
export const PROFILE_HINTS = Object.freeze(['forbidden', 'unavailable', 'no-profiles']);

/** Where the profile list came from (E1 `source`). */
export const PROFILE_SOURCES = Object.freeze(['ifinder', 'configured-default']);

/** Where a profile's facets came from (E2 `source`). */
export const CONFIG_SOURCES = Object.freeze(['ifinder', 'fallback']);

/** Why a profile's facets are the fallback set (E2 `fallbackReason`). */
export const FALLBACK_REASONS = Object.freeze([
  'forbidden',
  'unavailable',
  'unreadable',
  'legacy_facets'
]);

/**
 * Codes of the items of a `VALIDATION_FAILED` problem's `errors[]` that the
 * contract names (backend.md 1.5). They are not registry codes of
 * `shared/apiErrors.js`. The browser branches on `QUERY_SYNTAX` (the query
 * field) and `UNSUPPORTED_CHARACTERS` (a folder level); `FACET_NOT_TREE` (a
 * `node` sent for a facet that is no tree) and `UNKNOWN_FACET` only happen
 * when the client is out of step with the profile. So do the two codes plan
 * 4.4 added after S3a: `FACET_KIND_MISMATCH` (values on a facet that is no
 * terms facet, or a range on one that is no date facet; pointer
 * `/filters/i/values` or `/filters/i/range`) and `INVALID_SORT` (a sort order
 * the browser does not offer; pointer `/sort`). `NOT_WITH_DOCUMENT_IDS` came
 * with the restore (S3b): a restore (`documentIds`) that also carries a `q`
 * with text, `filters` that are not empty, a `sort` or a `cursor` is refused
 * with one item at each such member (`/q`, `/filters`, `/sort`, `/cursor`).
 * The client never sends one: a restore body is `{ q: '', documentIds, … }`.
 * `TOO_MANY_ADDED_FIELDS` came with "+ Add filter" (S14): filters on more than
 * five fields beyond the profile's facets (pointer `/filters/i/facet`); the
 * panel adds no more than five (`ADDED_FILTERS_MAX` in `config.js`).
 */
export const VALIDATION_ITEM_CODES = Object.freeze({
  FACET_KIND_MISMATCH: 'FACET_KIND_MISMATCH',
  FACET_NOT_TREE: 'FACET_NOT_TREE',
  INVALID_SORT: 'INVALID_SORT',
  NOT_WITH_DOCUMENT_IDS: 'NOT_WITH_DOCUMENT_IDS',
  QUERY_SYNTAX: 'QUERY_SYNTAX',
  TOO_MANY_ADDED_FIELDS: 'TOO_MANY_ADDED_FIELDS',
  UNKNOWN_FACET: 'UNKNOWN_FACET',
  UNSUPPORTED_CHARACTERS: 'UNSUPPORTED_CHARACTERS'
});

/**
 * The start of the `type` of every iHub problem body: `problemType(code)` in
 * `server/utils/errorResponse.js` writes `urn:ihub:problem:<code>`. A body
 * with another `type` (a proxy, another service) is not iHub's problem.
 */
export const PROBLEM_TYPE_PREFIX = 'urn:ihub:problem:';

// ─────────────────────────── request limits (plan 4.2, backend.md 1.6) ───────────────────────────

/**
 * Most document ids one E3 restore may name (`documentIds`, plan 4.2): the cap
 * of the stored selection, which is the batch cap.
 */
export const MAX_RESTORE_DOCUMENT_IDS = 200;

/**
 * Most entries one batch add may carry (E5/E6 `items`; backend.md 1.6,
 * `MAX_FILES_CEILING` of the server).
 */
export const MAX_BATCH_ITEMS = 200;

/**
 * Most levels of a folder path (`node`, plan 4.2; backend.md 1.6 "tree depth").
 * A folder at this depth is never expandable: its children would need a path
 * one level longer than the server accepts (backend.md E4).
 */
export const MAX_TREE_DEPTH = 32;

// ─────────────────────────── request shapes (plan 4.2) ───────────────────────────

/**
 * One filter. Exactly one of `values`, `node` or `range` is set; a filter is
 * never a raw query string.
 *
 * @typedef {Object} IFinderFilter
 * @property {string} facet - A facet id of the profile (E2 `facets[].id`).
 * @property {string[]} [values] - Terms facet: 1–50 values, OR within the facet.
 * @property {boolean} [exclude] - Terms facet: none of `values`.
 * @property {string[]} [node] - Tree facet: the folder path, 1–32 levels; see {@link childNodeOf}.
 * @property {{from?: string, to?: string}} [range] - Date facet: `YYYY-MM-DD`, one side may be open.
 */

/**
 * @typedef {'relevance'|'-modificationDate'|'modificationDate'} IFinderSort
 */

/**
 * Body of E3 `POST /api/integrations/ifinder/documents/_search`.
 *
 * @typedef {Object} IFinderSearchRequest
 * @property {string} [profileId] - Absent: the caller's default profile.
 * @property {string} q - 0–1000 characters; empty browses newest first. Always sent.
 * @property {IFinderFilter[]} [filters] - At most 20.
 * @property {IFinderSort} [sort]
 * @property {number} [limit] - Default 20, capped at 50 by the server.
 * @property {string} [cursor] - `nextCursor` of the previous page.
 * @property {boolean} [facets] - Default `true`; ignored with a cursor.
 * @property {string} [projectId] - Marks hits already in this project (`inProject`).
 * @property {string} [lang]
 * @property {string[]} [documentIds] - 1–{@link MAX_RESTORE_DOCUMENT_IDS} ids; restores a
 *   stored selection. Never together with `cursor` (see {@link assertSearchRequest}). A
 *   restore is a lookup, not a search: the server refuses a `q` with text, `filters` that are
 *   not empty, any `sort` and a `cursor` beside `documentIds` (400 `VALIDATION_FAILED`, one
 *   `NOT_WITH_DOCUMENT_IDS` item at each such member), and ignores `limit` and `facets`. So a
 *   restore sends `{ q: '', documentIds }` plus `profileId`, `projectId`, `lang` as needed. The
 *   server answers the hits of those ids the caller can open now, in the order asked,
 *   `nextCursor: null`, `facets: null`. Ids the caller can no longer open are simply missing
 *   (backend.md E3).
 */

/**
 * Body of E4 `POST /api/integrations/ifinder/facets/{facetId}/_search`.
 *
 * @typedef {Object} IFinderFacetValuesRequest
 * @property {string} profileId
 * @property {string} [q]
 * @property {IFinderFilter[]} [filters]
 * @property {string} [prefix] - Terms facets only, at most 100 characters.
 * @property {string[]} [node] - Tree facets only: the folder whose children are listed; `[]` is the root.
 * @property {number} [limit] - Default 100, capped at 1000.
 * @property {string} [lang]
 */

/**
 * One entry of E5/E6 `POST …/projects/{projectId}/items` with `{ items }`.
 * The server sets the name from iFinder; a sent name is ignored.
 *
 * @typedef {Object} IFinderBatchItem
 * @property {'ifinder-document'} kind
 * @property {{documentId: string, searchProfile?: string}} ref
 */

/**
 * Refuse an E3 request the server's strict schema would refuse for its
 * restore members, before anything is sent: `documentIds` is an array of
 * 1–{@link MAX_RESTORE_DOCUMENT_IDS} entries and never comes with a `cursor`
 * (a restore is one page). `undefined` and `null` mean "no restore". Each id's
 * characters are left to the server (plan 4.5 id rule).
 *
 * @param {{documentIds?: unknown, cursor?: unknown}} request
 * @returns {void}
 * @throws {TypeError} When `documentIds` is not an array, or comes with a `cursor`.
 * @throws {RangeError} When `documentIds` holds no entry or more than
 *   {@link MAX_RESTORE_DOCUMENT_IDS}.
 *
 * @example
 * assertSearchRequest({ documentIds: ['d1', 'd2'] }); // fine
 * assertSearchRequest({ documentIds: ['d1'], cursor: 'eyJ2…' }); // TypeError
 */
export function assertSearchRequest({ documentIds, cursor } = {}) {
  if (documentIds === undefined || documentIds === null) return;
  if (!Array.isArray(documentIds)) throw new TypeError('documentIds must be an array of ids.');
  if (documentIds.length < 1 || documentIds.length > MAX_RESTORE_DOCUMENT_IDS) {
    throw new RangeError(
      `documentIds must hold 1 to ${MAX_RESTORE_DOCUMENT_IDS} ids, not ${documentIds.length}.`
    );
  }
  if (cursor !== undefined && cursor !== null) {
    throw new TypeError('documentIds and cursor exclude each other: a restore is one page.');
  }
}

/**
 * Refuse a batch add (E5/E6) the server would refuse for its size, before
 * anything is sent: `items` is an array of 1–{@link MAX_BATCH_ITEMS} entries.
 * The entries themselves are left to the server, which reports every invalid
 * one at once (`VALIDATION_FAILED` with `errors[]`).
 *
 * @param {unknown} items - The `items` of the batch body.
 * @returns {void}
 * @throws {TypeError} When `items` is not an array.
 * @throws {RangeError} When it holds no entry or more than {@link MAX_BATCH_ITEMS}.
 *
 * @example
 * assertBatchItems(selection.map(toBatchItem)); // before addProjectItems
 */
export function assertBatchItems(items) {
  if (!Array.isArray(items)) throw new TypeError('The batch items must be an array.');
  if (items.length < 1 || items.length > MAX_BATCH_ITEMS) {
    throw new RangeError(`A batch holds 1 to ${MAX_BATCH_ITEMS} items, not ${items.length}.`);
  }
}

// ─────────────────────────── response shapes (plan 4.3) ───────────────────────────

/**
 * E1 `GET /api/integrations/ifinder/profiles`.
 *
 * @typedef {Object} IFinderProfileListing
 * @property {Array<{id: string, name: string, isDefault: boolean}>} items
 * @property {string|null} defaultProfile
 * @property {boolean} fixed - Only the default may be used.
 * @property {'forbidden'|'unavailable'|'no-profiles'|null} hint - `null` when there is nothing to
 *   explain. Every hint comes with `source: 'configured-default'`.
 * @property {{tree: boolean}} capabilities - `tree: false` hides the Folder facet.
 * @property {'ifinder'|'configured-default'} source
 */

/**
 * One facet of a profile.
 *
 * @typedef {Object} IFinderFacetConfig
 * @property {string} id - The field, as `filters[].facet` and E4's `facetId` use it.
 * @property {string} label - In the requested language.
 * @property {'terms'|'tree'|'date'} kind
 * @property {boolean} [expanded] - Open when the panel first shows.
 * @property {string[]} [presets] - Date facets only: preset ids such as `7d`, `30d`, `12m`.
 */

/**
 * E2 `GET /api/integrations/ifinder/profiles/{profileId}`.
 *
 * @typedef {Object} IFinderProfileConfig
 * @property {string} id
 * @property {string} name
 * @property {'ifinder'|'fallback'} source
 * @property {'forbidden'|'unavailable'|'unreadable'|'legacy_facets'} [fallbackReason] - With `source: 'fallback'` only.
 * @property {IFinderFacetConfig[]} facets - At most 10.
 * @property {Array<{id: IFinderSort, label: string}>} sortOptions
 */

/**
 * A field "+ Add filter" offers (plan S14), as E8
 * `GET /api/integrations/ifinder/profiles/{profileId}/fields` lists it: a
 * field of iFinder's index the profile does not show as a facet. `id` is what
 * a filter names as its `facet`; `label` is the field's translated name, else
 * its name.
 *
 * @typedef {Object} IFinderAddableField
 * @property {string} id
 * @property {string} label
 * @property {'terms'|'date'} kind
 */

/**
 * One piece of a snippet: plain text, `match` for the words the search found.
 * Never HTML: render `text` as text.
 *
 * @typedef {Object} IFinderSnippetSegment
 * @property {string} text
 * @property {boolean} match
 */

/**
 * A hit as the server sends it (E3 `items[]`). E3 searches as the caller, so
 * every hit is one the caller may open; a hit carries no access mark.
 *
 * @typedef {Object} IFinderWireHit
 * @property {string} documentId
 * @property {string} title
 * @property {string|null} [fileName]
 * @property {string|null} [mediaType] - MIME type.
 * @property {string|null} [fileType] - One of {@link FILE_TYPES}.
 * @property {number|null} [sizeBytes]
 * @property {string|null} [modifiedAt] - ISO 8601.
 * @property {string[]} [creators]
 * @property {string|null} [source] - The iFinder source name, e.g. `SharePoint Einkauf`.
 * @property {string[]} [path] - Folder levels, outermost first.
 * @property {string|null} [deepLink] - An absolute `http:` or `https:` URL.
 * @property {IFinderSnippetSegment[][]} [snippets] - At most 3.
 * @property {false} [selectable] - Present only as `false`: the hit's `documentId` breaks the
 *   one document id rule (a space, a parenthesis, …, as iFinder's Indexing API or Confluence
 *   Data Center can produce), so the server would refuse it in a restore and in a project add.
 *   The browser shows such a hit but does not let the user select it. Other hits carry no
 *   `selectable` member.
 * @property {{itemId: string}} [inProject] - Only when the request named a project.
 */

/**
 * A hit as the hooks hold it: every field present and typed.
 *
 * @typedef {Object} IFinderHit
 * @property {string} documentId
 * @property {string} title - Empty when iFinder has none.
 * @property {string|null} fileName
 * @property {string|null} mediaType
 * @property {'pdf'|'word'|'excel'|'powerpoint'|'email'|'web'|'image'|'other'} fileType
 * @property {number|null} sizeBytes
 * @property {string|null} modifiedAt
 * @property {string[]} creators
 * @property {string|null} source
 * @property {string[]} path
 * @property {string|null} deepLink - `null` unless an absolute `http:`/`https:` URL.
 * @property {IFinderSnippetSegment[][]} snippets - Empty snippets dropped.
 * @property {boolean} selectable - `false` only when the server sent `selectable: false`: the
 *   hit may be shown but not selected, restored or added to a project.
 * @property {{itemId: string}|null} inProject
 */

/**
 * One value of a facet block, with its count for the current search.
 *
 * @typedef {Object} IFinderFacetBlockValue
 * @property {string} value
 * @property {string} label
 * @property {number} count
 * @property {boolean} selected - The value is in the request's `filters`.
 */

/**
 * The counts of one facet for a search (E3 `facets[]`, page 1 only;
 * backend.md 1.3).
 *
 * @typedef {Object} IFinderFacetBlock
 * @property {string} id
 * @property {string} label
 * @property {'terms'|'tree'|'date'} kind
 * @property {IFinderFacetBlockValue[]} values
 * @property {boolean} hasMore - More values than shown; E4 lists them.
 */

/**
 * E3 as the server sends it.
 *
 * @typedef {Object} IFinderWireSearchPage
 * @property {IFinderWireHit[]} items
 * @property {string|null} nextCursor - Opaque: send it back unchanged, never read it.
 * @property {number} total
 * @property {boolean} truncated - Paging stops at 1,000 hits.
 * @property {IFinderFacetBlock[]|null} facets - `null` on page 2 and later, and with `facets: false`.
 * @property {string} profileId - The profile that ran, also when the request named none.
 */

/**
 * E3 as the hooks hold it (what `searchIFinderDocuments` resolves to).
 *
 * @typedef {Object} IFinderSearchPage
 * @property {IFinderHit[]} items
 * @property {string|null} nextCursor
 * @property {number} total
 * @property {boolean} truncated
 * @property {IFinderFacetBlock[]|null} facets
 * @property {string|null} profileId
 */

/**
 * One value of E4. For a tree facet `value` is one folder level: the path of
 * that folder is the request's `node` plus `value` ({@link childNodeOf}).
 *
 * @typedef {Object} IFinderFacetValue
 * @property {string} value
 * @property {string} label
 * @property {number} count
 * @property {boolean} [hasChildren] - Tree facets only.
 */

/**
 * E4 `POST /api/integrations/ifinder/facets/{facetId}/_search`.
 *
 * @typedef {Object} IFinderFacetValuesPage
 * @property {IFinderFacetValue[]} items
 * @property {null} nextCursor - Always `null` in v1.
 * @property {boolean} complete - `false` when iFinder holds more values than it returns.
 * @property {boolean} filtered - `false` when a filter could not be applied to the counts.
 */

/**
 * E5/E6 answer (`201` when at least one was added, else `200`).
 *
 * @typedef {Object} IFinderBatchAddResult
 * @property {Object[]} items - The project items of `added` only, serialized as the project
 *   routes do; their ids are exactly what Undo removes. An `alreadyMember` document was in
 *   the project before and stays there.
 * @property {string[]} added - Document ids.
 * @property {string[]} alreadyMember - Document ids.
 * @property {Array<{documentId: string, code: string}>} skipped - `code`: `NOT_FOUND`,
 *   `QUOTA_FILES`, `INTEGRATION_SCOPE_NOT_ALLOWED`, ….
 */

/**
 * An error body (`application/problem+json`, RFC 9457, plus `code`).
 *
 * `detail` and every `errors[].message` are iHub's own text: never iFinder's,
 * and never an echo of the request's `q`, `prefix` or filter values, so they
 * may be shown and logged.
 *
 * @typedef {Object} Problem
 * @property {string} type - `urn:ihub:problem:<code>` ({@link PROBLEM_TYPE_PREFIX}).
 * @property {string} title
 * @property {number} status
 * @property {string} detail
 * @property {string} code - A registry code of `shared/apiErrors.js`.
 * @property {Object} [details]
 * @property {Array<{pointer: string, code: string, message: string}>} [errors] - Validation only.
 */

/**
 * A failed browser call as a hook holds it. A hook never holds one for an
 * abort: {@link browserErrorOf} returns `null` there.
 *
 * @typedef {Object} IFinderBrowserError
 * @property {string|null} code - The problem's `code`; `null` without one (network, proxy page).
 * @property {number|null} status - HTTP status; `null` when no answer arrived.
 * @property {string|null} detail - The problem's `detail`.
 * @property {IFinderProblemDetails|null} details
 * @property {Array<{pointer: string, code: string, message: string}>} errors
 * @property {number|null} retryAfter - Seconds, from `Retry-After` (seconds or an HTTP date).
 * @property {boolean} timeout - The client gave up waiting (no answer).
 * @property {string|null} requestId - The server's id of the failed request, for support: the
 *   `X-Request-Id` header or the problem's `requestId`, when either is sent and is a plain
 *   token ({@link requestIdOf}); `null` otherwise. The server does not send one yet (S1b adds it).
 */

/**
 * The `details` of a problem the browser reads (plan 4.4); every other member is dropped.
 *
 * @typedef {Object} IFinderProblemDetails
 * @property {string} [reason] - `FORBIDDEN`, `UPSTREAM_ERROR`, `IFINDER_FACET_UNAVAILABLE`.
 * @property {string[]} [available] - `INTEGRATION_SCOPE_NOT_ALLOWED`: profile ids.
 * @property {number} [limit] - `QUOTA_FILES`.
 * @property {number} [used] - `QUOTA_FILES`.
 * @property {string[]} [documentIds] - `DOCUMENT_NOT_READABLE` (a smart collection's add,
 *   refused as a whole): the documents the user cannot read.
 */

// ─────────────────────────── normalisers ───────────────────────────

const isNonEmptyString = value => typeof value === 'string' && value.length > 0;
const stringOrNull = value => (isNonEmptyString(value) ? value : null);
const stringsOf = value => (Array.isArray(value) ? value.filter(isNonEmptyString) : []);
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const listOf = value => (Array.isArray(value) ? value : []);
/** A count: a non-negative integer, else 0. */
const countOf = value => (Number.isInteger(value) && value >= 0 ? value : 0);

/**
 * An absolute `http:` or `https:` URL, else `null`. Parsed without a base, so
 * a relative (`/api/…`) or protocol-relative (`//host`) link is no link, and
 * `javascript:`, `data:` and every other scheme are dropped.
 *
 * @param {unknown} value
 * @returns {string|null} The URL as the parser serialises it.
 */
function httpUrlOrNull(value) {
  if (!isNonEmptyString(value)) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
}

/**
 * The snippet segments of a hit, kept as segments: only `{ text, match }`
 * pairs with string text pass; empty snippets are dropped. Nothing is joined
 * into markup.
 *
 * @param {unknown} snippets
 * @returns {IFinderSnippetSegment[][]}
 */
function snippetsOf(snippets) {
  return listOf(snippets)
    .map(snippet =>
      listOf(snippet)
        .filter(segment => isPlainObject(segment) && typeof segment.text === 'string')
        .map(segment => ({ text: segment.text, match: segment.match === true }))
        .filter(segment => segment.text.length > 0)
    )
    .filter(snippet => snippet.length > 0);
}

/**
 * A hit as the hooks hold it. Missing optional fields become `null` or `[]`;
 * an unknown `fileType` becomes `other`; a `deepLink` that is not an absolute
 * `http:`/`https:` URL becomes `null`. `selectable` is `false` exactly when the
 * server sent `selectable: false`, else `true`; the server decides it, the
 * client never checks the id itself.
 *
 * Defence in depth, failing closed: E3 hits carry no access mark (the server
 * searches as the caller). Should one arrive with an `access` member that is
 * not exactly `'granted'`, every field but `documentId` and `inProject` is
 * blanked, whatever else the server sent.
 *
 * @param {IFinderWireHit} hit - One entry of E3 `items`.
 * @returns {IFinderHit|null} `null` for an entry without a document id, which
 *   cannot be selected or keyed.
 *
 * @example
 * normalizeHit({ documentId: 'd1', title: 'Rahmenvertrag', fileType: 'pdf' });
 * // → { documentId: 'd1', title: 'Rahmenvertrag', fileType: 'pdf', fileName: null, …,
 * //     creators: [], path: [], snippets: [], selectable: true, inProject: null }
 */
export function normalizeHit(hit) {
  if (!isPlainObject(hit) || !isNonEmptyString(hit.documentId)) return null;
  const inProject =
    isPlainObject(hit.inProject) && isNonEmptyString(hit.inProject.itemId)
      ? { itemId: hit.inProject.itemId }
      : null;
  const blank = {
    documentId: hit.documentId,
    title: '',
    fileName: null,
    mediaType: null,
    fileType: 'other',
    sizeBytes: null,
    modifiedAt: null,
    creators: [],
    source: null,
    path: [],
    deepLink: null,
    snippets: [],
    selectable: hit.selectable !== false,
    inProject
  };
  if (Object.hasOwn(hit, 'access') && hit.access !== 'granted') return blank;
  return {
    ...blank,
    title: typeof hit.title === 'string' ? hit.title : '',
    fileName: stringOrNull(hit.fileName),
    mediaType: stringOrNull(hit.mediaType),
    fileType: FILE_TYPES.includes(hit.fileType) ? hit.fileType : 'other',
    sizeBytes: Number.isFinite(hit.sizeBytes) && hit.sizeBytes >= 0 ? hit.sizeBytes : null,
    modifiedAt: stringOrNull(hit.modifiedAt),
    creators: stringsOf(hit.creators),
    source: stringOrNull(hit.source),
    path: stringsOf(hit.path),
    deepLink: httpUrlOrNull(hit.deepLink),
    snippets: snippetsOf(hit.snippets)
  };
}

/**
 * The facet blocks of an E3 page 1 (backend.md 1.3): blocks without an id or
 * with an unknown kind are dropped, values without a value are dropped, a
 * missing label reads as the id or value, a count that is no non-negative
 * integer reads as 0.
 *
 * @param {unknown} facets - E3 `facets`.
 * @returns {IFinderFacetBlock[]|null} `null` when the page carries none (page 2+, `facets: false`).
 */
export function normalizeFacetBlocks(facets) {
  if (!Array.isArray(facets)) return null;
  return facets
    .filter(
      block =>
        isPlainObject(block) && isNonEmptyString(block.id) && FACET_KINDS.includes(block.kind)
    )
    .map(block => ({
      id: block.id,
      label: stringOrNull(block.label) ?? block.id,
      kind: block.kind,
      values: listOf(block.values)
        .filter(entry => isPlainObject(entry) && isNonEmptyString(entry.value))
        .map(entry => ({
          value: entry.value,
          label: stringOrNull(entry.label) ?? entry.value,
          count: countOf(entry.count),
          selected: entry.selected === true
        })),
      hasMore: block.hasMore === true
    }));
}

/**
 * One E3 page as the hooks hold it: hits through {@link normalizeHit}
 * (entries without an id dropped), facet blocks through
 * {@link normalizeFacetBlocks}, defaults for every other member.
 *
 * @param {IFinderWireSearchPage} page
 * @returns {IFinderSearchPage}
 */
export function normalizeSearchPage(page) {
  const data = isPlainObject(page) ? page : {};
  const items = listOf(data.items).map(normalizeHit).filter(Boolean);
  return {
    items,
    nextCursor: stringOrNull(data.nextCursor),
    total: Number.isInteger(data.total) && data.total >= 0 ? data.total : items.length,
    truncated: data.truncated === true,
    facets: normalizeFacetBlocks(data.facets),
    profileId: stringOrNull(data.profileId)
  };
}

/**
 * The E1 profile listing as the hooks hold it. Entries without an id are
 * dropped and a missing name reads as the id; an unknown `hint` reads as
 * `null`, an unknown `source` as `configured-default` (not the caller's own
 * list); the folder facet is offered unless `capabilities.tree` is `false`.
 *
 * @param {unknown} listing - E1's answer.
 * @returns {IFinderProfileListing}
 */
export function normalizeProfileListing(listing) {
  const data = isPlainObject(listing) ? listing : {};
  return {
    items: listOf(data.items)
      .filter(entry => isPlainObject(entry) && isNonEmptyString(entry.id))
      .map(entry => ({
        id: entry.id,
        name: stringOrNull(entry.name) ?? entry.id,
        isDefault: entry.isDefault === true
      })),
    defaultProfile: stringOrNull(data.defaultProfile),
    fixed: data.fixed === true,
    hint: PROFILE_HINTS.includes(data.hint) ? data.hint : null,
    capabilities: { tree: !(isPlainObject(data.capabilities) && data.capabilities.tree === false) },
    source: PROFILE_SOURCES.includes(data.source) ? data.source : 'configured-default'
  };
}

/**
 * The E2 profile config as the hooks hold it. Facets without an id or with an
 * unknown kind are dropped (the panel could not render them), at most 10 stay;
 * `expanded` is kept when it is a boolean, `presets` on a date facet only; sort
 * options outside {@link SORT_IDS} are dropped. `fallbackReason` is kept with
 * `source: 'fallback'` only.
 *
 * @param {unknown} config - E2's answer.
 * @returns {IFinderProfileConfig}
 */
export function normalizeProfileConfig(config) {
  const data = isPlainObject(config) ? config : {};
  const id = typeof data.id === 'string' ? data.id : '';
  const source = data.source === 'fallback' ? 'fallback' : 'ifinder';
  return {
    id,
    name: stringOrNull(data.name) ?? id,
    source,
    ...(source === 'fallback' && FALLBACK_REASONS.includes(data.fallbackReason)
      ? { fallbackReason: data.fallbackReason }
      : {}),
    facets: listOf(data.facets)
      .filter(
        facet =>
          isPlainObject(facet) && isNonEmptyString(facet.id) && FACET_KINDS.includes(facet.kind)
      )
      .slice(0, 10)
      .map(facet => ({
        id: facet.id,
        label: stringOrNull(facet.label) ?? facet.id,
        kind: facet.kind,
        ...(typeof facet.expanded === 'boolean' ? { expanded: facet.expanded } : {}),
        ...(facet.kind === 'date' && Array.isArray(facet.presets)
          ? { presets: stringsOf(facet.presets) }
          : {})
      })),
    sortOptions: listOf(data.sortOptions)
      .filter(option => isPlainObject(option) && SORT_IDS.includes(option.id))
      .map(option => ({ id: option.id, label: stringOrNull(option.label) ?? option.id }))
  };
}

/**
 * The E8 field list as the hooks hold it: entries without an id or with a kind
 * other than {@link ADDABLE_FIELD_KINDS} are dropped, a missing label reads as
 * the id, an id seen before is dropped, at most {@link MAX_ADDABLE_FIELDS} stay.
 * The server's order (by label) is kept.
 *
 * @param {unknown} data - E8's answer.
 * @returns {{items: IFinderAddableField[]}}
 *
 * @example
 * normalizeAddableFields({ items: [{ id: 'creators.keyword', label: 'Author', kind: 'terms' }] });
 * // { items: [{ id: 'creators.keyword', label: 'Author', kind: 'terms' }] }
 */
export function normalizeAddableFields(data) {
  const seen = new Set();
  const items = listOf(isPlainObject(data) ? data.items : null)
    .filter(
      entry =>
        isPlainObject(entry) &&
        isNonEmptyString(entry.id) &&
        ADDABLE_FIELD_KINDS.includes(entry.kind) &&
        !seen.has(entry.id) &&
        seen.add(entry.id)
    )
    .slice(0, MAX_ADDABLE_FIELDS)
    .map(entry => ({
      id: entry.id,
      label: stringOrNull(entry.label) ?? entry.id,
      kind: entry.kind
    }));
  return { items };
}

/**
 * The `hasChildren` of a value as the hooks hold it: kept when it is a
 * boolean, and always `false` for a folder at {@link MAX_TREE_DEPTH}, whatever
 * the server says (fail closed: expanding it would need a longer path than the
 * server accepts). `undefined` means "leave the member out".
 *
 * @param {unknown} hasChildren - The value's `hasChildren` as the server sent it.
 * @param {boolean} atDepthLimit
 * @returns {boolean|undefined}
 */
function hasChildrenOf(hasChildren, atDepthLimit) {
  if (atDepthLimit) return false;
  return typeof hasChildren === 'boolean' ? hasChildren : undefined;
}

/**
 * The E4 values as the hooks hold them. Values without a value are dropped,
 * a missing label reads as the value, a count that is no non-negative integer
 * reads as 0, `hasChildren` is kept when it is a boolean. `complete` and
 * `filtered` are `true` only when the server says so.
 *
 * For a tree facet, pass the request's `node`: its values sit one level
 * below it, and values at {@link MAX_TREE_DEPTH} (a `node` of 31 or more
 * levels) get `hasChildren: false`, as backend.md E4 says the server sends
 * them. Values at depth 31 or less keep what the server sent.
 *
 * @param {unknown} page - E4's answer.
 * @param {Object} [request]
 * @param {unknown} [request.node] - The `node` the E4 request was sent with (`[]` or
 *   absent for the root or a terms facet).
 * @returns {IFinderFacetValuesPage}
 *
 * @example
 * normalizeFacetValuesPage(answer, { node: request.node });
 */
export function normalizeFacetValuesPage(page, { node } = {}) {
  const data = isPlainObject(page) ? page : {};
  const valueDepth = (Array.isArray(node) ? node.length : 0) + 1;
  const atDepthLimit = valueDepth >= MAX_TREE_DEPTH;
  return {
    items: listOf(data.items)
      .filter(entry => isPlainObject(entry) && isNonEmptyString(entry.value))
      .map(entry => {
        const hasChildren = hasChildrenOf(entry.hasChildren, atDepthLimit);
        return {
          value: entry.value,
          label: stringOrNull(entry.label) ?? entry.value,
          count: countOf(entry.count),
          ...(hasChildren === undefined ? {} : { hasChildren })
        };
      }),
    nextCursor: null,
    complete: data.complete === true,
    filtered: data.filtered === true
  };
}

/**
 * The folder path of a tree value: the `node` the E4 request was sent with,
 * plus the value's own level. Send it as the next E4 `node` (its children)
 * or as a filter `{ facet, node }`. Always an array: levels are never joined
 * into one string, so a level may hold any character the server allows.
 *
 * @param {string[]} requestNode - The `node` of the E4 request (`[]` for the root).
 * @param {string} value - `items[].value` of its answer.
 * @returns {string[]} A new array of at most {@link MAX_TREE_DEPTH} levels.
 * @throws {TypeError} When `requestNode` is not an array of non-empty strings or
 *   `value` is not a non-empty string.
 * @throws {RangeError} When the path would be longer than {@link MAX_TREE_DEPTH}
 *   levels, which the server refuses (a `requestNode` of 32 or more levels).
 *
 * @example
 * childNodeOf(['SharePoint', 'Einkauf'], 'Verträge'); // → ['SharePoint', 'Einkauf', 'Verträge']
 * childNodeOf([], 'SharePoint'); // → ['SharePoint']
 */
export function childNodeOf(requestNode, value) {
  if (!Array.isArray(requestNode) || !requestNode.every(isNonEmptyString)) {
    throw new TypeError('The request node must be an array of folder levels.');
  }
  if (!isNonEmptyString(value)) throw new TypeError('A folder level must be a non-empty string.');
  if (requestNode.length >= MAX_TREE_DEPTH) {
    throw new RangeError(`A folder path has at most ${MAX_TREE_DEPTH} levels.`);
  }
  return [...requestNode, value];
}

// ─────────────────────────── errors ───────────────────────────

/**
 * The axios error behind an error: itself, or the one `enhanceApiError`
 * (`api/utils/apiErrors.js`) wrapped as `originalError`.
 *
 * @param {unknown} error
 * @returns {Object|null}
 */
function transportErrorOf(error) {
  if (!error || typeof error !== 'object') return null;
  if (error.originalError && typeof error.originalError === 'object') return error.originalError;
  return error;
}

/**
 * The problem+json body of a failed call, from an axios error or from the
 * error `enhanceApiError` made of one. Only iHub's own problems count: the
 * body's `type` starts with {@link PROBLEM_TYPE_PREFIX} and its `code` is a
 * string. The body comes back as sent; {@link browserErrorOf} is what reads it.
 *
 * @param {unknown} error
 * @returns {Problem|null} `null` when the answer carried no iHub problem body
 *   (no answer, an HTML page or JSON of a proxy).
 */
export function problemOf(error) {
  const data = transportErrorOf(error)?.response?.data;
  if (!isPlainObject(data)) return null;
  const isIHubProblem =
    typeof data.type === 'string' &&
    data.type.startsWith(PROBLEM_TYPE_PREFIX) &&
    isNonEmptyString(data.code);
  return isIHubProblem ? data : null;
}

/**
 * The registry code of a failed call (`problem.code`): what a client branches
 * on. Never axios' own `error.code` (`ERR_BAD_REQUEST`, `ERR_CANCELED`).
 *
 * @param {unknown} error
 * @returns {string|null}
 *
 * @example
 * if (errorCodeOf(error) === 'INVALID_CURSOR') restartFromPageOne();
 */
export function errorCodeOf(error) {
  return problemOf(error)?.code ?? null;
}

/**
 * The validation items of a problem: entries whose `pointer` and `code` are
 * strings, as `{ pointer, code, message }` with `message` a string (`''` when
 * missing). Other members are dropped.
 *
 * @param {unknown} errors
 * @returns {Array<{pointer: string, code: string, message: string}>}
 */
function validationErrorsOf(errors) {
  return listOf(errors)
    .filter(
      entry =>
        isPlainObject(entry) && typeof entry.pointer === 'string' && isNonEmptyString(entry.code)
    )
    .map(entry => ({
      pointer: entry.pointer,
      code: entry.code,
      message: typeof entry.message === 'string' ? entry.message : ''
    }));
}

/**
 * The members of a problem's `details` the browser reads, each with its
 * type; `null` when none is there.
 *
 * @param {unknown} details
 * @returns {IFinderProblemDetails|null}
 */
function problemDetailsOf(details) {
  if (!isPlainObject(details)) return null;
  const known = {
    ...(isNonEmptyString(details.reason) ? { reason: details.reason } : {}),
    ...(Array.isArray(details.available) ? { available: stringsOf(details.available) } : {}),
    ...(Number.isInteger(details.limit) && details.limit >= 0 ? { limit: details.limit } : {}),
    ...(Number.isInteger(details.used) && details.used >= 0 ? { used: details.used } : {}),
    ...(Array.isArray(details.documentIds) ? { documentIds: stringsOf(details.documentIds) } : {})
  };
  return Object.keys(known).length > 0 ? known : null;
}

/**
 * Seconds from a `Retry-After` header: a number of seconds, or an HTTP date
 * turned into the seconds until then (0 for a date in the past); `null`
 * without a readable header.
 *
 * @param {Object} [response] - The axios response.
 * @returns {number|null}
 */
function retryAfterOf(response) {
  const headers = response?.headers;
  const raw =
    typeof headers?.get === 'function'
      ? headers.get('retry-after')
      : (headers?.['retry-after'] ?? headers?.['Retry-After']);
  const text = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
  if (/^\d+$/.test(text)) return Number.parseInt(text, 10);
  if (!/[A-Za-z]/.test(text)) return null; // an HTTP date names its day and month
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - Date.now()) / 1000)) : null;
}

/** A token as support reads it: 1–64 letters, digits, `-`, `_` or `.`. */
const PLAIN_TOKEN = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Whether a value is a plain token: a string of 1–64 letters, digits, `-`,
 * `_` or `.`. Request ids and error codes pass this test before they are
 * shown, so nothing the server echoed from the request (a query, a path) can
 * reach the screen through them.
 *
 * @param {unknown} value
 * @returns {boolean}
 *
 * @example
 * isPlainToken('req_7f3a.1');      // true
 * isPlainToken('<img onerror=x>'); // false
 */
export function isPlainToken(value) {
  return typeof value === 'string' && PLAIN_TOKEN.test(value);
}

/**
 * The id of a failed request, for the "Error code" line of a server error:
 * the `X-Request-Id` response header when it is a plain token, else the
 * problem's `requestId` when that is one ({@link isPlainToken}).
 *
 * @param {Object|null} response - The axios response of the failed call.
 * @param {Problem|null} problem
 * @returns {string|null}
 */
function requestIdOf(response, problem) {
  const headers = response?.headers;
  const header =
    typeof headers?.get === 'function'
      ? headers.get('x-request-id')
      : (headers?.['x-request-id'] ?? headers?.['X-Request-Id']);
  if (isPlainToken(header)) return header;
  return isPlainToken(problem?.requestId) ? problem.requestId : null;
}

/** axios' codes for a request that ran into its own timeout. */
const TIMEOUT_CODES = Object.freeze(['ECONNABORTED', 'ETIMEDOUT']);

/**
 * A failed call as a hook keeps it in its `error` state, or `null` for an
 * abort, which shows nothing. Every member is normalised: strings where
 * strings are expected, known `details` members only.
 *
 * @param {unknown} error - What an `ifinderBrowser` API function rejected with.
 * @returns {IFinderBrowserError|null}
 */
export function browserErrorOf(error) {
  if (isAbort(error)) return null;
  const transport = transportErrorOf(error);
  const response = transport?.response;
  const problem = problemOf(error);
  return {
    code: problem?.code ?? null,
    status: Number.isInteger(response?.status) ? response.status : null,
    detail: stringOrNull(problem?.detail),
    details: problemDetailsOf(problem?.details),
    errors: validationErrorsOf(problem?.errors),
    retryAfter: retryAfterOf(response),
    timeout: !response && (error?.isTimeout === true || TIMEOUT_CODES.includes(transport?.code)),
    requestId: requestIdOf(response, problem)
  };
}
