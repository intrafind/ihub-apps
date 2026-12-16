// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The fields a user can add as a filter of the iFinder browser beyond the
 * search profile's own facets ("+ Add filter", plan S14, decision 2.4-17,
 * route E8), and the one resolver that lets E3, E4 and a saved search accept
 * a filter on such a field.
 *
 * Where the fields come from: iFinder's field catalog
 * (`GET /retrieval/api/v1/schema-types/document/fields`), which
 * `profileConfig.js` reads once per installation and keeps for
 * `FIELD_CATALOG_TTL_MS` ({@link getFieldCatalog}). The catalog is index-wide
 * and has no labels. A field is offered when:
 *
 *   - it can be filtered as a value list (kind `terms`): its index type is one
 *     of {@link TERMS_FIELD_TYPES} and it names an `aggregation` field, which
 *     becomes the id (`creators` → `creators.keyword`); or as a date range
 *     (kind `date`): its type is one of {@link DATE_FIELD_TYPES}, and the id is
 *     its `filter` name. Numbers and folder trees (`tree_keyword`) are left
 *     out: a list of distinct numbers is no useful filter, and a folder is
 *     the Folder facet's;
 *   - the id can be written as a filter's field (`isCompilableField`: no meta
 *     field starting with `_`, no operator word);
 *   - neither the field nor the id is on the denylist ({@link isDeniedField}):
 *     access control lists, permissions and system fields;
 *   - it is not one of the profile's own facets.
 *
 * At most {@link MAX_ADDABLE_FIELDS}: the first ones by id, so the same
 * fields are offered whatever the language; the answer is then sorted by
 * label. Labels follow decision 2.4-17: iFinder's `ifs.filter.<field>`, then
 * iHub's `ifinder.facets.<field>`, then the field without `.keyword`.
 *
 * Security: a field id reaches a query only when the current list has it; it
 * is never taken from the request as free text (plan 4.7). The list names
 * fields, never values, and only to a user who may search the profile.
 * Nothing about a field, a profile or a user goes on a log line, a span or a
 * metric here; the catalog read has its own span (`ihub.retrieval.operation`
 * `fields`).
 *
 * @module services/integrations/ifinder/addedFields
 */
import iFinderService from '../iFinderService.js';
import { getFieldCatalog, facetLabel, readProfileConfig } from './profileConfig.js';
import { isCompilableField } from './filterCompiler.js';
import { DEFAULT_RETRY_AFTER_MS } from './IFinderError.js';
import { IFINDER_FILTER_ISSUE_CODES } from '../../../validators/ifinderBrowserSchema.js';
import { ServiceError } from '../../../utils/ServiceError.js';

/** Most fields E8 lists (plan S14). */
export const MAX_ADDABLE_FIELDS = 300;

/** The index types of a field that is offered as a value list (kind `terms`). */
export const TERMS_FIELD_TYPES = Object.freeze(['text', 'keyword', 'boolean']);

/** The index types of a field that is offered as a date range (kind `date`). */
export const DATE_FIELD_TYPES = Object.freeze(['date', 'date_nanos']);

/**
 * Fields never offered, whatever the catalog says, matched against the field
 * and its id (case-insensitive): access control (`aclAllows`, `aclDenies`,
 * `aclAllowsFolder_<level>`, `aclDeniesFolder`, `aclInheritanceBreak`, read
 * from iFinder's `SearchWithFieldExclusions.java` and `IFinderSchemaTest.java`),
 * anything named for permissions or security, the access info of a document,
 * agent hints (`*_hint`), and iFinder's system fields (ids, hashes, the schema
 * version, the indexing agent).
 */
export const ADDED_FIELD_DENYLIST = Object.freeze([
  /^_/,
  /^acl/i,
  /permission/i,
  /^security/i,
  /^accessinfo(\.|$)/i,
  /_hint$/i,
  /^(id|idhash|contenthash|schemaversion|context|agenttype|agenttags|agentversion)(\.keyword)?$/i
]);

/**
 * Whether a field is on the denylist ({@link ADDED_FIELD_DENYLIST}).
 *
 * @param {string} name - A field or an id.
 * @returns {boolean}
 *
 * @example
 * isDeniedField('aclAllows.keyword'); // true
 * isDeniedField('creators.keyword');  // false
 */
export function isDeniedField(name) {
  return ADDED_FIELD_DENYLIST.some(pattern => pattern.test(name));
}

/**
 * The id and kind of one catalog field as an added filter, or `null` when it
 * is not offered (see the module comment).
 *
 * @param {import('./profileConfig.js').CatalogField} field
 * @returns {{id: string, kind: 'terms'|'date'}|null}
 */
function addableOf(field) {
  let entry = null;
  if (DATE_FIELD_TYPES.includes(field.type)) {
    entry = { id: field.filter ?? field.name, kind: 'date' };
  } else if (TERMS_FIELD_TYPES.includes(field.type) && field.aggregation) {
    entry = { id: field.aggregation, kind: 'terms' };
  }
  if (!entry || !isCompilableField(entry.id)) return null;
  if (isDeniedField(field.name) || isDeniedField(entry.id)) return null;
  return entry;
}

/**
 * Orders two fields by id in UTF-16 code-unit order (not the locale's), so the
 * cut at {@link MAX_ADDABLE_FIELDS} keeps the same fields on every server.
 *
 * @param {{id: string}} a
 * @param {{id: string}} b
 * @returns {number} Negative, zero or positive, as `Array.prototype.sort` expects.
 */
function compareIds(a, b) {
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/**
 * The fields of a catalog a user can add, without labels: every field the
 * module comment allows, except the profile's own facets, at most
 * {@link MAX_ADDABLE_FIELDS}, the first by id. Pure.
 *
 * @param {import('./profileConfig.js').FieldCatalog|null} catalog
 * @param {Array<{id: string}>} profileFacets - The profile's facets (E2 `facets[]`).
 * @returns {Array<{id: string, kind: 'terms'|'date'}>} Sorted by id.
 *
 * @example
 * addableFieldsOf(catalog, [{ id: 'sourceName.keyword' }]);
 * // [{ id: 'creators.keyword', kind: 'terms' }, { id: 'modificationDate', kind: 'date' }]
 */
export function addableFieldsOf(catalog, profileFacets) {
  if (!catalog || !Array.isArray(catalog.fields)) return [];
  const taken = new Set((profileFacets ?? []).map(facet => facet.id));
  const byId = new Map();
  for (const field of catalog.fields) {
    const entry = addableOf(field);
    if (entry && !taken.has(entry.id) && !byId.has(entry.id)) byId.set(entry.id, entry);
  }
  return [...byId.values()].sort(compareIds).slice(0, MAX_ADDABLE_FIELDS);
}

/**
 * The fields a user can add to the filters of one profile (E8's body),
 * labelled in `lang` and sorted by label. When the catalog cannot be read the
 * list is empty and `catalogKnown` is `false`; the profile's own filters work
 * as before.
 *
 * The profile must be one of the caller's (`resolveBrowserProfile`); its
 * configuration is read as E2 reads it (cached per user), without counting a
 * fallback, since E2 counts it.
 *
 * @param {Object} params
 * @param {Object} params.user
 * @param {{id: string, name: string}} params.profile
 * @param {Object} params.listing - The caller's profile list.
 * @param {string} [params.lang]
 * @param {AbortSignal} [params.signal]
 * @param {number} [params.timeout]
 * @returns {Promise<{items: Array<{id: string, label: string, kind: 'terms'|'date'}>,
 *   catalogKnown: boolean}>}
 * @throws {IFinderError} only when `signal` fired
 *
 * @example
 * const { items } = await getAddableFields({ user, profile, listing, lang: 'de', signal });
 * items[0]; // { id: 'creators.keyword', label: 'Autor', kind: 'terms' }
 */
export async function getAddableFields({ user, profile, listing, lang, signal, timeout }) {
  const { config, labels, catalog } = await readProfileConfig({
    user,
    profile,
    listing,
    lang,
    signal,
    timeout,
    countFallback: false
  });
  const collator = new Intl.Collator(labels.language, { sensitivity: 'base', numeric: true });
  const items = addableFieldsOf(catalog, config.facets)
    .map(({ id, kind }) => ({ id, label: facetLabel(id, labels, { bareFallback: true }), kind }))
    .sort((a, b) => collator.compare(a.label, b.label) || (a.id < b.id ? -1 : 1));
  return { items, catalogKnown: catalog !== null };
}

/**
 * The added fields a request's filters may name, for the filter compiler
 * (`resolveSearchFilters`'s `addedFacets`): the entries of the profile's
 * current E8 list whose id the request names (`ids`, the facets of its
 * filters and E4's path facet). Asks nothing when every id is a profile
 * facet, so a request without added filters costs no catalog read. iFinder
 * is not asked when it refused this user the configuration (control C12),
 * like `getProfileConfig`.
 *
 * `catalogKnown` is `false` when an id is not a profile facet and the catalog
 * could not be read: a saved search then fails its read instead of being
 * called invalid (`IFinderHandler.resolveQueryScope`), the soft check of an
 * add lets it pass (`linkKinds.js`), and E3 and E4 answer that iFinder is not
 * available ({@link judgeableIssues}, {@link catalogUnavailableError}).
 *
 * @param {Object} params
 * @param {Object} params.user
 * @param {{facets: Array<{id: string}>}} params.config - The profile's configuration (E2).
 * @param {{hint?: string|null}} params.listing - The caller's profile list.
 * @param {Iterable<unknown>} params.ids - The facet ids the request names.
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<{addedFacets: Array<{id: string, kind: 'terms'|'date'}>, catalogKnown: boolean}>}
 * @throws {IFinderError} only when `signal` fired
 *
 * @example
 * const { addedFacets } = await addedFacetsFor({ user, config, listing, ids: ['creators.keyword'] });
 * resolveSearchFilters(filters, { facets: config.facets, addedFacets });
 */
export async function addedFacetsFor({ user, config, listing, ids, signal }) {
  const own = new Set(config.facets.map(facet => facet.id));
  const wanted = new Set([...ids].filter(id => typeof id === 'string' && !own.has(id)));
  if (wanted.size === 0) return { addedFacets: [], catalogKnown: true };
  const catalog =
    listing?.hint === 'forbidden'
      ? null
      : await getFieldCatalog({ user, baseUrl: iFinderService.getConfig().baseUrl, signal });
  const addedFacets = addableFieldsOf(catalog, config.facets).filter(entry => wanted.has(entry.id));
  return { addedFacets, catalogKnown: catalog !== null };
}

/**
 * The answer of E3 and E4 when a request names a field that is not a profile
 * facet and iFinder's field catalog could not be read (`catalogKnown: false`):
 * whether the field may be filtered on cannot be told, so the request is not
 * called invalid but answered like an iFinder outage, `503
 * SERVICE_UNAVAILABLE` with `Retry-After` (`toServiceError`'s iFinder 503).
 * The browser shows its retryable "iFinder is not available" notice; the
 * route counts the outcome `upstream_error`, as for any iFinder 503.
 *
 * @returns {ServiceError}
 *
 * @example
 * if (!facet) throw catalogKnown ? notFound : catalogUnavailableError();
 */
export function catalogUnavailableError() {
  return new ServiceError('SERVICE_UNAVAILABLE', 'iFinder is not available right now', {
    details: { retryAfterMs: DEFAULT_RETRY_AFTER_MS }
  });
}

/**
 * The issues of an E3 or E4 body that can be answered as invalid. With a
 * readable catalog, all of them. Without one (`catalogKnown: false`), an
 * `UNKNOWN_FACET` names a field that is not a profile facet and may well be
 * on the "+ Add filter" list, so it is left out; when nothing else is wrong
 * with the body, that is iFinder's outage ({@link catalogUnavailableError}).
 * Other issues of the body are answered first, as when the profile cannot be
 * read (`resolveBrowserContext`).
 *
 * @param {Array<{code: string}>} issues - Every issue of the body.
 * @param {boolean} catalogKnown - From {@link addedFacetsFor}.
 * @returns {Array<{code: string}>} The issues to answer as `VALIDATION_FAILED`.
 * @throws {ServiceError} `SERVICE_UNAVAILABLE` (503) when only `UNKNOWN_FACET`
 *   issues are left and the catalog is unknown.
 *
 * @example
 * const answered = judgeableIssues(issues, catalogKnown);
 * if (answered.length > 0) throw new ServiceError('VALIDATION_FAILED', message, { details: answered });
 */
export function judgeableIssues(issues, catalogKnown) {
  if (catalogKnown) return issues;
  const judgeable = issues.filter(issue => issue.code !== IFINDER_FILTER_ISSUE_CODES.UNKNOWN_FACET);
  if (judgeable.length === 0 && issues.length > 0) throw catalogUnavailableError();
  return judgeable;
}

/**
 * The facet ids the filters of a body name, whatever their shape; anything
 * that is no filter with a string `facet` is left out (the schema reports it).
 *
 * @param {unknown} filters
 * @returns {string[]}
 */
export function facetIdsOf(filters) {
  if (!Array.isArray(filters)) return [];
  return filters
    .filter(filter => filter && typeof filter === 'object' && typeof filter.facet === 'string')
    .map(filter => filter.facet);
}
