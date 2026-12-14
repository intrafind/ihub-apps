// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Turns the structured filters of the iFinder project browser into the filter
 * queries of iFinder's public search API (implementation plan 4.7, backend.md
 * 1.8.1, security control C15). Pure: no I/O, no logging, no clock.
 *
 * ## The one rule
 *
 * A filter never carries query syntax from the request. Every value and every
 * folder path becomes exactly one quoted phrase, and every field name is taken
 * from the search profile's facet list or from iFinder's own field list (an
 * added filter, plan S14, `addedFields.js`), never from the request; a value that
 * cannot become a literal phrase is refused with `400 VALIDATION_FAILED` and a
 * pointer to it. No message repeats the value.
 *
 * ## What iFinder does with a filter (read from the iFinder source)
 *
 * - The public API passes each entry of `filters[]` unchanged as its own filter
 *   parameter `filter.query.public-api.<i>`
 *   (`ifinder/webapp/app/.../publicapi/tools/ParameterBuilder.java:119-146`);
 *   the search service ANDs the filter parameters and parses each one with the
 *   profile's query parser, `query_string` or `intrafind_query_string`
 *   (`ifinder/search/service/.../search/RequestBuilder.java:700-728, 740-776`).
 *   So one compiled string per filter, and filters combine with AND.
 * - Inside a quoted phrase only `"` and `\` are special, and a backslash
 *   escapes any character: `_QUOTED_CHAR: ( ~["\"", "\\"] | <_ESCAPED_CHAR> )`
 *   (`core/nlp/lucene-search/os/.../queryparser/IntraFindQueryParser.jj:144,149,179`;
 *   Lucene's own query parser has the same rule). The escapes are removed by
 *   `superDiscardEscapeChar` (`QueryParserController.java:2816`), which
 *   also reads `\uXXXX`, so a literal backslash must be escaped or `\u0041`
 *   would turn into `A`. iFinder itself quotes untrusted free text this way
 *   (`ParameterHelper.eqQueryFragment`, `ParameterHelper.java:781-784`).
 *   Operators (`AND`, `OR`, `NOT`, `UND`, `ODER`, `NICHT`, `&&`, `||`, `!`,
 *   `NEAR/`, `*`, `?`, `~`, `^`, `[`, `{`, `/`, `:`) are tokens only outside a
 *   phrase (`IntraFindQueryParser.jj:156-186`).
 * - The forms are the searchbar's, so a filter set here reads as the same
 *   filter in iFinder (query interpretation reads exactly these forms,
 *   `search/service/.../queryinterpretation/UserFilter.java:25-44`):
 *   values `(field:"a" OR field:"b")`, excluded values
 *   `(-field:"a" AND -field:"b")` (`tools/SelectedFilterNode.java:32-42`,
 *   `tools/ParameterHelper.java:160-175, 1069-1080`), a folder
 *   `(field:"A\u001FB")` and an excluded folder `(-field:"A\u001FB")` (the
 *   excluded value form with the path as its one value), a date range
 *   `(field:[2025-01-01 TO 2025-12-31])` with `*` for an open end
 *   (`timeline/DateTimes.java:65-104`).
 * - A filter string that starts with `#structured-filter:v1#` is read as a
 *   serialized structured filter (`core/common/.../filter/StructuredFilter.java:27,43-47`).
 *   A compiled filter always starts with `(`.
 * - Field names are not escaped by iFinder. They come only from the profile's
 *   facet list or iFinder's field list, match {@link IFINDER_FIELD_PATTERN}, are never one of the
 *   parser's operator words (`IntraFindQueryParser.jj:168-170`), and never
 *   start with `_`: OpenSearch's meta fields (`_id`, `_index`, `_source`) and
 *   the query-string keyword `_exists_` (which reads the value as a field
 *   name) are no facets.
 *
 * The internal API of the folder view (`getfacetentries`, slice S4b) takes
 * the filters in another form, the searchbar's `sFilter<N>` parameters:
 * {@link toSFilters}.
 *
 * @module services/integrations/ifinder/filterCompiler
 */
import { ServiceError } from '../../../utils/ServiceError.js';
import { zodIssueCode } from '../../../utils/errorResponse.js';
import {
  FILTERS_TOO_LONG_MESSAGE,
  IFINDER_FIELD_PATTERN,
  IFINDER_MAX_ADDED_FIELDS,
  IFINDER_FILTER_ISSUE_CODES,
  filtersFitInBytes,
  ifinderFilterListSchema,
  ifinderFilterSchema,
  ifinderSortSchema,
  isIFinderFilterValue
} from '../../../validators/ifinderBrowserSchema.js';

/**
 * @typedef {'terms'|'tree'|'date'} IFinderFacetKind
 */

/**
 * A facet of the search profile, as E2 lists it (`facets[]`); only `id` and
 * `kind` are read.
 *
 * @typedef {Object} IFinderProfileFacet
 * @property {string} id - The index field, e.g. `application.keyword`.
 * @property {IFinderFacetKind} kind
 */

/**
 * One refused filter, in the form `ServiceError` turns into an `errors[]`
 * entry (`utils/errorResponse.js`, `splitIssues`): `path` becomes the JSON
 * Pointer.
 *
 * @typedef {Object} FilterIssue
 * @property {Array<string|number>} path - e.g. `['filters', 1, 'facet']`.
 * @property {string} code - One of {@link IFINDER_FILTER_ISSUE_CODES}, or Zod's
 *   issue code (`invalid_type`, `too_big`, `unrecognized_keys`, `custom`, …) for
 *   any other refusal of the filter schema, as `classifyZod` writes it.
 * @property {string} message - iHub's text or Zod's; never a value or a member name.
 */

/**
 * One filter that fits the search profile, ready to compile.
 *
 * @typedef {Object} ResolvedFilter
 * @property {number} index - Its place in the request's `filters`.
 * @property {string} field - The profile facet's own id, written as the query's field.
 * @property {IFinderFacetKind} kind - The profile facet's kind.
 * @property {'values'|'node'|'range'} shape - The member that makes the filter.
 * @property {Object} filter - The filter as the schema parsed it (never the request's object).
 * @property {true} [added] - Set only when the facet is an added field ("+ Add filter", plan
 *   S14), not one of the profile's own facets.
 */

/** iFinder joins the levels of a folder path with U+001F (plan 4.7). */
export const FOLDER_LEVEL_SEPARATOR = '\u001F';

/**
 * Words the IntraFind query parser reads as operators wherever a term may
 * stand (`IntraFindQueryParser.jj:168-170`); a field with such a name cannot
 * be written as `field:`. The match is case-sensitive, as the grammar's.
 */
const QUERY_OPERATOR_WORDS = Object.freeze(['AND', 'OR', 'NOT', 'UND', 'ODER', 'NICHT']);

/** The kind of facet each filter shape needs. */
const KIND_OF_SHAPE = Object.freeze({ values: 'terms', node: 'tree', range: 'date' });

const ISSUE_MESSAGES = Object.freeze({
  UNKNOWN_FACET: 'This search profile has no such facet.',
  FACET_NOT_TREE: 'A folder filter needs a folder facet',
  FACET_KIND_MISMATCH: 'The filter does not fit the kind of its facet.',
  TOO_MANY_ADDED_FIELDS: `The filters name more than ${IFINDER_MAX_ADDED_FIELDS} fields that are not filters of the search profile.`,
  INVALID: 'The filters are not valid',
  INVALID_SORT: 'Not a sort order of the browser.'
});

/**
 * Whether an index field can be written as the field of a filter: it matches
 * {@link IFINDER_FIELD_PATTERN}, is not an operator word, and does not start
 * with `_` (a meta field such as `_id`, or `_exists_`, which would read the
 * filter's value as a field name). E2 leaves such a field out of a
 * profile's facet list (`profileConfig.js` `facetsFromConfig`), so E4 never
 * lists it either; the compiler still treats a facet that fails it as
 * absent.
 *
 * @param {unknown} id
 * @returns {boolean}
 *
 * @example
 * isCompilableField('creators.keyword'); // true
 * isCompilableField('OR');               // false
 * isCompilableField('a:b');              // false
 * isCompilableField('_exists_');         // false
 */
export function isCompilableField(id) {
  return (
    typeof id === 'string' &&
    IFINDER_FIELD_PATTERN.test(id) &&
    !id.startsWith('_') &&
    !QUERY_OPERATOR_WORDS.includes(id)
  );
}

/**
 * A value as one quoted phrase that the IntraFind query parser (and Lucene's)
 * reads back as exactly that value: `\` becomes `\\`, `"` becomes `\"`,
 * every other character stays as it is.
 *
 * @param {string} value - Any string; the caller has refused control and format characters.
 * @returns {string} The phrase, quotes included.
 *
 * @example
 * quotePhrase('Müller, Jörg');     // '"Müller, Jörg"'
 * quotePhrase('a" OR *:* OR "b');  // '"a\\" OR *:* OR \\"b"'
 * quotePhrase('C:\\Temp');          // '"C:\\\\Temp"'
 */
export function quotePhrase(value) {
  const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', String.raw`\"`);
  return `"${escaped}"`;
}

/**
 * The profile's facets by id, without those whose id or kind is unusable.
 *
 * @param {IFinderProfileFacet[]} facets
 * @returns {Map<string, IFinderProfileFacet>}
 * @throws {TypeError} When `facets` is not an array.
 */
function facetsById(facets) {
  if (!Array.isArray(facets)) {
    throw new TypeError("The search profile's facet list is required to compile filters");
  }
  const byId = new Map();
  for (const facet of facets) {
    if (
      facet &&
      isCompilableField(facet.id) &&
      Object.values(KIND_OF_SHAPE).includes(facet.kind) &&
      !byId.has(facet.id)
    ) {
      byId.set(facet.id, { id: facet.id, kind: facet.kind });
    }
  }
  return byId;
}

/** The member that makes a filter's shape: `values`, `node` or `range`. */
function shapeOf(filter) {
  return Object.keys(KIND_OF_SHAPE).find(member => Object.hasOwn(filter, member));
}

/**
 * The issues of a Zod error, with the paths of this module. The code is the
 * one the schema set (`params.code`, e.g. `UNSUPPORTED_CHARACTERS`) or else
 * Zod's own, as `classifyZod` writes it for every other route. The messages
 * are iHub's text or Zod's, which name types and limits but no value
 * (`validators/ifinderBrowserSchema.js`).
 *
 * @param {import('zod').ZodError} error
 * @param {Array<string|number>} path - Where the parsed value is in the body.
 * @returns {FilterIssue[]}
 */
function schemaIssues(error, path) {
  return error.issues.map(issue => ({
    path: [...path, ...issue.path],
    code: zodIssueCode(issue),
    message: typeof issue.message === 'string' && issue.message ? issue.message : 'Invalid filter'
  }));
}

/**
 * Resolves filters against the filter schema and the search profile's
 * facets: every issue at once, and for filters without issues the profile
 * facet each one names. The one place that decides what a filter means; S3b
 * (E3), S4a/S4b (E4) and S7 (saved search) build on it, and
 * {@link compileSearchFilters} compiles what it resolves.
 *
 * Checked in this order, every entry on its own, so that the issues of all
 * entries are reported together:
 *
 * 1. the list as a whole: a list of at most 20 entries (a longer list is
 *    refused without reading its entries);
 * 2. each entry against `ifinderFilterSchema` (shape, counts, lengths,
 *    dates, unsupported characters such as control, format and
 *    default-ignorable characters and lone surrogates);
 * 3. each entry the schema accepts against the profile: its facet must be one
 *    of `facets`, or else one of `addedFacets` (`UNKNOWN_FACET`), a folder
 *    filter needs a tree facet (`FACET_NOT_TREE`), values need a terms facet
 *    and a range a date facet (`FACET_KIND_MISMATCH`);
 * 4. the added fields: the filters may name at most
 *    `IFINDER_MAX_ADDED_FIELDS` (5) distinct facets of `addedFacets`; each
 *    filter on a field beyond the fifth is `TOO_MANY_ADDED_FIELDS` at its
 *    `facet`;
 * 5. the list's size, at most 8 KiB as UTF-8 (`too_big` at the list).
 *
 * Everything after step 1 reads the schema's parsed data, never the request's
 * objects.
 *
 * @param {unknown} filters - The request's `filters` (or a stored ref's).
 *   `undefined`, `null` and `[]` are no filters.
 * @param {Object} [options]
 * @param {IFinderProfileFacet[]} [options.facets] - The search profile's
 *   facets (E2 `facets[]`). Needed as soon as there is a filter.
 * @param {IFinderProfileFacet[]} [options.addedFacets=[]] - The fields of
 *   iFinder's field list a filter may also name ("+ Add filter", E8,
 *   `addedFields.js`); a profile facet of the same id wins.
 * @param {Array<string|number>} [options.path=['filters']] - Where the filters
 *   are in the body; a stored ref passes `['ref', 'filters']`.
 * @returns {{ issues: FilterIssue[], resolved: ResolvedFilter[] }} `resolved`
 *   is empty whenever `issues` is not, so a caller can never act on part of a
 *   list.
 * @throws {TypeError} When there is a filter and `facets` is not an array (a
 *   programming error: there is no "accept any facet" mode).
 *
 * @example
 * resolveSearchFilters([{ facet: 'navigationTree', node: ['SharePoint'] }], {
 *   facets: [{ id: 'navigationTree', kind: 'tree' }]
 * });
 * // → { issues: [], resolved: [{ index: 0, field: 'navigationTree', kind: 'tree',
 * //     shape: 'node', filter: { facet: 'navigationTree', node: ['SharePoint'] } }] }
 */
export function resolveSearchFilters(
  filters,
  { facets, addedFacets = [], path = ['filters'] } = {}
) {
  if (filters === undefined || filters === null) return { issues: [], resolved: [] };
  const list = ifinderFilterListSchema.safeParse(filters);
  if (!list.success) return { issues: schemaIssues(list.error, path), resolved: [] };
  if (list.data.length === 0) return { issues: [], resolved: [] };

  const byId = facetsById(facets);
  const addedById = facetsById(addedFacets);
  /** The added fields named so far, in the order of the list. */
  const namedAdded = new Set();
  const issues = [];
  const resolved = [];
  // What the byte limit measures: the parsed filter, or the entry as sent
  // when the schema refused it (only to report the size next to its issues).
  const measured = [];
  list.data.forEach((entry, index) => {
    const parsed = ifinderFilterSchema.safeParse(entry);
    measured.push(parsed.success ? parsed.data : entry);
    if (!parsed.success) {
      issues.push(...schemaIssues(parsed.error, [...path, index]));
      return;
    }
    const filter = parsed.data;
    const added = !byId.has(filter.facet) && addedById.has(filter.facet);
    const facet = byId.get(filter.facet) ?? addedById.get(filter.facet);
    if (!facet) {
      issues.push({
        path: [...path, index, 'facet'],
        code: IFINDER_FILTER_ISSUE_CODES.UNKNOWN_FACET,
        message: ISSUE_MESSAGES.UNKNOWN_FACET
      });
      return;
    }
    const shape = shapeOf(filter);
    if (facet.kind !== KIND_OF_SHAPE[shape]) {
      const notTree = shape === 'node';
      issues.push({
        path: [...path, index, shape],
        code: notTree
          ? IFINDER_FILTER_ISSUE_CODES.FACET_NOT_TREE
          : IFINDER_FILTER_ISSUE_CODES.FACET_KIND_MISMATCH,
        message: notTree ? ISSUE_MESSAGES.FACET_NOT_TREE : ISSUE_MESSAGES.FACET_KIND_MISMATCH
      });
      return;
    }
    if (added && !namedAdded.has(facet.id)) {
      // The first five added fields are taken; a filter on any other is refused.
      if (namedAdded.size < IFINDER_MAX_ADDED_FIELDS) namedAdded.add(facet.id);
      else {
        issues.push({
          path: [...path, index, 'facet'],
          code: IFINDER_FILTER_ISSUE_CODES.TOO_MANY_ADDED_FIELDS,
          message: ISSUE_MESSAGES.TOO_MANY_ADDED_FIELDS
        });
        return;
      }
    }
    resolved.push({
      index,
      field: facet.id,
      kind: facet.kind,
      shape,
      filter,
      ...(added ? { added: true } : {})
    });
  });
  if (!filtersFitInBytes(measured)) {
    issues.push({ path: [...path], code: 'too_big', message: FILTERS_TOO_LONG_MESSAGE });
  }
  return issues.length > 0 ? { issues, resolved: [] } : { issues, resolved };
}

/**
 * Checks filters against the filter schema and the search profile's facets,
 * without compiling them: every issue at once, so a route can answer them
 * together with the other issues of its body. The issues of
 * {@link resolveSearchFilters}.
 *
 * @param {unknown} filters - The request's `filters` (or a stored ref's). `undefined` and `null` are no filters.
 * @param {Object} [options]
 * @param {IFinderProfileFacet[]} [options.facets] - The search profile's facets (E2 `facets[]`).
 * @param {IFinderProfileFacet[]} [options.addedFacets] - The added fields a filter may name.
 * @param {Array<string|number>} [options.path=['filters']] - Where the filters are in the body.
 * @returns {FilterIssue[]} Empty when every filter can be compiled.
 *
 * @example
 * checkSearchFilters([{ facet: 'author', values: ['Doe'] }], { facets: [] });
 * // → [{ path: ['filters', 0, 'facet'], code: 'UNKNOWN_FACET', message: '…' }]
 */
export function checkSearchFilters(filters, options) {
  return resolveSearchFilters(filters, options).issues;
}

/**
 * One resolved filter as one filter query.
 *
 * @param {ResolvedFilter} resolved
 * @returns {string}
 */
function compileOne({ filter, field, shape }) {
  if (shape === 'values') {
    const operator = filter.exclude ? ' AND ' : ' OR ';
    const sign = filter.exclude ? '-' : '';
    const clauses = filter.values.map(value => `${sign}${field}:${quotePhrase(value)}`);
    return `(${clauses.join(operator)})`;
  }
  if (shape === 'node') {
    // An excluded folder is the excluded value form with the path as its one
    // value: everything outside the folder and its subfolders.
    const sign = filter.exclude ? '-' : '';
    return `(${sign}${field}:${quotePhrase(filter.node.join(FOLDER_LEVEL_SEPARATOR))})`;
  }
  // A date range: both ends are `YYYY-MM-DD` (schema), so they carry no
  // syntax; `*` is an open end. Inclusive on both sides: the upper day counts
  // up to its end (`DateTimes.java:65-69`).
  return `(${field}:[${filter.range.from ?? '*'} TO ${filter.range.to ?? '*'}])`;
}

/**
 * Compiles filters into the `filter` list `iFinderService.search` sends as
 * the public API's `filters[]` (one `QueryStringQuery` each, ANDed by
 * iFinder). Values within one filter combine with OR (or, excluded, none of
 * them); a folder path is one phrase of its levels joined by U+001F (excluded:
 * the same phrase negated, so nothing in that folder or below); a date
 * range is inclusive, with `*` for an open end. Two folder filters are two
 * filters and so ANDed: "any of these folders" is not expressible yet.
 *
 * Run on every use, including a stored saved search on every read (security
 * control C37): a filter that no longer fits the profile is refused, not sent.
 *
 * @param {unknown} filters - The request's `filters`; `undefined`, `null` and `[]` compile to `[]`.
 * @param {Object} [options]
 * @param {IFinderProfileFacet[]} [options.facets] - The search profile's facets
 *   (E2 `facets[]`); needed as soon as there is a filter.
 * @param {IFinderProfileFacet[]} [options.addedFacets] - The added fields a filter may name
 *   ("+ Add filter", plan S14).
 * @param {Array<string|number>} [options.path=['filters']] - Where the filters are in the body.
 * @returns {string[]} One filter query per filter, in the order of `filters`.
 * @throws {ServiceError} `VALIDATION_FAILED` (400) with one `errors[]` entry per
 *   issue of {@link resolveSearchFilters}; nothing is compiled then.
 * @throws {TypeError} When there is a filter and `facets` is not an array (a programming error).
 *
 * @example
 * compileSearchFilters(
 *   [
 *     { facet: 'application.keyword', values: ['PDF', 'Word'] },
 *     { facet: 'navigationTree', node: ['SharePoint', 'Einkauf'] },
 *     { facet: 'modificationDate', range: { from: '2025-01-01' } }
 *   ],
 *   { facets: [
 *     { id: 'application.keyword', kind: 'terms' },
 *     { id: 'navigationTree', kind: 'tree' },
 *     { id: 'modificationDate', kind: 'date' }
 *   ] }
 * );
 * // → [
 * //   '(application.keyword:"PDF" OR application.keyword:"Word")',
 * //   '(navigationTree:"SharePoint\u001FEinkauf")',
 * //   '(modificationDate:[2025-01-01 TO *])'
 * // ]
 */
export function compileSearchFilters(filters, options) {
  const { issues, resolved } = resolveSearchFilters(filters, options);
  if (issues.length > 0) {
    throw new ServiceError('VALIDATION_FAILED', ISSUE_MESSAGES.INVALID, { details: issues });
  }
  // The field written into the query is the profile facet's own id, and the
  // values are the schema's parsed data, never the request's objects.
  return resolved.map(compileOne);
}

/**
 * The public API's `sort` parameters for a browser sort order
 * (`field:asc|desc`, read by `ParameterBuilder.getSearchParametersForSort`,
 * `ParameterBuilder.java:105-117`). Relevance is iFinder's default order and
 * sends nothing.
 *
 * @param {unknown} sort - `relevance`, `-modificationDate`, `modificationDate`, or `undefined`.
 * @param {Object} [options]
 * @param {Array<string|number>} [options.path=['sort']] - Where `sort` is in the body.
 * @returns {string[]} `[]`, `['modificationDate:desc']` or `['modificationDate:asc']`.
 * @throws {ServiceError} `VALIDATION_FAILED` for any other value.
 *
 * @example
 * compileSort('-modificationDate'); // ['modificationDate:desc']
 */
export function compileSort(sort, { path = ['sort'] } = {}) {
  if (sort === undefined || sort === null) return [];
  const parsed = ifinderSortSchema.safeParse(sort);
  if (!parsed.success) {
    throw new ServiceError('VALIDATION_FAILED', 'The sort order is not valid', {
      details: [
        {
          path,
          code: IFINDER_FILTER_ISSUE_CODES.INVALID_SORT,
          message: ISSUE_MESSAGES.INVALID_SORT
        }
      ]
    });
  }
  if (parsed.data === 'relevance') return [];
  return parsed.data.startsWith('-') ? [`${parsed.data.slice(1)}:desc`] : [`${parsed.data}:asc`];
}

/** The name of every filter parameter of iFinder's internal API: `sFilter0`, `sFilter1`, … */
export const SFILTER_PARAMETER_PREFIX = 'sFilter';

/**
 * The field iFinder's internal API reads as a geo filter and passes on raw
 * (`DataHandlerGeo.isGeoFilter`, `DataHandlerGeo.java:18-19, 49-51`),
 * compared without case as iFinder does. The installation's own geo field
 * cannot be known here.
 */
const GEO_FILTER_FIELD = 'georange';

/**
 * Whether iFinder's internal API reads a filter value as exactly that value
 * (`ParameterHelper.processDataValue` and `escapeSpecialChar`,
 * `ParameterHelper.java:1091-1137`): every value a value filter takes
 * ({@link isIFinderFilterValue}: no control or format character, so no
 * U+001F, which would split it), except `*`, which iFinder passes on raw as
 * "match all", and a value in two pairs of quotes (`""x""`), which loses the
 * outer pair. Everything else, `|`, `[`, `]`, `*` and `?` inside a longer
 * value and a value starting with `--` included, iFinder quotes and escapes.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isLiteralSFilterValue(value) {
  if (!isIFinderFilterValue(value) || value === '*') return false;
  const doubleQuoted = value.length >= 4 && value.startsWith('""') && value.endsWith('""');
  return !doubleQuoted;
}

/**
 * One resolved filter as the value of an `sFilter<N>` parameter, or `null`
 * when iFinder's internal API cannot carry it as the same filter.
 *
 * @param {ResolvedFilter} resolved
 * @returns {string|null}
 */
function sFilterValueOf({ field, shape, filter }) {
  if (shape !== 'values' || !isCompilableField(field)) return null;
  if (field.toLowerCase() === GEO_FILTER_FIELD) return null;
  const values = Array.isArray(filter?.values) ? filter.values : [];
  if (values.length === 0 || !values.every(isLiteralSFilterValue)) return null;
  const operator = filter.exclude === true ? '--' : '++';
  const list = values.map(value => `[${value}]`).join(FOLDER_LEVEL_SEPARATOR);
  return `${operator}${field}|${list}`;
}

/**
 * The filters of a request as the `sFilter<N>` parameters of iFinder's
 * internal API (`getfacetentries`, slice S4b; plan 4.7), in the searchbar's
 * form (`store/FiltersState.ts:244-262`): `++field|[a]\u001F[b]` for "any of
 * these values", `--field|[a]\u001F[b]` for "none of them". iFinder reads
 * every parameter whose name starts with `sFilter`, takes the operator from
 * the first two characters and the field up to the first `|`, splits the
 * values on U+001F and strips one pair of brackets from each
 * (`ParameterHelper.java:137-176, 241-272, 286-294`), then quotes and
 * escapes every value (`ParameterHelper.java:1109-1137`).
 *
 * Pure: the caller passes the resolved filters ({@link resolveSearchFilters})
 * without the facet's own, and adds the parameters to its `URLSearchParams`.
 *
 * - `--` comes only from the filter's own `exclude: true`, as the schema
 *   parsed it; a value starting with `--` is a value like any other, inside
 *   its brackets.
 * - `N` counts the parameters sent, from 0: never more parameters than
 *   filters, and never one named `sFilter` alone (iFinder puts that one raw
 *   into the engine query, `FacetsConfiguration.java:292-301`).
 * - A filter the internal API cannot carry as the same filter is left out,
 *   and `filtered` is `false`: the counts then ignore it. These are a date
 *   range (plan 4.7), a folder filter, including or excluding (a level ending
 *   in `]` followed by one starting with `[` would be split in two,
 *   `ParameterHelper.java:262-272`, threat P4; an excluded folder carries the same
 *   path, so `--` cannot carry it either), a value iFinder would not read literally
 *   ({@link isLiteralSFilterValue}) and a field iFinder reads as a geo filter.
 *
 * @param {ResolvedFilter[]|undefined} resolved - The filters to send.
 * @returns {{parameters: Array<[string, string]>, filtered: boolean}}
 *   `parameters` as `[name, value]` pairs in the order of the filters;
 *   `filtered` is `false` when a filter was left out.
 *
 * @example
 * toSFilters([
 *   { index: 0, field: 'application.keyword', kind: 'terms', shape: 'values',
 *     filter: { facet: 'application.keyword', values: ['PDF', 'Word'] } },
 *   { index: 1, field: 'creators.keyword', kind: 'terms', shape: 'values',
 *     filter: { facet: 'creators.keyword', values: ['--Entwurf'], exclude: true } },
 *   { index: 2, field: 'modificationDate', kind: 'date', shape: 'range',
 *     filter: { facet: 'modificationDate', range: { from: '2025-01-01' } } }
 * ]);
 * // → { parameters: [
 * //       ['sFilter0', '++application.keyword|[PDF]\u001F[Word]'],
 * //       ['sFilter1', '--creators.keyword|[--Entwurf]']
 * //     ],
 * //     filtered: false }
 */
export function toSFilters(resolved) {
  const parameters = [];
  let filtered = true;
  for (const entry of Array.isArray(resolved) ? resolved : []) {
    const value = sFilterValueOf(entry);
    if (value === null) {
      filtered = false;
    } else {
      parameters.push([`${SFILTER_PARAMETER_PREFIX}${parameters.length}`, value]);
    }
  }
  return { parameters, filtered };
}
