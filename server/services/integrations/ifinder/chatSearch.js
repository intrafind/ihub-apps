// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A chat's attached iFinder search (concept `ifinder-project-browser`, D-2,
 * "scope later"): the query, filters and profile the user found in the iFinder
 * browser, kept with the chat. It is not read into the chat. Every
 * `iFinder_*` search of the chat runs inside it instead: its profile is the
 * chat's profile, and its query and filters are added to each call as filters,
 * so the model's own query only ranks and narrows inside that set.
 *
 * - The shape is checked when a turn names it ({@link chatSearchSchema}); the
 *   profile is checked like a picked scope (`iFinderScopes.validateSearch`).
 * - The filters are compiled for the reader on every call, by the compiler a
 *   project's saved search uses (`resolveSavedSearchScope`): a filter that no
 *   longer fits, or a profile the user lost, fails the call, and nothing is
 *   ever searched outside the set.
 * - The query goes in as the user wrote it. It is the user's own query, run
 *   with the user's own rights, as the main query of a search could be: no
 *   rights are gained by it. A filter is parsed without the profile's query
 *   options, so a query of one to three plain words is joined with AND, which
 *   is what iFinder's default profile asks of such a query
 *   (`minimum_should_match: 3<-25%`); any other is passed as written.
 */
import { z } from 'zod';
import { ifinderFiltersSchema, strictObject } from '../../../validators/ifinderBrowserSchema.js';

/** Where the chat's search filters sit, for the issues of one that no longer fits. */
const CHAT_SEARCH_FILTERS_PATH = Object.freeze(['integrationSearches', 'ifinder', 'filters']);

/**
 * The longest name of an attached search: the browser's limit for a search name
 * (`MAX_SEARCH_NAME_LENGTH` in `client/src/features/ifinder-browser/review/savedSearch.js`),
 * which its default name, built from the filters, can reach on its own.
 */
export const MAX_CHAT_SEARCH_NAME_LENGTH = 300;

/**
 * The attached search of a chat as a turn sends it and the chat stores it.
 * `name` is what the composer shows; it never holds the query unless the user
 * named it so.
 */
export const chatSearchSchema = strictObject({
  name: z.string().trim().max(MAX_CHAT_SEARCH_NAME_LENGTH).optional(),
  query: z.string().trim().max(1000).prefault(''),
  searchProfile: z.string().trim().min(1).max(200),
  filters: ifinderFiltersSchema.optional()
});

/** A word iFinder's parser takes as a term, with no syntax in it. */
const PLAIN_WORD = /^[\p{L}\p{N}]+$/u;

/** Words the query parser may read as operators (`IntraFindQueryParser.jj:168-170`). */
const OPERATOR_WORDS = new Set(['and', 'or', 'not', 'und', 'oder', 'nicht', 'to', 'near']);

/**
 * The search's query as a filter, or null for a query that matches every
 * document (empty, `*`, `*:*`).
 *
 * @param {string} query
 * @returns {string|null}
 *
 * @example
 * queryAsFilter('rahmenvertrag lieferant'); // '(rahmenvertrag AND lieferant)'
 * queryAsFilter('title:"Rahmenvertrag"');  // '(title:"Rahmenvertrag")'
 */
export function queryAsFilter(query) {
  const trimmed = typeof query === 'string' ? query.trim() : '';
  if (!trimmed || trimmed === '*' || trimmed === '*:*') return null;
  const words = trimmed.split(/\s+/);
  const plain =
    words.length <= 3 &&
    words.every(word => PLAIN_WORD.test(word) && !OPERATOR_WORDS.has(word.toLowerCase()));
  return plain ? `(${words.join(' AND ')})` : `(${trimmed})`;
}

/**
 * The attached search a tool call runs in, or null when the chat has none.
 *
 * @param {Object} [integrationSearches] - The chat's searches, from the tool context.
 * @returns {Object|null}
 */
export function chatSearchOf(integrationSearches) {
  const search = integrationSearches?.ifinder;
  return search && typeof search === 'object' && typeof search.searchProfile === 'string'
    ? search
    : null;
}

/**
 * The profile and filters a tool call adds for the chat's attached search,
 * compiled for the caller now.
 *
 * @param {Object} search - The chat's search ({@link chatSearchSchema}).
 * @param {Object} params
 * @param {Object} params.user
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<{searchProfile: string, filter: string[]}>}
 * @throws {ServiceError} `INTEGRATION_SCOPE_NOT_ALLOWED` for a profile the user may not use.
 * @throws {Error} `code: 'INVALID_REF'` for filters that no longer fit the profile.
 */
export async function chatSearchFilters(search, { user, signal } = {}) {
  // Loaded here: the profile check behind it imports the scope provider,
  // which imports this module for its schema.
  const { resolveSavedSearchScope } = await import('./savedSearchScope.js');
  const compiled = await resolveSavedSearchScope({
    filters: search.filters,
    searchProfile: search.searchProfile,
    user,
    signal,
    path: CHAT_SEARCH_FILTERS_PATH
  });
  const queryFilter = queryAsFilter(search.query);
  return {
    searchProfile: compiled.searchProfile || search.searchProfile,
    filter: [...(queryFilter ? [queryFilter] : []), ...compiled.filter]
  };
}

/**
 * The model's tool-call filters with the chat's search added in front: the
 * model may narrow further, never widen.
 *
 * @param {unknown} filter - The model's `filter` argument.
 * @param {string[]} searchFilters - {@link chatSearchFilters}' `filter`.
 * @returns {string[]}
 */
export function withSearchFilters(filter, searchFilters) {
  const own = Array.isArray(filter) ? filter.filter(f => typeof f === 'string' && f.trim()) : [];
  return [...searchFilters, ...own];
}

/** One filter of the search in a few words, for the model. */
function describeFilter(filter) {
  const not = filter.exclude ? 'not ' : '';
  if (Array.isArray(filter.values)) return `${filter.facet} ${not}in ${filter.values.join(', ')}`;
  if (Array.isArray(filter.node)) return `${filter.facet} ${not}in folder ${filter.node.join('/')}`;
  if (filter.range) {
    return `${filter.facet} from ${filter.range.from || 'any date'} to ${filter.range.to || 'today'}`;
  }
  return filter.facet;
}

/**
 * What the model is told about a chat that searches inside an attached search.
 * It goes to the model of the user who attached it, who saw all of it.
 *
 * @param {Object} search
 * @returns {string}
 */
export function describeChatSearchForModel(search) {
  const parts = [];
  const query = typeof search.query === 'string' ? search.query.trim() : '';
  if (query && query !== '*' && query !== '*:*') parts.push(`the query \`${query}\``);
  const filters = Array.isArray(search.filters) ? search.filters : [];
  if (filters.length) parts.push(`the filters ${filters.map(describeFilter).join('; ')}`);
  const narrowed = parts.length ? ` iHub adds ${parts.join(' and ')} to every call.` : '';
  return (
    `iFinder search: the user attached a search${search.name ? ` ("${search.name}")` : ''} ` +
    `to this chat, and every iFinder tool call searches only inside it, in the search ` +
    `profile "${search.searchProfile}".${narrowed} Search with your own query to find and rank ` +
    'documents inside that set (`*` lists it). Do not pass another `searchProfile` and do not ' +
    'repeat its query or filters; when a search finds nothing, try other words.'
  );
}
