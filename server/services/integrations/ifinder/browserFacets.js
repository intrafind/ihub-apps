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
 *    `facetValuesConflicts`) and resolves the profile and its configuration
 *    as E3 does (`browserProfile.js` `resolveBrowserContext`: the one named,
 *    or the user's default, only one of the user's own list, else
 *    `403 INTEGRATION_SCOPE_NOT_ALLOWED`);
 * 3. the facet must be one of the profile's facets as E2 lists them
 *    (fallback set included) or a field of the profile's "+ Add filter" list
 *    as E8 lists it (`addedFields.js`, plan S14), else `404 NOT_FOUND`: the
 *    answer is the same whether or not iFinder knows the field, and iFinder
 *    is not asked for values (control C23). Neither list holds a field a
 *    filter cannot name (a meta field such as `_index`, an operator word such
 *    as `OR`; `isCompilableField`), so E4 never lists one either;
 * 4. checks the facet's kind and the filters against the profile
 *    (`resolveSearchFilters`): a `node` on a terms facet is `FACET_NOT_TREE`
 *    at `/node` (unless the schema already refused `/node`, as for
 *    `node: null`: one issue per pointer), a date facet has no values to
 *    list (`FACET_KIND_MISMATCH` at `/facetId`); every issue at once,
 *    `400 VALIDATION_FAILED`;
 * 5. a folder (tree) facet (slice S4b): on a fallback profile (E2 `source:
 *    "fallback"`, iFinder 6.8 or a profile iHub could not read) iFinder is
 *    not asked and the answer is `502 IFINDER_FACET_UNAVAILABLE`
 *    (`unsupported`), recorded nowhere; the schema has refused a level of
 *    `node` longer than 500 code points (`too_big` at `/node/<j>`, the
 *    folder view's `MAX_TREE_LEVEL_LENGTH`), and U+001F and every other
 *    control character (`UNSUPPORTED_CHARACTERS`); then the children of `node` (`[]` or absent:
 *    the root) from iFinder's internal `getfacetentries`
 *    (`iFinderFacetEntries.js`), as the user, with the query and the filters
 *    as `sFilter<N>` (the facet's own left out), inside the same `retrieval
 *    ifinder` span (`facet_entries`). Answers `{ items: [{ value, label,
 *    count }], nextCursor: null, complete, filtered }`, each value one level
 *    (the client builds the child's path as `[...node, value]`).
 *    iFinder not offering the call, refusing it or answering something
 *    unreadable is `502 IFINDER_FACET_UNAVAILABLE` (`details.reason`
 *    `unsupported`, `forbidden`, `unreadable`), and the client hides the
 *    folder facet; E1 reports `capabilities.tree: false` for ten minutes only
 *    after evidence about the installation (`iFinderFacetEntries.js`);
 * 6. a terms facet: `iFinderService.getFacetValues` as the user, read
 *    strictly (`strict: true`: only the block of this facet, only entries
 *    with a string or numeric value, `has_more` only when `true`, as E3 reads
 *    its facet blocks), inside a `retrieval ifinder` span
 *    (`ihub.retrieval.operation: facet_values`), with the query and the
 *    compiled filters (never a raw string, `filterCompiler.js`), but without
 *    the facet's own filters: a facet counts "what else is there", as the
 *    searchbar does. iFinder's `sFilter` (the internal API's free-text facet
 *    filter, which iFinder puts raw into the engine query) is never sent:
 *    this is the public API, and the `prefix` is applied here, in iHub
 *    ({@link prefixMatcher});
 * 7. answers `{ items: [{ value, label, count }], nextCursor: null, complete,
 *    filtered }`, each value built by `toFacetValueView` as E3's facet blocks
 *    build theirs.
 *
 * Without a prefix iFinder is asked for `limit` values
 * ({@link facetValuesLimit}). With one, iFinder is asked for
 * {@link IFINDER_MAX_FACET_VALUES} (1000) values, the most frequent first;
 * iHub keeps those whose label starts with the prefix and cuts them to
 * `limit` (engineering concept: "fetching ≤1000 values and filtering in
 * iHub"). A value beyond the 1000 most frequent is not found by a prefix.
 * A prefix with only blanks is no prefix; leading blanks are dropped (labels
 * are trimmed), trailing ones count.
 *
 * `complete` is `true` when iFinder had no more values (`has_more` is not
 * `true`) and no match was cut by `limit`. iFinder's facet endpoint asks the
 * engine for `size + 1` values and sets `has_more` when more than `size` came
 * back (iFinder `publicapi/FacetsController.java:68, 105`), so `complete:
 * true` means every value of the facet for this search (with a prefix: every
 * matching value) is in the answer. With a prefix and `has_more`, a matching
 * value may be among the values beyond the 1000 asked for, so the answer
 * stays incomplete.
 *
 * `filtered` is always `true` for a terms facet: every filter of the browser
 * (values, folder, date range) compiles to a public API filter, so the counts
 * honour all of them. For a folder facet it is `false` when a filter could
 * not be sent as `sFilter<N>` (a date range, a folder filter, a value
 * iFinder would not read literally; `filterCompiler.js` `toSFilters`).
 *
 * A folder level is `complete` when no child was left out and it holds
 * fewer children than `limit` (`iFinderFacetEntries.js` `isLevelComplete`):
 * iFinder answers at most the profile's `maxcount` children and does not
 * say when it cut, and iHub cannot read `maxcount`.
 *
 * Nothing about the request goes on a log line, a span or a metric here: no
 * query, prefix, filter or facet value, facet or profile id, or user.
 *
 * @module services/integrations/ifinder/browserFacets
 */
import iFinderService from '../iFinderService.js';
import { facetEntriesFailure, getFacetEntries, isLevelComplete } from '../iFinderFacetEntries.js';
import { resolveLanguage } from './profileConfig.js';
import { resolveBrowserContext, withAvailableProfiles } from './browserProfile.js';
import {
  addedFacetsFor,
  catalogUnavailableError,
  facetIdsOf,
  judgeableIssues
} from './addedFields.js';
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
  ifinderFacetValuesBodySchema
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

/**
 * Compares the start of a value with a prefix: case- and accent-insensitive
 * (`sensitivity: 'base'`), so "hu" matches "Hubert", "HU" and "Hünig". The
 * root collation (`en`), not the user's language, so the same prefix matches
 * the same values for every user. It also equates letters the collation
 * expands: "ß" and "ss", "æ" and "ae", the ligature "ﬁ" and "fi".
 */
const PREFIX_COLLATOR = new Intl.Collator('en', { usage: 'search', sensitivity: 'base' });

/**
 * How many code points a cut of the label may be longer than twice the
 * prefix: room for combining marks with no precomposed letter, which the
 * collator ignores ("q̇" is two code points and compares as "q").
 */
export const PREFIX_CUT_SLACK = 4;

/**
 * The prefix a request matches with: its `prefix` without leading blanks
 * (labels are trimmed, so a leading blank could never match), in NFC.
 * Trailing blanks stay: "Ada " does not match "Adams".
 *
 * @param {unknown} prefix - The request's `prefix`.
 * @returns {string|null} `null` when there is none, or only blanks: no prefix.
 *
 * @example
 * searchPrefix('  Hü'); // 'Hü' (NFC)
 * searchPrefix('   ');  // null
 * searchPrefix('');     // null
 */
export function searchPrefix(prefix) {
  if (typeof prefix !== 'string') return null;
  const wanted = prefix.trimStart();
  return wanted ? wanted.normalize('NFC') : null;
}

/**
 * The first `count` code points of a text, without reading the rest of it.
 *
 * @param {string} text
 * @param {number} count
 * @returns {string}
 */
function leadingCodePoints(text, count) {
  let end = 0;
  let seen = 0;
  for (const character of text) {
    if (seen === count) break;
    end += character.length;
    seen += 1;
  }
  return text.slice(0, end);
}

/**
 * The UTF-16 offset after each code point of a text: `ends[k - 1]` is where
 * its first `k` code points end, so a cut never splits a surrogate pair.
 *
 * @param {string} text
 * @returns {number[]}
 */
function codePointEnds(text) {
  const ends = [];
  let end = 0;
  for (const character of text) {
    end += character.length;
    ends.push(end);
  }
  return ends;
}

/**
 * U+FFFF: the highest primary weight of the root collation. A text that
 * sorts before a prefix even with it appended differs from the prefix
 * before its own end, so no longer start of the same label can equal the
 * prefix ({@link prefixMatcher}).
 */
const HIGHEST_PRIMARY = '\uFFFF';

/**
 * A test of whether a label starts with a prefix, case- and accent-insensitive
 * ({@link PREFIX_COLLATOR}), built once per request: the prefix is checked
 * and normalised here ({@link searchPrefix}), not once per value.
 *
 * A label matches when one of its starts, cut by code points (never half of
 * a pair) and compared in NFC, compares equal with the prefix. The collation
 * may compare texts of different lengths as equal: "ß" (1) and "ss" (2), "ﬁ"
 * and "fi", "q̇" (2) and "q" (1). So the cuts tried run from one code point
 * to twice the prefix's length plus {@link PREFIX_CUT_SLACK}, and
 * "Straßenbau" matches "strasse", "Strassenbau" matches "straß", "Weiß, Anna"
 * matches "weiss" and "quark" matches "q̇". A cut that sorts after the prefix
 * but before the prefix with {@link HIGHEST_PRIMARY} appended also matches:
 * the prefix then ends inside a letter the collation expands, so "Weiß, Anna"
 * matches "weis" and "Æsop" matches "a".
 *
 * The cut is found by bisection, since a longer start of a label never
 * sorts before a shorter one: any other cut that sorts after the prefix sends
 * the search to shorter cuts; one that sorts before it to longer cuts, unless it
 * still sorts before it with {@link HIGHEST_PRIMARY} appended, which means it
 * differs from the prefix and no cut can match.
 *
 * The cost per value is bounded whatever the label: only its first
 * `2 × length + slack` code points are read and normalised, so a label of
 * 500 combining marks costs no more than a short one (NFC orders a run of
 * marks in quadratic time), and about `2 × log2(2 × length + slack)`
 * comparisons are made.
 *
 * @param {unknown} prefix - The request's `prefix`.
 * @returns {(label: string) => boolean} Matches every label when there is no
 *   prefix ({@link searchPrefix}).
 *
 * @example
 * const matches = prefixMatcher('hu');
 * matches('Hünig, Eva');   // true
 * matches('Schulz, Hugo'); // false
 * prefixMatcher('strasse')('Straßenbau'); // true
 */
export function prefixMatcher(prefix) {
  const wanted = searchPrefix(prefix);
  if (wanted === null) return () => true;
  const longest = 2 * codePointEnds(wanted).length + PREFIX_CUT_SLACK;
  return label => {
    const head = leadingCodePoints(label, longest).normalize('NFC');
    const ends = codePointEnds(head);
    let shorter = 1;
    let longer = Math.min(longest, ends.length);
    while (shorter <= longer) {
      const cut = Math.floor((shorter + longer) / 2);
      const start = head.slice(0, ends[cut - 1]);
      const order = PREFIX_COLLATOR.compare(start, wanted);
      if (order === 0) return true;
      if (order > 0) {
        if (PREFIX_COLLATOR.compare(start, wanted + HIGHEST_PRIMARY) < 0) return true;
        longer = cut - 1;
      } else if (PREFIX_COLLATOR.compare(start + HIGHEST_PRIMARY, wanted) < 0) {
        return false;
      } else {
        shorter = cut + 1;
      }
    }
    return false;
  };
}

/**
 * Whether a text starts with a prefix, as {@link prefixMatcher} decides. For
 * one text; a request builds its matcher once.
 *
 * @param {string} text - A value's label.
 * @param {string|undefined} prefix - The request's `prefix`.
 * @returns {boolean} `true` for every text when there is no prefix or only blanks.
 *
 * @example
 * matchesPrefix('Hünig, Eva', 'hu');     // true
 * matchesPrefix('Hubert', 'HÜ');         // true
 * matchesPrefix('Straßenbau', 'strasse'); // true
 * matchesPrefix('Schulz', 'hu');         // false
 * matchesPrefix('Adams', 'Ada ');        // false
 */
export function matchesPrefix(text, prefix) {
  return prefixMatcher(prefix)(text);
}

/**
 * How many values one answer holds at most: `limit`,
 * {@link IFINDER_DEFAULT_FACET_VALUES} when absent, at most
 * {@link IFINDER_MAX_FACET_VALUES}. Without a prefix iFinder is asked for as
 * many; with one, for {@link IFINDER_MAX_FACET_VALUES}, and the matches are cut
 * to this.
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
 * The issues of the facet's kind: values are listed for a terms facet; a
 * folder path only for a folder facet; a date facet has no values to list.
 * A `node` the schema has already refused (`node: null`) is not reported a
 * second time at `/node`.
 *
 * @param {{kind: string}} facet - The profile's facet.
 * @param {unknown} raw - The request body as an object.
 * @param {Array<{path: Array<string|number>}>} earlier - The body's issues so far.
 * @returns {Array<{path: string[], code: string, message: string}>}
 */
function kindIssues(facet, raw, earlier) {
  const issues = [];
  if (facet.kind === 'date') {
    issues.push({
      path: ['facetId'],
      code: IFINDER_FILTER_ISSUE_CODES.FACET_KIND_MISMATCH,
      message: DATE_FACET_MESSAGE
    });
  }
  const nodeRefused = earlier.some(issue => issue.path.length === 1 && issue.path[0] === 'node');
  if (facet.kind !== 'tree' && raw.node !== undefined && !nodeRefused) {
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
 * @param {(facet: {id: string, kind: string}) => void} [params.onFacet] - Called once the
 *   facet is found, before its kind and the filters are checked.
 * @returns {Promise<{data: Object, profile: Object, listing: Object, config: Object,
 *   addedFacets: Array<Object>, facet: Object, resolved: Array<Object>}>}
 * @throws {ServiceError} `NOT_FOUND` (404) for a facet that is neither the
 *   profile's nor on its "+ Add filter" list; `VALIDATION_FAILED` (400) with one
 *   `errors[]` entry per issue; `SERVICE_UNAVAILABLE` (503) when the facet or a
 *   filter names a field that is not a profile facet and iFinder's field catalog
 *   cannot be read (`catalogUnavailableError`, `judgeableIssues`).
 */
async function checkRequest({ user, facetId, body, signal, onFacet }) {
  const parsed = ifinderFacetValuesBodySchema.safeParse(body);
  const issues = parsed.success ? [] : bodyIssues(parsed.error);
  issues.push(...facetValuesConflicts(body));
  const raw = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const context = await resolveBrowserContext({
    user,
    requested: parsed.success ? parsed.data.profileId : raw.profileId,
    lang: parsed.success ? parsed.data.lang : undefined,
    signal,
    issues
  });
  if (!context) {
    throw new ServiceError('VALIDATION_FAILED', INVALID_BODY_MESSAGE, { details: issues });
  }
  // The facet and the filters may name a field of the profile's "+ Add filter" list (S14).
  const { addedFacets, catalogKnown } = await addedFacetsFor({
    user,
    config: context.config,
    listing: context.listing,
    ids: [facetId, ...facetIdsOf(raw.filters)],
    signal
  });
  // Only a facet of the profile's own list or of its added fields: the same
  // answer whether or not iFinder knows the field, and before any of its
  // values are asked for. Without a readable field catalog an added field
  // cannot be told from an unknown one: iFinder's outage (503), not a 404.
  const facet =
    context.config.facets.find(candidate => candidate.id === facetId) ??
    addedFacets.find(candidate => candidate.id === facetId);
  if (!facet) {
    throw catalogKnown
      ? new ServiceError('NOT_FOUND', FACET_NOT_FOUND_MESSAGE)
      : catalogUnavailableError();
  }
  onFacet?.(facet);

  issues.push(...kindIssues(facet, raw, issues));
  const filters = resolveSearchFilters(raw.filters, {
    facets: context.config.facets,
    addedFacets
  });
  issues.push(...filters.issues);
  const answered = judgeableIssues(issues, catalogKnown);
  if (answered.length > 0) {
    throw new ServiceError('VALIDATION_FAILED', INVALID_BODY_MESSAGE, { details: answered });
  }
  return { data: parsed.data, ...context, addedFacets, facet, resolved: filters.resolved };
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
 * The children of one folder of a folder (tree) facet, as `user`: one
 * `getfacetentries` call (`iFinderFacetEntries.js`) inside a `retrieval
 * ifinder` span with `ihub.retrieval.operation: facet_entries` (the internal
 * API's action), counting the children iFinder answered. `node` is the folder (`[]` or absent is the
 * root), the query and the filters are E3's (the facet's own left out; a
 * filter the internal API cannot carry is left out too, and the answer says
 * `filtered: false`). A `prefix` (only without `node`) keeps the children
 * whose label starts with it, as for a terms facet.
 *
 * @param {Object} params
 * @param {Object} params.user
 * @param {Object} params.data - The checked body.
 * @param {{id: string}} params.profile
 * @param {{source: string, facets: Array<{id: string, kind: string}>}} params.config - The
 *   profile's configuration (E2); a `fallback` one is never asked for folders.
 * @param {{id: string}} params.facet - The folder facet.
 * @param {Array<Object>} params.otherFilters - The resolved filters without the facet's own.
 * @param {number} params.limit - The most children answered ({@link facetValuesLimit}).
 * @param {AbortSignal} params.signal
 * @returns {Promise<{body: Object, outcome: 'ok'|'empty'}>}
 */
async function listFolderChildren({
  user,
  data,
  profile,
  config,
  facet,
  otherFilters,
  limit,
  signal
}) {
  // A fallback profile (iFinder 6.8, or a profile iHub could not read): its
  // folder facet comes from iHub's list, not iFinder's, so iFinder is not
  // asked (`product.md` G8). This request fails; nothing is recorded.
  if (config.source === 'fallback') throw facetEntriesFailure('unsupported');
  const node = data.node ?? [];
  const level = await withRetrievalSpan(
    'ifinder',
    () =>
      getFacetEntries({
        user,
        config: iFinderService.getConfig(),
        profileId: profile.id,
        facet: facet.id,
        treeFacets: config.facets.filter(entry => entry.kind === 'tree').map(entry => entry.id),
        node,
        query: data.q || BROWSE_QUERY,
        language: resolveLanguage(data.lang),
        filters: otherFilters,
        signal
      }),
    result => result?.items?.length,
    { operation: 'facet_entries' }
  );
  const matches = prefixMatcher(data.prefix);
  const items = level.items.filter(child => matches(child.label)).slice(0, limit);
  return {
    body: {
      items,
      nextCursor: null,
      complete: isLevelComplete(level, limit),
      filtered: level.filtered
    },
    outcome: items.length === 0 ? 'empty' : 'ok'
  };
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
 * @param {(facet: {id: string, kind: string}) => void} [params.onFacet] - Called once the
 *   facet is found among the profile's (the route names its metrics after the
 *   kind: `folder_children` for a folder facet).
 * @returns {Promise<{body: Object, outcome: 'ok'|'empty'}>} `body` is E4's
 *   answer (`{ items, nextCursor, complete, filtered }`); `outcome` is
 *   `empty` when there is no value.
 * @throws {ServiceError} `NOT_FOUND`, `VALIDATION_FAILED`,
 *   `INTEGRATION_SCOPE_NOT_ALLOWED` (iHub's check, or iFinder refusing the
 *   profile; `details.available` either way), `IFINDER_FACET_UNAVAILABLE`
 *   (iFinder cannot list a folder); any other failure of iFinder as it comes (an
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
export async function listFacetValues({ user, facetId, body, signal, onFacet }) {
  if (facetId === null) throw new ServiceError('NOT_FOUND', FACET_NOT_FOUND_MESSAGE);
  const { data, profile, listing, config, addedFacets, facet, resolved } = await checkRequest({
    user,
    facetId,
    body,
    signal,
    onFacet
  });
  // A facet counts "what else is there": its own filters are left out.
  const otherFilters = resolved.filter(entry => entry.field !== facet.id);
  const limit = facetValuesLimit(data.limit);
  if (facet.kind === 'tree') {
    return listFolderChildren({ user, data, profile, config, facet, otherFilters, limit, signal });
  }

  const others = otherFilters.map(entry => entry.filter);
  // Checked and normalised once for the request, not once per value.
  const prefix = searchPrefix(data.prefix);
  const matches = prefixMatcher(prefix);
  const answer = await facetValuesOfIFinder(
    {
      facet: facet.id,
      user,
      chatId: BROWSER_CHAT_ID,
      query: data.q || BROWSE_QUERY,
      filter: compileSearchFilters(others, { facets: config.facets, addedFacets }),
      // With a prefix, the most values iFinder answers, filtered here and cut to `limit`.
      maxValues: prefix === null ? limit : IFINDER_MAX_FACET_VALUES,
      searchProfile: profile.id,
      signal,
      progress: false,
      logFailures: false,
      strict: true
    },
    listing
  );

  const found = (Array.isArray(answer?.values) ? answer.values : [])
    .map(entry => toFacetValueView(entry))
    .filter(view => view !== null && matches(view.label));
  const items = found.slice(0, limit);
  return {
    body: {
      items,
      nextCursor: null,
      // iFinder had no more values, and no match was cut by `limit`.
      complete: answer?.hasMore !== true && found.length <= limit,
      // Every filter of the browser compiles to a public API filter.
      filtered: true
    },
    outcome: items.length === 0 ? 'empty' : 'ok'
  };
}
