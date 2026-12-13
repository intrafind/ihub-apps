// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';
import { handleApiResponse } from '../utils/requestHandler';
import { pathSegment } from '../utils/pathSegment';
import {
  assertSearchRequest,
  normalizeAddableFields,
  normalizeFacetValuesPage,
  normalizeProfileConfig,
  normalizeProfileListing,
  normalizeSearchPage
} from '../../features/ifinder-browser/contract';

/**
 * The iFinder browser API (`/api/integrations/ifinder/*`, routes E1–E4 and E8 of the
 * implementation plan, section 4): the caller's search profiles, one profile's
 * facets and sort options, a document search, the values of one facet and
 * the fields "+ Add filter" offers.
 * Server: `server/routes/integrations/ifinder.js`.
 *
 * Every call runs with the signed-in user's own iFinder rights and takes an
 * `AbortSignal`: the browser aborts a search a newer one replaces. An aborted
 * call rejects like any other; `isAbort(error)` of
 * `features/ifinder-browser/contract.js` tells it apart, and a hook shows
 * nothing for it. Other failures reject with the error `enhanceApiError`
 * makes; `errorCodeOf(error)` reads the problem's `code`. Every answer comes
 * back through a normaliser of the contract module, so a hook holds only the
 * members and types the contract names.
 *
 * Ids in a path (`profileId`, `facetId`) go through `pathSegment`: a
 * non-string, `''`, `.` or `..` rejects with a `TypeError` and sends nothing.
 *
 * Search and facet calls are `POST …/_search` with a body, so query text stays
 * out of URLs and access logs. Nothing here is cached in the client: the
 * profile config carries an `ETag` and `Cache-Control: private` for the
 * browser's own cache, and the hooks keep what they need for the dialog's life.
 *
 * @module api/endpoints/ifinderBrowser
 */

const IFINDER_PATH = '/integrations/ifinder';

/** One uncached, not deduplicated call through the shared error handling. */
const call = request => handleApiResponse(request, null, null, false);

/** `?lang=` when a language is given. */
const langParams = lang => (lang ? { lang } : undefined);

/** The members of an E3 body (plan 4.2); anything else would fail the server's strict schema. */
const SEARCH_BODY_KEYS = Object.freeze([
  'profileId',
  'q',
  'filters',
  'sort',
  'limit',
  'cursor',
  'facets',
  'projectId',
  'lang',
  'documentIds'
]);

/** The members of an E4 body (plan 4.2). */
const FACET_VALUES_BODY_KEYS = Object.freeze([
  'profileId',
  'q',
  'filters',
  'prefix',
  'node',
  'limit',
  'lang'
]);

/**
 * The request body: only the listed members, and only those with a value
 * (`undefined` and `null` are left out rather than sent).
 *
 * @param {Object} source
 * @param {readonly string[]} keys
 * @returns {Object}
 */
function bodyOf(source, keys) {
  const body = {};
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) body[key] = source[key];
  }
  return body;
}

/**
 * The search profiles the caller may search in (E1,
 * `GET /api/integrations/ifinder/profiles`). A failure to ask iFinder is no
 * error here: the configured default is listed and `hint` says why.
 *
 * @param {Object} [options]
 * @param {string} [options.lang] - Language of the profile names.
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<import('../../features/ifinder-browser/contract').IFinderProfileListing>}
 */
export const fetchIFinderProfiles = async ({ lang, signal } = {}) => {
  const data = await call(() =>
    apiClient.get(`${IFINDER_PATH}/profiles`, { params: langParams(lang), signal })
  );
  return normalizeProfileListing(data);
};

/**
 * One profile's facets and sort options (E2,
 * `GET /api/integrations/ifinder/profiles/{profileId}`). A profile the caller
 * may not use rejects with `INTEGRATION_SCOPE_NOT_ALLOWED` (403), whether it
 * exists or not.
 *
 * @param {Object} options
 * @param {string} options.profileId - One path segment (`pathSegment`).
 * @param {string} [options.lang] - Language of the labels.
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<import('../../features/ifinder-browser/contract').IFinderProfileConfig>}
 */
export const fetchIFinderProfileConfig = async ({ profileId, lang, signal } = {}) => {
  const path = `${IFINDER_PATH}/profiles/${pathSegment(profileId)}`;
  const data = await call(() => apiClient.get(path, { params: langParams(lang), signal }));
  return normalizeProfileConfig(data);
};

/**
 * The fields "+ Add filter" offers for one profile (E8,
 * `GET /api/integrations/ifinder/profiles/{profileId}/fields`, plan S14):
 * fields of iFinder's index beyond the profile's facets, by label. An empty
 * list means there is nothing to add, or iFinder's field list could not be
 * read; the panel then shows no "+ Add filter". A profile the caller may not
 * use rejects with `INTEGRATION_SCOPE_NOT_ALLOWED` (403), as E2 does.
 *
 * @param {Object} options
 * @param {string} options.profileId - One path segment (`pathSegment`).
 * @param {string} [options.lang] - Language of the labels.
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{items: import('../../features/ifinder-browser/contract').IFinderAddableField[]}>}
 */
export const fetchIFinderAddableFields = async ({ profileId, lang, signal } = {}) => {
  const path = `${IFINDER_PATH}/profiles/${pathSegment(profileId)}/fields`;
  const data = await call(() => apiClient.get(path, { params: langParams(lang), signal }));
  return normalizeAddableFields(data);
};

/**
 * Search documents (E3, `POST /api/integrations/ifinder/documents/_search`).
 * An empty `q` browses the profile newest first; the client never sends `*`.
 * With `documentIds` it restores a stored selection: 1–200 ids, never with a
 * `cursor`; anything else rejects (`assertSearchRequest`) and sends nothing.
 * A restore leaves `q` empty and sends no `filters` or `sort`: the server
 * refuses them beside `documentIds` (`NOT_WITH_DOCUMENT_IDS`).
 *
 * @param {import('../../features/ifinder-browser/contract').IFinderSearchRequest
 *   & {signal?: AbortSignal}} request - The body members of plan 4.2 plus the signal;
 *   `q` is `''` when it is missing, `undefined` or `null`.
 * @returns {Promise<import('../../features/ifinder-browser/contract').IFinderSearchPage>}
 *   The page as the hooks hold it: every hit through `normalizeHit`.
 *
 * @example
 * const page = await searchIFinderDocuments({
 *   profileId: 'contracts',
 *   q: 'rahmenvertrag',
 *   filters: [{ facet: 'application.keyword', values: ['PDF'] }],
 *   signal: controller.signal
 * });
 * // load more: { …same, cursor: page.nextCursor, facets: false }
 */
export const searchIFinderDocuments = async ({ signal, ...request } = {}) => {
  assertSearchRequest(request);
  // q is always sent: a missing, undefined or null q (no text typed yet) browses.
  const body = bodyOf({ ...request, q: request.q ?? '' }, SEARCH_BODY_KEYS);
  const data = await call(() =>
    apiClient.post(`${IFINDER_PATH}/documents/_search`, body, { signal })
  );
  return normalizeSearchPage(data);
};

/**
 * The values of one facet for the current search (E4,
 * `POST /api/integrations/ifinder/facets/{facetId}/_search`): the full list
 * behind "Show more", values starting with `prefix`, or the children of a
 * folder (`node`). A folder call iFinder cannot answer rejects with
 * `IFINDER_FACET_UNAVAILABLE` (502); the browser then hides the Folder facet.
 *
 * @param {import('../../features/ifinder-browser/contract').IFinderFacetValuesRequest
 *   & {facetId: string, signal?: AbortSignal}} request - `facetId` is one path segment
 *   (`pathSegment`). For a tree facet, the path of a returned value is
 *   `childNodeOf(request.node, value)`. The server sends `hasChildren` only as `false`, for a
 *   value 32 levels deep (`MAX_TREE_DEPTH`); iFinder does not say whether any other folder has
 *   children.
 * @returns {Promise<import('../../features/ifinder-browser/contract').IFinderFacetValuesPage>}
 */
export const searchIFinderFacetValues = async ({ facetId, signal, ...request } = {}) => {
  const path = `${IFINDER_PATH}/facets/${pathSegment(facetId)}/_search`;
  const data = await call(() =>
    apiClient.post(path, bodyOf(request, FACET_VALUES_BODY_KEYS), { signal })
  );
  // The request's node tells the normaliser how deep the values sit (MAX_TREE_DEPTH).
  return normalizeFacetValuesPage(data, { node: request.node });
};
