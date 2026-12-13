# S4b "E4 folder children via `getfacetentries`": test traceability

**Date:** 2026-12-04
**Slice:** S4b of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md) (section 5.2 "S4b
Folder children"; 1 the `getfacetentries` contract, 4.1–4.5 the E4 row, body, answer, errors and limits, 4.7
filter compilation, 4.8 telemetry, 6.3 privacy; security C23–C27 and threat P4) and
[implementation/backend.md](implementation/backend.md) E4 ("As built in slice S4b") and "Slice 4b".
**Branch:** `feat/ifinder-browser-s4b` (based on `feat/ifinder-browser-s4a`, draft PR #4139, at `710d9c2e8`).

This page says which test proves which acceptance line, which decisions the slice took and why, what the
iFinder source says, and how to continue. Read it before you change a file listed here.

S4b lists the children of one folder of a **folder (tree)** facet. Until S4a it answered 502
`IFINDER_FACET_UNAVAILABLE` without asking iFinder. It now asks iFinder's internal searchbar API
(`getfacetentries`), because iFinder's public facet endpoint has no folder levels. Terms facets (S4a) are
unchanged.

## How to run

```bash
# Node 26 (see .nvmrc). Seed contents/ first in a fresh worktree, as CI does:
node -e "import('./server/utils/setupUtils.js').then(m => m.performInitialSetup())"
npm run test:server -- iFinderFacetEntries            # parser, complete, URL golden, toSFilters, property test, failures, capability
npm run test:server -- ifinderInternalApi             # the shared GET of the internal API: URL, no query in errors, capped reads
npm run test:server -- s4b-qa                         # the tester's files, the fix round's decided one included
npm run test:server -- httpConfig.proxy-routing       # proxy.urlPatterns against the URL without its query
npm run test:server -- ifinderBrowserRoutes.tree      # E4 for a folder facet, end to end against the golden stand-in
npm run test:server -- ifinderBrowser.facets.metrics  # labels, spans, privacy sentinels (describe "the folder view (slice S4b)")
npm run test:server -- ifinderBrowser.facets.ssl-whitelist
npm run test:server -- ifinderBrowserRoutes.search    # the gate parity of E1–E4, both E4 kinds
npm run test:server -- ifinderBrowserRoutes.profiles  # E1 capabilities.tree
npm run test:server -- telemetry-span-id-redaction
npm run test:server -- ifinder                        # every iFinder file, the earlier slices' included
node --test $(find server/tests/golden -name "*.test.js")
```

Run the two new files with `--randomize` too: they fake `Date` only (never the timers), and each test
resets the capability record and the stand-in.

## Where the code is

| What | File |
| --- | --- |
| The call, the query parameters, the parser, `complete`, the failure mapping, `capabilities.tree` | `server/services/integrations/iFinderFacetEntries.js` (`facetEntriesParameters`, `parseFacetEntries`, `isLevelComplete`, `getFacetEntries`, `failureOfResponse`, `levelOfAnswer`, `facetEntriesFailure`, `isTreeAvailable`, `recordTreeOutcome`, `MAX_REQUEST_TARGET_BYTES`) |
| The one GET of the internal API (URL, token, deadline, failure wrapping, capped body reads), shared with `getconfiguration` | `server/services/integrations/ifinder/internalApi.js` (`internalApiUrl`, `fetchInternalApi`, `readJsonBody`, `readErrorText`, `getInternalApiJson`) |
| Which levels iFinder reads as sent (not trimmed, not `__ROOT__`) | `server/validators/ifinderBrowserSchema.js` `isFolderViewLevel`, `folderViewLevelSchema` |
| The filters as `sFilter<N>` | `server/services/integrations/ifinder/filterCompiler.js` `toSFilters` (and `isLiteralSFilterValue`, `sFilterValueOf`) |
| E4's folder branch: the fallback gate, the span, prefix on the top level, the answer, the facet kind for the metrics | `server/services/integrations/ifinder/browserFacets.js` `listFolderChildren`, `checkRequest` (`onFacet`) |
| The operation `folder_children` once the facet is known | `server/routes/integrations/ifinderRequest.js` (`setOperation`), `ifinderBrowser.js` `facetOperationOf` |
| Outcomes `unreadable` and `forbidden` for `IFINDER_FACET_UNAVAILABLE` | `server/services/integrations/ifinder/IFinderError.js` `outcomeOf`, `FACET_UNAVAILABLE_OUTCOMES` |
| E1 `capabilities.tree`, the swagger of E1 and E4 | `server/routes/integrations/ifinderBrowser.js` |
| Golden stand-in: `action=getfacetentries` from a corpus | `server/tests/golden/surfaces/ifinderStandIn.js` `evaluateFacetEntries`, `sFiltersOf`, `requestKind` |
| The folder corpus the tests share | `server/tests/helpers/ifinderFolderCorpus.js` (`folderCorpus`, `wideFolderCorpus`, `FOLDER_FACET`, `FOLDER_QUERY`) |
| Answers derived from the iFinder source (not recorded) and where each comes from | `server/tests/fixtures/ifinder/getfacetentries/` and its `README.md` |
| Contract fixtures (copied byte for byte from the S6a branch) | `tests/fixtures/ifinder-browser/tree-root.json`, `tree-child.json` |

## Acceptance line → test

Tests in `server/tests/`. "unit" is `iFinderFacetEntries.test.js`, "tree" is
`ifinderBrowserRoutes.tree.test.js`, "metrics" is `ifinderBrowser.facets.metrics.test.js`.

| Acceptance line | Test file → test (shortened) |
| --- | --- |
| Root and node: direct children with numeric counts; the URL carries `sPath` joined by U+001F, the Base64 profile id, every filter as `++`/`--` `sFilter<N>`, and no `sFilter`, `start`, `limit`, `sSimDocId` | tree → "Given the root fixture, when E4 is called with node []…"; "Given the node fixture, when E4 is called with node [\"Wiki\", \"PSO\"] and filters…"; unit → describe "the query parameters (golden)"; "getFacetEntries against a socket" → "Given the node fixture and filters, then one GET carries…" |
| The full path of a child is `[...node, value]` | tree → the node test above (`['Wiki', 'PSO', child.value]`); unit → "Given the root and a node, then the full path of each child is the node and its level" |
| A level holding the profile's `maxcount` values → `complete: false`; `hasMore: true` with fewer → `complete: true` | tree → describe "complete" (all four, the known limitation included); unit → describe "complete" |
| Unreadable shape (a JSON 200 with an unknown envelope) → 502 `IFINDER_FACET_UNAVAILABLE` `reason: unreadable`, outcome `unreadable`, E1 `capabilities.tree: false` for 10 minutes | tree → "Given an unreadable shape, then 502 … for 10 minutes" (`Date` faked); unit → describe "parseFacetEntries fails closed", describe "isTreeAvailable"; `ifinderBrowserRoutes.profiles` → "Given the folder view of this installation failed (S4b) … profiles-no-tree.json" |
| A date filter → `filtered: false` | tree → "Given a date filter active…"; unit → describe "toSFilters" → "Given a date range…"; socket → "Given a date filter, then filtered is false" |
| U+001F or another control character in a level or value → 400 `UNSUPPORTED_CHARACTERS` on E4 only | tree → describe "validation of the folder call (E4 only)" ("a level with U+001F … validation-unsupported-characters.json", the control-character table) |
| `\|`, `[`, `]`, `*`, `?` in a level and a value are sent (one golden URL case each) | tree → "Given %s in a level and in a filter value, then both are sent as they are"; unit → the `test.each` in describe "the query parameters (golden)" |
| A value beginning `--` is an include of that literal value | tree → "Given a value beginning with --…"; unit → "Given a value that starts with --…" |
| Property: never more `sFilter<N>` than filters, none named `sFilter` | unit → describe "Given seeded random filters (seed …), when they become sFilter<N> parameters" (400 runs, hostile values; it also reads each filter back) |
| SSL whitelist: whitelisted works, non-whitelisted 502 `UPSTREAM_ERROR` `reason: tls` | `ifinderBrowser.facets.ssl-whitelist` → "a whitelisted host … lists the top folders"; "the host stops being whitelisted, then the folder call itself fails the handshake with 502 reason tls, and the folder view stays offered" |
| iFinder 403 → `forbidden` for that request, no path in any log line, `tree` stays true (fix round) | tree → "Given iFinder 403 on getfacetentries…"; unit → the failure `test.each` against the socket; `s4b-qa-levels-403-proxy` → describe "decided: iFinder's 403 is the caller's" |
| 404 → `reason: unsupported`, not recorded; 400 "Invalid action" → `reason: unsupported`, recorded (fix round) | tree → the `test.each` "404" / "400 Invalid action" (column `tree`); metrics → "Given a folder facet (slice S4b) … this iFinder does not know the action" |
| 429, 5xx, timeout map as for E3; any other 400 is 502 `UPSTREAM_ERROR` `reason: upstream` (fix round) | tree → the `test.each` 429/500/503/400; "beyond the interactive timeout, then 504 TIMEOUT as timeout.json" |
| The client closes the socket → upstream aborted, outcome `aborted`, no error log | tree → "Given the folder call in flight, when the client closes the socket…" |
| Privacy: sentinels in `q`, a level and a filter value on no span (CLIENT URL included), metric, log line or `detail` | metrics → "Given sentinels in the query, a folder level and a filter value…"; `telemetry-span-id-redaction` → "when it lists the children of a folder (E4 getfacetentries, S4b), then the whole query string is dropped…" |
| Telemetry: operation `folder_children` once the facet is known (`facet_values` before), span `facet_entries` counting the children (fix round) | metrics → describe "the folder view (slice S4b)" (labels; refusals before the facet is known; one `retrieval ifinder` span of `facet_entries`) |
| Every tree answer matches S6a's `tree-*.json` in shape | tree → describe "the answer matches the S6a contract fixtures in shape" (`hasChildren` excepted, see below) |
| Gate parity: gate, limiter, JSON body, profile check as for terms | `ifinderBrowserRoutes.search` → describe "gate parity of E1, E2, E3 and E4" (`E4 folder` in `ROUTES`, and the 415 and profile-refusal `test.each(E4_KINDS)`) |
| A level over 500 code points → 400 `too_big`; 500 is sent (fix round) | tree → "Given a level of 501 characters…"; unit → "Given levels that cannot be shown or sent back…" (iFinder's answer); `s4b-qa-levels-403-proxy` → describe "decided: a folder level may hold 500 characters" |
| The stand-in answers what iFinder answers | unit → describe "the golden stand-in answers getfacetentries from the folder corpus" (`root.json`, `node.json`, `filtered.json` exactly) |

## What the iFinder source says (read-only checkout under `/workspace/ifinder`)

Paths below `ifinder/webapp/service/src/` unless a path says otherwise; `main`, 6.10.0-SNAPSHOT.

- **GET only, in the query string.** The internal servlet reads a body for `action` alone; every other
  parameter comes from the URL (`main/java/com/intrafind/ifinder/searchbar/api/internal/SearchbarInternalAPIServlet.java:99-107, 130-141`;
  `SearchbarServletRequest.java:33-80`). GET and POST share one handler (`:39`). So C25's "POST if iFinder
  accepts it" is answered: it does not help. S1a's URL-log fix (C5) is in place: `hostForLog` (in
  `server/utils/urlForLog.js` since the fix round, with `withHostOnlyMessage`), used by the `createAgent` log lines.
- **The action** is `FacetsMoreAction` (`SearchbarInternalAPIServlet.java:57`;
  `searchbar/action/FacetsMoreAction.java:19-39`). An unknown action answers 400 `{ message: "Invalid action [x]!" }`
  (`SearchbarRequestType.java:21-29`, `ServletResponseUtil.java:34-54`); a refused user 403
  (`IllegalAccessError`, `SearchbarInternalAPIServlet.java:79-89`).
- **Parameters**: the facet from `sName`, the folder from `sPath`, filters from every parameter whose name
  starts with `sFilter` (`search/facets/FacetsConfiguration.java:51-97`; `tools/ParameterHelper.java:137-176`).
  `++`/`--` prefixes (`ParameterHelper.java:157-176`; a filter without one is dropped), values in brackets
  split on U+001F (`:251-272`), escaping of the rest by iFinder (`processDataValue` and `escapeSpecialChar`,
  `:1091-1137`). `sFilter` alone goes raw into the engine query (`FacetsConfiguration.java:292-301`), so it
  is never sent. The value `*` alone passes unescaped, as "match all" (`ParameterHelper.java:1094`); a value
  in two pairs of quotes loses the outer pair and matches the literal `"x"`, quotes included (`:1109-1137`). A geo field is read as a
  geo filter (`DataHandlerGeo.java:18-19, 49-51`).
- **Profile id** is Base64 (`Users.java:136-143`); `searchprofile.applications` as `getconfiguration`
  (`Users.java:99-134`).
- **The answer**: `{ results: [{ facetname, datepicker, expanded, hasMore, hasMonolingual, hierarchical,
  termSort, facets: [{ count, term }] }], systemData }` (`FacetHitsHandler.java:218-245`; `BasicResult`).
  `count` is a string (`:320-332`). A folder entry's `term` is its last level only (`:121-142, 334-343`;
  `test/…/FacetHitsHandlerTest.java:254-275`). Date facets follow as empty blocks (`:151-166`;
  `FacetHitsHandlerTest.java:315-333`). A level without children is `results: []` (`FacetHitsHandlerTest.java:213-219`).
  `getfacetentries` never answers `{ count: "", term: <full path> }`: that block is only built when
  `addSelectedTreeFacet` is false (`FacetHitsHandler.java:100-119`), and `processHits`, which
  `FacetsMoreAction` calls, passes `true` (`FacetHitsHandler.java:37-45`). The parser still treats a term
  with U+001F as a shape error.
- **Trimming and the top level.** `ParameterHelper.getStringParameter` (`:123-128`) answers a blank value as
  the default and trims any other (Java `String.trim`: every character up to U+0020); `RequestBuilder.java:1003-1005`
  reads `__ROOT__` as the top level. So E4 refuses such levels and the parser drops such terms (fix 4).
- **A bad query is no 400.** `search/SearchHandler.java:142-157` catches a failed search and answers 200 with
  no folders; the stand-in does the same (fix 5).
- **Not hierarchical.** For a facet the profile does not list as hierarchical (`FacetsConfiguration.java:282-285`)
  the block says `hierarchical: false` and holds whole values (`FacetHitsHandler.java:121-142`); the stand-in
  does the same (fix 3).
- **No paging.** iFinder asks for `maxcount + 1` values and slices to `maxcount` before `hasMore` could
  see the padding; `hasMore` is true only when the facet's own filter is active (`FacetHitsHandler.java:84-94, 261-276`;
  `FacetsConfiguration.java:149-151, 223-265`). `maxcount` defaults to -1 in `FacetConfig` and to 5000 in the
  admin UI (`FacetConfigController.java:55`); `getconfiguration` does not expose it (`SourcesHandler.java:105-141`).
- The searchbar builds the same request (`ifinder/webapp/searchbar/…/ifs-connector.ts:403, 496-531`;
  `FiltersState.ts:244-262`).

## Decisions taken in S4b

- **`value` is one level, not the full path.** The brief says "value = full path"; plan 4.3, backend.md E4
  and S6a's README (item 4) say `value` is one level and the client builds `[...node, value]`. The plan wins.
- **`hasChildren` is left out** (iFinder says nothing about children); it is `false` only for a child 32
  levels deep. A `node` of 32 levels can be opened, but its children would be 33 deep, which E4 refuses.
  S6a's `tree-*.json` hold `hasChildren`; the shape test excepts it.
- **`complete = dropped === 0 && items < limit`.** The plan's rule ("`false` when the level holds the
  profile's `maxcount` values or more") needs `maxcount`, which iHub cannot read.
- **`capabilities.tree` starts `true`.** S8 hides the folder facet while it is `false`; a `false` start would
  never call E4, so it could never become `true`.
- **Only evidence about the installation hides the folder view for 10 minutes** (fix round; was: any of the
  three 502s), per base URL (at most 16, oldest dropped), cleared on a configuration reload.
- **Level length 500** (fix round; plan 4.2 and 4.5; was 256), checked at `/node/{j}` with `too_big`.
- **Left out of `sFilter<N>`** (answer `filtered: false`): date ranges (the plan; iFinder could express them,
  `isDateRangeFacet`), folder filters (threat P4), `*` alone, `""x""`, the geo field `georange`.
- **A prefix without `node`** on a folder facet keeps the top folders whose label starts with it (the S4a
  matcher on the answered level); with `node` it stays a 400.
- **Not sent**, though backend.md §1.9 lists them: `sSearchMode`, `start`, `termSort`.
- **Operation `folder_children`** on the browser metrics for the folder path, and the retrieval span
  `facet_entries` (fix round, plan 4.8; was `facet_values` for both kinds).
- **Fixtures** in `server/tests/fixtures/ifinder/getfacetentries/` (one folder, no `<ver>/` level: nothing is
  recorded yet). `scripts/redact-ifinder-fixture.js` is left to S11.

## Known limitations and open points

- A profile `maxcount` below `limit` reads as `complete: true` although iFinder cut the level (tree →
  "Known limitation: …").
- iFinder answers a failed search (a query it cannot read, an engine error) with 200 and no folders
  (`SearchHandler.java:142-157`), so E4 answers an empty, complete level. iHub cannot tell it from a folder
  without children (tree → "Given a query iFinder cannot parse… (known limitation)").
- The fixtures are derived from the source of `main`, not recorded from a released iFinder. S11 records
  one answer per supported version before each pilot and runs `iFinderFacetEntries.test.js` over it.
- `hasChildren` is never `true`: the client cannot tell a leaf before it opens it.
- Date range filters are left out of the folder counts (`filtered: false`), though iFinder could take them.
- A JWT larger than about 1.5 KB together with a request target near the 6,656-byte budget can pass
  Tomcat's 8 KB; iFinder then answers 400, which E4 maps to 502 `UPSTREAM_ERROR` for that request. The
  installation can raise `server.max-http-request-header-size` (iFinder's JWT documentation says so).

## Fix round after the S4b review (2026-12-04)

A tester, a code reviewer and a security reviewer read S4b; the coordinator decided eleven fixes. Each has a
Given/When/Then test that fails before the fix. The tester's file `s4b-qa-decided.test.js` was renamed to
`s4b-qa-levels-403-proxy.test.js` (its assertions unchanged).

| Fix | What changed | Test that proves it |
| --- | --- | --- |
| 1 Levels of 500 | `MAX_TREE_LEVEL_LENGTH` = 500 code points for `node` and parser terms; `levelLengthIssues` removed (the schema checks it) | tree → "Given a level of 501 characters…"; unit → "Given levels that cannot be shown or sent back…"; `s4b-qa-levels-403-proxy` → "decided: a folder level may hold 500 characters" |
| 2 Record only evidence | `false` only for 400 "Invalid action [" and a JSON 200 with an unknown envelope; 403, 404, 3xx, a non-JSON or unparseable 200 and `hierarchical: false` fail the request only; `redirect: 'manual'`; generation guard | unit → describe "getFacetEntries against a socket" (the failure `test.each` rows with their record column, "the redirect is not followed", "the configuration is reloaded while the folder call is in flight"); tree → the 403, 404 / "Invalid action", non-JSON and redirect tests |
| 3 No call for a fallback profile | `listFolderChildren` answers 502 `unsupported` for E2 `source: fallback`; the stand-in answers `hierarchical: false` for a facet the profile does not list | tree → describe "a profile whose folder facet iFinder did not name" (both tests); unit → "Given a facet the profile does not list as hierarchical…" |
| 4 Trimmed levels and `__ROOT__` | `isFolderViewLevel` refuses them (400 `UNSUPPORTED_CHARACTERS` at `/node/<j>`); the parser drops such terms; the stand-in trims `sPath` | tree → the trim `test.each`; unit → the parser and stand-in trim cases; `s4b-qa-levels-403-proxy` → "found: iFinder trims sPath" |
| 5 400 mapping | only "Invalid action [" is `unsupported`; any other 400 is 502 `UPSTREAM_ERROR` `upstream`; the stand-in answers a bad query with 200 and the date blocks; swagger drops `QUERY_SYNTAX` for folder facets | unit → "Given a query the stand-in cannot parse…"; unit → "Given another 400, then 502 UPSTREAM_ERROR reason upstream…"; tree → the `test.each` row "a 400 that is no unknown action", "Given a query iFinder cannot parse… (known limitation)" |
| 6 Request-size budget | above 6,656 bytes of request target, 400 `too_big` at `/node`, no call (see the decision below) | unit → "Given a request target of 6656 bytes…"; tree → "Given … that make the request target pass 6656 bytes…", "Given one level of 500 characters of four UTF-8 bytes…" |
| 7 Proxy patterns | `matchesProxyPattern` tests `origin + pathname` (`proxyPatternTarget`); release note in `docs/releases/next/fixes.md` | `httpConfig.proxy-routing` (query and fragment patterns, whitelisted and non-whitelisted host); `s4b-qa-levels-403-proxy` → "found: the user decides the proxy route" |
| 8 Telemetry | `folder_children` once the facet is known; span `facet_entries` | metrics → describe "the folder view (slice S4b)" |
| 9 One GET helper | `internalApi.js`, used by `getconfiguration` and `getfacetentries` | `ifinderInternalApi`; the unchanged `iFinderSearchProfiles` tests |
| 10 No URL in errors, capped reads | `withHostOnlyMessage` on every fetch and body-read error; 5 MB JSON, 2,000 characters of an error body read from the stream | `ifinderInternalApi` → "no URL path or query in an error" (refused, reset mid-body), "capped body reads" |
| 11 Docs | backend.md, the swagger, this note | none (docs) |

**Decisions of the fix round**

- **The budget is 6,656 bytes, not the brief's 4,096.** The tester's decided test sends one level of 500
  four-byte characters: 6,000 bytes percent-encoded, 6,195 with the rest of the call. The brief asks both to
  keep that test and for 4,096; the plan (a level of 500 characters) wins. 6,656 leaves about 1.5 KB of
  Tomcat's 8 KB for the headers.
- **"Invalid action" keeps the exact JSON check** (`message` starts with `Invalid action [`). The JSON
  `{message}` error body arrived in iFinder with commit `263c1e2170` (2026-09-29, release-6.9); before it,
  `sendError` gave Spring Boot's error body, which carries no `message` unless
  `server.error.include-message` is set. Every release from 6.7 to 6.9 knows `getfacetentries`
  (`SearchbarInternalAPIServlet.java:57` on each release branch), so none answers "Invalid action" to it,
  and a 400 without `message` is also what an invalid parameter answers. Accepting such a body would hide
  the folder view on evidence that is not about the action. The comment at `UNKNOWN_ACTION_MESSAGE` says so.
- **Refused trimmed levels use `UNSUPPORTED_CHARACTERS`** (already in the registry).
- **`redirect` passes through** `throttledFetch` → `httpFetch` to node-fetch unchanged; the socket test
  "redirect is not followed" proves it.
- **Alternative not taken:** sending `limit = L + 1` would make `complete` exact, because iFinder reads
  `start` and `limit` (`FacetsMoreAction.java:36-38`), but the plan says the call never sends `start` or
  `limit`.
