// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A stand-in for an iFinder: a real HTTP server on the loopback interface that
 * answers the three requests iHub makes for a law consultation from a result
 * set under `tests/fixtures/stellungnahmen/ifinder/`:
 *
 * - `GET /internal-api/v2/search?action=getconfiguration`: the search profiles
 *   of the user, as the searchbar of iFinder gets them;
 * - `POST /public-api/retrieval/api/v1/search-profiles/{profile}/_search`: the
 *   hits of a query, paged with `size` and `from`;
 * - `POST /public-api/retrieval/api/v1/search-profiles/{profile}/facets/{facet}/_search`:
 *   the values of one facet (an evaluating result set only, see below);
 * - `GET /public-api/retrieval/api/v1/search-profiles/{profile}/docs/{id}`: a
 *   document with its content.
 *
 * Nothing of iHub is replaced: `iFinderService` builds its requests, signs its
 * token and sends them through `httpFetch` as it does to a real installation.
 * The stand-in writes down every request it got, with the claims of the token
 * and whether the token was signed with the key of the installation, so a
 * golden holds what iHub asked iFinder.
 *
 * The result set is synthetic. No iFinder installation was asked for it.
 *
 * ## Evaluating searches (the project browser, slice S3b)
 *
 * A result set with `profileDocuments` (search profile id → document ids)
 * makes the search evaluate what it is asked instead of only looking the
 * query up, as far as the project browser asks iFinder (read from the iFinder
 * source, `publicapi/SearchController.java`, `tools/ParameterBuilder.java`):
 *
 * - several search profiles, each with its own documents; an unknown one is 404;
 * - per-user ACL: a document with `readers` is found only by a token whose
 *   `sub` is one of them (iHub signs the e-mail address as `sub` in the tests);
 * - the query: one the result set lists under `queries`, `*` or `*:*` for all, an
 *   `_id:("a" OR "b" …)` or `_id:"a" OR _id:"b" …` lookup for exactly those ids (still under the ACL
 *   and the profile), else
 *   every word of it in the title, the content or a teaser; a query with an
 *   unbalanced `(` or `"` is refused with 400 and a message that repeats the
 *   query (`InvalidQuerySyntax`, `openapi.yaml:1781`), which iHub must not pass on;
 * - the `filters[]` iHub compiles (read back with `ifinderQueryReader.js`):
 *   phrases on a field, a folder phrase on `navigationTree`, date ranges;
 * - `sort=modificationDate:desc|asc`; without a sort, the order of the
 *   result set (iFinder's relevance);
 * - `return_facets`: TERMS facets over every hit (not only the page), counted
 *   per document, most frequent first, at most `facetSize` values (default
 *   10) and `has_more` beyond;
 * - a document's `fields` (raw index fields, each a list or one value) and
 *   `teasers` (the public API's `metadata.teasers`) go into its hit;
 * - the facet endpoint (`…/facets/{facet}/_search`, slice S4a) counts the
 *   values of one field over every document the query and the `filters[]`
 *   find, under the same profile and ACL, as iFinder's `FacetsController`
 *   does (`publicapi/FacetsController.java:40-127`): `size` values (default
 *   10, iFinder's), most frequent first (`sort=count:desc`, the default) or by
 *   value (`value:asc`, `value:desc`), and `has_more` when there are more
 *   than `size`; the counts react to the filters; a facet without values is
 *   `results: []`;
 * - `configuration` and `fieldCatalog`, when the result set has them, answer
 *   the configuration action and the field catalog
 *   (`schema-types/document/fields`) verbatim;
 * - `facetEntries` (`{ maxcount?, datepicker? }`, slice S4b) makes the internal
 *   API's `action=getfacetentries` list the children of a folder over every
 *   document the query and the `sFilter<N>` parameters find, as iFinder's
 *   `FacetsMoreAction` and `FacetHitsHandler` do (`evaluateFacetEntries`):
 *   counts that react to the filters, folder levels joined by U+001F, at
 *   most `maxcount` children (default 5000). Without it the action is
 *   answered as by an iFinder that does not know it: 400
 *   `{ message: "Invalid action [getfacetentries]!" }`.
 *
 * A result set without `profileDocuments` is answered exactly as before.
 *
 * `inject(fault)` makes the next request(s) of one kind fail: another status
 * and body, a hold that never answers (the stand-in records when its caller
 * hangs up), a delay, or a dropped connection. `tls` serves https.
 *
 * @module tests/golden/surfaces/ifinderStandIn
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { byCodeUnit } from '../byCodeUnit.js';
import { readFilter } from '../../helpers/ifinderQueryReader.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The result set of the law consultation, relative to the repository root. */
export const RESULT_SET_PATH = 'tests/fixtures/stellungnahmen/ifinder/result-set.json';

/** @returns {Object} The result set as the fixture file holds it. */
export function readResultSet() {
  return JSON.parse(fs.readFileSync(path.resolve(here, '../../../..', RESULT_SET_PATH), 'utf8'));
}

/** The text of a document: written out, or one paragraph repeated for a very long one. */
export function contentOf(document) {
  if (typeof document.content === 'string') return document.content;
  return (
    (document.contentHead ?? '') +
    String(document.contentParagraph ?? '').repeat(document.contentParagraphs ?? 0)
  );
}

/** A document as a hit of the search holds it: every field is a list. */
function hitOf(document) {
  const fields = {
    id: [document.id],
    sourceName: [document.sourceName],
    sourceType: [document.sourceType],
    mediaType: [document.mediaType],
    language: [document.language],
    modificationDate: [document.modificationDate],
    'file.name': [document.file.name],
    'file.size': [document.file.size],
    url: [document.url],
    'sourceLocations.label': document.labels
  };
  // A scan has no title in the index.
  if (document.title) fields.title = [document.title];
  // Raw index fields of an evaluating result set (creators, navigationTree, …).
  for (const [name, value] of Object.entries(document.fields ?? {})) {
    fields[name] = Array.isArray(value) ? value : [value];
  }
  return {
    document: fields,
    metadata: { score: document.score, teasers: document.teasers ?? [] }
  };
}

/**
 * The values of a field of a document as the index holds them: a raw field
 * (`fields`), else one of the fields every document of a result set has.
 * `.keyword` names the same values (the exact-match field).
 *
 * @param {Object} document
 * @param {string} field
 * @returns {unknown[]}
 */
export function fieldValues(document, field) {
  const name = field.endsWith('.keyword') ? field.slice(0, -'.keyword'.length) : field;
  if (document.fields && Object.hasOwn(document.fields, name)) {
    const value = document.fields[name];
    return Array.isArray(value) ? value : [value];
  }
  const known = {
    id: document.id,
    title: document.title,
    sourceName: document.sourceName,
    sourceType: document.sourceType,
    mediaType: document.mediaType,
    language: document.language,
    modificationDate: document.modificationDate,
    'file.name': document.file?.name,
    'file.size': document.file?.size,
    url: document.url,
    'sourceLocations.label': document.labels
  };
  const value = Object.hasOwn(known, name) ? known[name] : undefined;
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** The separator of the levels of a folder path in `navigationTree`. */
const FOLDER_LEVEL_SEPARATOR = '\u001F';

/** Whether one clause of a compiled filter holds for a document. */
function clauseHolds(document, clause) {
  const values = fieldValues(document, clause.field).map(String);
  let holds;
  if (clause.range) {
    const days = values.map(value => value.slice(0, 10));
    holds = days.some(
      day =>
        (clause.range.from === null || day >= clause.range.from) &&
        (clause.range.to === null || day <= clause.range.to)
    );
  } else if (clause.field === 'navigationTree') {
    // iFinder indexes every prefix of a folder path: a folder finds what is below it.
    holds = values.some(
      value =>
        value === clause.phrase || value.startsWith(`${clause.phrase}${FOLDER_LEVEL_SEPARATOR}`)
    );
  } else {
    holds = values.includes(clause.phrase);
  }
  return clause.negated ? !holds : holds;
}

/** Whether a compiled filter (`(a OR b)`, `(-a AND -b)`, a range) holds for a document. */
function filterHolds(document, filter) {
  // A filter of words and no field (a chat's attached search puts its query
  // in one, `chatSearch.js`) is parsed as a query is: every word but the
  // operator AND must be in the document.
  if (typeof filter === 'string' && !filter.includes(':') && !unreadable(filter)) {
    const words = filter
      .toLowerCase()
      .split(/\s+/)
      .map(word => trimQuotesAndParentheses(word))
      .filter(word => word && word !== 'and');
    return words.every(word => searchableText(document).includes(word));
  }
  const { connective, clauses } = readFilter(filter);
  return connective === 'OR'
    ? clauses.some(clause => clauseHolds(document, clause))
    : clauses.every(clause => clauseHolds(document, clause));
}

/** Whether a query is one iFinder's parser refuses: an unbalanced `(` or `"`. */
function unreadable(query) {
  let depth = 0;
  let quoted = false;
  for (let at = 0; at < query.length; at++) {
    const char = query[at];
    if (char === '\\') {
      at += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && char === '(') {
      depth += 1;
    } else if (!quoted && char === ')') {
      depth -= 1;
      if (depth < 0) return true;
    }
  }
  return depth !== 0 || quoted;
}

/**
 * The text a download of a document serves: its content, or, for a corpus
 * document without one, its title and the text of its teasers with every
 * angle bracket dropped (so no markup survives, hostile teasers included).
 */
function downloadTextOf(document) {
  const content = contentOf(document);
  if (content) return content;
  const teasers = (document.teasers ?? [])
    .flatMap(teaser => Object.values(teaser).flat())
    .map(fragment => String(fragment).replace(/[<>]/g, ''));
  return [document.title ?? document.id, ...teasers].join('\n');
}

/** The text a word of a query is looked for in: title, content and teasers, in lower case. */
function searchableText(document) {
  const teasers = JSON.stringify(document.teasers ?? []).replace(/<\/?em>/g, '');
  return `${document.title ?? ''}\n${contentOf(document)}\n${teasers}`.toLowerCase();
}

/** One quoted phrase of an `_id:(…)` lookup: `\\` and `\"` are escapes. */
const ID_PHRASE = String.raw`"((?:[^"\\]|\\.)*)"`;

/** An `_id:(…)` lookup: phrases joined with ` OR `, nothing else (the restore of the browser). */
const ID_LOOKUP = new RegExp(String.raw`^_id:\((${ID_PHRASE}(?: OR ${ID_PHRASE})*)\)$`);

/**
 * An `_id:"a" OR _id:"b"` lookup: one `_id:` phrase per id, joined with ` OR `
 * (the title and existence checks of project items, `getMetadata` with one id).
 */
const ID_TERMS_LOOKUP = new RegExp(`^(_id:${ID_PHRASE}(?: OR _id:${ID_PHRASE})*)$`);

/** A word without the quotes and parentheses around it, without a backtracking regex. */
function trimQuotesAndParentheses(word) {
  let start = 0;
  let end = word.length;
  while (start < end && (word[start] === '"' || word[start] === '(')) start += 1;
  while (end > start && (word[end - 1] === '"' || word[end - 1] === ')')) end -= 1;
  return word.slice(start, end);
}

/**
 * The ids an id lookup names, unescaped; `null` for any other query. Both
 * forms iHub sends are served: `_id:("a" OR "b" …)` (the restore of the
 * project browser) and `_id:"a" OR _id:"b" …` (the title and existence checks
 * of project items, `getMetadata`).
 *
 * @param {string} query
 * @returns {Set<string>|null}
 */
export function idsOfLookup(query) {
  const lookup = ID_LOOKUP.exec(query) ?? ID_TERMS_LOOKUP.exec(query);
  if (!lookup) return null;
  const ids = new Set();
  for (const [, phrase] of lookup[1].matchAll(new RegExp(ID_PHRASE, 'g'))) {
    ids.add(phrase.replace(/\\(.)/g, '$1'));
  }
  return ids;
}

/** The document ids a query finds, in the result set's order. */
function idsOfQuery(resultSet, query) {
  if (Object.hasOwn(resultSet.queries ?? {}, query)) return resultSet.queries[query];
  const all = resultSet.documents.map(document => document.id);
  if (query === '*' || query === '*:*') return all;
  // In the result set's order, not the order asked: iFinder ranks the hits.
  const named = idsOfLookup(query);
  if (named) return all.filter(id => named.has(id));
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .map(word => trimQuotesAndParentheses(word))
    .filter(Boolean);
  const byId = new Map(resultSet.documents.map(document => [document.id, document]));
  return all.filter(id => words.every(word => searchableText(byId.get(id)).includes(word)));
}

/** iFinder's TERMS facets over the documents found, as `FacetsResult` writes them. */
function facetsOf(documents, facetIds, size) {
  return {
    metadata: { took: 1 },
    results: facetIds.map(id => {
      const counts = new Map();
      for (const document of documents) {
        for (const value of new Set(fieldValues(document, id).map(String))) {
          counts.set(value, (counts.get(value) ?? 0) + 1);
        }
      }
      const values = [...counts]
        .sort(([a, x], [b, y]) => y - x || byCodeUnit(a, b))
        .map(([value, count]) => ({ value, count }));
      return { id, type: 'TERMS', has_more: values.length > size, values: values.slice(0, size) };
    })
  };
}

/** The 400 iFinder answers for a query or filter it cannot parse. */
function syntaxError(query) {
  return {
    status: 400,
    body: {
      error: 'Bad Request',
      message: `The query or one of the filters could not be parsed: ${query}`
    }
  };
}

/**
 * The documents a query and its `filters[]` find in a profile, under the
 * caller's read rights (see the module comment), in the result set's order;
 * or the error iFinder answers: 404 for an unknown profile, 400 for a query
 * or filter it cannot parse.
 *
 * @param {Object} resultSet
 * @param {string} profileId
 * @param {Object|null} body - `{ query: { query }, filters: [{ query }] }`.
 * @param {{subject?: string}} context
 * @returns {{found: Object[]}|{error: {status: number, body: Object}}}
 */
function findDocuments(resultSet, profileId, body, context) {
  if (!Object.hasOwn(resultSet.profileDocuments, profileId)) {
    return { error: { status: 404, body: { error: 'unknown search profile' } } };
  }
  const query = body?.query?.query;
  if (typeof query !== 'string' || !query.trim() || unreadable(query)) {
    return { error: syntaxError(query) };
  }
  const byId = new Map(resultSet.documents.map(document => [document.id, document]));
  const inProfile = new Set(resultSet.profileDocuments[profileId]);
  const filters = (Array.isArray(body?.filters) ? body.filters : []).map(entry => entry?.query);
  try {
    return {
      found: idsOfQuery(resultSet, query)
        .filter(id => inProfile.has(id))
        .map(id => byId.get(id))
        .filter(Boolean)
        .filter(document => !document.readers || document.readers.includes(context.subject))
        .filter(document => filters.every(filter => filterHolds(document, filter)))
    };
  } catch {
    return { error: syntaxError(query) };
  }
}

/** iFinder's facet orders (`FacetsController.getFacetOrder`): by count, or by value either way. */
const FACET_ORDERS = {
  'count:desc': ([a, x], [b, y]) => y - x || byCodeUnit(a, b),
  'value:asc': ([a], [b]) => byCodeUnit(a, b),
  'value:desc': ([a], [b]) => byCodeUnit(b, a)
};

/**
 * The answer of the facet endpoint of an evaluating result set (see the
 * module comment): the values of `facetId` over every document found, as
 * `FacetsController.createFacetsResultFromMetadata` writes them.
 *
 * @param {Object} resultSet
 * @param {string} profileId
 * @param {string} facetId
 * @param {URLSearchParams} searchParams - `size`, `sort`.
 * @param {Object|null} body
 * @param {{subject?: string}} context
 * @returns {{status: number, body: Object}}
 */
function evaluateFacetValues(resultSet, profileId, facetId, searchParams, body, context) {
  const evaluated = findDocuments(resultSet, profileId, body, context);
  if (evaluated.error) return evaluated.error;
  const size = Number(searchParams.get('size') ?? 10);
  const order =
    FACET_ORDERS[searchParams.get('sort') ?? 'count:desc'] ?? FACET_ORDERS['count:desc'];
  const counts = new Map();
  for (const document of evaluated.found) {
    for (const value of new Set(fieldValues(document, facetId).map(String))) {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  const values = [...counts].sort(order).map(([value, count]) => ({ value, count }));
  return {
    status: 200,
    body: {
      metadata: { took: 2 },
      results:
        values.length === 0
          ? []
          : [
              {
                id: facetId,
                type: 'TERMS',
                has_more: values.length > size,
                values: values.slice(0, size)
              }
            ]
    }
  };
}

/**
 * The answer to a search of an evaluating result set (see the module comment).
 *
 * @param {Object} resultSet
 * @param {string} profileId
 * @param {URLSearchParams} searchParams
 * @param {Object|null} body
 * @param {{subject?: string}} context
 * @returns {{status: number, body: Object}}
 */
function evaluateSearch(resultSet, profileId, searchParams, body, context) {
  const evaluated = findDocuments(resultSet, profileId, body, context);
  if (evaluated.error) return evaluated.error;
  let { found } = evaluated;
  const sort = searchParams.get('sort');
  if (sort === 'modificationDate:desc' || sort === 'modificationDate:asc') {
    const direction = sort.endsWith(':desc') ? -1 : 1;
    found = [...found].sort(
      (a, b) =>
        direction * byCodeUnit(String(a.modificationDate), String(b.modificationDate)) ||
        byCodeUnit(a.id, b.id)
    );
  }
  const from = Number(searchParams.get('from') ?? 0);
  const size = Number(searchParams.get('size') ?? 10);
  const facetIds = searchParams.getAll('return_facets');
  return {
    status: 200,
    body: {
      metadata: { total_hits: found.length, took: 4, query_id: 'stand-in' },
      results: found.slice(from, from + size).map(hitOf),
      facets: facetIds.length > 0 ? facetsOf(found, facetIds, resultSet.facetSize ?? 10) : null
    }
  };
}

/** The action of the internal searchbar API that lists the children of a folder. */
const FACET_ENTRIES_ACTION = 'getfacetentries';

/** How many children iFinder answers when the result set names no `maxcount` (the admin UI's default). */
const DEFAULT_MAXCOUNT = 5000;

/**
 * The `sFilter<N>` parameters as iFinder reads them (`ParameterHelper.java:137-176,
 * 182-190, 241-272, 286-294`): every parameter whose name starts with `sFilter` and whose
 * value is longer than two characters, the operator in its first two characters, the field up
 * to the first `|`, the values split on U+001F (on `]\u001F[` for a field listed in
 * `hierarchicalFacets`), one pair of brackets stripped from each.
 *
 * @param {URLSearchParams} searchParams
 * @returns {Array<{field: string, exclude: boolean, values: string[]}>}
 */
function sFiltersOf(searchParams) {
  const hierarchical = new Set(
    (searchParams.get('hierarchicalFacets') ?? '').split(FOLDER_LEVEL_SEPARATOR)
  );
  const filters = [];
  for (const [name, value] of searchParams) {
    if (!name.startsWith('sFilter') || value.length <= 2) continue;
    const operator = value.slice(0, 2);
    if (operator !== '++' && operator !== '--') continue;
    const end = value.indexOf('|');
    if (end < 0) continue;
    const field = value.slice(2, end);
    const list = value.slice(end + 1);
    const parts = hierarchical.has(field)
      ? list
          .replace(/^\[/, '')
          .replace(/\]$/, '')
          .split(`]${FOLDER_LEVEL_SEPARATOR}[`)
          .map(part => `[${part}]`)
      : list.split(FOLDER_LEVEL_SEPARATOR).map(part => part.trim());
    const values = parts.map(part =>
      part.startsWith('[') && part.endsWith(']') ? part.slice(1, -1) : part
    );
    filters.push({ field, exclude: operator === '--', values });
  }
  return filters;
}

/** Every character Java's `Character.isWhitespace` counts. */
const JAVA_WHITESPACE =
  /^[\t\n\u000B\f\r\u001C-\u001F \u1680\u2000-\u2006\u2008-\u200A\u2028\u2029\u205F\u3000]*$/u;

/** iFinder's name of the top level (`Search.ROOT`). */
const ROOT_LEVEL = '__ROOT__';

/**
 * The folder levels of `sPath` as iFinder reads them: `getStringParameter`
 * (`ParameterHelper.java:123-128`) reads a blank value (Java whitespace only)
 * as none and trims any other (`String.trim`: every character up to U+0020 at
 * both ends); the search service reads `__ROOT__` as the top level
 * (`RequestBuilder.java:1003-1005`).
 *
 * @param {URLSearchParams} searchParams
 * @returns {string[]} `[]` for the top level
 */
function folderLevelsOf(searchParams) {
  const raw = searchParams.get('sPath') ?? '';
  if (JAVA_WHITESPACE.test(raw)) return [];
  const path = javaTrim(raw);
  return path === ROOT_LEVEL ? [] : path.split(FOLDER_LEVEL_SEPARATOR);
}

/**
 * Java's `String.trim`: every character up to U+0020 removed at both ends. A
 * scan from each end, not a regular expression, so a long run of such
 * characters inside the value costs linear time.
 *
 * @param {string} value
 * @returns {string}
 */
function javaTrim(value) {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) <= 0x20) start += 1;
  while (end > start && value.charCodeAt(end - 1) <= 0x20) end -= 1;
  return value.slice(start, end);
}

/**
 * The facets a profile lists as hierarchical, as iFinder reads them from the
 * profile's facet configuration (`FacetsConfiguration.isHierarchical`,
 * `FacetsConfiguration.java:282-285`): the `facetConfig.hierarchical` names of
 * the profile's source in the result set's `configuration`. A profile without
 * a facet configuration lists none.
 *
 * @param {Object} resultSet
 * @param {string} profileId
 * @returns {Set<string>}
 */
function hierarchicalFacetsOf(resultSet, profileId) {
  const wire = Buffer.from(profileId, 'utf8').toString('base64');
  const blocks = Array.isArray(resultSet.configuration?.results)
    ? resultSet.configuration.results
    : [];
  const sources = blocks.find(block => Array.isArray(block?.sources))?.sources ?? [];
  const source = sources.find(candidate => candidate?.value === wire);
  const names = Array.isArray(source?.facetConfig?.hierarchical)
    ? source.facetConfig.hierarchical
    : [];
  return new Set(names.map(entry => entry?.name).filter(name => typeof name === 'string'));
}

/** Whether a document has one of the values of an `sFilter` (a folder finds what is below it). */
function hasSFilterValue(document, { field, values }) {
  const held = fieldValues(document, field).map(String);
  return values.some(value =>
    held.some(
      found =>
        found === value ||
        (field === 'navigationTree' && found.startsWith(`${value}${FOLDER_LEVEL_SEPARATOR}`))
    )
  );
}

/**
 * The empty blocks of the date facets `facetEntries.datepicker` names, which
 * `getfacetentries` lists after the folder's block.
 *
 * @param {Object} resultSet
 * @returns {Object[]}
 */
function datepickerBlocksOf(resultSet) {
  return (resultSet.facetEntries.datepicker ?? []).map(name => ({
    facetname: name,
    datepicker: true,
    expanded: false,
    hasMore: false,
    hasMonolingual: false,
    hierarchical: false,
    termSort: '',
    facets: []
  }));
}

/**
 * The entries one document gives the facet `facet` of `getfacetentries`, each
 * once: for a hierarchical facet the direct children of the folder `levels`
 * (the last level of each value one level below it); for any other facet its
 * values whole, as a terms facet to iFinder (`sPath` not read, no level cut off,
 * `FacetHitsHandler.java:121-142`).
 *
 * @param {Object} document
 * @param {{facet: string, hierarchical: boolean, levels: string[]}} where
 * @returns {Set<string>}
 */
function childrenOf(document, { facet, hierarchical, levels }) {
  const values = fieldValues(document, facet).map(String);
  if (!hierarchical) return new Set(values);
  const children = new Set();
  for (const value of values) {
    const parts = value.split(FOLDER_LEVEL_SEPARATOR);
    const below = parts.length === levels.length + 1;
    if (below && levels.every((level, index) => parts[index] === level)) {
      children.add(parts.at(-1));
    }
  }
  return children;
}

/**
 * The answer of `getfacetentries` of an evaluating result set with `facetEntries` (slice
 * S4b; see the module comment), as `FacetHitsHandler` writes it
 * (`FacetHitsHandler.java:84-94, 121-166, 218-245`): the direct children of the folder
 * `sPath` (levels joined by U+001F, read as iFinder reads it: `folderLevelsOf`) in the facet `sName`, over the
 * documents `sSearchTerm` and the `sFilter<N>` parameters find in the Base64 `profileId`,
 * under the caller's read rights. Each document counts once per child, the deepest levels
 * included (`navigationTree` holds every prefix of a path). Most frequent first, at most
 * `facetEntries.maxcount` children, counts as strings, `hasMore` only when a filter on the
 * facet itself is active (`FacetsConfiguration.isActiveFacet`). A folder without children is
 * `results: []`; the date facets named in `facetEntries.datepicker` follow as empty blocks.
 * A query the stand-in cannot parse is answered as iFinder answers it: 200 with the date
 * blocks only (`SearchHandler.java:142-157`), never 400. A facet the profile's
 * `configuration` does not list as hierarchical is answered as iFinder answers it:
 * `hierarchical: false`, its values whole (`hierarchicalFacetsOf`).
 *
 * @param {Object} resultSet
 * @param {URLSearchParams} searchParams
 * @param {{subject?: string}} context
 * @returns {{status: number, body: Object}}
 */
function evaluateFacetEntries(resultSet, searchParams, context) {
  const profileId = Buffer.from(searchParams.get('profileId') ?? '', 'base64').toString('utf8');
  if (!Object.hasOwn(resultSet.profileDocuments, profileId)) {
    return { status: 403, body: { message: 'You are not allowed to use this search profile.' } };
  }
  const evaluated = findDocuments(
    resultSet,
    profileId,
    { query: { query: searchParams.get('sSearchTerm') ?? '*' } },
    context
  );
  const datepickers = datepickerBlocksOf(resultSet);
  // iFinder answers a query it cannot parse with an empty level, never with 400:
  // `SearchHandler.java:142-157` catches the engine's error and answers what it has.
  if (evaluated.error) {
    return { status: 200, body: { results: datepickers, systemData: { version: '6.9.0' } } };
  }
  const filters = sFiltersOf(searchParams);
  const found = evaluated.found.filter(document =>
    filters.every(filter => hasSFilterValue(document, filter) !== filter.exclude)
  );

  const facet = searchParams.get('sName') ?? '';
  const hierarchical = hierarchicalFacetsOf(resultSet, profileId).has(facet);
  const levels = folderLevelsOf(searchParams);
  const counts = new Map();
  for (const document of found) {
    for (const child of childrenOf(document, { facet, hierarchical, levels })) {
      counts.set(child, (counts.get(child) ?? 0) + 1);
    }
  }
  const maxcount = resultSet.facetEntries.maxcount ?? DEFAULT_MAXCOUNT;
  const entries = [...counts]
    .sort(([a, x], [b, y]) => y - x || byCodeUnit(a, b))
    .slice(0, maxcount)
    .map(([term, count]) => ({ term, count: String(count) }));
  const block = {
    facetname: facet,
    datepicker: false,
    expanded: false,
    hasMore: filters.some(filter => filter.field === facet),
    hasMonolingual: false,
    hierarchical,
    termSort: '',
    facets: entries
  };
  return {
    status: 200,
    body: {
      results: [...(entries.length > 0 ? [block] : []), ...datepickers],
      systemData: { version: '6.9.0' }
    }
  };
}

/** The claims of a bearer token and whether `publicKey` verifies its signature. */
function readBearer(header, publicKey) {
  const token = /^Bearer (.+)$/.exec(String(header ?? ''))?.[1];
  if (!token) return null;
  const [head, body, signature] = token.split('.');
  let claims;
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { unreadable: true };
  }
  // JSON, but no set of claims (`null`, a number, a list).
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return { unreadable: true };
  // When it was issued and when it ends say nothing about what was asked.
  const { iat: _iat, exp: _exp, ...kept } = claims;
  const signedWithInstallationKey = crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${head}.${body}`),
    publicKey,
    Buffer.from(signature ?? '', 'base64url')
  );
  return { claims: kept, expires: typeof claims.exp === 'number', signedWithInstallationKey };
}

/**
 * A long list of names as a record holds it: how many, and a short hash over the names in one
 * order. Another field in the place of one leaves the number and changes the hash; the order in
 * which they were asked for changes neither, because it does not matter to iFinder.
 *
 * @param {string[]} names
 * @returns {{count: number, names: string}}
 */
export function recordedNames(names) {
  const sorted = [...names].sort(byCodeUnit);
  return {
    count: names.length,
    names: crypto.createHash('sha256').update(sorted.join('\n')).digest('hex').slice(0, 12)
  };
}

/**
 * The parameters of a request that say what was asked; the long field lists by their length and
 * a hash of their names ({@link recordedNames}). Which fields iHub asks for is the list in
 * `iFinderService.js`.
 */
function recordedQuery(searchParams) {
  const out = {};
  for (const name of new Set(searchParams.keys())) {
    const values = searchParams.getAll(name);
    if (name === 'return_fields' || name === 'return_facets') out[name] = recordedNames(values);
    else out[name] = values.length === 1 ? values[0] : values;
  }
  return out;
}

const SEARCH = /^\/public-api\/retrieval\/api\/v1\/search-profiles\/([^/]+)\/_search$/;
const FACETS =
  /^\/public-api\/retrieval\/api\/v1\/search-profiles\/([^/]+)\/facets\/([^/]+)\/_search$/;
const DOCUMENT = /^\/public-api\/retrieval\/api\/v1\/search-profiles\/([^/]+)\/docs\/([^/]+)$/;
const CONFIGURATION = '/internal-api/v2/search';
/** Where iFinder serves an original through its ACCESS link (`action=fetchdocument`). */
const DOWNLOAD = '/internal-api/v2/docs';
const FIELDS = '/public-api/retrieval/api/v1/schema-types/document/fields';

/**
 * What the stand-in answers to one request.
 *
 * @param {Object} resultSet - {@link readResultSet}
 * @param {{method: string, pathname: string, searchParams: URLSearchParams, body: Object|null}} request
 * @param {{subject?: string}} [context] - Who asks: the `sub` claim of the token.
 * @returns {{status: number, body: Object}}
 */
export function answer(resultSet, { method, pathname, searchParams, body }, context = {}) {
  const byId = new Map(resultSet.documents.map(document => [document.id, document]));
  if (method === 'GET' && pathname === CONFIGURATION) {
    const action = searchParams.get('action');
    if (action === FACET_ENTRIES_ACTION && resultSet.facetEntries && resultSet.profileDocuments) {
      return evaluateFacetEntries(resultSet, searchParams, context);
    }
    if (action === 'search' && searchParams.has('sSearchTerm')) {
      return documentLinkOf(byId, searchParams.get('sSearchTerm'));
    }
    if (action !== 'getconfiguration') {
      // iFinder's answer to an action it does not know (`SearchbarRequestType.java:21-29`,
      // `ServletResponseUtil.java:34-54`): an iFinder without the folder call.
      return { status: 400, body: { message: `Invalid action [${action}]!` } };
    }
    if (resultSet.configuration) return { status: 200, body: resultSet.configuration };
    return {
      status: 200,
      body: {
        results: [
          {
            sources: resultSet.profiles.map(profile => ({
              value: Buffer.from(profile.id, 'utf8').toString('base64'),
              name: profile.name,
              // iFinder's own key; the result set files keep `default`.
              isDefault: profile.default === true
            }))
          }
        ]
      }
    };
  }
  if (method === 'GET' && pathname === FIELDS && resultSet.fieldCatalog) {
    return { status: 200, body: resultSet.fieldCatalog };
  }
  const facets = FACETS.exec(pathname);
  if (method === 'POST' && facets && resultSet.profileDocuments) {
    const [, profileId, facetId] = facets.map(decodeURIComponent);
    return evaluateFacetValues(resultSet, profileId, facetId, searchParams, body, context);
  }
  const search = SEARCH.exec(pathname);
  if (method === 'POST' && search && resultSet.profileDocuments) {
    const profileId = decodeURIComponent(search[1]);
    return evaluateSearch(resultSet, profileId, searchParams, body, context);
  }
  if (method === 'POST' && search) {
    if (decodeURIComponent(search[1]) !== resultSet.searchProfile) {
      return { status: 404, body: { error: 'unknown search profile' } };
    }
    // Only a query the result set names: `constructor` is a key of every object, and no query.
    const query = body?.query?.query;
    const ids =
      typeof query === 'string' && Object.hasOwn(resultSet.queries, query)
        ? resultSet.queries[query]
        : [];
    const from = Number(searchParams.get('from') ?? 0);
    const size = Number(searchParams.get('size') ?? 10);
    return {
      status: 200,
      body: {
        metadata: { total_hits: ids.length, took: 4 },
        results: ids.slice(from, from + size).map(id => hitOf(byId.get(id))),
        facets: null
      }
    };
  }
  if (method === 'GET' && pathname === DOWNLOAD && searchParams.get('action') === 'fetchdocument') {
    const document = byId.get(searchParams.get('id') ?? '');
    if (!document || document.contentStatus === 404) {
      return { status: 404, body: { error: 'document not found' } };
    }
    // The original as iFinder streams it; here the document's text, as a text file.
    return {
      status: 200,
      body: downloadTextOf(document),
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'content-disposition': `attachment; filename="${String(document.file?.name || document.id).replace(/"/g, '')}.txt"`
      }
    };
  }
  const found = DOCUMENT.exec(pathname);
  if (method === 'GET' && found) {
    const document = byId.get(decodeURIComponent(found[2]));
    if (!document || document.contentStatus === 404) {
      return { status: 404, body: { error: 'document not found' } };
    }
    return {
      status: 200,
      body: {
        metadata: { took: 2 },
        document: {
          id: document.id,
          title: document.title,
          content: contentOf(document),
          language: document.language,
          mimeType: document.mediaType,
          filename: document.file.name,
          size: document.file.size,
          url: document.url
        }
      }
    };
  }
  return { status: 404, body: { error: 'no such endpoint' } };
}

/**
 * iFinder's answer to the download link lookup (`IFinderService.resolveDocumentLink`): a search of
 * one hit for `_id:"<id>"` on the internal API, whose hit carries the ACCESS link of its original.
 *
 * @param {Map<string, Object>} byId
 * @param {string} term - `_id:"<id>"`, with iFinder's query characters escaped.
 * @returns {{status: number, body: Object}}
 */
function documentLinkOf(byId, term) {
  const quoted = /^_id:"(.*)"$/s.exec(String(term));
  const id = quoted ? quoted[1].replace(/\\(.)/g, '$1') : null;
  const document = id ? byId.get(id) : null;
  if (!document) return { status: 200, body: { documents: [] } };
  return {
    status: 200,
    body: {
      documents: [
        {
          id: [document.id],
          links: [
            {
              type: 'ACCESS',
              url: `internal-api/v2/docs?action=fetchdocument&id=${encodeURIComponent(document.id)}`
            }
          ]
        }
      ]
    }
  };
}

/**
 * The kind of a request, as a fault names it.
 *
 * @param {string} method
 * @param {string} pathname
 * @param {URLSearchParams} [searchParams] - Tells the folder call (`action=getfacetentries`,
 *   kind `facetEntries`) from the configuration action on the same path.
 * @returns {'search'|'facets'|'configuration'|'facetEntries'|'documentLink'|'download'|'fields'
 *   |'document'|'other'}
 */
export function requestKind(method, pathname, searchParams) {
  if (method === 'POST' && SEARCH.test(pathname)) return 'search';
  if (method === 'POST' && FACETS.test(pathname)) return 'facets';
  if (pathname === CONFIGURATION && searchParams?.get('action') === FACET_ENTRIES_ACTION) {
    return 'facetEntries';
  }
  if (pathname === CONFIGURATION && searchParams?.get('action') === 'search') return 'documentLink';
  if (pathname === DOWNLOAD) return 'download';
  if (pathname === CONFIGURATION) return 'configuration';
  if (pathname === FIELDS) return 'fields';
  if (DOCUMENT.test(pathname)) return 'document';
  return 'other';
}

/**
 * A fault the stand-in plays instead of its answer.
 *
 * @typedef {Object} StandInFault
 * @property {'search'|'facets'|'configuration'|'facetEntries'|'fields'|'document'|'any'} [on='search'] - Which requests.
 * @property {number} [times=1] - For how many of them; `Infinity` for all.
 * @property {number} [status] - Answer with this status ...
 * @property {Object|string} [body] - ... and this body (JSON, or text as it is) ...
 * @property {Object<string, string>} [headers] - ... and these headers.
 * @property {boolean} [hold] - Never answer; the stand-in records when the caller hangs up.
 * @property {number} [delayMs] - Answer (the fault's answer or the real one) this much later.
 * @property {boolean} [destroy] - Drop the connection without an answer.
 */

/**
 * Start the stand-in on a free port of the loopback interface.
 *
 * @param {Object} options
 * @param {Object} [options.resultSet] - Default: the result set of the law consultation.
 * @param {crypto.KeyObject|string} options.publicKey - The public half of the key the installation
 *   signs its tokens with.
 * @param {{key: string, cert: string}} [options.tls] - Serve https with this key and certificate.
 * @returns {Promise<{baseUrl: string, requests: Object[], hungUp: string[],
 *   inject: (fault: StandInFault) => void, hangUp: (kind: string) => Promise<string>,
 *   arrived: (kind: string) => Promise<void>, reset: () => void, close: () => Promise<void>}>}
 */
export async function startIFinderStandIn({ resultSet = readResultSet(), publicKey, tls }) {
  let current = resultSet;
  const requests = [];
  const faults = [];
  const hungUp = [];
  const held = new Set();
  const arrivals = [];
  let hangUpWaiters = [];
  /** Callbacks of `arrived`; each returns true once it is satisfied. */
  let arrivalWaiters = [];

  /** The fault for a request of `kind`, used up by one. */
  const takeFault = kind => {
    const index = faults.findIndex(fault => fault.on === 'any' || fault.on === kind);
    if (index < 0) return null;
    const fault = faults[index];
    fault.times -= 1;
    if (fault.times <= 0) faults.splice(index, 1);
    return fault;
  };

  /** Writes an answer; `body` as JSON, or a string as it is. */
  const send = (res, status, body, headers = {}) => {
    if (res.destroyed) return;
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(payload),
      ...headers
    });
    res.end(payload);
  };

  const handle = (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
    const kind = requestKind(req.method, pathname, searchParams);
    arrivals.push(kind);
    // The waiters continue in a microtask, after this handler has set the request up.
    arrivalWaiters = arrivalWaiters.filter(waiter => !waiter());
    const fault = takeFault(kind);
    if (fault?.hold) {
      held.add(res);
      res.on('close', () => {
        held.delete(res);
        if (res.writableEnded) return;
        hungUp.push(kind);
        for (const waiter of hangUpWaiters) waiter(kind);
        hangUpWaiters = [];
      });
      return;
    }
    if (fault?.destroy) {
      req.socket.destroy();
      return;
    }
    const later = action => (fault?.delayMs ? setTimeout(action, fault.delayMs) : action());
    if (fault?.status) {
      req.resume();
      later(() => send(res, fault.status, fault.body ?? { error: 'fault' }, fault.headers));
      return;
    }
    answerRequest(req, res, response =>
      later(() => send(res, response.status, response.body, response.headers))
    );
  };

  const answerRequest = (req, res, reply) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const text = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = { unreadable: text.slice(0, 200) };
      }
      const request = {
        method: req.method,
        pathname: url.pathname,
        searchParams: url.searchParams,
        body
      };
      const bearer = readBearer(req.headers.authorization, publicKey);
      const response = answer(current, request, { subject: bearer?.claims?.sub });
      requests.push({
        method: request.method,
        path: decodeURIComponent(url.pathname),
        query: recordedQuery(url.searchParams),
        ...(body ? { body } : {}),
        bearer,
        answered: {
          status: response.status,
          ...(Array.isArray(response.body?.results) && response.body.metadata
            ? { hits: response.body.results.length, totalHits: response.body.metadata.total_hits }
            : {}),
          ...(response.body?.document
            ? { contentLength: response.body.document.content.length }
            : {})
        }
      });
      reply(response);
    });
  };

  const server = tls
    ? https.createServer({ key: tls.key, cert: tls.cert }, handle)
    : http.createServer(handle);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    baseUrl: `${tls ? 'https' : 'http'}://127.0.0.1:${server.address().port}`,
    requests,
    /** The kinds of the held requests whose caller hung up, in order. */
    hungUp,
    /**
     * Play a fault instead of the answer to the next request(s) of one kind.
     *
     * @param {StandInFault} fault
     */
    inject(fault) {
      faults.push({ on: 'search', times: 1, ...fault });
    },
    /** Resolves when the caller hangs up a held request of `kind`. */
    hangUp(kind) {
      if (hungUp.includes(kind)) return Promise.resolve(kind);
      return new Promise(resolve => {
        hangUpWaiters.push(found => found === kind && resolve(found));
      });
    },
    /** Resolves once `times` requests of `kind` have arrived, answered or not. */
    arrived(kind, times = 1) {
      const reached = () => arrivals.filter(arrival => arrival === kind).length >= times;
      if (reached()) return Promise.resolve();
      return new Promise(resolve => {
        arrivalWaiters.push(() => {
          if (!reached()) return false;
          resolve();
          return true;
        });
      });
    },
    /** How many requests of `kind` arrived, answered or not. */
    count(kind) {
      return arrivals.filter(arrival => arrival === kind).length;
    },
    /** Answers from another result set from now on. */
    useResultSet(next) {
      current = next;
    },
    /** Forgets the requests, the faults and the held answers. */
    reset() {
      requests.length = 0;
      faults.length = 0;
      hungUp.length = 0;
      arrivals.length = 0;
      hangUpWaiters = [];
      arrivalWaiters = [];
      for (const res of held) res.destroy();
      held.clear();
    },
    async close() {
      for (const res of held) res.destroy();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  };
}
