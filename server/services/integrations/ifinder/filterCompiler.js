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
 * from the search profile's facet list, never from the request; a value that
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
 *   `tools/ParameterHelper.java:160-175, 1069-1080`), a date range
 *   `(field:[2025-01-01 TO 2025-12-31])` with `*` for an open end
 *   (`timeline/DateTimes.java:65-104`).
 * - A filter string that starts with `#structured-filter:v1#` is read as a
 *   serialized structured filter (`core/common/.../filter/StructuredFilter.java:27,43-47`).
 *   A compiled filter always starts with `(`.
 * - Field names are not escaped by iFinder. They come only from the profile's
 *   facet list, match {@link IFINDER_FIELD_PATTERN}, and are never one of the
 *   parser's operator words (`IntraFindQueryParser.jj:168-170`).
 *
 * @module services/integrations/ifinder/filterCompiler
 */
import { ServiceError } from '../../../utils/ServiceError.js';
import {
  IFINDER_FIELD_PATTERN,
  IFINDER_FILTER_ISSUE_CODES,
  ifinderFiltersSchema,
  ifinderSortSchema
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
 * @property {string} code - One of {@link IFINDER_FILTER_ISSUE_CODES}.
 * @property {string} message - iHub's text; never the value.
 */

/** iFinder joins the levels of a folder path with U+001F (plan 4.7). */
export const FOLDER_LEVEL_SEPARATOR = '\u001F';

/**
 * Words the IntraFind query parser reads as operators wherever a term may
 * stand (`IntraFindQueryParser.jj:168-170`); a field with such a name cannot
 * be written as `field:`. The match is case-sensitive, as the grammar's.
 */
export const QUERY_OPERATOR_WORDS = Object.freeze(['AND', 'OR', 'NOT', 'UND', 'ODER', 'NICHT']);

/** The kind of facet each filter shape needs. */
const KIND_OF_SHAPE = Object.freeze({ values: 'terms', node: 'tree', range: 'date' });

const ISSUE_MESSAGES = Object.freeze({
  UNKNOWN_FACET: "The filter's facet is not one of the search profile's facets",
  FACET_NOT_TREE: 'A folder filter needs a folder facet',
  FACET_KIND_MISMATCH: 'The filter does not fit the kind of its facet',
  INVALID: 'The filters are not valid'
});

/**
 * Whether an index field can be written as the field of a filter: it matches
 * {@link IFINDER_FIELD_PATTERN} and is not an operator word. S2 uses it to
 * leave such a field out of a profile's facet list; the compiler treats a
 * facet that fails it as absent.
 *
 * @param {unknown} id
 * @returns {boolean}
 *
 * @example
 * isCompilableField('creators.keyword'); // true
 * isCompilableField('OR');               // false
 * isCompilableField('a:b');              // false
 */
export function isCompilableField(id) {
  return (
    typeof id === 'string' && IFINDER_FIELD_PATTERN.test(id) && !QUERY_OPERATOR_WORDS.includes(id)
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
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

/**
 * The profile's facets by id, without those whose id or kind is unusable.
 *
 * @param {IFinderProfileFacet[]} facets
 * @returns {Map<string, IFinderProfileFacet>}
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
 * The issues of the filter schema, with the codes and paths of this module.
 * The schema's messages are iHub's text or Zod's, which name types and limits
 * but no value (`validators/ifinderBrowserSchema.js`).
 */
function schemaIssues(error, path) {
  return error.issues.map(issue => ({
    path: [...path, ...issue.path],
    code: issue.params?.code ?? IFINDER_FILTER_ISSUE_CODES.INVALID_FILTER,
    message: typeof issue.message === 'string' && issue.message ? issue.message : 'Invalid filter'
  }));
}

/**
 * Checks filters against the filter schema and the search profile's facets,
 * without compiling them: every issue at once, so a route can answer them
 * together with the other issues of its body.
 *
 * Refused: anything the filter schema refuses (shape, counts, lengths, dates,
 * control and format characters, lone surrogates); a facet that is not in
 * `facets` (`UNKNOWN_FACET`); a folder filter on a facet that is not a tree
 * (`FACET_NOT_TREE`); values on a facet that is not a terms facet, or a range
 * on one that is not a date facet (`FACET_KIND_MISMATCH`).
 *
 * @param {unknown} filters - The request's `filters` (or a stored ref's). `undefined` and `null` are no filters.
 * @param {Object} options
 * @param {IFinderProfileFacet[]} options.facets - The search profile's facets (E2 `facets[]`).
 * @param {Array<string|number>} [options.path=['filters']] - Where the filters are in the body.
 * @returns {FilterIssue[]} Empty when every filter can be compiled.
 *
 * @example
 * checkSearchFilters([{ facet: 'author', values: ['Doe'] }], { facets: [] });
 * // → [{ path: ['filters', 0, 'facet'], code: 'UNKNOWN_FACET', message: '…' }]
 */
export function checkSearchFilters(filters, { facets, path = ['filters'] } = {}) {
  const byId = facetsById(facets);
  if (filters === undefined || filters === null) return [];

  const parsed = ifinderFiltersSchema.safeParse(filters);
  if (!parsed.success) return schemaIssues(parsed.error, path);

  const issues = [];
  parsed.data.forEach((filter, index) => {
    const facet = byId.get(filter.facet);
    if (!facet) {
      issues.push({
        path: [...path, index, 'facet'],
        code: IFINDER_FILTER_ISSUE_CODES.UNKNOWN_FACET,
        message: ISSUE_MESSAGES.UNKNOWN_FACET
      });
      return;
    }
    const shape = shapeOf(filter);
    if (facet.kind === KIND_OF_SHAPE[shape]) return;
    const notTree = shape === 'node';
    issues.push({
      path: [...path, index, shape],
      code: notTree
        ? IFINDER_FILTER_ISSUE_CODES.FACET_NOT_TREE
        : IFINDER_FILTER_ISSUE_CODES.FACET_KIND_MISMATCH,
      message: notTree ? ISSUE_MESSAGES.FACET_NOT_TREE : ISSUE_MESSAGES.FACET_KIND_MISMATCH
    });
  });
  return issues;
}

/**
 * One checked filter as one filter query. `field` is the profile facet's id.
 *
 * @param {Object} filter - A filter the schema accepted.
 * @param {string} field - The id of the profile facet the filter names.
 * @returns {string}
 */
function compileOne(filter, field) {
  if (filter.values) {
    const operator = filter.exclude ? ' AND ' : ' OR ';
    const sign = filter.exclude ? '-' : '';
    return `(${filter.values.map(value => `${sign}${field}:${quotePhrase(value)}`).join(operator)})`;
  }
  if (filter.node) {
    return `(${field}:${quotePhrase(filter.node.join(FOLDER_LEVEL_SEPARATOR))})`;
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
 * them); a folder path is one phrase of its levels joined by U+001F; a date
 * range is inclusive, with `*` for an open end.
 *
 * Run on every use, including a stored saved search on every read (security
 * control C37): a filter that no longer fits the profile is refused, not sent.
 *
 * @param {unknown} filters - The request's `filters`; `undefined` and `null` compile to `[]`.
 * @param {Object} options
 * @param {IFinderProfileFacet[]} options.facets - The search profile's facets (E2 `facets[]`).
 * @param {Array<string|number>} [options.path=['filters']] - Where the filters are in the body.
 * @returns {string[]} One filter query per filter, in the order of `filters`.
 * @throws {ServiceError} `VALIDATION_FAILED` (400) with one `errors[]` entry per
 *   issue of {@link checkSearchFilters}; nothing is compiled then.
 * @throws {TypeError} When `facets` is not an array (a programming error).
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
export function compileSearchFilters(filters, { facets, path = ['filters'] } = {}) {
  const issues = checkSearchFilters(filters, { facets, path });
  if (issues.length > 0) {
    throw new ServiceError('VALIDATION_FAILED', ISSUE_MESSAGES.INVALID, { details: issues });
  }
  if (filters === undefined || filters === null) return [];
  const byId = facetsById(facets);
  // The field written into the query is the profile facet's own id, looked up
  // by the request's value, never the request's string itself.
  return filters.map(filter => compileOne(filter, byId.get(filter.facet).id));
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
      details: [{ path, code: 'INVALID_SORT', message: 'Not a sort order of the browser' }]
    });
  }
  if (parsed.data === 'relevance') return [];
  return parsed.data.startsWith('-') ? [`${parsed.data.slice(1)}:desc`] : [`${parsed.data}:asc`];
}
