// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The values of one facet of the iFinder project browser (E4,
 * `POST /api/integrations/ifinder/facets/{facetId}/_search`; plan 4.2–4.5,
 * 4.7, backend.md E4, slice S4a). The route runs it through
 * `runIFinderRequest`, which adds the interactive deadline, the abort on a
 * closed connection, the error mapping and the metrics.
 *
 * What one request does, in this order:
 *
 * 1. the facet id of the path must be one a facet can have
 *    (`IFINDER_FIELD_PATTERN`), else `404 NOT_FOUND` at once;
 * 2. checks the body (`ifinderFacetValuesBodySchema`, strict, and
 *    `facetValuesConflicts`) and resolves the profile as E3 does (the one
 *    named, or the user's default, only one of the user's own list, else
 *    `403 INTEGRATION_SCOPE_NOT_ALLOWED`);
 * 3. the facet must be one of the profile's facets as E2 lists them
 *    (fallback set included), else `404 NOT_FOUND`: the answer is the same
 *    whether or not iFinder knows the field, and iFinder is not asked for
 *    values (control C23);
 * 4. checks the facet's kind and the filters against the profile
 *    (`resolveSearchFilters`): a `node` on a terms facet is `FACET_NOT_TREE`
 *    at `/node`, a date facet has no values to list (`FACET_KIND_MISMATCH` at
 *    `/facetId`); every issue at once, `400 VALIDATION_FAILED`;
 * 5. a folder (tree) facet is slice S4b's: until then `502
 *    IFINDER_FACET_UNAVAILABLE` with `details.reason: "unsupported"`, and
 *    iFinder is not asked; the client hides the folder facet;
 * 6. a terms facet: `iFinderService.getFacetValues` as the user, inside a
 *    `retrieval ifinder` span (`ihub.retrieval.operation: facet_values`),
 *    with the query and the compiled filters (never a raw string,
 *    `filterCompiler.js`), but without the facet's own filters: a facet
 *    counts "what else is there", as the searchbar does. iFinder's `sFilter`
 *    (the internal API's free-text facet filter, which iFinder puts raw into
 *    the engine query) is never sent: this is the public API, and the
 *    `prefix` is applied here, in iHub ({@link matchesPrefix});
 * 7. answers `{ items: [{ value, label, count }], nextCursor: null, complete,
 *    filtered }`, each value built by `toFacetValueView` as E3's facet blocks
 *    build theirs.
 *
 * `complete` is `!hasMore`. iFinder's facet endpoint asks the engine for
 * `size + 1` values and sets `has_more` when more than `size` came back
 * (iFinder `publicapi/FacetsController.java:68, 105`), so `complete: true`
 * means every value of the facet for this search is in the answer. A prefix
 * does not change it: it filters the values iFinder answered; when iFinder
 * had more, a matching value may be among those not answered, so the answer
 * stays incomplete.
 *
 * `filtered` is always `true` for a terms facet: every filter of the browser
 * (values, folder, date range) compiles to a public API filter, so the counts
 * honour all of them. It becomes `false` only where a filter cannot be
 * expressed (the internal API of S4b cannot carry a date range).
 *
 * Nothing about the request goes on a log line, a span or a metric here: no
 * query, prefix, filter or facet value, facet or profile id, or user.
 *
 * @module services/integrations/ifinder/browserFacets
 */
import iFinderService from '../iFinderService.js';
import { resolveBrowserProfile, withAvailableProfiles } from './browserProfile.js';
import { interactiveTimeoutMs } from '../ifinderConfig.js';
import { getProfileConfig } from './profileConfig.js';
import { compileSearchFilters, resolveSearchFilters } from './filterCompiler.js';
import { toFacetValueView } from './hitView.js';
import { BROWSE_QUERY, BROWSER_CHAT_ID, bodyIssues } from './browserSearch.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { withRetrievalSpan } from '../../../telemetry/traces.js';
import {
  IFINDER_DEFAULT_FACET_VALUES,
  IFINDER_FILTER_ISSUE_CODES,
  IFINDER_MAX_FACET_VALUES,
  facetValuesConflicts,
  ifinderFacetValuesBodySchema,
  ifinderProfileIdSchema
} from '../../../validators/ifinderBrowserSchema.js';

/** The message of a refused body; the `errors[]` entries say what and where. */
const INVALID_BODY_MESSAGE = 'The facet values request is not valid';

/**
 * The message of a facet that is not one of the profile's, or no facet id at
 * all: one answer for both, and never the id (S6a fixture `errors/not-found.json`).
 */
export const FACET_NOT_FOUND_MESSAGE = 'Facet not found';

/** The message of a folder path on a facet that is no folder tree (S6a fixture `validation-node-not-tree.json`). */
export const NODE_NOT_TREE_MESSAGE = 'Only a folder facet takes a folder path.';

/** The message of a date facet asked for its values: it has none to list. */
export const DATE_FACET_MESSAGE = 'A date facet has no values to list.';

/** The message of a folder facet until slice S4b reads its levels. */
export const FOLDER_UNAVAILABLE_MESSAGE = 'The folder view of iFinder is not available.';

/**
 * Compares the start of a value with a prefix: case- and accent-insensitive
 * (`sensitivity: 'base'`), so "hu" matches "Hubert", "HU" and "Hünig". The
 * root collation (`en`), not the user's language, so the same prefix matches
 * the same values for every user.
 */
const PREFIX_COLLATOR = new Intl.Collator('en', { usage: 'search', sensitivity: 'base' });

/**
 * Whether a text starts with a prefix, case- and accent-insensitive
 * ({@link PREFIX_COLLATOR}). Both are compared in NFC, character by
 * character (code points, never half of a pair), so a "ü" written as "u" and
 * a combining mark counts as the one character it shows. An empty prefix
 * matches every text.
 *
 * @param {string} text - A value's label.
 * @param {string|undefined} prefix - The request's `prefix`.
 * @returns {boolean}
 *
 * @example
 * matchesPrefix('Hünig, Eva', 'hu');  // true
 * matchesPrefix('Hubert', 'HÜ');      // true
 * matchesPrefix('Schulz', 'hu');      // false
 */
export function matchesPrefix(text, prefix) {
  if (!prefix) return true;
  const wanted = Array.from(prefix.normalize('NFC'));
  const head = Array.from(text.normalize('NFC')).slice(0, wanted.length);
  return PREFIX_COLLATOR.compare(head.join(''), wanted.join('')) === 0;
}

/**
 * How many values to ask iFinder for: `limit`, {@link IFINDER_DEFAULT_FACET_VALUES}
 * when absent, at most {@link IFINDER_MAX_FACET_VALUES}.
 *
 * @param {number|undefined} limit - The checked `limit` of the body.
 * @returns {number}
 *
 * @example
 * facetValuesLimit(undefined); // 100
 * facetValuesLimit(5000);      // 1000
 */
export function facetValuesLimit(limit) {
  return Math.min(limit ?? IFINDER_DEFAULT_FACET_VALUES, IFINDER_MAX_FACET_VALUES);
}

/**
 * The profile a request runs in and its browser configuration (E2's facets).
 *
 * @param {Object} params
 * @param {Object} params.user
 * @param {string|undefined} params.requested - The body's `profileId`.
 * @param {string|undefined} params.lang
 * @param {AbortSignal} params.signal
 * @returns {Promise<{profile: {id: string}, listing: Object, config: Object}>}
 * @throws {ServiceError} `INTEGRATION_SCOPE_NOT_ALLOWED` (403) with `details.available`.
 */
async function resolveProfile({ user, requested, lang, signal }) {
  const { profile, listing } = await resolveBrowserProfile({ user, requested, signal });
  const config = await getProfileConfig({
    user,
    profile,
    listing,
    lang,
    signal,
    timeout: interactiveTimeoutMs(),
    // E2 counts a fallback; E4 reads the same configuration on every call.
    countFallback: false
  });
  return { profile, listing, config };
}

/**
 * The issues of the facet's kind: values are listed for a terms facet; a
 * folder path only for a folder facet; a date facet has no values to list.
 *
 * @param {{kind: string}} facet - The profile's facet.
 * @param {unknown} raw - The request body as an object.
 * @returns {Array<{path: string[], code: string, message: string}>}
 */
function kindIssues(facet, raw) {
  const issues = [];
  if (facet.kind === 'date') {
    issues.push({
      path: ['facetId'],
      code: IFINDER_FILTER_ISSUE_CODES.FACET_KIND_MISMATCH,
      message: DATE_FACET_MESSAGE
    });
  }
  if (facet.kind !== 'tree' && raw.node !== undefined) {
    issues.push({
      path: ['node'],
      code: IFINDER_FILTER_ISSUE_CODES.FACET_NOT_TREE,
      message: NODE_NOT_TREE_MESSAGE
    });
  }
  return issues;
}

/**
 * Checks the body, the facet and the filters, every issue at once, and
 * resolves the profile and the facet. With a `profileId` that is no profile
 * id, the body's own issues are answered alone. When the body has issues and
 * the profile cannot be read (refused, iFinder down), the body's issues are
 * answered, not iFinder's.
 *
 * @param {Object} params
 * @param {Object} params.user
 * @param {string} params.facetId - The checked facet id of the path.
 * @param {unknown} params.body
 * @param {AbortSignal} params.signal
 * @returns {Promise<{data: Object, profile: Object, listing: Object, config: Object, facet: Object, resolved: Array<Object>}>}
 * @throws {ServiceError} `NOT_FOUND` (404) for a facet the profile does not
 *   have; `VALIDATION_FAILED` (400) with one `errors[]` entry per issue.
 */
async function checkRequest({ user, facetId, body, signal }) {
  const parsed = ifinderFacetValuesBodySchema.safeParse(body);
  const issues = parsed.success ? [] : bodyIssues(parsed.error);
  issues.push(...facetValuesConflicts(body));
  const raw = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const requested = parsed.success ? parsed.data.profileId : raw.profileId;
  const profileUsable =
    requested === undefined || ifinderProfileIdSchema.safeParse(requested).success;
  if (!profileUsable) {
    throw new ServiceError('VALIDATION_FAILED', INVALID_BODY_MESSAGE, { details: issues });
  }

  let context;
  try {
    const lang = parsed.success ? parsed.data.lang : undefined;
    context = await resolveProfile({ user, requested, lang, signal });
  } catch (error) {
    if (issues.length === 0 || signal?.aborted) throw error;
    throw new ServiceError('VALIDATION_FAILED', INVALID_BODY_MESSAGE, { details: issues });
  }
  // Only a facet of the profile's own list: the same answer whether or not
  // iFinder knows the field, and before any of its values are asked for.
  const facet = context.config.facets.find(candidate => candidate.id === facetId);
  if (!facet) throw new ServiceError('NOT_FOUND', FACET_NOT_FOUND_MESSAGE);

  issues.push(...kindIssues(facet, raw));
  const filters = resolveSearchFilters(raw.filters, { facets: context.config.facets });
  issues.push(...filters.issues);
  if (issues.length > 0) {
    throw new ServiceError('VALIDATION_FAILED', INVALID_BODY_MESSAGE, { details: issues });
  }
  return { data: parsed.data, ...context, facet, resolved: filters.resolved };
}

/**
 * Ask iFinder for the values of a terms facet, as the user, inside a
 * `retrieval ifinder` span with `ihub.retrieval.operation: facet_values` and
 * the number of values as `ihub.result.count`. iFinder refusing the profile
 * is answered as iHub's own refusal (`withAvailableProfiles`).
 *
 * @param {Object} params - `iFinderService.getFacetValues` parameters.
 * @param {Object} listing - The caller's profile list.
 * @returns {Promise<{hasMore: boolean, values: Array<{value: unknown, count: unknown}>}>}
 */
async function facetValuesOfIFinder(params, listing) {
  try {
    return await withRetrievalSpan(
      'ifinder',
      () => iFinderService.getFacetValues(params),
      result => result?.values?.length,
      { operation: 'facet_values' }
    );
  } catch (error) {
    throw withAvailableProfiles(error, listing);
  }
}

/**
 * List the values of one facet of the browser as `user`.
 *
 * @param {Object} params
 * @param {Object} params.user - The signed-in user (`req.user`).
 * @param {string|null} params.facetId - The facet id of the path, `null` when
 *   it cannot be one (`facetIdOfParams`).
 * @param {unknown} params.body - The request body (E4, plan 4.2).
 * @param {AbortSignal} params.signal - Fires when the client leaves or the interactive deadline runs out.
 * @returns {Promise<{body: Object, outcome: 'ok'|'empty'}>} `body` is E4's
 *   answer (`{ items, nextCursor, complete, filtered }`); `outcome` is
 *   `empty` when there is no value.
 * @throws {ServiceError} `NOT_FOUND`, `VALIDATION_FAILED`,
 *   `INTEGRATION_SCOPE_NOT_ALLOWED` (iHub's check, or iFinder refusing the
 *   profile; `details.available` either way), `IFINDER_FACET_UNAVAILABLE`
 *   (a folder facet); any other failure of iFinder as it comes (an
 *   `IFinderError`), for the route to map.
 *
 * @example
 * const { body } = await listFacetValues({
 *   user: req.user,
 *   facetId: 'creators.keyword',
 *   body: { profileId: 'contracts', q: 'rahmenvertrag', prefix: 'mu' },
 *   signal
 * });
 * body.items[0]; // { value: 'Mustermann, Erika', label: 'Mustermann, Erika', count: 41 }
 */
export async function listFacetValues({ user, facetId, body, signal }) {
  if (facetId === null) throw new ServiceError('NOT_FOUND', FACET_NOT_FOUND_MESSAGE);
  const { data, profile, listing, config, facet, resolved } = await checkRequest({
    user,
    facetId,
    body,
    signal
  });
  if (facet.kind === 'tree') {
    throw new ServiceError('IFINDER_FACET_UNAVAILABLE', FOLDER_UNAVAILABLE_MESSAGE, {
      details: { reason: 'unsupported' }
    });
  }

  // A facet counts "what else is there": its own filters are left out.
  const others = resolved.filter(entry => entry.field !== facet.id).map(entry => entry.filter);
  const answer = await facetValuesOfIFinder(
    {
      facet: facet.id,
      user,
      chatId: BROWSER_CHAT_ID,
      query: data.q || BROWSE_QUERY,
      filter: compileSearchFilters(others, { facets: config.facets }),
      maxValues: facetValuesLimit(data.limit),
      searchProfile: profile.id,
      signal,
      progress: false,
      logFailures: false
    },
    listing
  );

  const items = (Array.isArray(answer?.values) ? answer.values : [])
    .map(toFacetValueView)
    .filter(view => view !== null && matchesPrefix(view.label, data.prefix));
  return {
    body: {
      items,
      nextCursor: null,
      complete: answer?.hasMore !== true,
      // Every filter of the browser compiles to a public API filter.
      filtered: true
    },
    outcome: items.length === 0 ? 'empty' : 'ok'
  };
}
