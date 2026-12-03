// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';
import { handleApiResponse } from '../utils/requestHandler';
import { normalizeSearchPage } from '../../features/ifinder-browser/contract';

/**
 * The iFinder browser API (`/api/integrations/ifinder/*`, routes E1–E4 of the
 * implementation plan, section 4): the caller's search profiles, one profile's
 * facets and sort options, a document search and the values of one facet.
 * Server: `server/routes/integrations/ifinder.js`.
 *
 * Every call runs with the signed-in user's own iFinder rights and takes an
 * `AbortSignal`: the browser aborts a search a newer one replaces. An aborted
 * call rejects like any other; `isAbort(error)` of
 * `features/ifinder-browser/contract.js` tells it apart, and a hook shows
 * nothing for it. Other failures reject with the error `enhanceApiError`
 * makes; `errorCodeOf(error)` reads the problem's `code`.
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
export const fetchIFinderProfiles = ({ lang, signal } = {}) =>
  call(() => apiClient.get(`${IFINDER_PATH}/profiles`, { params: langParams(lang), signal }));

/**
 * One profile's facets and sort options (E2,
 * `GET /api/integrations/ifinder/profiles/{profileId}`). A profile the caller
 * may not use rejects with `INTEGRATION_SCOPE_NOT_ALLOWED` (403), whether it
 * exists or not.
 *
 * @param {Object} options
 * @param {string} options.profileId - Encoded for the path.
 * @param {string} [options.lang] - Language of the labels.
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<import('../../features/ifinder-browser/contract').IFinderProfileConfig>}
 */
export const fetchIFinderProfileConfig = ({ profileId, lang, signal } = {}) =>
  call(() =>
    apiClient.get(`${IFINDER_PATH}/profiles/${encodeURIComponent(profileId ?? '')}`, {
      params: langParams(lang),
      signal
    })
  );

/**
 * Search documents (E3, `POST /api/integrations/ifinder/documents/_search`).
 * An empty `q` browses the profile newest first; the client never sends `*`.
 *
 * @param {import('../../features/ifinder-browser/contract').IFinderSearchRequest
 *   & {signal?: AbortSignal}} request - The body members of plan 4.2 plus the signal;
 *   `q` defaults to `''`.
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
  const body = bodyOf({ q: '', ...request }, SEARCH_BODY_KEYS);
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
 *   & {facetId: string, signal?: AbortSignal}} request - `facetId` is encoded for the path.
 * @returns {Promise<import('../../features/ifinder-browser/contract').IFinderFacetValuesPage>}
 */
export const searchIFinderFacetValues = ({ facetId, signal, ...request } = {}) =>
  call(() =>
    apiClient.post(
      `${IFINDER_PATH}/facets/${encodeURIComponent(facetId ?? '')}/_search`,
      bodyOf(request, FACET_VALUES_BODY_KEYS),
      { signal }
    )
  );
