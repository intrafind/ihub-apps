// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The search a saved iFinder search stands for, decided for its reader before
 * every read: the profile it searches and its stored filters compiled for that
 * profile. Shared by a project's saved search (`IFinderHandler.resolveQueryScope`)
 * and a chat's attached search (`chatSearch.js`), so both narrow alike.
 */
import { resolveBrowserProfile } from './browserProfile.js';
import { getProfileConfig } from './profileConfig.js';
import { addedFacetsFor, facetIdsOf } from './addedFields.js';
import { compileSearchFilters, compileSort, resolveSearchFilters } from './filterCompiler.js';

/**
 * Whether a saved search carries filters to compile.
 *
 * @param {unknown} filters
 * @returns {boolean}
 */
export function hasFilters(filters) {
  return Array.isArray(filters) && filters.length > 0;
}

/**
 * The error of a saved search whose stored filters no longer fit the search
 * profile it is read in (a facet the profile dropped, a value it can no longer
 * take): code `INVALID_REF`, which a reader reports as a broken item, never as
 * iFinder's failure. The message and the issues name no value (C37).
 *
 * @param {Array<Object>} issues - `resolveSearchFilters` issues: path and code, no value.
 * @returns {Error}
 */
export function storedFiltersError(issues) {
  const error = new Error('The filters of this saved iFinder search no longer fit its profile');
  error.code = 'INVALID_REF';
  error.issues = issues.map(({ path, code }) => ({ path, code }));
  return error;
}

/**
 * The search a saved search runs, decided for the reader (security controls
 * C37, C38, K8):
 *
 * - **With stored filters**, the profile is the reader's own: the one the
 *   search names, or the reader's default, and only one of the reader's list
 *   (`resolveBrowserProfile`, as the browser's search E3), else
 *   `INTEGRATION_SCOPE_NOT_ALLOWED` and no search. The filters are then
 *   compiled against that profile's facets (`getProfileConfig`, the same
 *   facets E3 judges a request by, fallback set included) and the fields of
 *   its "+ Add filter" list (`addedFields.js`, plan S14) by the same compiler
 *   as E3, never taken as stored strings. A filter that no longer fits throws
 *   `INVALID_REF`; while iFinder cannot tell the profile's facets
 *   (`fallbackReason: 'unavailable'`) or its field list, such a filter is a
 *   failed read instead, since the profile may still take it.
 * - **Without filters** nothing is read: the caller's own profile rule
 *   (`resolveToolSearchProfile`) runs inside the search itself.
 * - **The sort** is compiled as E3 compiles it; none is iFinder's relevance.
 *
 * The profile list and the configuration are cached per user for minutes
 * (`iFinderSearchProfiles`), so this costs no iFinder request on most reads.
 *
 * @param {Object} params
 * @param {Array<Object>} [params.filters] - The stored filters.
 * @param {string} [params.sort] - The stored sort.
 * @param {string} [params.searchProfile] - The stored profile.
 * @param {Object} params.user - The reader.
 * @param {AbortSignal} [params.signal]
 * @param {Array<string|number>} [params.path] - Where the filters sit, for the issues.
 * @param {Array<string|number>} [params.sortPath] - Where the sort sits.
 * @returns {Promise<{searchProfile?: string, filter: string[], sort: string[]}>} What
 *   `iFinder.search` is called with: `searchProfile` only when filters fixed it.
 * @throws {ServiceError} `INTEGRATION_SCOPE_NOT_ALLOWED` for a profile the reader may not use.
 * @throws {Error} `code: 'INVALID_REF'` for stored filters that no longer fit the profile.
 *
 * @example
 * await resolveSavedSearchScope({
 *   filters: [{ facet: 'application.keyword', values: ['PDF'] }],
 *   searchProfile: 'contracts', user, path: ['ref', 'filters']
 * });
 * // { searchProfile: 'contracts', filter: ['(application.keyword:"PDF")'], sort: [] }
 */
export async function resolveSavedSearchScope({
  filters,
  sort,
  searchProfile,
  user,
  signal,
  path = ['filters'],
  sortPath = ['sort']
}) {
  const sortParams = compileSort(sort, { path: sortPath });
  if (!hasFilters(filters)) return { filter: [], sort: sortParams };
  const { profile, listing } = await resolveBrowserProfile({
    user,
    requested: searchProfile || undefined,
    signal
  });
  const config = await getProfileConfig({
    user,
    profile,
    listing,
    signal,
    // Read on every read of the search: a fallback is counted where the
    // browser shows it (E2), not once per read.
    countFallback: false
  });
  // A filter may name a field of the profile's "+ Add filter" list (S14), as in E3.
  const { addedFacets, catalogKnown } = await addedFacetsFor({
    user,
    config,
    listing,
    ids: facetIdsOf(filters),
    signal
  });
  const options = { facets: config.facets, addedFacets, path };
  const { issues } = resolveSearchFilters(filters, options);
  if (issues.length > 0) {
    if (config.fallbackReason === 'unavailable' || !catalogKnown) {
      throw new Error('iFinder could not tell the facets of the search profile');
    }
    throw storedFiltersError(issues);
  }
  return {
    searchProfile: profile.id,
    filter: compileSearchFilters(filters, options),
    sort: sortParams
  };
}
