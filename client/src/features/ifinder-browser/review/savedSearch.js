// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { browserFiltersOf, chipsOf, toWireFilters } from '../filters';

/**
 * A kept search ("Keep this search", plan S7; UX 4.9 mode "This search, kept
 * up to date"; frontend.md F5): what the browser shows becomes the reference
 * of an `ifinder-query` item, and an item's reference becomes what the
 * browser opens with when it is edited. Pure functions.
 *
 * - **The query.** A search kept without a query browses its profile, newest
 *   first, as the browser showed it. It is stored as `*` with that order: an
 *   empty stored query means "the chat's question" (a migrated source), which
 *   would read other documents than the review showed (security C40).
 *   A migrated search that has an empty query keeps it while the user leaves
 *   the query field empty when editing ({@link isOpenQueryRef}): the edit
 *   changes what the user changed and nothing else.
 * - **The order** is always stored, the browser's default included, so the
 *   item reads the documents in the order the review's top 5 showed.
 * - **The filters** are stored in the wire shape E3 takes (`toWireFilters`);
 *   the server compiles them for each reader on each read (C37).
 * - **The name** is built from the filter labels and the profile, never from
 *   the query: a shared project's members read item names (K4).
 *
 * @module features/ifinder-browser/review/savedSearch
 */

/** What a search without a query is stored as: every document of the profile. */
export const BROWSE_QUERY = '*';

/** The order of a search without a query, unless the user picked one (E3, plan 4.2). */
export const BROWSE_SORT = '-modificationDate';

/** The order of a search with a query, unless the user picked one (E3). */
export const QUERY_SORT = 'relevance';

/** How many documents a kept search reads by default (frontend.md F5, D-4: it counts as that many). */
export const DEFAULT_MAX_RESULTS = 20;

/**
 * What a stored search without `maxResults` reads (the server's default; it
 * weighs as much, D-4). A new search is offered {@link DEFAULT_MAX_RESULTS}.
 */
export const STORED_DEFAULT_MAX_RESULTS = 10;

/** The bounds of `maxResults` (the `ifinder-query` ref schema). */
export const MIN_MAX_RESULTS = 1;
export const MAX_MAX_RESULTS = 100;

/** The choices of "uses the best [20 ▾]". A stored count that is not one of them is offered too. */
export const MAX_RESULTS_CHOICES = Object.freeze([1, 3, 5, 10, 20, 30, 50, 100]);

/** How many documents the review shows as "Top 5 right now" (E7: E3 with `limit: 5`). */
export const SAMPLE_SIZE = 5;

/** The longest item name the server takes. */
export const MAX_SEARCH_NAME_LENGTH = 300;

/**
 * @typedef {Object} SearchDefinition
 * @property {string|null} profileId - The profile the search runs in.
 * @property {string} query - The query as typed; `''` browses.
 * @property {import('../filters').BrowserFilter[]} filters
 * @property {string|null} sort - The order picked; `null` is the default for the query.
 */

/**
 * The order a definition reads in: the one picked, else the default for a
 * query (relevance) or for a browse (newest first).
 *
 * @param {SearchDefinition} definition
 * @returns {string}
 */
export function effectiveSortOf(definition) {
  if (definition.sort) return definition.sort;
  return definition.query.trim() ? QUERY_SORT : BROWSE_SORT;
}

/**
 * A count for "uses the best N" within 1–100; anything else is the default.
 *
 * @param {unknown} value
 * @returns {number}
 */
export function clampMaxResults(value) {
  const number = Number(value);
  if (!Number.isInteger(number)) return DEFAULT_MAX_RESULTS;
  return Math.min(MAX_MAX_RESULTS, Math.max(MIN_MAX_RESULTS, number));
}

/**
 * The choices of the best-N select: {@link MAX_RESULTS_CHOICES} and the
 * current count, in order.
 *
 * @param {number} current
 * @returns {number[]}
 */
export function maxResultsChoicesOf(current) {
  return [...new Set([...MAX_RESULTS_CHOICES, clampMaxResults(current)])].sort((a, b) => a - b);
}

/**
 * Where a kept search leaves the project's item limit, as the usage meter
 * shows it: it fits, it takes the last free place ("No room left after
 * these"), or it is over the limit. A search weighs items only (its best N),
 * so the item limit is the one it moves.
 *
 * @param {number} maxResults - The search's best N.
 * @param {number} room - What a search may weigh (`destination.searchRoom`: the
 *   room left plus an edited search's own weight); `Infinity` without a limit.
 * @returns {{state: 'fits'|'full'|'over', excess: number}} `excess`: items over the limit.
 *
 * @example
 * searchLimitStateOf(20, 20); // { state: 'full', excess: 0 }
 * searchLimitStateOf(30, 20); // { state: 'over', excess: 10 }
 */
export function searchLimitStateOf(maxResults, room) {
  if (!Number.isFinite(room) || maxResults < room) return { state: 'fits', excess: 0 };
  if (maxResults === room) return { state: 'full', excess: 0 };
  return { state: 'over', excess: maxResults - Math.max(0, room) };
}

/**
 * Whether a stored reference has an empty query, which means "the question
 * asked in the chat" (a search migrated from an iFinder source). The review
 * cannot show its documents: they depend on the question.
 *
 * @param {{query?: unknown}|null|undefined} ref
 * @returns {boolean}
 */
export function isOpenQueryRef(ref) {
  return !!ref && (typeof ref.query !== 'string' || ref.query.trim() === '');
}

/**
 * Whether a definition still is the open query of the item being edited: the
 * stored query was empty and the user typed none.
 *
 * @param {SearchDefinition} definition
 * @param {Object|null|undefined} keep - The stored ref of the edited item.
 * @returns {boolean}
 */
export function keepsOpenQuery(definition, keep) {
  return isOpenQueryRef(keep) && !definition.query.trim();
}

/**
 * The `ref` of the `ifinder-query` item a definition is kept as.
 *
 * Editing a stored search (`keep`) changes what the user changed and nothing
 * else, so an edit that changes nothing is no change (plan S7 AC 4): members
 * the browser does not show (`maxLength`) stay; an empty query stays empty
 * while no query is typed ({@link keepsOpenQuery}); and a search stored
 * without a profile, a count or an order does not gain one while the browser
 * shows the default (the user's default profile, {@link STORED_DEFAULT_MAX_RESULTS}
 * documents, the order the query reads in anyway).
 *
 * @param {SearchDefinition} definition
 * @param {{maxResults?: number, keep?: Object|null, defaultProfileId?: string|null}} [options] -
 *   `keep`: the stored ref of an edited item. `defaultProfileId`: the profile the browser
 *   chose because the stored search named none.
 * @returns {{query: string, searchProfile?: string, maxResults?: number,
 *   filters?: import('../contract').IFinderFilter[], sort?: string, maxLength?: number}}
 *
 * @example
 * savedSearchRefOf(
 *   { profileId: 'contracts', query: '', filters: [{ facet: 'application.keyword', values: ['PDF'] }], sort: null },
 *   { maxResults: 20 }
 * );
 * // { query: '*', searchProfile: 'contracts', maxResults: 20,
 * //   filters: [{ facet: 'application.keyword', values: ['PDF'] }], sort: '-modificationDate' }
 */
export function savedSearchRefOf(definition, { maxResults, keep = null, defaultProfileId } = {}) {
  const query = definition.query.trim();
  const filters = toWireFilters(definition.filters);
  const open = keepsOpenQuery(definition, keep);
  const count = clampMaxResults(maxResults);
  const profileKept =
    definition.profileId &&
    !(keep && !keep.searchProfile && definition.profileId === defaultProfileId);
  const countKept = !(
    keep &&
    keep.maxResults === undefined &&
    count === STORED_DEFAULT_MAX_RESULTS
  );
  // An open query, and a stored search without an order, keep their order
  // only when one is picked: the read's own default applies otherwise.
  const sort =
    open || (keep && !keep.sort && !definition.sort)
      ? definition.sort || null
      : effectiveSortOf(definition);
  return {
    query: open ? '' : query || BROWSE_QUERY,
    ...(profileKept ? { searchProfile: definition.profileId } : {}),
    ...(countKept ? { maxResults: count } : {}),
    ...(typeof keep?.maxLength === 'number' ? { maxLength: keep.maxLength } : {}),
    ...(filters.length > 0 ? { filters } : {}),
    ...(sort ? { sort } : {})
  };
}

/**
 * How many documents a stored search reads: its `maxResults`, else what the
 * server reads without one ({@link STORED_DEFAULT_MAX_RESULTS}).
 *
 * @param {{maxResults?: unknown}|null|undefined} ref
 * @returns {number}
 */
export function storedMaxResultsOf(ref) {
  const value = ref?.maxResults;
  return Number.isInteger(value) && value >= MIN_MAX_RESULTS
    ? Math.min(value, MAX_MAX_RESULTS)
    : STORED_DEFAULT_MAX_RESULTS;
}

/**
 * What the browser opens with to edit a saved search: its profile, query,
 * filters and order (`IFinderBrowser`'s `start`). A stored `*` is a browse
 * and opens with an empty query field, as does an open query
 * ({@link isOpenQueryRef}).
 *
 * @param {{query?: string, searchProfile?: string, filters?: unknown, sort?: string}} ref
 * @returns {{profile: string|undefined, query: string, filters: import('../filters').BrowserFilter[],
 *   sort: string|null, autoRun: boolean}}
 */
export function startOfSavedSearch(ref = {}) {
  const query = typeof ref.query === 'string' ? ref.query.trim() : '';
  return {
    profile: ref.searchProfile || undefined,
    query: query === BROWSE_QUERY ? '' : query,
    filters: browserFiltersOf(ref.filters),
    sort: typeof ref.sort === 'string' ? ref.sort : null,
    // The browser searches at once: the user edits from the results.
    autoRun: true
  };
}

/**
 * A query as an edit compares it: trimmed, and `*` (a stored browse) as the
 * empty query field it opens with.
 *
 * @param {unknown} query
 * @returns {string}
 */
function comparableQueryOf(query) {
  const trimmed = typeof query === 'string' ? query.trim() : '';
  return trimmed === BROWSE_QUERY ? '' : trimmed;
}

/**
 * The filters of a search as one string that does not depend on the order of
 * the filters or of the values within a facet (OR within a facet), so that
 * two lists with the same meaning compare equal. A folder path keeps its
 * order: it is a path, not a set.
 *
 * @param {import('../filters').BrowserFilter[]} filters
 * @returns {string}
 */
function comparableFiltersOf(filters) {
  return toWireFilters(Array.isArray(filters) ? filters : [])
    .map(filter =>
      JSON.stringify([
        filter.facet,
        filter.values ? [...filter.values].sort() : null,
        filter.exclude === true,
        filter.node ?? null,
        filter.range ? [filter.range.from ?? null, filter.range.to ?? null] : null
      ])
    )
    .sort()
    .join('\n');
}

/**
 * Whether the search on screen is still the saved search being edited: the
 * same profile, query, filters and order ("Edit search", S7). The footer's
 * "Save search" stays disabled with "No changes yet" while it is, so the user
 * sees that something has to change first.
 *
 * Compared by meaning, not by spelling: a stored `*` is the empty query, an
 * order left at the default equals the default stored explicitly
 * ({@link effectiveSortOf}), the order of filters and of the values within a
 * facet does not count, and a saved search without a profile runs in the
 * user's default profile (`defaultProfileId`).
 *
 * @param {SearchDefinition|null|undefined} definition - The search on screen
 *   (`search.shown` of `useIFinderSearch`); `null` before its first page.
 * @param {{query?: string, searchProfile?: string, filters?: unknown, sort?: string}|null|undefined} ref -
 *   The stored ref of the edited `ifinder-query` item.
 * @param {{defaultProfileId?: string|null}} [options] - `defaultProfileId`: the
 *   profile the browser picks when the saved search names none.
 * @returns {boolean} `false` when either side is missing.
 *
 * @example
 * isSameSavedSearch(
 *   { profileId: 'contracts', query: '', filters: [], sort: null },
 *   { query: '*', searchProfile: 'contracts', sort: '-modificationDate' }
 * ); // true: a browse, newest first, either way
 */
export function isSameSavedSearch(definition, ref, { defaultProfileId = null } = {}) {
  if (!definition || !ref) return false;
  const saved = startOfSavedSearch(ref);
  const savedProfile = saved.profile ?? defaultProfileId ?? null;
  if ((definition.profileId ?? null) !== savedProfile) return false;
  const query = comparableQueryOf(definition.query);
  if (query !== saved.query) return false;
  const sort = effectiveSortOf({ query, sort: definition.sort ?? null });
  if (sort !== effectiveSortOf(saved)) return false;
  return comparableFiltersOf(definition.filters) === comparableFiltersOf(saved.filters);
}

/**
 * The name a kept search is offered with: its filter labels ("PDF · Word ·
 * since 2025-01-01") and the profile, never the query (K4): a shared
 * project's members read item names, and a query can say more than its
 * author wants to share. A search without filters is "iFinder search in
 * Contracts".
 *
 * @param {(key: string, options?: Object) => string} t
 * @param {SearchDefinition} definition
 * @param {{profileName?: string|null, valueOf: (chip: Object) => string}} options -
 *   `valueOf`: the text of one chip's value (`chipValueOf` of `IFinderFilterChips`).
 * @returns {string} At most {@link MAX_SEARCH_NAME_LENGTH} characters.
 *
 * @example
 * defaultSearchNameOf(t, { filters: [pdf, word], ... }, { profileName: 'Contracts', valueOf })
 * // 'PDF · Word in Contracts'
 */
export function defaultSearchNameOf(t, definition, { profileName, valueOf }) {
  const filters = chipsOf(definition.filters)
    .map(chip => valueOf(chip))
    .filter(Boolean)
    .join(' · ');
  const profile = profileName || '';
  let name;
  if (filters && profile)
    name = t('ifinderBrowser.review.searchNameFiltered', { filters, profile });
  else if (filters) name = filters;
  else if (profile) name = t('ifinderBrowser.review.searchNameDefault', { profile });
  else name = t('ifinderBrowser.review.searchNamePlain');
  return name.slice(0, MAX_SEARCH_NAME_LENGTH).trim();
}

/**
 * The E3 body of the review's count and sample (E7: `limit: 5`, no facets).
 *
 * @param {SearchDefinition} definition
 * @param {{projectId?: string|null, lang?: string}} [options]
 * @returns {Object}
 */
export function sampleRequestOf(definition, { projectId, lang } = {}) {
  return {
    ...(definition.profileId ? { profileId: definition.profileId } : {}),
    q: definition.query.trim(),
    filters: toWireFilters(definition.filters),
    sort: effectiveSortOf(definition),
    limit: SAMPLE_SIZE,
    facets: false,
    ...(projectId ? { projectId } : {}),
    ...(lang ? { lang } : {})
  };
}

/**
 * What the usage meter needs to know of an edited search: its current weight,
 * which saving replaces (D-4). Nothing for a new search.
 *
 * @param {{weight?: number}|null} editing - `destination.editing`.
 * @returns {{replaces: number}|undefined}
 */
export function usageOptionsOf(editing) {
  const weight = editing?.weight ?? 0;
  return weight > 0 ? { replaces: weight } : undefined;
}
