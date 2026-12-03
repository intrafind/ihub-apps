# S3a filter compiler, schemas, snippet segments: handover

**Date:** 2026-12-03
**Slice:** S3a "Filter compiler, schemas, snippet segments" of the [implementation plan](../2026-12-02%2007%20Implementation%20plan.md) (section 5.2; sections 4.2, 4.3, 4.7; security controls C14–C16).
**Next:** S3b (E3 search route) calls the compiler and the snippet builder; S7 (saved search) recompiles stored filters with the same compiler; S4b builds the internal-API parameters on its own (not here).

This note says what S3a left behind, how to call it, which iFinder rules it relies on (with source anchors), and the choices it made where the plan was open. The plan stays the source of truth; where this note and the plan disagree, fix this note.

## What exists now

| File | What it is |
| --- | --- |
| `server/services/integrations/ifinder/filterCompiler.js` | Pure module. `compileSearchFilters`, `checkSearchFilters`, `compileSort`, `quotePhrase`, `isCompilableField`, `FOLDER_LEVEL_SEPARATOR`, `QUERY_OPERATOR_WORDS` |
| `server/services/integrations/ifinder/hitView.js` | Pure module. `teasersToSegments`, `teaserToSegments`, `decodeHtmlEntities`, `MAX_SNIPPETS` (3), `MAX_SNIPPET_CHARS` (300). The rest of the hit view (`path`, `fileType`, `deepLink`, …) is S3b's |
| `server/validators/ifinderBrowserSchema.js` | Filter schema of S1a, tightened: lone surrogates refused; control-character refusals carry `params.code = 'UNSUPPORTED_CHARACTERS'`; an unknown member is refused without quoting its name. New exports: `IFINDER_FIELD_PATTERN`, `IFINDER_FILTER_ISSUE_CODES`, `hasUnsupportedCharacters`, `MAX_FILTERS`, `MAX_FILTER_VALUES`, `MAX_FILTER_VALUE_LENGTH`, `MAX_FOLDER_DEPTH` |
| `server/tests/helpers/ifinderQueryReader.js` | A reader for the part of iFinder's query syntax a filter may use, written from the IntraFind grammar (not from the compiler), plus a seeded random generator and hostile value pieces. Tests use it to check what iFinder would read |
| `server/tests/ifinderFilterCompiler.test.js` | Table tests, goldens per stored shape, field-from-profile tests, seeded property tests, sort, and tests that the reader rejects naive string building |
| `server/tests/ifinderHitView.test.js` | Teaser tests: `<em>` only, hostile markup, entities, invisible characters, limits, S6a fixture snippets, a seeded property test |
| `server/tests/ifinder-browser-input-checks.test.js` | S1a's schema tests, plus the tightening above |
| `tests/security/injection/ifinder-filters.spec.js` | The injection table (values, facet names, teasers), run against the modules until E3 exists |

## How to call it

### Filters (S3b, S7)

```js
import { compileSearchFilters, compileSort } from '../services/integrations/ifinder/filterCompiler.js';

// facets: the profile's facets as E2 lists them, [{ id, kind: 'terms'|'tree'|'date' }]
const filter = compileSearchFilters(body.filters, { facets: profileConfig.facets });
const sort = compileSort(body.sort); // [] | ['modificationDate:desc'] | ['modificationDate:asc']
await iFinderService.search({ ..., filter, sort });
```

- `compileSearchFilters` returns one string per filter, in order. `iFinderService.search` sends each as its own `filters[]` entry, and iFinder ANDs them.
- On any problem it throws `ServiceError('VALIDATION_FAILED')` with one `errors[]` entry per issue: `{ pointer, code, message }`, for example `/filters/1/facet` with `UNKNOWN_FACET`. Nothing is compiled then. No message repeats a value.
- To answer the filter issues together with other issues of a body, call `checkSearchFilters(filters, { facets, path })` instead. It returns the issues as `{ path, code, message }` and throws nothing. `path` defaults to `['filters']`; a stored ref passes `['ref', 'filters']`.
- `facets` is required. Without it the call throws a `TypeError`: there is no "accept any facet" mode. For S7's read path, pass the reader's profile facets (C37: recompile on every read).
- `undefined` and `null` filters compile to `[]`.

Issue codes (`IFINDER_FILTER_ISSUE_CODES` in the schema module):

| Code | When | Pointer |
| --- | --- | --- |
| `UNKNOWN_FACET` | The facet is not in the profile's list (or its id cannot be written, see below) | `/filters/i/facet` |
| `FACET_NOT_TREE` | `node` on a facet whose kind is not `tree` | `/filters/i/node` |
| `FACET_KIND_MISMATCH` | `values` on a non-`terms` facet, or `range` on a non-`date` facet | `/filters/i/values` or `/filters/i/range` |
| `UNSUPPORTED_CHARACTERS` | A value or level with a control or format character, or a lone surrogate | `/filters/i/values/j` or `/filters/i/node/j` |
| `INVALID_FILTER` | Anything else the schema refuses (shape, counts, lengths, dates) | where Zod puts it |

### Snippets (S3b)

```js
import { teasersToSegments } from '../services/integrations/ifinder/hitView.js';
hit.snippets = teasersToSegments(mappedHit.teasers); // [[{ text, match }], …]
```

`teasers` is what `iFinderService.search` returns per hit: the public API's `[{ "hit.teaser.<field>": [fragment, …] }]`. Plain strings work too. Title teasers are skipped.

## What the compiler produces

| Filter | Compiled |
| --- | --- |
| `{ facet: 'application.keyword', values: ['PDF'] }` | `(application.keyword:"PDF")` |
| `{ facet: 'application.keyword', values: ['PDF', 'Word'] }` | `(application.keyword:"PDF" OR application.keyword:"Word")` |
| `{ facet: 'creators.keyword', values: ['a', 'b'], exclude: true }` | `(-creators.keyword:"a" AND -creators.keyword:"b")` |
| `{ facet: 'navigationTree', node: ['SharePoint', 'Einkauf'] }` | `(navigationTree:"SharePoint\u001FEinkauf")` |
| `{ facet: 'modificationDate', range: { from: '2025-01-01', to: '2025-12-31' } }` | `(modificationDate:[2025-01-01 TO 2025-12-31])` |
| `{ facet: 'modificationDate', range: { from: '2025-01-01' } }` | `(modificationDate:[2025-01-01 TO *])` |

Inside a phrase only `\` (to `\\`) and `"` (to `\"`) are escaped.

## iFinder rules this relies on

All paths are in the iFinder repository (`/workspace/ifinder`), read on 2026-12-03.

| Rule | Source |
| --- | --- |
| The public API sends each `filters[]` entry unchanged as its own filter parameter `filter.query.public-api.<i>` | `ifinder/webapp/app/src/main/java/com/intrafind/ifinder/publicapi/tools/ParameterBuilder.java:119-146` |
| The search service parses every filter parameter with the profile's query parser (`query_string` or `intrafind_query_string`) and ANDs them | `ifinder/search/service/src/main/java/com/intrafind/searchservice/search/RequestBuilder.java:700-728, 740-776` |
| Inside a quoted phrase only `"` and `\` are special; `\` escapes any character | `core/nlp/lucene-search/os/src/main/java/com/intrafind/queryparser/IntraFindQueryParser.jj:144, 149, 179` |
| Escapes are removed by `superDiscardEscapeChar`, which also reads `\uXXXX` (so a literal `\` must be escaped) | `core/nlp/lucene-search/os/src/main/java/com/intrafind/queryparser/QueryParserController.java:2816` |
| Operator words `AND`/`&&`/`UND`, `OR`/`\|\|`/`ODER`, `NOT`/`!`/`NICHT` (case-sensitive); `NEAR/`, `THES/` and friends need `/` | `IntraFindQueryParser.jj:156-186` (words at `:168-170`) |
| iFinder quotes untrusted free text the same way (`\` and `"` only) | `ifinder/webapp/service/src/main/java/com/intrafind/ifinder/tools/ParameterHelper.java:781-784` (`eqQueryFragment`) |
| The searchbar's filter forms: `(field:"a" OR field:"b")`, excluded `(-field:"a" AND -field:"b")` | `ifinder/webapp/service/src/main/java/com/intrafind/ifinder/tools/SelectedFilterNode.java:32-42`, `ParameterHelper.java:160-175, 1069-1080` |
| Query interpretation reads exactly these forms (a `field:("a" OR "b")` list with quotes would be unreadable to it) | `ifinder/search/service/src/main/java/com/intrafind/searchservice/search/queryinterpretation/UserFilter.java:25-44` |
| Date filters: `[from TO to]`, inclusive, days passed on as `YYYY-MM-DD`, `*` for an open end; an inclusive upper day covers the whole day | `ifinder/webapp/service/src/main/java/com/intrafind/ifinder/timeline/DateTimes.java:65-104` |
| A filter string starting with `#structured-filter:v1#` is read as a serialized structured filter (compiled filters always start with `(`) | `core/common/src/main/java/com/intrafind/services/search/filter/StructuredFilter.java:27, 43-47` |
| Sort parameters are `field:asc` / `field:desc` | `ParameterBuilder.java:105-117` |
| Teasers are highlighted with the `html` encoder, so document text is escaped and only the highlight tags are real tags | `RequestBuilder.java:504-513` |
| The highlight tags default to `<em>`/`</em>`; the public API sets none (the searchbar asks for `<mark>`) | `core/java-api/src/main/java/com/intrafind/api/search/Search.java:386-396`; `publicapi/SearchController.java:185` |
| The public API returns teasers as `[{ "hit.teaser.<field>": [fragment, …] }]` | `ifinder/webapp/app/src/main/java/com/intrafind/ifinder/publicapi/tools/HitsMapper.java:32-44` |

## Decisions taken in S3a

1. **Searchbar forms, not the plan's shorthand.** Plan 4.7 writes `facet:("a" OR "b")` and `-facet:(…)`. S3a writes `(facet:"a" OR facet:"b")` and `(-facet:"a" AND -facet:"b")`, as the searchbar does. Same meaning, but iFinder's query interpretation reads only the searchbar's forms, and the exclude form is the one the searchbar already runs in production, which settles plan 4.7's "verify (T2)" for exclude.
2. **Escape only `\` and `"` inside a phrase.** This is what the grammar needs and what iFinder's own `eqQueryFragment` does; escaping more would also work but changes nothing the parser reads.
3. **The facet's kind must fit the filter's shape.** `node` on a non-tree facet is refused with the contract's `FACET_NOT_TREE`; `values` on a non-terms facet and `range` on a non-date facet are refused with a new item code `FACET_KIND_MISMATCH`. Fail closed: a range on a keyword field would otherwise compare strings, and values on a date field would make iFinder answer 400 that would read as a query-syntax error. The client treats an unknown item code like any other (S6a `VALIDATION_ITEM_CODES` does not list it; add it there if the client should branch on it).
4. **Field names come from the profile object.** The compiler looks the request's facet up in the profile's list and writes the profile entry's `id`. A profile facet whose id does not match `IFINDER_FIELD_PATTERN` or is an operator word (`AND`, `OR`, `NOT`, `UND`, `ODER`, `NICHT`) is treated as absent. S2 can use `isCompilableField` to leave such a facet out of E2.
5. **Lone surrogates are refused** in values and levels (schema tightening; it only refuses more). Half of a surrogate pair is no character and reaches iFinder's Java side as an unpaired `char`.
6. **No member name in a message.** Zod's default message for an unknown member quotes its name; the schema now says "A filter may not hold other members".
7. **Snippets keep the text of other tags.** As backend.md 1.8.3 says: every tag but `<em>` is dropped and its text kept, so `<script>x</script>` shows "x" as text. With iFinder's `html` encoder no such tag reaches iHub anyway; the rule is defence in depth.
8. **Snippet cleaning.** Control and format characters (`\p{Cc}`, `\p{Cf}`: bidi overrides, zero-width characters, soft hyphen) are removed, also when written as references; whitespace collapses to one space across segments; a snippet is trimmed and cut at 300 characters with `…` (never splitting a surrogate pair); title teasers are skipped; at most 3 snippets. A literal `<` of the text can end up next to a letter once a tag between them is dropped (`<<b>x` reads `<x`), as a browser's `textContent` would show it. It is text either way.
9. **`compileSort` lives here** (backend.md 1.8.1 lists the sort mapping with the filter compilation). An unknown order is refused with item code `INVALID_SORT` at `/sort`.

## Open points and caveats

- **Date ranges and time zones.** The searchbar sets `search.time-zone` (`ifinder/webapp/service/.../data/DataHandler.java:242`); the public API does not. A day range sent through the public API is therefore read in the search service's default zone (UTC unless the profile's parser sets one). Verify against a recording at the pilot (plan S11, Q-B9) and, if needed, ask the iFinder Search team for a time-zone parameter on the public API.
- **Error codes in E3's own Zod parse.** `classifyZod` in `server/utils/errorResponse.js` writes Zod's `issue.code` (`custom`), not `issue.params.code`. If S3b validates `filters` as part of the E3 body schema, the client sees `custom` for a control character. Either run `filters` through `checkSearchFilters` (which maps the codes) or teach `classifyZod` to prefer `issue.params.code`.
- **Not in S3a:** the internal-API `sFilterN` builder (plan 4.7 second column, C24, S4b) and the `_id:(…)` existence query (E5, E3 `documentIds`). Both can reuse `quotePhrase`.
- **The injection spec** runs against the modules. S3b should add the same table against E3 on the stand-in and assert the request body iFinder receives.

## Acceptance criteria and their tests

| Acceptance criterion (plan S3a and the slice brief) | Test |
| --- | --- |
| Values with `"`, `\`, `:`, `(`, `)`, `*`, `?`, `OR`, `AND`, `NOT`, `-`, `+`, `~`, `^`, `[`, `{`, `/`, very long strings and non-ASCII compile to one literal phrase | `ifinderFilterCompiler.test.js` "Given a value with query syntax…" (30 rows), read back with the grammar reader |
| U+001F, control and format characters, lone surrogates, over-long and empty values are refused with 400 `VALIDATION_FAILED`, a pointer, and no echo | `ifinderFilterCompiler.test.js` "Given a value iFinder cannot carry…" (12 rows, pointer `/filters/1/values/1`) |
| Property test with a seeded generator: compile → read-back invariant, or refused | `ifinderFilterCompiler.test.js` "Given seeded random hostile values" (5000 value lists, 2000 folder paths; seed `IFINDER_FILTER_SEED`, default 20261203) |
| Goldens per stored shape: terms, terms excluded, folder node, date range (both ends, open ends, DAY) | `ifinderFilterCompiler.test.js` "Given the four stored shapes…" (11 goldens, 6 refused date ranges) |
| Filters combine with AND, values within one facet with OR | `ifinderFilterCompiler.test.js` "Given several filters…" |
| Every field comes from the profile's facet list | `ifinderFilterCompiler.test.js` "Given a field name…" (unknown facet, syntax in a facet, operator words, profile object used, kind mismatch) |
| Teasers with `<script>`, `<img onerror>`, nested or unclosed `<em>`, entities give text-only `[{ text, match }]`, entities decoded once | `ifinderHitView.test.js` (17 hostile rows, nesting, entities, limits, seeded property test) |
| Injection table | `tests/security/injection/ifinder-filters.spec.js` (21 value vectors × 3 filter shapes, 5 facet vectors, 10 teaser vectors) |
| The reader is not trivially permissive | `ifinderFilterCompiler.test.js` "Given naive string building…" |

Run them:

```bash
export PATH=/opt/node24/bin:$PATH
node scripts/run-server-tests.js ifinderFilterCompiler
node scripts/run-server-tests.js ifinderHitView
node scripts/run-server-tests.js ifinder-browser-input-checks
npx playwright test --config tests/config/playwright.injection.config.js ifinder-filters
```

No route was added and nothing visible to users or admins changed, so S3a has no release note.
