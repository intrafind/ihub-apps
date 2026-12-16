// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The link kinds: items whose content stays where it is and is fetched at
 * use time with a TTL cache — the `page` and `ifinder` source handlers behind
 * the kind registry (spec 1 §4, spec 2 §3). A web page (`url`) is a stored
 * snapshot since #3622 (`webPageKind.js`).
 *
 * This module registers the references and their descriptions. The fetch
 * side (the handlers' `getCachedContent`) is wired by the knowledge provider
 * (spec 2 §2.1), so a link item can be added and listed before it is read.
 *
 * @module services/projects/kinds/linkKinds
 */
import { z } from 'zod';
import { zSafeId } from '../../../validators/common.js';
import { registerItemKind } from './registry.js';
import { isIFinderConfigured } from '../../integrations/ifinderConfig.js';
import { ProjectError } from '../projectErrors.js';
import configCache from '../../../configCache.js';
import { webPageKind } from './webPageKind.js';
import {
  ifinderDocumentIdSchema,
  ifinderFiltersSchema,
  ifinderSortSchema,
  strictObject
} from '../../../validators/ifinderBrowserSchema.js';
import { IFINDER_NOT_GRANTED_MESSAGE, checkIFinderGrant } from '../../integrations/ifinderGrant.js';
import { resolveSearchFilters } from '../../integrations/ifinder/filterCompiler.js';

/** The web page kind, registered with the link kinds it was one of before #3622. */
export const urlKind = webPageKind;

const LANGUAGE_CODE = /^[a-z]{2}(-[A-Z]{2})?$/;

function ifinderConfigured() {
  return isIFinderConfigured();
}

/**
 * An iHub page's title as the page configuration (`ui.json` → `pages`) has it
 * now, in the item's language, else English, else any; the page id when the
 * page has none. Read at use time, so a renamed page is listed by its new
 * title (#3539).
 *
 * @param {{pageId?: string, language?: string}} ref
 * @returns {string}
 */
export function pageTitle(ref = {}) {
  const page = configCache.getUI?.()?.data?.pages?.[ref.pageId];
  const title = page?.title;
  const text =
    typeof title === 'string'
      ? title
      : title && typeof title === 'object'
        ? title[ref.language] || title.en || Object.values(title).find(Boolean)
        : '';
  return String(text || ref.pageId || '').trim();
}

export const pageKind = registerItemKind({
  id: 'page',
  name: { en: 'iHub page', de: 'iHub-Seite' },
  icon: 'document-text',
  storage: { ihub: 'link' },
  credentials: 'none',
  picker: { type: 'page' },
  refSchema: z
    .object({
      pageId: zSafeId.min(1).max(100),
      language: z.string().regex(LANGUAGE_CODE).prefault('en')
    })
    .strict(),
  describe: ref => ({
    name: ref.pageId,
    url:
      ref.language && ref.language !== 'en'
        ? `/${ref.language}/pages/${ref.pageId}`
        : `/pages/${ref.pageId}`,
    site: 'iHub',
    title: pageTitle(ref)
  })
});

/**
 * What every iFinder item is checked for before it is added or its reference
 * changes: the adder's groups grant the iFinder integration
 * (`ifinderGrant.js`), and the search profile it is read in is one the adder
 * may search, checked like a profile picked in the chat input
 * (`iFinderScopes.validateScope`): the caller's own and within the admin's
 * allow-list. A profile the installation pins replaces the one sent. An item
 * without a profile is read in the default and needs no profile check.
 *
 * @param {Object} ref - The checked reference.
 * @param {{user?: Object}} ctx
 * @returns {Promise<{ref: Object}|null>}
 * @throws {ProjectError} `INTEGRATION_NOT_GRANTED` for a user whose groups do not grant
 *   iFinder; `SOURCE_FORBIDDEN` for a profile the caller may not search.
 */
async function checkSearchProfile(ref, { user } = {}) {
  if (!checkIFinderGrant(user)) {
    throw new ProjectError('INTEGRATION_NOT_GRANTED', IFINDER_NOT_GRANTED_MESSAGE);
  }
  if (!ref?.searchProfile) return null;
  const { default: iFinderScopes } = await import('../../integrations/scopes/iFinderScopes.js');
  const check = await iFinderScopes.validateScope({
    scopeId: ref.searchProfile,
    user,
    app: null
  });
  if (!check.ok) {
    throw new ProjectError('SOURCE_FORBIDDEN', check.message, {
      reason: check.code,
      available: check.available || []
    });
  }
  return check.scopeId && check.scopeId !== ref.searchProfile
    ? { ref: { ...ref, searchProfile: check.scopeId } }
    : null;
}

/** What an `INVALID_REF` of filters that do not fit the profile says; it names no value. */
const FILTERS_DO_NOT_FIT_MESSAGE = 'The filters of this search do not fit its search profile';

/**
 * The facets of the profile a saved search is read in, as the adder sees
 * them (E2's list, fallback set included), with the fields of its
 * "+ Add filter" list that the filters name (E8, `addedFields.js`, plan S14),
 * or `null` when they cannot be told: the profile is not in the adder's list
 * (the profile check refuses that), iFinder could not answer
 * (`fallbackReason: 'unavailable'`), or a filter names a field that is not a
 * profile facet and the field catalog could not be read.
 *
 * @param {string|undefined} searchProfile
 * @param {Object} user
 * @param {Array<Object>} filters - The stored filters.
 * @returns {Promise<{facets: Array<Object>, addedFacets: Array<Object>}|null>}
 */
async function knownFacetsOf(searchProfile, user, filters) {
  try {
    const [{ resolveBrowserProfile }, { getProfileConfig }, { addedFacetsFor, facetIdsOf }] =
      await Promise.all([
        import('../../integrations/ifinder/browserProfile.js'),
        import('../../integrations/ifinder/profileConfig.js'),
        import('../../integrations/ifinder/addedFields.js')
      ]);
    const { profile, listing } = await resolveBrowserProfile({
      user,
      requested: searchProfile || undefined
    });
    const config = await getProfileConfig({ user, profile, listing, countFallback: false });
    if (config.fallbackReason === 'unavailable') return null;
    const { addedFacets, catalogKnown } = await addedFacetsFor({
      user,
      config,
      listing,
      ids: facetIdsOf(filters)
    });
    return catalogKnown ? { facets: config.facets, addedFacets } : null;
  } catch {
    return null;
  }
}

/**
 * The check of a saved search before it is added or its reference changes:
 * {@link checkSearchProfile}, then its filters against the facets of its
 * profile as the adder sees them, the check E3 runs on a search (plan S7,
 * backend.md slice 7). The check is soft: when the facets cannot be told
 * ({@link knownFacetsOf}) the filters are accepted as the schema took them,
 * since every read compiles them again for its reader and refuses what does
 * not fit then (`IFinderHandler.resolveQueryScope`, C37).
 *
 * @param {Object} ref - The checked reference.
 * @param {{user?: Object}} ctx
 * @returns {Promise<{ref: Object}|null>}
 * @throws {ProjectError} As {@link checkSearchProfile}; `INVALID_REF` with one issue per
 *   filter that does not fit (`details.issues`, pointers under `/ref/filters`, no values).
 */
async function checkSavedSearch(ref, ctx = {}) {
  const checked = await checkSearchProfile(ref, ctx);
  const effective = checked?.ref ?? ref;
  if (!Array.isArray(effective.filters) || effective.filters.length === 0) return checked;
  const known = await knownFacetsOf(effective.searchProfile, ctx.user, effective.filters);
  if (!known) return checked;
  const { issues } = resolveSearchFilters(effective.filters, {
    ...known,
    path: ['ref', 'filters']
  });
  if (issues.length > 0) {
    throw new ProjectError('INVALID_REF', FILTERS_DO_NOT_FIT_MESSAGE, { issues });
  }
  return checked;
}

/**
 * The name of a saved search the adder did not name: "iFinder search", with
 * the number of its filters, never its query (K4: a shared project's members
 * would read the query in the name).
 *
 * @param {{filters?: Array<Object>}} ref
 * @param {string} [language]
 * @returns {string}
 *
 * @example
 * savedSearchName({ query: 'rahmenvertrag', filters: [{}, {}] }, 'de'); // 'iFinder-Suche, 2 Filter'
 */
export function savedSearchName(ref, language) {
  const count = Array.isArray(ref?.filters) ? ref.filters.length : 0;
  const german = typeof language === 'string' && language.startsWith('de');
  const base = german ? 'iFinder-Suche' : 'iFinder search';
  if (count === 0) return base;
  if (german) return `${base}, ${count} Filter`;
  return `${base}, ${count} ${count === 1 ? 'filter' : 'filters'}`;
}

export const ifinderDocumentKind = registerItemKind({
  id: 'ifinder-document',
  name: { en: 'iFinder document', de: 'iFinder-Dokument' },
  icon: 'magnifying-glass',
  storage: { ihub: 'link' },
  credentials: 'reading-user',
  picker: { type: 'ifinder', mode: 'document' },
  enabled: ifinderConfigured,
  // `strictObject`: an unknown member is refused without its name in the
  // message, which reaches the INVALID_REF answer and the logs.
  refSchema: strictObject({
    // The one iFinder document id rule (`utils/ifinderDocumentId.js`): not
    // trimmed; query syntax allowed, quoted and escaped where it goes into a query.
    documentId: ifinderDocumentIdSchema,
    searchProfile: z.string().trim().max(200).optional(),
    maxLength: z.number().int().positive().max(1_000_000).optional()
  }),
  prepare: checkSearchProfile,
  describe: ref => ({ name: ref.documentId, site: 'iFinder' })
});

export const ifinderQueryKind = registerItemKind({
  id: 'ifinder-query',
  name: { en: 'iFinder search', de: 'iFinder-Suche' },
  icon: 'magnifying-glass',
  storage: { ihub: 'link' },
  credentials: 'reading-user',
  picker: { type: 'ifinder', mode: 'query' },
  enabled: ifinderConfigured,
  // `strictObject`: an unknown member is refused without its name in the
  // message (security review of S3a, L3).
  refSchema: strictObject({
    // Empty means the model supplies the query at use time (a tool-exposed
    // iFinder source with neither documentId nor query).
    query: z.string().trim().max(1000).prefault(''),
    searchProfile: z.string().trim().max(200).optional(),
    maxResults: z.number().int().min(1).max(100).optional(),
    maxLength: z.number().int().positive().max(1_000_000).optional(),
    // The browser's filters and order (slice S7), in the structured form E3
    // takes: compiled for the reader on every read, never stored as a string
    // (C37). Accepted since S1a, so a rollback to that release reads them.
    filters: ifinderFiltersSchema.optional(),
    sort: ifinderSortSchema.optional()
  }),
  prepare: checkSavedSearch,
  describe: (ref, language) => ({ name: savedSearchName(ref, language), site: 'iFinder' })
});

/** Every link kind, for callers that register them explicitly. */
export const LINK_KINDS = Object.freeze([pageKind, ifinderDocumentKind, ifinderQueryKind]);
