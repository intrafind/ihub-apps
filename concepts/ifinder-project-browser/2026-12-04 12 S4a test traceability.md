# S4a "E4 facet values (terms facets)": test traceability

**Date:** 2026-12-04
**Slice:** S4a of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md) (section 5.2 S4a;
4.1–4.5 the E4 row, body, answer, errors and limits, 4.7 filter compilation, 4.8 telemetry, 6.3 privacy)
and [implementation/backend.md](implementation/backend.md) E4 ("As built in slice S4a") and "Slice 4a".
**Branch:** `feat/ifinder-browser-s4a` (based on `feat/ifinder-browser-s3b`, PR #4136).

This page says which test proves which acceptance line, which decisions the slice took and why,
what the iFinder source says, and how to continue. Read it before you change a file listed here.

S4a lists the values of **terms** facets only. Folder (tree) facets answer 502
`IFINDER_FACET_UNAVAILABLE` until slice S4b; date facets have no values to list.

## How to run

```bash
# Node 26 (see .nvmrc). Seed contents/ first in a fresh worktree, as CI does:
node -e "import('./server/utils/setupUtils.js').then(m => m.performInitialSetup())"
npm run test:server -- ifinderBrowserRoutes.facets
npm run test:server -- ifinderBrowserFacets.unit
npm run test:server -- ifinderBrowser.facets.metrics
npm run test:server -- ifinderBrowser.facets.ssl-whitelist
npm run test:server -- ifinderBrowserRoutes.search   # the gate parity of E1–E4 lives here
npm run test:server -- telemetry-span-id-redaction
npm run test:server -- s4a-qa                # the QA files, the fix round's included
# one filter per command: the runner ANDs several filters, so they would select no file
npm run test:server -- iFinderService.discovery
npm run test:server -- iFinderProfileConfig
npm run test:server -- ifinderBrowserRoutes.profiles
node --test server/tests/golden/surfaces/ifinderStandIn.test.js
npm run test:server -- ifinder          # every iFinder file, the earlier slices' included
```

## Where the code is

| What | File |
| --- | --- |
| E4 route, its swagger block, `facetQueryPointerOf` (`/q` or `/filters` for `QUERY_SYNTAX`) | `server/routes/integrations/ifinderBrowser.js` |
| The facet values: body check, profile, facet lookup, kind rules, the iFinder call, prefix, answer | `server/services/integrations/ifinder/browserFacets.js` `listFacetValues` |
| The prefix match and the limit | `browserFacets.js` `searchPrefix`, `prefixMatcher`, `matchesPrefix`, `facetValuesLimit` |
| The profile and its configuration for a body (shared with E3) | `browserProfile.js` `resolveBrowserContext` |
| The E4 body schema, `prefix` + `node` conflict, the facet id of the path | `server/validators/ifinderBrowserSchema.js` `ifinderFacetValuesBodySchema`, `facetValuesConflicts`, `facetIdOfParams` |
| One facet value as the browser offers it (shared with E3's facet blocks) | `server/services/integrations/ifinder/hitView.js` `toFacetValueView` |
| iFinder's 403/404 on a profile → `INTEGRATION_SCOPE_NOT_ALLOWED` with `details.available` (moved from `browserSearch.js`) | `server/services/integrations/ifinder/browserProfile.js` `withAvailableProfiles` |
| The iFinder call (`progress`, `logFailures`; no facet on the log line) | `server/services/integrations/iFinderService.js` `getFacetValues` |
| New registry code | `shared/apiErrors.js` `IFINDER_FACET_UNAVAILABLE: 502`; `shared/i18n/en.json`, `de.json` `apiErrors.IFINDER_FACET_UNAVAILABLE` |
| The facet id off span paths | `server/telemetry/spanRedaction.js` `ID_SEGMENTS` (`/integrations/ifinder/facets/{facet}`, `/search-profiles/{profile}/facets/{facet}`) |
| Golden stand-in: iFinder's facet endpoint for an evaluating result set | `server/tests/golden/surfaces/ifinderStandIn.js` `evaluateFacetValues`, `findDocuments` |
| The index behind the contract fixtures, now also matching `facet-values.json` | `server/tests/helpers/ifinderSearchCorpus.js` |
| Contract fixture (copied byte for byte from the S6a branch) | `tests/fixtures/ifinder-browser/facet-values.json` |

## Acceptance line → test

Tests in `server/tests/` unless a path says otherwise. "routes" is `ifinderBrowserRoutes.facets.test.js`.

| Acceptance line | Test file → test (shortened) |
| --- | --- |
| Every answer matches the S6a fixtures | routes → "the answer is facet-values.json"; the 404 table (`errors/not-found.json`); "folder facet … ifinder-facet-unavailable.json"; "node on a terms facet … validation-node-not-tree.json"; "validation-failed.json at its pointer"; "validation-query-syntax.json"; "integration-scope-not-allowed.json" (profile and iFinder 403); `forbidden-upstream.json`; `timeout.json`; `integration-not-granted.json` |
| Prefix `"hu"` matches Hu and Hü values; `complete` follows `has_more` | routes → describe "E4 prefix" ("only values starting with \"Hu\" or \"Hü\"", "prefix \"HÜ\" with an accent", "complete stays false"); `ifinderBrowserFacets.unit` → describe "matchesPrefix" |
| A `facetId` not in the profile → 404, no iFinder (facet) call | routes → describe "E4 the facet must be one of the profile" (six cases: a known field the profile does not list, an unknown field, `_id`, another profile's facet, `a%3Ab`, `a%2Fb`) |
| The facet's own filter is dropped | routes → describe "E4 the facet's own filter" (the sent `filters[]` holds only the other facet's; counts are those of the other filter) |
| `limit: 5000` → asks for 1000; no limit → 100 | routes → describe "E4 limit" (table: none → 100, 7, 1000, 5000 → 1000; "limit 3 … complete is false"); `ifinderBrowserFacets.unit` → describe "facetValuesLimit" |
| Values with control or bidi characters, or longer than the limit, are not offered | routes → "values with a zero-width, a bidi, a control character and one of 501 characters"; `ifinderBrowserFacets.unit` → describe "toFacetValueView" |
| Tree → 502, no call | routes → "Given the folder facet … 502 IFINDER_FACET_UNAVAILABLE reason unsupported" |
| `node` on terms → 400 at `/node` | routes → "Given node on a terms facet"; "an empty node on a terms facet"; "prefix together with node" |
| A form-encoded body → 415 | routes → "a form-encoded body … 415 JSON_REQUIRED, counted under facet_values" |
| Gate parity (401, 404 not configured, 403 not granted, Origin 403, one limiter of 120) | `ifinderBrowserRoutes.search` → describe "gate parity of E1, E2, E3 and E4" |
| Abort → upstream aborted, outcome `aborted`, no duration, no error log | routes → "the facet call in flight, when the client closes the connection" |
| TLS: whitelisted host OK, other → 502 `UPSTREAM_ERROR` reason `tls` | `ifinderBrowser.facets.ssl-whitelist` (real handshake; one test fails the facet call itself after the profiles were read) |
| Privacy sentinels in `q`, `prefix`, a filter value and `facetId` | `ifinderBrowser.facets.metrics` → describe "privacy" (also the profile id, a served value and iFinder's error text); `telemetry-span-id-redaction` → "when E4 lists the values of a facet", "lists the values of a facet (E4)" |
| Metric labels, operation `facet_values`, retrieval span | `ifinderBrowser.facets.metrics` → "label sets", describe "retrieval spans" |
| Date facet → 400 | routes → "Given the date facet … FACET_KIND_MISMATCH at /facetId" |
| All issues at once | routes → "several faults in one body"; `ifinderBrowserFacets.unit` → "every fault at once" |
| `sFilter` never sent | routes → the contract test (`not.toMatch(/sFilter/i)` over every stand-in request) |
| Stand-in facet endpoint behaves as iFinder | `golden/surfaces/ifinderStandIn.test.js` → the two facet tests |

## What the iFinder source says (read-only checkout under `/workspace/ifinder`)

All paths below `ifinder/webapp/app/src/main/java/com/intrafind/ifinder/publicapi/` unless a path says
otherwise.

- The endpoint is `POST /public-api/retrieval/api/v1/search-profiles/{profile}/facets/{facet}/_search`
  (`ifinder/webapp/api/src/main/openapi/openapi.yaml:98-139`) with `size` and `sort` in the query, the query
  and the filters in the body (POST `queryFacets`, `FacetsController.java:144-158`).
- `FacetsController` asks for `size + 1` terms (`FacetsController.java:105`) and answers
  `has_more = facetTerms.size() > size` (`:68`). This is the **correct** `has_more`; the facet block of a
  search compares with the hit page size instead (`SearchController.java:42-65`, see S3b's note).
- A facet without terms is `results: []` (`FacetsController.java:65-66`).
- Sort: `count:desc` (default), `value:asc`, `value:desc` (`getFacetOrder`, `FacetsController.java:83-95`;
  `FacetSort`, `openapi.yaml:1293-1300`).
- Query logging is switched off for facet calls (`FacetsController.java:118-119`).
- Filters become `filter.query.public-api.<i>` (`ParameterBuilder.java:119-135`; `Search.FILTER_QUERY`,
  `core/java-api/…/Search.java:135`), and the facet is computed in the same filtered no-hits search
  (`FacetsController.java:48-54`), so counts react to every filter. That is why `filtered` is always true.
- `Size` defaults to 10, minimum 0, **no maximum** (`openapi.yaml:1056-1061`); the cap of 1000 is iHub's
  (`iFinderService.getFacetValues`). `FacetId` allows 1024 characters (`openapi.yaml:1072-1076`); iHub's
  `IFINDER_FIELD_PATTERN` allows 100.

## Decisions taken in S4a

- **Unknown facet → 404 `NOT_FOUND`** (coordinator decision; backend.md said 400 `UNKNOWN_FACET`). The
  answer is the same whether iFinder knows the field or not, so it reveals nothing.
- A `facetId` that fails `IFINDER_FIELD_PATTERN` is 404 too, before any iFinder call.
- Once the profile resolves, an unknown facet wins over body issues (404, not 400): the resource does
  not exist, so its body does not matter.
- **Date facet → 400 `VALIDATION_FAILED`, item `/facetId` `FACET_KIND_MISMATCH`** (the brief left the
  choice open). The code is the one E3 uses for a filter of the wrong kind; there is no S6a fixture for
  this pointer.
- **Folder facet → 502 `IFINDER_FACET_UNAVAILABLE` `reason: unsupported`**, outcome `upstream_error` (the
  default mapping of a 502).
- `profileId` is optional, as in E3 (the brief); plan 4.2 and backend.md show it as required.
- ~~`complete = !has_more`, and a prefix does not change it~~: superseded by the fix round (fix 1 below):
  `complete = has_more !== true && matches ≤ limit`, and a prefix asks iFinder for 1000 values.
- The prefix is matched on the label (what the user sees), not the raw value.
- `filtered` is always `true` for a terms facet (see the source notes).
- `getFacetValues` keeps its other callers' behaviour (progress and failure log on by default); the
  browser turns both off, and the info line names no facet for anyone.
- The S3b E3 tests' corpus changed: the one archive hit's `application` is `PDF` (no `ZIP`), and the
  filler documents take their applications from `facet-values.json`. E3's own fixtures still match.

## Fix round after the S4a review (2026-12-04)

A tester, a reviewer and a security reviewer read S4a; the coordinator verified each finding and decided
the fixes below. Each fix has a Given/When/Then test that fails on `b9ada1c58` (the code before the fix
round) and passes after it. The tester's failing cases live in
`server/tests/s4a-qa-prefix-expansion-and-raw-values.test.js` (renamed from `s4a-qa-bugs.test.js`,
assertions unchanged).

| # | Fix | Code | Test (file → test, shortened) |
| --- | --- | --- | --- |
| 1 | With a `prefix`, iFinder is asked for 1000 values (`IFINDER_MAX_FACET_VALUES`), iHub filters them and cuts the matches to `limit`; `complete = has_more !== true && matches ≤ limit`. Without a prefix nothing changes (`size = limit`). Engineering concept: "fetching ≤1000 values and filtering in iHub". | `browserFacets.js` `listFacetValues` | routes → "a value at rank 500 of 700 … found and complete is true; without the prefix it is not among the 100"; "rank 500 of 1100 … complete is false"; "rank 1001 … not found"; "more matches than the limit … cut to the limit and complete is false; iFinder is asked for 1000 values"; "as many matches as the limit … complete is true"; "no prefix, an empty one or only blanks … asked for the limit; given a prefix, for 1000"; "prefix \"hu\" …" now expects `size: '1000'` |
| 2 | Prefix match tries every start of the label, cut by code points from 1 to `2n + 4` (`PREFIX_CUT_SLACK`), found by bisection (U+FFFF as the highest primary tells "differs" from "is the start of"); the prefix is trimmed and normalised once per request (`prefixMatcher`); the label is cut to `2n + 4` code points before NFC. | `browserFacets.js` `searchPrefix`, `prefixMatcher`, `matchesPrefix` | `s4a-qa-prefix-expansion-and-raw-values` → the four "S4a QA bug: the prefix match counts code points" cases; `ifinderBrowserFacets.unit` → describe "matchesPrefix: letters the collation expands, and combining marks" (Weiß/weiss, Æ/ae and ﬁ/fi as the collator says, "hu" vs Hu/Hü/Schulz, the read bound); describe "prefixMatcher: the cost of a value is bounded" (1000 labels of "a" + 499 mixed-class marks < max(50 ms, 10 × plain labels); the 100-character prefix below a whole NFC of the labels); routes → "labels with letters the collation expands" |
| 3 | A prefix that is blank after dropping leading whitespace is no prefix; leading whitespace is dropped; trailing whitespace counts. The tester's pinned test "a blank prefix … no value matches" was changed to the new behaviour (authorised by the coordinator). | `browserFacets.js` `searchPrefix` | `s4a-qa-facet-values` → "a blank prefix, then it counts as no prefix" (changed); `ifinderBrowserFacets.unit` → describe "searchPrefix and blank prefixes"; routes → "a prefix with leading blanks … \"Ada \" does not match \"Adams\"" |
| 4 | E4 reads iFinder's facet answer strictly (`getFacetValues({ strict: true })`): the block whose `id` is the facet only, entries with a string or finite numeric `value` only, `has_more === true`. The AI tool and the native connector keep the lenient default. | `iFinderService.js` `getFacetValues` (`strict`), `_strictFacetBlock`, `_lenientFacetBlock`; `browserFacets.js` | `s4a-qa-prefix-expansion-and-raw-values` → "E4 offers \"(unknown)\" …"; routes → describe "E4 reads iFinder's answer as E3 does"; `iFinderService.discovery` → describe "by default (the AI tool and the native connector)" (pins `(unknown)`, the `blocks[0]` fallback, `Boolean(has_more)`) and "with strict: true (the project browser)" |
| 5 | E2 drops facet names a filter cannot name (`isCompilableField`: `_`-prefixed meta fields, operator words), so E4 answers 404 for them with no facet call. | `profileConfig.js` `facetsFromConfig` | `iFinderProfileConfig` → "meta fields and operator words … dropped"; `ifinderBrowserRoutes.profiles` → "a profile whose facetConfig lists _index, _id and OR"; routes → "a profile whose configuration lists \"_index\" / \"OR\" … 404 … iFinder is not asked" |
| 6 | `node: null` on a terms facet reports one issue at `/node` (the schema's), not a second `FACET_NOT_TREE`. | `browserFacets.js` `kindIssues` | routes → "node null on a terms facet, then 400 with exactly one issue at /node" |
| 7 | One shared profile/body check for E3 and E4. Behaviour unchanged. | `browserProfile.js` `resolveBrowserContext` (E3's restore: `withConfig: false`) | every E3 and E4 test, unchanged |
| 8 | Span redaction ignores case (`i` on every `ID_SEGMENTS` pattern). | `server/telemetry/spanRedaction.js` | `telemetry-span-id-redaction` → describe "Given a path in another case than the route" |
| 9a | E4's own Origin tests (with an allow-list): cross-site unlisted, same-site sibling unlisted, `Origin: null` → 403, iFinder not asked; the listed origin passes. Test only. | — | `ifinderBrowserRoutes.search` → describe "gate parity of E1, E2, E3 and E4" → "Given an allow-list, when E4 is called with …" (all four routes) |
| 9b | The SSL test "Given the profiles already read, when the host stops being whitelisted …" also proves that the profile list, configuration and field catalog came from the cache and the facet call was the one request. Test only. | — | `ifinderBrowser.facets.ssl-whitelist` |
| R1 | Review of #4139 (P2): a prefix that ends inside a letter the collation expands ("Weis" for "Weiß", "stras" for "Straßenbau", "a" for "Æsop") matched no cut. A cut that sorts after the prefix but before the prefix with U+FFFF appended now matches. | `browserFacets.js` `prefixMatcher` | `ifinderBrowserFacets.unit` → "… which ends inside a letter the collation expands (ß = ss)", "… which ends inside that letter, match exactly when it says they are equal" (æ, œ, ﬁ), "Given a user typing \"Weiss\" letter by letter …"; "Weiß"/"weisx" and "Wein"/"weis" do not match. A fuzz run of 60,000 random label/prefix pairs over ß, ss, æ, œ, ﬁ, umlauts and blanks against a brute-force matcher found no difference. |

Measured cost of fix 2 (Node 24.22, ICU 78.3, this sandbox; 1000 labels of "a" + 499 combining marks of
mixed classes): before, about 80–90 ms for any prefix (whole-label NFC); after, about 1–2 ms for prefix "a"
or "b", and about 20–25 ms for a 100-character prefix (the bound: NFC of 204 code points plus a few
comparisons). Plain labels: below 1 ms before and after.

What the collator says (`Intl.Collator('en', { usage: 'search', sensitivity: 'base' })`, ICU 78.3): "ß" =
"ss", "ẞ" = "ss", "æ" = "ae", "Æ" = "ae", "ﬁ" = "fi", "œ" = "oe", "ĳ" = "ij", "q̇" = "q". The unit tests
assert what the runtime's collator says for æ and ﬁ rather than a fixed answer.

## Known limitations and open points

- With a prefix, only iFinder's 1000 most frequent values of the facet are searched: a rarer value that
  matches is not found, and the answer then says `complete: false` (iFinder had more).
- The prefix bisection relies on a longer start of a label never sorting before a shorter one at base
  strength. Contractions of the root collation (a few scripts) could break that; for Latin, Greek and
  Cyrillic names it holds.
- "No iFinder call" for an unknown facet means no *facet* call: the profile listing and configuration
  are read (and cached), because the facet list comes from them.
- ~~`iFinderService._normaliseFacets` turns a value-less entry into `(unknown)`~~: fixed in the fix round
  (fix 4); E4 reads the answer strictly. The AI tool still gets `(unknown)`, as before.
- backend.md's E4 error table refuses `|`, `[`, `]`, `*`, `?` with `UNSUPPORTED_CHARACTERS` on E4 only;
  that is the internal API's (`sFilter`) concern and belongs to S4b's folder call. S4a sends filters
  through the public API, as E3 does, and applies E3's rules.
- `server/tests/client-api-contract.test.js` passes with S6a's `client/src/api/endpoints/ifinderBrowser.js`,
  but does **not** check its E4 call (nor E2): the checker reads only a path written inside the call,
  and S6a builds `const path = …` first. S6a needs an entry in `DYNAMIC_CALLS`
  (`scripts/check-client-api-contract.js`) or an inline path.
- `tests/contract/response-shapes.json` cannot hold E4 until the crawl learns `POST` routes.
