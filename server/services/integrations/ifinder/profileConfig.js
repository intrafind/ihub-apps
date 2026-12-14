// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The browser configuration of one iFinder search profile: which facets the
 * project browser shows, how each is labelled and what kind it is, and which
 * sort orders it offers (plan 4.2 E2, 4.8; slice S2).
 *
 * Where the facets come from, in this order:
 *
 *   1. the profile's own `facetConfig` in iFinder's `getconfiguration` answer
 *      (`source: "ifinder"`), read through the shared profile cache, so it
 *      costs no request beyond the one the profile list made;
 *   2. otherwise a fixed set of common fields ({@link FALLBACK_FACET_IDS},
 *      `source: "fallback"`), cut to the fields the index can aggregate on when
 *      iFinder's field catalog says so, with the reason in `fallbackReason`
 *      ({@link IFINDER_FALLBACK_REASONS}).
 *
 * How a `facetConfig` becomes facets:
 *
 *   - order: first appearance in `standard`, then `hierarchical`, then
 *     `dateFilter` (the searchbar's `FiltersManager.ts:218-238` shows standard
 *     before date filters); at most {@link MAX_FACETS};
 *   - kind: `tree` for a field in `hierarchical`, `date` for one in
 *     `dateFilter`, `terms` otherwise; `expanded` when it is in `expanded`;
 *   - a name that is not a plain field id is dropped: a `#` or anything else
 *     the browser could not send back as a facet, and a field no filter can
 *     name (`filterCompiler.js` `isCompilableField`: a meta field starting
 *     with `_` such as `_index` or `_id`, or an operator word such as `OR`),
 *     so E2 never offers and E4 never lists a facet E3 could not filter on.
 *     That includes a language
 *     field: iFinder resolves its `$$LANG$$` marker before it answers, with
 *     the installation's default UI language since iHub sends no
 *     `appLanguage` (`SourcesHandler.java:77-78`, `Locales.java:17-28`), and
 *     the resulting name, such as `sourceName#de.keyword`, holds a `#`. A
 *     marker that is still there is dropped the same way;
 *   - a `_facet.*` name is the pre-6 form the public search API cannot filter
 *     on: the whole profile falls back (`legacy_facets`).
 *
 * Labels are decided here, never on the client, in this order: the
 * administrator's iFinder translation for the language (`ifs.filter.<field>`,
 * then the field without `.keyword`, read under `label_<lang>_<LANG>`), then
 * iHub's own `ifinder.facets.<field without .keyword>`, then the field id. A
 * label is plain text: it is returned as written (trimmed), and the client
 * renders it as text, never as markup.
 *
 * Nothing about a profile, a user or a query goes on a log line, a span or a
 * metric: the fallback counter carries the reason only.
 *
 * @module services/integrations/ifinder/profileConfig
 */
import iFinderSearchProfiles, { FACET_TRANSLATION_PREFIX } from '../iFinderSearchProfiles.js';
import iFinderService from '../iFinderService.js';
import configCache from '../../../configCache.js';
import { IFinderError, fromFailure } from './IFinderError.js';
import { untilAborted } from '../../../utils/requestSignal.js';
import logger from '../../../utils/logger.js';
import { recordIFinderProfileConfigFallback } from '../../../telemetry/metrics.js';
import { withRetrievalSpan } from '../../../telemetry/traces.js';
import { sanitizeLanguageCode } from '../../../utils/pathSecurity.js';
import { isCompilableField } from './filterCompiler.js';
import en from '../../../../shared/i18n/en.json' with { type: 'json' };
import de from '../../../../shared/i18n/de.json' with { type: 'json' };

/** Most facets one profile configuration lists. */
export const MAX_FACETS = 10;

/** The presets a date facet offers: last 7 days, 30 days, 12 months. */
export const DATE_PRESETS = Object.freeze(['7d', '30d', '12m']);

/**
 * The facets of a profile whose own configuration cannot be used, in this
 * order. The first {@link FALLBACK_EXPANDED_COUNT} are shown expanded.
 */
export const FALLBACK_FACET_IDS = Object.freeze([
  'sourceName.keyword',
  'application.keyword',
  'creators.keyword',
  'languages.keyword',
  'navigationTree',
  'modificationDate'
]);

/** How many of the fallback facets are shown expanded. */
export const FALLBACK_EXPANDED_COUNT = 2;

/** The fallback facets that are folder trees and date ranges; the others are terms. */
const FALLBACK_KINDS = Object.freeze({ navigationTree: 'tree', modificationDate: 'date' });

/** How long iFinder's field catalog is kept, per base URL. */
export const FIELD_CATALOG_TTL_MS = 600000;

/** The date field the date sort orders use. */
const DATE_SORT_FIELD = 'modificationDate';

/** The prefix of the pre-6 facet names (`_facet.application`). */
const LEGACY_FACET_PREFIX = '_facet.';

/** The locale files the server ships, used when the cache holds none for a language. */
const BUNDLED_LOCALES = Object.freeze({ en, de });

/**
 * The language labels are given in: the base subtag of `lang` (`de-AT` → `de`)
 * when it is a language code, else the platform's default language, else `en`.
 *
 * @param {string} [lang] - the `lang` query parameter
 * @returns {string} a lower-case base language subtag
 *
 * @example
 * resolveLanguage('de-AT'); // 'de'
 */
export function resolveLanguage(lang) {
  const platformDefault = configCache.getPlatform?.()?.defaultLanguage;
  const chosen =
    sanitizeLanguageCode(lang, null) || sanitizeLanguageCode(platformDefault, null) || 'en';
  return chosen.split('-')[0].toLowerCase();
}

/**
 * iHub's own texts in a language: the loaded locale (with an administrator's
 * overrides), else the bundled file, else English.
 *
 * @param {string} language
 * @returns {Object}
 */
function localeTable(language) {
  const loaded = configCache.getLocalizations?.(language)?.data;
  if (loaded && typeof loaded === 'object') return loaded;
  return BUNDLED_LOCALES[language] || BUNDLED_LOCALES.en;
}

/** The text at a key path of a nested locale table, or null. */
function lookup(table, path) {
  let node = table;
  for (const segment of path) {
    if (!node || typeof node !== 'object' || !Object.hasOwn(node, segment)) return null;
    node = node[segment];
  }
  return typeof node === 'string' && node.trim() ? node.trim() : null;
}

/** A field id without its `.keyword` suffix: `creators.keyword` → `creators`. */
function baseField(fieldId) {
  return fieldId.endsWith('.keyword') ? fieldId.slice(0, -'.keyword'.length) : fieldId;
}

/**
 * The label of a facet, by the precedence of the module comment.
 *
 * @param {string} fieldId - `creators.keyword`
 * @param {Object} context
 * @param {string} context.language - base subtag, `de`
 * @param {Map<string, Map<string, string>>} [context.translations] - iFinder's labels
 * @param {Object} [context.locale] - iHub's texts in the language
 * @param {Object} [options]
 * @param {boolean} [options.bareFallback=false] - The last resort is the field without
 *   `.keyword` instead of the field id: an added filter (plan decision 2.4-17) reads
 *   "cust.classification", not "cust.classification.keyword".
 * @returns {string} plain text, never empty
 *
 * @example
 * facetLabel('creators.keyword', { language: 'de', translations }); // 'Autor'
 * facetLabel('cust.region.keyword', { language: 'en' }, { bareFallback: true }); // 'cust.region'
 */
export function facetLabel(
  fieldId,
  { language, translations, locale = localeTable(language) },
  { bareFallback = false } = {}
) {
  const labelKey = `label_${language}_${language.toUpperCase()}`;
  for (const key of [fieldId, baseField(fieldId)]) {
    const text = translations?.get(`${FACET_TRANSLATION_PREFIX}${key}`)?.get(labelKey);
    if (typeof text === 'string' && text.trim()) return text.trim();
  }
  // Nested, never by a dotted key: an override file cannot add a key the base file lacks.
  return (
    lookup(locale, ['ifinder', 'facets', baseField(fieldId)]) ||
    (bareFallback ? baseField(fieldId) : fieldId)
  );
}

/**
 * The facets of a profile's `facetConfig`, or why they cannot be used.
 *
 * @param {Object|null|undefined} facetConfig - as `parseSearchConfiguration` reads it
 * @param {Object} labels - see {@link facetLabel}
 * @returns {{facets: Array<Object>}|{reason: 'unavailable'|'unreadable'|'legacy_facets'}}
 */
export function facetsFromConfig(facetConfig, labels) {
  if (!facetConfig) return { reason: 'unavailable' };
  if (facetConfig.malformed) return { reason: 'unreadable' };

  const listed = [...facetConfig.standard, ...facetConfig.hierarchical, ...facetConfig.dateFilter];
  if (listed.some(name => name.startsWith(LEGACY_FACET_PREFIX))) return { reason: 'legacy_facets' };

  const tree = new Set(facetConfig.hierarchical);
  const date = new Set(facetConfig.dateFilter);
  const expanded = new Set(facetConfig.expanded);
  // Only a field a filter can name (`IFINDER_FIELD_PATTERN`, no meta field,
  // no operator word): the ids E2 offers and the ids E3 compiles in
  // `filters[].facet` can never differ.
  const ids = [...new Set(listed)].filter(isCompilableField);
  // Every facet iFinder listed was one the browser cannot use: not "no facets".
  if (ids.length === 0 && facetConfig.entryCount > 0) return { reason: 'unreadable' };

  const facets = ids
    .slice(0, MAX_FACETS)
    .map(id => facet(id, facetKind(id, tree, date), expanded.has(id), labels));
  return { facets };
}

/**
 * The kind of a facet: a tree when iFinder lists it as hierarchical, a date
 * when it lists it as a date filter, else terms.
 *
 * @param {string} id
 * @param {Set<string>} tree
 * @param {Set<string>} date
 * @returns {'tree'|'date'|'terms'}
 */
function facetKind(id, tree, date) {
  if (tree.has(id)) return 'tree';
  if (date.has(id)) return 'date';
  return 'terms';
}

/** One facet of the answer. */
function facet(id, kind, expanded, labels) {
  return {
    id,
    label: facetLabel(id, labels),
    kind,
    expanded,
    ...(kind === 'date' ? { presets: [...DATE_PRESETS] } : {})
  };
}

/**
 * The fallback facets, cut to the fields the index aggregates on when the
 * field catalog is known.
 *
 * @param {FieldCatalog|null} catalog
 * @param {Object} labels - see {@link facetLabel}
 * @returns {Array<Object>}
 */
export function fallbackFacets(catalog, labels) {
  return FALLBACK_FACET_IDS.map((id, index) => ({ id, expanded: index < FALLBACK_EXPANDED_COUNT }))
    .filter(({ id }) => !catalog || catalog.aggregatable.has(id))
    .map(({ id, expanded }) => facet(id, FALLBACK_KINDS[id] || 'terms', expanded, labels));
}

/**
 * The sort orders a profile offers: relevance always; newest and oldest first
 * unless the field catalog says the index cannot sort on the date.
 *
 * @param {FieldCatalog|null} catalog
 * @param {Object} locale - iHub's texts in the language
 * @returns {Array<{id: string, label: string}>}
 */
export function sortOptions(catalog, locale) {
  const label = (key, fallback) => lookup(locale, ['ifinder', 'sort', key]) || fallback;
  const options = [{ id: 'relevance', label: label('relevance', 'Relevance') }];
  if (!catalog || catalog.sortable.has(DATE_SORT_FIELD)) {
    options.push(
      { id: `-${DATE_SORT_FIELD}`, label: label('newestFirst', 'Newest first') },
      { id: DATE_SORT_FIELD, label: label('oldestFirst', 'Oldest first') }
    );
  }
  return options;
}

/**
 * One field of iFinder's field catalog, as iHub keeps it: the field and the
 * names iFinder gives for its purposes (`schema-types/document/fields`).
 *
 * @typedef {Object} CatalogField
 * @property {string} name - The field, `creators`.
 * @property {string|null} type - The index type, `text`, `keyword`, `date`, `tree_keyword`, …
 * @property {string|null} filter - The exact-match name, `creators.keyword`.
 * @property {string|null} aggregation - The name a facet takes, `creators.keyword`.
 */

/**
 * The field catalog of an installation, as {@link getFieldCatalog} answers it.
 *
 * @typedef {Object} FieldCatalog
 * @property {Set<string>} aggregatable - The names a facet can take.
 * @property {Set<string>} sortable - The names a sort can take.
 * @property {CatalogField[]} fields - Every field, in the catalog's order (E8 builds on it).
 */

/** @type {Map<string, {value: FieldCatalog, expiresAt: number}>} */
const fieldCatalogs = new Map();

/**
 * The catalog reads in flight, one per base URL, with how many callers wait
 * for each.
 *
 * @type {Map<string, {promise: Promise<Object|null>, controller: AbortController,
 *   waiters: number, settled: boolean}>}
 */
const catalogReads = new Map();

/**
 * Counts the resets. A read writes its answer only while the count is the one
 * it started under, so a read in flight across a config reload does not write
 * a catalog of the old installation into the new state.
 */
let catalogGeneration = 0;

/**
 * Forget every cached field catalog and read in flight. Runs whenever the
 * cached profile lists are dropped (`iFinderSearchProfiles.reset()`, which the
 * config reload hooks call), and in tests.
 */
export function resetFieldCatalog() {
  catalogGeneration += 1;
  fieldCatalogs.clear();
  catalogReads.clear();
}

iFinderSearchProfiles.onReset(resetFieldCatalog);

/**
 * The fields of a catalog answer (`iFinderService.getFields(...).fields`, a
 * map of field → purposes) as {@link CatalogField}s. A name or purpose that is
 * not a string is `null`; nothing else is kept.
 *
 * @param {unknown} fields
 * @returns {CatalogField[]}
 */
function catalogFieldsOf(fields) {
  if (!fields || typeof fields !== 'object') return [];
  const text = value => (typeof value === 'string' && value ? value : null);
  return Object.entries(fields).map(([name, descriptor]) => ({
    name,
    type: text(descriptor?.type),
    filter: text(descriptor?.filter),
    aggregation: text(descriptor?.aggregation)
  }));
}

/**
 * Start the one shared read of a base URL's catalog, inside a retrieval span
 * (`ihub.retrieval.operation=fields`). It runs under its own signal, never a
 * caller's: {@link getFieldCatalog} aborts it only when the last caller
 * waiting for it has gone.
 *
 * Its promise never rejects: a failure is logged here once, at warn, by its
 * facts only, and answered as null; an abort is not logged.
 *
 * @private
 */
function startCatalogRead({ user, baseUrl }) {
  const generation = catalogGeneration;
  const controller = new AbortController();
  const read = { controller, waiters: 0, settled: false };
  read.promise = withRetrievalSpan(
    'ifinder',
    () =>
      iFinderService.getFields({
        user,
        // Only checked for presence: with `progress: false` nothing is reported to it.
        chatId: 'ifinder-browser',
        progress: false,
        signal: controller.signal,
        logFailures: false
      }),
    result => result?.totalFields,
    { operation: 'fields' }
  )
    .then(fields => {
      // An answer that names no field (an empty body, no descriptors) tells
      // nothing: kept, it would cut every fallback facet and date sort for
      // every user of the installation until it expired.
      if (!fields?.totalFields) {
        logger.warn('iFinder field catalog named no fields; the fallback facets are not cut', {
          component: 'IFinderBrowser'
        });
        return null;
      }
      const value = {
        aggregatable: new Set(fields?.aggregatable || []),
        sortable: new Set(fields?.sortable || []),
        fields: catalogFieldsOf(fields?.fields)
      };
      if (generation === catalogGeneration) {
        fieldCatalogs.set(baseUrl, { value, expiresAt: Date.now() + FIELD_CATALOG_TTL_MS });
      }
      return value;
    })
    .catch(error => {
      if (!controller.signal.aborted) {
        logger.warn('iFinder field catalog could not be read; the fallback facets are not cut', {
          component: 'IFinderBrowser',
          ...(Number.isInteger(error?.status) ? { status: error.status } : {}),
          ...(typeof error?.kind === 'string' ? { kind: error.kind } : {}),
          errorType: typeof error?.name === 'string' ? error.name : 'Error'
        });
      }
      return null;
    })
    .finally(() => {
      read.settled = true;
      if (Object.is(catalogReads.get(baseUrl), read)) catalogReads.delete(baseUrl);
    });
  catalogReads.set(baseUrl, read);
  return read;
}

/**
 * iFinder's field catalog of the installation: which fields the index
 * aggregates and sorts on. Cached per base URL for {@link FIELD_CATALOG_TTL_MS};
 * only answers that name at least one field are cached.
 *
 * Concurrent callers of one base URL share one read (single flight). Each
 * waits for it under its own `signal`, so a caller that goes away stops
 * waiting without failing the others; when the last one has gone, the read
 * is aborted, since nobody would use its answer. Unlike the profile list
 * (`iFinderSearchProfiles`, which runs on for the next caller), a catalog
 * nobody waits for is not worth the request.
 *
 * @param {Object} params
 * @param {Object} params.user - the catalog is read as the user (the iFinder JWT)
 * @param {string} params.baseUrl
 * @param {AbortSignal} [params.signal] - this caller's signal; it ends this caller's wait
 * @returns {Promise<FieldCatalog|null>} null when iFinder could not tell, or named no
 *   field (the caller then assumes nothing is missing)
 * @throws {IFinderError} only when `signal` fired: a caller that went away gets no answer
 */
export async function getFieldCatalog({ user, baseUrl, signal }) {
  const cached = fieldCatalogs.get(baseUrl);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  // A caller that has gone already starts no read nobody waits for.
  if (signal?.aborted) throw fromFailure('fields', signal.reason, signal);

  const read = catalogReads.get(baseUrl) || startCatalogRead({ user, baseUrl });
  read.waiters += 1;
  try {
    return await untilAborted(read.promise, signal, fired =>
      fromFailure('fields', fired.reason, fired)
    );
  } finally {
    read.waiters -= 1;
    if (read.waiters === 0 && !read.settled) {
      // The last caller has gone: hang up, and let the next caller start afresh.
      if (Object.is(catalogReads.get(baseUrl), read)) catalogReads.delete(baseUrl);
      read.controller.abort();
    }
  }
}

/**
 * Why a failed read of the configuration means the fallback.
 *
 * @param {unknown} error
 * @returns {'forbidden'|'unreadable'|'unavailable'}
 */
function readFailureReason(error) {
  if (error instanceof IFinderError) {
    if (error.kind === 'http' && error.status === 403) return 'forbidden';
    if (error.kind === 'shape') return 'unreadable';
  }
  return 'unavailable';
}

/**
 * The facets of one profile and where they came from, before labels and sort
 * orders: the configuration iFinder gave, or the reason it could not be used.
 *
 * @private
 */
async function readFacetConfig({ user, cfg, listing, profileId, signal, timeout }) {
  // The listing itself fell back: iFinder was already asked and refused or
  // failed, and asking again within the same request would answer the same.
  if (listing.source !== 'ifinder') {
    return { reason: listing.hint === 'forbidden' ? 'forbidden' : 'unavailable' };
  }
  try {
    const configuration = await iFinderSearchProfiles.getUserSearchConfiguration({
      user,
      baseUrl: cfg.baseUrl,
      application: cfg.searchProfileApplication,
      timeout,
      signal
    });
    return { configuration, facetConfig: configuration.facetConfigs.get(profileId) };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { reason: readFailureReason(error) };
  }
}

/**
 * The browser configuration of one profile the caller may use (E2's body).
 *
 * The caller has checked that `profile` is in the user's own list
 * (`listing`); this decides its facets, their labels and the sort orders, and
 * counts a fallback by its reason.
 *
 * @param {Object} params
 * @param {Object} params.user - the signed-in user
 * @param {{id: string, name: string}} params.profile - the profile, as the listing names it
 * @param {Object} params.listing - `iFinderScopes.listScopes`'s answer for the user
 * @param {string} [params.lang] - the `lang` query parameter
 * @param {AbortSignal} [params.signal] - the request's signal; when it fires, the call throws
 * @param {number} [params.timeout] - deadline of a configuration read in ms
 * @param {boolean} [params.countFallback=true] - whether a fallback is counted
 *   (`ihub.ifinder.profile_config.fallbacks`). E2 counts it; a search (E3)
 *   reads the same configuration for its facets and does not count it again
 *   for every page.
 * @returns {Promise<{id: string, name: string, source: 'ifinder'|'fallback',
 *   fallbackReason?: string, facets: Array<Object>, sortOptions: Array<Object>}>}
 * @throws {IFinderError} only when `signal` fired
 *
 * @example
 * const body = await getProfileConfig({ user, profile, listing, lang: 'de', signal });
 * body.facets[0]; // { id: 'sourceName.keyword', label: 'Quelle', kind: 'terms', expanded: true }
 */
export async function getProfileConfig(params) {
  return (await readProfileConfig(params)).config;
}

/**
 * The browser configuration of one profile, as {@link getProfileConfig}
 * answers it, with what it was built from: the labels' context (for the
 * labels of the added filters, `addedFields.js`) and the field catalog it read
 * (`null` when iFinder could not tell, or was not asked because it refused
 * this user the configuration).
 *
 * @param {Object} params - As {@link getProfileConfig}.
 * @returns {Promise<{config: Object, labels: {language: string, locale: Object,
 *   translations?: Map<string, Map<string, string>>}, catalog: FieldCatalog|null}>}
 * @throws {IFinderError} only when `signal` fired
 */
export async function readProfileConfig({
  user,
  profile,
  listing,
  lang,
  signal,
  timeout,
  countFallback = true
}) {
  const cfg = iFinderService.getConfig();
  const language = resolveLanguage(lang);
  const locale = localeTable(language);

  const read = await readFacetConfig({
    user,
    cfg,
    listing,
    profileId: profile.id,
    signal,
    timeout
  });
  const labels = { language, locale, translations: read.configuration?.translations };
  const built = read.reason ? read : facetsFromConfig(read.facetConfig, labels);

  // iFinder refused this user its configuration: it would refuse the catalog
  // too, so it is not asked (control C12).
  const catalog =
    listing.hint === 'forbidden'
      ? null
      : await getFieldCatalog({ user, baseUrl: cfg.baseUrl, signal });
  if (built.reason && countFallback) recordIFinderProfileConfigFallback(built.reason);
  const config = {
    id: profile.id,
    name: profile.name,
    source: built.reason ? 'fallback' : 'ifinder',
    ...(built.reason ? { fallbackReason: built.reason } : {}),
    facets: built.reason ? fallbackFacets(catalog, labels) : built.facets,
    sortOptions: sortOptions(catalog, locale)
  };
  return { config, labels, catalog };
}
