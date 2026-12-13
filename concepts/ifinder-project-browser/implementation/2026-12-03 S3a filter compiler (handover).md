# S3a filter compiler, schemas, snippet segments: handover

**Date:** 2026-12-03 (updated the same day after the security review, the code review and the slice tester's report)
**Slice:** S3a "Filter compiler, schemas, snippet segments" of the [implementation plan](../2026-12-02%2007%20Implementation%20plan.md) (section 5.2; sections 4.2, 4.3, 4.4, 4.7; security controls C14–C16).
**Next:** S3b (E3 search route) calls the compiler and the snippet builder; S4a/S4b (E4 facet values) resolve filters with the same function; S7 (saved search) recompiles stored filters with the same compiler.

This note says what S3a left behind, how to call it, which iFinder rules it relies on (with source anchors), the choices it made where the plan was open, and what the next slices must do. The plan stays the source of truth.

> **The plan was amended after S3a.** Sections 4.4 (filter item codes and their pointers) and 4.7 (the searchbar's filter forms) of the plan, and section 1.5 of [backend.md](backend.md), now say what this note says. Where this note and the plan agree, that is on purpose: do not "fix" this note back to the plan's first wording (`facet:("a" OR "b")`).

## What exists now

| File | What it is |
| --- | --- |
| `server/services/integrations/ifinder/filterCompiler.js` | Pure module. `resolveSearchFilters`, `checkSearchFilters`, `compileSearchFilters`, `compileSort`, `quotePhrase`, `isCompilableField`, `FOLDER_LEVEL_SEPARATOR` |
| `server/services/integrations/ifinder/hitView.js` | Pure module. `teasersToSegments`, `teaserToSegments`, `decodeHtmlEntities`, `MAX_SNIPPETS` (3), `MAX_SNIPPET_CHARS` (300), `MAX_FRAGMENT_INPUT` (4000), `MAX_FRAGMENTS_READ` (10). The rest of the hit view (`path`, `fileType`, `deepLink`, …) is S3b's |
| `server/validators/ifinderBrowserSchema.js` | Filter schema of S1a, tightened (see decisions 5 and 10). Exports used by the compiler and S3b: `IFINDER_FIELD_PATTERN`, `IFINDER_FILTER_ISSUE_CODES`, `ifinderFilterSchema` (one entry), `ifinderFilterListSchema` (the list without its entries), `ifinderFiltersSchema` (the whole list, for stored refs), `filtersFitInBytes`, `FILTERS_TOO_LONG_MESSAGE`, `MAX_FILTERS_JSON_BYTES`, and `strictObject(shape, message?)` |
| `server/utils/errorResponse.js` | `zodIssueCode(issue)`: the code of a Zod issue in `errors[]`, `params.code` when the schema set one, else Zod's code. Used by `classifyZod` (every route), the compiler and `ProjectService` |
| `server/services/projects/kinds/linkKinds.js` | The `ifinder-query` and `ifinder-document` refs are `strictObject`s now: an unknown member is refused without its name |
| `server/services/projects/ProjectService.js` | `INVALID_REF` carries the ref's issues as `errors[]` (pointer under `/ref`, item code via `zodIssueCode`) |
| `server/tests/helpers/ifinderQueryReader.js` | A reader for the part of iFinder's query syntax a filter may use, written from the IntraFind grammar (not from the compiler), a seeded random generator, hostile value pieces, and `property(stream, run, input, check, seed?)`, which prints seed, run, input and a replay command when a property case fails |
| `server/tests/ifinderFilterCompiler.test.js` | The builder's compiler tests: table, goldens per stored shape, field-from-profile, all issues at once, parsed data only, seeded property tests, sort |
| `server/tests/ifinderFilterCompilerEdges.test.js` | The slice tester's compiler tests: iFinder's Java escape decoder ported, the reader's grammar edges, operator words, look-alike field names, date edges, seeded properties |
| `server/tests/ifinderHitView.test.js` | The builder's snippet tests: `<em>` only, hostile markup, entities, hidden characters, the byte order mark (the tester's D1, folded in), lone surrogates, bounded work, limits, a seeded property test |
| `server/tests/ifinderHitViewEdges.test.js` | The slice tester's snippet tests |
| `server/tests/ifinder-browser-input-checks.test.js` | S1a's schema tests, plus years 0000–0099 and the iFinder refs' `INVALID_REF` answers |
| `tests/security/injection/ifinder-filters.spec.js` | The injection table (values, facet names, teasers), run against the modules until E3 exists |

## How to call it

### Filters (S3b, S4a/S4b, S7)

```js
import {
  compileSearchFilters,
  resolveSearchFilters,
  checkSearchFilters,
  compileSort
} from '../services/integrations/ifinder/filterCompiler.js';

// facets: the profile's facets as E2 lists them, [{ id, kind: 'terms'|'tree'|'date' }]
const filter = compileSearchFilters(body.filters, { facets: profileConfig.facets });
const sort = compileSort(body.sort); // [] | ['modificationDate:desc'] | ['modificationDate:asc']
await iFinderService.search({ ..., filter, sort });
```

- **`resolveSearchFilters(filters, { facets, path })`** is the one place that decides what a filter means. It returns `{ issues, resolved }`; each resolved entry is `{ index, field, kind, shape, filter }`, where `field` is the profile facet's own id and `filter` is the schema's parsed copy (never the request's object). `resolved` is empty whenever `issues` is not, so a caller can never act on part of a list. S4a/S4b use it to build the internal-API parameters from the same decisions.
- **`compileSearchFilters`** returns one string per filter, in order. `iFinderService.search` sends each as its own `filters[]` entry, and iFinder ANDs them. On any issue it throws `ServiceError('VALIDATION_FAILED')` with one `errors[]` entry per issue: `{ pointer, code, message }`. Nothing is compiled then. No message repeats a value or a member name.
- **`checkSearchFilters`** returns only the issues, as `{ path, code, message }`, and throws nothing (except the `TypeError` below). Use it to answer the filter issues together with the other issues of a body. `path` defaults to `['filters']`; a stored ref passes `['ref', 'filters']`.
- **All issues at once.** The list is checked first (a list, at most 20 entries; a longer list is refused at `/filters` without reading its entries), then each entry against the schema, then each accepted entry against the profile, then the list's size (8 KiB as UTF-8, `too_big` at `/filters`).
- **`facets`** is required as soon as there is a filter. Without it the call throws a `TypeError`: there is no "accept any facet" mode. `undefined`, `null` and `[]` filters need no facets and compile to `[]`. For S7's read path, pass the reader's profile facets (C37: recompile on every read).

Item codes (`IFINDER_FILTER_ISSUE_CODES` in the schema module; plan 4.4 has the same table):

| Code | When | Pointer |
| --- | --- | --- |
| `UNKNOWN_FACET` | The facet is not in the profile's list, or its id fails `isCompilableField` (see decision 4) | `/filters/i/facet` |
| `FACET_NOT_TREE` | `node` on a facet whose kind is not `tree` | `/filters/i/node` |
| `FACET_KIND_MISMATCH` | `values` on a non-`terms` facet, or `range` on a non-`date` facet | `/filters/i/values` or `/filters/i/range` |
| `UNSUPPORTED_CHARACTERS` | A value or level with a control, format or default-ignorable character, U+2800, or a lone surrogate | `/filters/i/values/j` or `/filters/i/node/j` |
| `INVALID_SORT` | A sort order the browser does not offer | `/sort` |
| Zod's code (`too_big`, `too_small`, `invalid_type`, `invalid_union`, `unrecognized_keys`, `invalid_format`, `custom`) | Anything else the schema refuses (shape, counts, lengths, dates) | where Zod puts it |

The client tells a folder level from a value by the pointer (`/node/` or `/values/`).

### Snippets (S3b)

```js
import { teasersToSegments } from '../services/integrations/ifinder/hitView.js';
hit.snippets = teasersToSegments(mappedHit.teasers); // [[{ text, match }], …]
```

`teasers` is what `iFinderService.search` returns per hit: the public API's `[{ "hit.teaser.<field>": [fragment, …] }]`. Plain strings work too. Title teasers are skipped. At most 10 fragments of a hit are read, each cut to 4000 characters.

### Unknown members without their names (S3b, any new iFinder shape)

```js
import { strictObject } from '../validators/ifinderBrowserSchema.js';
const e3BodySchema = strictObject({ q: z.string().max(1000), filters: z.unknown().optional(), … });
```

Zod's default message for an unknown member quotes the member's name, and messages reach responses and logs. Build every iFinder browser shape (E3, E4 and E5 bodies) with `strictObject`.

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

Decisions 1 to 9 were taken when the slice was built; 10 to 18 after the reviews (the finding ids are the reviewers': security L1–L3 and H1–H4, code review S1–S3 and N1–N8, tester D1).

1. **Searchbar forms, not the plan's shorthand.** S3a writes `(facet:"a" OR facet:"b")` and `(-facet:"a" AND -facet:"b")`, as the searchbar does. Same meaning as the shorthand the plan first had, but iFinder's query interpretation reads only the searchbar's forms, and the exclude form is the one the searchbar already runs in production, which settles plan 4.7's "verify (T2)" for exclude. The plan is amended accordingly.
2. **Escape only `\` and `"` inside a phrase.** This is what the grammar needs and what iFinder's own `eqQueryFragment` does.
3. **The facet's kind must fit the filter's shape.** `node` on a non-tree facet is refused with `FACET_NOT_TREE`; `values` on a non-terms facet and `range` on a non-date facet with the item code `FACET_KIND_MISMATCH` (now in plan 4.4). Fail closed: a range on a keyword field would otherwise compare strings, and values on a date field would make iFinder answer 400 that would read as a query-syntax error. The client side of the new code (S6a `VALIDATION_ITEM_CODES`, S6b error states) is handled on its own PRs, not here.
4. **Field names come from the profile object.** The compiler looks the request's facet up in the profile's list and writes the profile entry's `id`. A profile facet is treated as absent when its id does not match `IFINDER_FIELD_PATTERN`, is an operator word (`AND`, `OR`, `NOT`, `UND`, `ODER`, `NICHT`), or **starts with `_`** (security L1: `_exists_:"title"` would read the value as a field name; `_id`, `_index`, `_source` are meta fields). `isCompilableField` holds the rule.
5. **Lone surrogates are refused** in values and levels. Half of a surrogate pair is no character and reaches iFinder's Java side as an unpaired `char`.
6. **No member name in a message.** `strictObject` replaces Zod's message for an unknown member.
7. **Snippets keep the text of other tags.** As backend.md 1.8.3 says: every tag but `<em>` is dropped and its text kept, so `<script>x</script>` shows "x" as text. With iFinder's `html` encoder no such tag reaches iHub anyway; the rule is defence in depth. Decoded text can spell markup (`&lt;b&gt;` shows `<b>`) by design: snippets are text and must be rendered as text (see the S3b carry-over).
8. **Snippet cleaning.** Hidden characters (decision 11) are removed, also when written as references; whitespace collapses to one space across segments; a snippet is trimmed and cut at 300 characters with `…` (never splitting a surrogate pair); title teasers are skipped; at most 3 snippets. A literal `<` of the text can end up next to a letter once a tag or a hidden character between them is dropped (`<<b>x` reads `<x`), as a browser's `textContent` would show it. It is text either way.
9. **`compileSort` lives here** (backend.md 1.8.1 lists the sort mapping with the filter compilation). An unknown order is refused with `INVALID_SORT` at `/sort`, now registered in `IFINDER_FILTER_ISSUE_CODES`.
10. **Filter values refuse every character a reader cannot see** (security H2): control (`Cc`), format (`Cf`), default-ignorable code points (`Default_Ignorable_Code_Point`: variation selectors including U+FE0F, the combining grapheme joiner U+034F, the Hangul fillers U+115F, U+1160, U+3164, U+FFA0), the Braille blank U+2800, and lone surrogates (`Cs`). The message reads "… may not hold characters that cannot be searched for" (N3). A facet value with an emoji presentation selector (`❤️`) therefore cannot be filtered on; accepted, because such values are rare in facets and the selector would hide content.
11. **Snippets strip Default_Ignorable code points including U+FE0F** (security H2 and code review N7, decided: follow H2). Snippets are search text; emoji presentation is not needed, the emoji itself stays. The set is `shared/visibleText.js`'s (`stripHiddenCharacters`), reused rather than copied: it also removes private-use characters and the tag block. Whitespace that separates words (tab, line feed, CR, VT, FF, U+2028, U+2029) first becomes a space, so removing it cannot join two words. The hidden characters go **before** whitespace collapses: JavaScript's `\s` includes the byte order mark U+FEFF, which otherwise became a space inside a word (tester D1). The named reference `&shy;` stays in the decoding table although its soft hyphen is removed right after: without the entry `&shy;` would show as written (N7 asked to drop it as dead; rejected for that reason, the tester's edge test covers it).
12. **Lone surrogates in snippets** are removed after the segments are joined, so a pair split by a dropped tag (`x\uD83D<b></b>\uDE00`) is whole again. A pair split by a highlight border (`x\uD83D<em>\uDE00</em>`) stays two halves in two segments, and both are removed. A fragment is cut at 4000 characters at a code-point boundary.
13. **Snippet work is bounded and linear** (security L2, code review N2). Segments are trimmed before they are joined, and trailing spaces are trimmed in a loop, not with `/ +$/` (which was quadratic on a long run of spaces). At most `MAX_FRAGMENTS_READ` (10) fragments of a hit are read, empty ones included, and each is cut to `MAX_FRAGMENT_INPUT` (4000) characters.
14. **One resolver, parsed data only** (security H1, code review S3). `resolveSearchFilters` parses each entry and compiles only the parsed copy; the byte limit is measured on the parsed copy too. A request object whose members change between two reads (a getter) cannot slip a value past the check.
15. **All issues at once** (N1): list checks, then each entry, then the profile, then the size (see "How to call it").
16. **Zod's code instead of `INVALID_FILTER`** (S1). Any schema refusal without its own item code carries Zod's issue code, as every other route does. `classifyZod` now prefers `issue.params.code` when a schema sets one (`zodIssueCode`); a test in `errorMiddleware.test.js` shows that every issue without `params.code` keeps exactly the code it had, so no other route's answer changes.
17. **Years 0000 to 0099** (security H4) are read as those years (`setUTCFullYear`), not as 1900 to 1999 (`Date.UTC`'s rule). Before, every day in those years was refused as "not a calendar day".
18. **Stored iFinder refs** (security L3). The `ifinder-query` ref (and, for the same reason, the `ifinder-document` ref) is a `strictObject`, so `INVALID_REF` never names an unknown member; `INVALID_REF` from `ProjectService` carries the issues as `errors[]` with their item codes (`UNSUPPORTED_CHARACTERS`, not `custom`). Additive: the message and the code stay. The chat-file path (`chatFiles/fileSources.js`, `SOURCE_INVALID`) gets the no-echo part through the same schema.

Smaller ones: the facet list is needed only when there is a filter (N8); exports nobody uses are module-private now, and the limits are named `IFINDER_MAX_*` so they do not clash with the audit log's `MAX_FILTER_VALUES` (N6); every no-echo test puts a canary into each value and searches the answer for it (N5).

## Carry-overs

### For S3b (E3 search)

- **Call the resolver.** Run `filters` through `checkSearchFilters` (to answer its issues with the body's other issues) or `compileSearchFilters` / `resolveSearchFilters`. Do not validate `filters` only as part of the E3 Zod body and compile the raw body afterwards.
- **Build the E3 body with `strictObject`** so an unknown member is refused without its name.
- **Run the injection table against E3** on the stand-in and assert the request body iFinder receives (`tests/security/injection/ifinder-filters.spec.js` runs against the modules today).
- **Test that snippet segments are text** in E3's answer (security H3): decoded snippet text can spell markup by design (`&lt;script&gt;` becomes `<script>` as text). S6b already renders segments as text (its XSS suite); E3 must not add any HTML field.
- **Time zone (Q-B9).** The searchbar sets `search.time-zone` (`ifinder/webapp/service/.../data/DataHandler.java:242`); the public API does not. A day range sent through the public API is read in the search service's default zone (UTC unless the profile's parser sets one). Verify against a recording at the pilot (plan S11) and, if needed, ask the iFinder Search team for a time-zone parameter on the public API.

### For S2 (E1, E2)

- **E2 offers only facets for which `isCompilableField(facet.id)` is true** (binding; code review N9). A facet E2 lists but the compiler treats as absent would make every filter on it answer `UNKNOWN_FACET`.

### For S8 (folder facet as a tree)

- **Two `node` filters are ANDed**: each filter is its own iFinder filter parameter. "Any of these folders" would need `node` as a list of paths in one filter; the schema does not have that yet.

### For S4b

- The internal-API `sFilterN` builder (plan 4.7 second column, C24) and the `_id:(…)` existence query (E5, E3 `documentIds`) are not in S3a. Both can reuse `quotePhrase` and `resolveSearchFilters`.

### Left as it is

- **The injection Playwright config** (`tests/config/playwright.injection.config.js`) starts the injection web server (`injection-server.mjs`) for every spec, although `ifinder-filters.spec.js` runs against the modules and needs no server. Not changed in S3a: the config serves the whole injection suite, and S3b's E3 run of the table will need the server.
- **`charCodeAt` in `hitView.js` `boundedInput` and `cut`** (SonarCloud S7758, rejected on the PR). Both ask whether the code unit before a cut is the first half of a surrogate pair. `codePointAt` returns the whole code point there (above U+FFFF), the range test fails and the cut splits the pair. `trimStartSpaces` and `trimEndSpaces` use `codePointAt`: it equals U+0020 exactly where the code unit does.
- **`MARKUP` is built from named parts** (SonarCloud S5843). Change a part only together with the literal in `ifinderHitViewEdges.test.js` "Given the markup pattern built from named parts…", which checks the built pattern against it for every code point. Raw invisible characters in tests are written as `\u` escapes (SonarCloud S6389).

## Acceptance criteria and their tests

| Acceptance criterion (plan S3a, the slice brief and the reviews) | Test |
| --- | --- |
| Values with `"`, `\`, `:`, `(`, `)`, `*`, `?`, `OR`, `AND`, `NOT`, `-`, `+`, `~`, `^`, `[`, `{`, `/`, very long strings and non-ASCII compile to one literal phrase | `ifinderFilterCompiler.test.js` "Given a value with query syntax…" (30 rows), read back with the grammar reader |
| U+001F, control, format and default-ignorable characters, U+2800, lone surrogates, over-long and empty values are refused with 400 `VALIDATION_FAILED`, a pointer, and no echo | `ifinderFilterCompiler.test.js` "Given a value iFinder cannot carry…" (11 rows with a canary, 9 H2 rows in values and levels) |
| Every issue of a list at once; a list over 20 refused without reading its entries | `ifinderFilterCompiler.test.js` "schema issues and profile issues…", "a list over 8 KiB…", "a list of more than 20…" |
| Compiled from parsed data only (H1) | `ifinderFilterCompiler.test.js` "Given filters whose members change between two reads…" |
| Zod's codes, `params.code` preferred, other routes unchanged (S1) | `ifinderFilterCompiler.test.js` "a refusal of the schema carries Zod's issue code…"; `errorMiddleware.test.js` "writes the code a schema set…" and "keeps Zod's own code…" |
| Property test with a seeded generator: compile → read-back invariant, or refused; a failure prints seed, run, input and replay command | `ifinderFilterCompiler.test.js` "Given seeded random hostile values" (5000 value lists, 2000 folder paths; `IFINDER_FILTER_SEED`, default 20261203) |
| Goldens per stored shape: terms, terms excluded, folder node, date range (both ends, open ends, DAY) | `ifinderFilterCompiler.test.js` "Given the four stored shapes…" |
| Days in the years 0000–0099 (H4) | `ifinder-browser-input-checks.test.js` "Given a date range in the years 0000 to 0099…" |
| Filters combine with AND, values within one facet with OR | `ifinderFilterCompiler.test.js` "Given several filters…" |
| Every field comes from the profile's facet list; meta fields are no facets (L1) | `ifinderFilterCompiler.test.js` "Given a field name…" (unknown facet, syntax, operator words, `_exists_`, `_id`, `_index`, `_source`, `_routing`) |
| Sort: accepted fields, refused fields, direction | `ifinderFilterCompiler.test.js` "Given the sort orders of the browser…" |
| Stored refs refuse unknown members without their names and carry item codes (L3) | `ifinder-browser-input-checks.test.js` "Given a stored iFinder ref…" |
| Teasers with `<script>`, `<img onerror>`, nested or unclosed `<em>`, entities give text-only `[{ text, match }]`, entities decoded once | `ifinderHitView.test.js` (hostile rows, nesting, entities, limits, seeded property test) |
| Hidden characters in snippets, the byte order mark (D1, H2) | `ifinderHitView.test.js` "Given a teaser with a byte order mark…", "Given a teaser with characters a reader cannot see…" |
| Lone surrogates in snippets (raw, split by a tag, cut input) | `ifinderHitView.test.js` "Given a teaser with half of a surrogate pair…" |
| Bounded snippet work (L2) | `ifinderHitView.test.js` "Given teasers built to make the work grow…" |
| Injection table | `tests/security/injection/ifinder-filters.spec.js` (23 value vectors × 3 filter shapes, 5 facet vectors, a profile-listed `_exists_`, 11 teaser vectors) |
| The reader is not trivially permissive | `ifinderFilterCompiler.test.js` "Given naive string building…" |

Run them:

```bash
# Node 26 (see .nvmrc); the server test runner refuses older versions
node scripts/run-server-tests.js ifinderFilterCompiler
node scripts/run-server-tests.js ifinderHitView
node scripts/run-server-tests.js ifinder-browser-input-checks
node scripts/run-server-tests.js errorMiddleware
npx playwright test --config tests/config/playwright.injection.config.js ifinder-filters --trace off
```

A failed property case prints its own replay command, for example
`IFINDER_FILTER_SEED=20261203 node scripts/run-server-tests.js ifinderFilterCompiler`.

## Release notes

No route uses the compiler or the snippet builder yet, so S3a changes nothing a user or admin sees and has no release note. The two changes outside the new modules are not visible either: `classifyZod` writes a different code only for a schema that sets `params.code` (only the iFinder filter schema does), and `INVALID_REF` gains an additive `errors[]` list and loses unknown member names from its message.
