// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The contract between the iFinder browser and the server: the shapes of the
 * routes E1–E6 (implementation plan, section 4) as JSDoc typedefs, the
 * normalisers that turn a server answer into what the hooks hold, and the
 * error helpers the hooks branch on.
 *
 * The server decides, the client renders: every label, file type, snippet
 * segment and "you cannot open this" mark comes from the server. Nothing here
 * infers one from another field. The shared fixtures in
 * `tests/fixtures/ifinder-browser/` are the contract in data; a change to a
 * shape here is a change to those files, and to the server routes that import
 * them.
 *
 * This module has no imports on purpose: the API client
 * (`api/endpoints/ifinderBrowser.js`) and the test mocks use it, and it must
 * stay free of React, axios and i18n.
 *
 * @module features/ifinder-browser/contract
 */

// ─────────────────────────── closed value sets ───────────────────────────

/** Kinds of a facet (E2 `facets[].kind`). */
export const FACET_KINDS = Object.freeze(['terms', 'tree', 'date']);

/** Sort ids the server accepts (E3 `sort`). */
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

/** Why the profile list is short or empty (E1 `hint`). */
export const PROFILE_HINTS = Object.freeze(['forbidden', 'unavailable', 'no-profiles']);

/** Why a profile's facets are the fallback set (E2 `fallbackReason`). */
export const FALLBACK_REASONS = Object.freeze([
  'forbidden',
  'unavailable',
  'unreadable',
  'legacy_facets'
]);

/**
 * Codes of the items of a `VALIDATION_FAILED` problem's `errors[]` that the
 * browser branches on. They are not registry codes of `shared/apiErrors.js`.
 */
export const VALIDATION_ITEM_CODES = Object.freeze({
  QUERY_SYNTAX: 'QUERY_SYNTAX',
  UNKNOWN_FACET: 'UNKNOWN_FACET',
  UNSUPPORTED_CHARACTERS: 'UNSUPPORTED_CHARACTERS'
});

/** Access of a hit: `denied` is a hit the viewer may not open, with its fields blanked. */
export const HIT_ACCESS = Object.freeze({ GRANTED: 'granted', DENIED: 'denied' });

// ─────────────────────────── request shapes (plan 4.2) ───────────────────────────

/**
 * One filter. Exactly one of `values`, `node` or `range` is set; a filter is
 * never a raw query string.
 *
 * @typedef {Object} IFinderFilter
 * @property {string} facet - A facet id of the profile (E2 `facets[].id`).
 * @property {string[]} [values] - Terms facet: 1–50 values, OR within the facet.
 * @property {boolean} [exclude] - Terms facet: none of `values`.
 * @property {string[]} [node] - Tree facet: the folder path, 1–32 levels.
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
 * @property {string} q - 0–1000 characters; empty browses newest first.
 * @property {IFinderFilter[]} [filters] - At most 20.
 * @property {IFinderSort} [sort]
 * @property {number} [limit] - Default 20, capped at 50 by the server.
 * @property {string} [cursor] - `nextCursor` of the previous page.
 * @property {boolean} [facets] - Default `true`; ignored with a cursor.
 * @property {string} [projectId] - Marks hits already in this project (`inProject`).
 * @property {string} [lang]
 * @property {string[]} [documentIds] - At most 200; restores a stored selection.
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

// ─────────────────────────── response shapes (plan 4.3) ───────────────────────────

/**
 * E1 `GET /api/integrations/ifinder/profiles`.
 *
 * @typedef {Object} IFinderProfileListing
 * @property {Array<{id: string, name: string, isDefault: boolean}>} items
 * @property {string|null} defaultProfile
 * @property {boolean} fixed - Only the default may be used.
 * @property {'forbidden'|'unavailable'|'no-profiles'|null} hint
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
 * @property {string[]} [presets] - Date facets: preset ids such as `7d`, `30d`, `12m`.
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
 * One piece of a snippet: plain text, `match` for the words the search found.
 * Never HTML: render `text` as text.
 *
 * @typedef {Object} IFinderSnippetSegment
 * @property {string} text
 * @property {boolean} match
 */

/**
 * A hit as the server sends it (E3 `items[]`). A hit the viewer may not open
 * has `access: 'denied'` and its descriptive fields blanked (`null` or `[]`).
 *
 * @typedef {Object} IFinderWireHit
 * @property {string} documentId
 * @property {'granted'|'denied'} [access] - Absent means `granted`.
 * @property {string|null} title
 * @property {string|null} [fileName]
 * @property {string|null} [mediaType] - MIME type.
 * @property {string|null} [fileType] - One of {@link FILE_TYPES}.
 * @property {number|null} [sizeBytes]
 * @property {string|null} [modifiedAt] - ISO 8601.
 * @property {string[]} [creators]
 * @property {string|null} [source] - The iFinder source name, e.g. `SharePoint Einkauf`.
 * @property {string[]} [path] - Folder levels, outermost first.
 * @property {string|null} [deepLink]
 * @property {IFinderSnippetSegment[][]} [snippets] - At most 3.
 * @property {{itemId: string}} [inProject] - Only when the request named a project.
 */

/**
 * A hit as the hooks hold it: every field present, typed, and blanked for a
 * denied hit whatever the server sent.
 *
 * @typedef {Object} IFinderHit
 * @property {string} documentId
 * @property {'granted'|'denied'} access
 * @property {string} title - Empty for a denied hit or when iFinder has none.
 * @property {string|null} fileName
 * @property {string|null} mediaType
 * @property {'pdf'|'word'|'excel'|'powerpoint'|'email'|'web'|'image'|'other'} fileType
 * @property {number|null} sizeBytes
 * @property {string|null} modifiedAt
 * @property {string[]} creators
 * @property {string|null} source
 * @property {string[]} path
 * @property {string|null} deepLink
 * @property {IFinderSnippetSegment[][]} snippets - Empty snippets dropped.
 * @property {{itemId: string}|null} inProject
 */

/**
 * One value of a facet block, with its count for the current search.
 *
 * @typedef {Object} IFinderFacetBlockValue
 * @property {string} value
 * @property {string} label
 * @property {number} count
 * @property {boolean} selected
 */

/**
 * The counts of one facet for a search (E3 `facets[]`, page 1 only).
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
 * @property {string|null} nextCursor
 * @property {number} total
 * @property {boolean} truncated - Paging stops at 1,000 hits.
 * @property {IFinderFacetBlock[]|null} facets - `null` on page 2 and later.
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
 * One value of E4. For a tree facet `value` is the last level only and `node`
 * the whole path the server built from the request's `node` plus that level:
 * send it as the next E4 `node` or as a filter's `node`.
 *
 * @typedef {Object} IFinderFacetValue
 * @property {string} value
 * @property {string} label
 * @property {number} count
 * @property {boolean} [hasChildren] - Tree facets only.
 * @property {string[]} [node] - Tree facets only.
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
 * @property {Object[]} items - The project items of `added` and `alreadyMember`, serialized as the
 *   project routes do; their ids are what Undo removes.
 * @property {string[]} added - Document ids.
 * @property {string[]} alreadyMember - Document ids.
 * @property {Array<{documentId: string, code: string}>} skipped - `code`: `NOT_FOUND`,
 *   `QUOTA_FILES`, `INTEGRATION_SCOPE_NOT_ALLOWED`, ….
 */

/**
 * An error body (`application/problem+json`, RFC 9457, plus `code`).
 *
 * @typedef {Object} Problem
 * @property {string} type - `urn:ihub:problem:<code>`.
 * @property {string} title
 * @property {number} status
 * @property {string} detail - Ours, never iFinder's text or the query.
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
 * @property {Object|null} details
 * @property {Array<{pointer: string, code: string, message: string}>} errors
 * @property {number|null} retryAfter - Seconds, from `Retry-After`.
 * @property {boolean} timeout - The client gave up waiting (no answer).
 */

// ─────────────────────────── normalisers ───────────────────────────

const isNonEmptyString = value => typeof value === 'string' && value.length > 0;
const stringOrNull = value => (isNonEmptyString(value) ? value : null);
const stringsOf = value => (Array.isArray(value) ? value.filter(isNonEmptyString) : []);
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The snippet segments of a hit, kept as segments: only `{ text, match }`
 * pairs with string text pass; empty snippets are dropped. Nothing is joined
 * into markup.
 *
 * @param {unknown} snippets
 * @returns {IFinderSnippetSegment[][]}
 */
function snippetsOf(snippets) {
  if (!Array.isArray(snippets)) return [];
  return snippets
    .map(snippet =>
      Array.isArray(snippet)
        ? snippet
            .filter(segment => isPlainObject(segment) && typeof segment.text === 'string')
            .map(segment => ({ text: segment.text, match: segment.match === true }))
            .filter(segment => segment.text.length > 0)
        : []
    )
    .filter(snippet => snippet.length > 0);
}

/**
 * A hit as the hooks hold it. Missing optional fields become `null` or `[]`;
 * an unknown `fileType` becomes `other`; a hit with `access: 'denied'` keeps
 * only its id and `inProject`, whatever else the server sent.
 *
 * @param {IFinderWireHit} hit - One entry of E3 `items`.
 * @returns {IFinderHit|null} `null` for an entry without a document id, which
 *   cannot be selected or keyed.
 *
 * @example
 * normalizeHit({ documentId: 'd1', title: 'Rahmenvertrag', fileType: 'pdf' });
 * // → { documentId: 'd1', access: 'granted', title: 'Rahmenvertrag', fileType: 'pdf',
 * //     fileName: null, …, creators: [], path: [], snippets: [], inProject: null }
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
    inProject
  };
  if (hit.access === HIT_ACCESS.DENIED) return { ...blank, access: HIT_ACCESS.DENIED };
  return {
    ...blank,
    access: HIT_ACCESS.GRANTED,
    title: typeof hit.title === 'string' ? hit.title : '',
    fileName: stringOrNull(hit.fileName),
    mediaType: stringOrNull(hit.mediaType),
    fileType: FILE_TYPES.includes(hit.fileType) ? hit.fileType : 'other',
    sizeBytes: Number.isFinite(hit.sizeBytes) && hit.sizeBytes >= 0 ? hit.sizeBytes : null,
    modifiedAt: stringOrNull(hit.modifiedAt),
    creators: stringsOf(hit.creators),
    source: stringOrNull(hit.source),
    path: stringsOf(hit.path),
    deepLink: stringOrNull(hit.deepLink),
    snippets: snippetsOf(hit.snippets)
  };
}

/**
 * One E3 page as the hooks hold it: hits through {@link normalizeHit}
 * (entries without an id dropped), defaults for every other member.
 *
 * @param {IFinderWireSearchPage} page
 * @returns {IFinderSearchPage}
 */
export function normalizeSearchPage(page) {
  const data = isPlainObject(page) ? page : {};
  const items = (Array.isArray(data.items) ? data.items : []).map(normalizeHit).filter(Boolean);
  return {
    items,
    nextCursor: stringOrNull(data.nextCursor),
    total: Number.isInteger(data.total) && data.total >= 0 ? data.total : items.length,
    truncated: data.truncated === true,
    facets: Array.isArray(data.facets) ? data.facets : null,
    profileId: stringOrNull(data.profileId)
  };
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
 * Whether one error object is a cancellation: axios' `CanceledError`
 * (`ERR_CANCELED`, `__CANCEL__`) or a DOM `AbortError`.
 *
 * @param {Object} error
 * @returns {boolean}
 */
function isCancellation(error) {
  return (
    error.__CANCEL__ === true ||
    error.code === 'ERR_CANCELED' ||
    error.name === 'CanceledError' ||
    error.name === 'AbortError'
  );
}

/**
 * Whether a call failed because its signal was aborted (a newer search
 * replaced it, the dialog closed). An abort is no error: a hook drops it and
 * shows nothing. Recognises the axios cancellation itself and the error
 * `handleApiResponse` throws for it, which `enhanceApiError` wraps (its
 * message then reads "canceled" and its `status` 500).
 *
 * @param {unknown} error
 * @returns {boolean}
 *
 * @example
 * try {
 *   await searchIFinderDocuments({ q, signal });
 * } catch (error) {
 *   if (isAbort(error)) return; // replaced or closed: nothing to show
 *   setError(browserErrorOf(error));
 * }
 */
export function isAbort(error) {
  if (!error || typeof error !== 'object') return false;
  if (isCancellation(error)) return true;
  const transport = transportErrorOf(error);
  return transport !== error && transport !== null && isCancellation(transport);
}

/**
 * The problem+json body of a failed call, from an axios error or from the
 * error `enhanceApiError` made of one.
 *
 * @param {unknown} error
 * @returns {Problem|null} `null` when the answer carried no problem body (no
 *   answer, an HTML page of a proxy).
 */
export function problemOf(error) {
  const data = transportErrorOf(error)?.response?.data;
  return isPlainObject(data) && isNonEmptyString(data.code) ? data : null;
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
 * Seconds from a `Retry-After` header given as a number of seconds; `null`
 * for an HTTP date or no header.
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
  const seconds = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/**
 * A failed call as a hook keeps it in its `error` state, or `null` for an
 * abort, which shows nothing.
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
    details: isPlainObject(problem?.details) ? problem.details : null,
    errors: Array.isArray(problem?.errors) ? problem.errors : [],
    retryAfter: retryAfterOf(response),
    timeout: !response && (error?.isTimeout === true || transport?.code === 'ECONNABORTED')
  };
}
