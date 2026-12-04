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
# Node 24. Seed contents/ first in a fresh worktree, as CI does:
node -e "import('./server/utils/setupUtils.js').then(m => m.performInitialSetup())"
npm run test:server -- iFinderFacetEntries            # parser, complete, URL golden, toSFilters, property test, failures, capability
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
| The call, the query parameters, the parser, `complete`, the failure mapping, `capabilities.tree` | `server/services/integrations/iFinderFacetEntries.js` (`facetEntriesParameters`, `parseFacetEntries`, `isLevelComplete`, `getFacetEntries`, `facetEntriesFailure`, `isTreeAvailable`, `recordTreeOutcome`) |
| The filters as `sFilter<N>` | `server/services/integrations/ifinder/filterCompiler.js` `toSFilters` (and `isLiteralSFilterValue`, `sFilterValueOf`) |
| E4's folder branch: level length, the span, prefix on the top level, the answer | `server/services/integrations/ifinder/browserFacets.js` `listFolderChildren`, `levelLengthIssues` |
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
| Unreadable shape → 502 `IFINDER_FACET_UNAVAILABLE` `reason: unreadable`, outcome `unreadable`, E1 `capabilities.tree: false` for 10 minutes | tree → "Given an unreadable shape, then 502 … for 10 minutes" (`Date` faked); unit → describe "parseFacetEntries fails closed", describe "isTreeAvailable"; `ifinderBrowserRoutes.profiles` → "Given the folder view of this installation failed (S4b) … profiles-no-tree.json" |
| A date filter → `filtered: false` | tree → "Given a date filter active…"; unit → describe "toSFilters" → "Given a date range…"; socket → "Given a date filter, then filtered is false" |
| U+001F or another control character in a level or value → 400 `UNSUPPORTED_CHARACTERS` on E4 only | tree → describe "validation of the folder call (E4 only)" ("a level with U+001F … validation-unsupported-characters.json", the control-character table) |
| `\|`, `[`, `]`, `*`, `?` in a level and a value are sent (one golden URL case each) | tree → "Given %s in a level and in a filter value, then both are sent as they are"; unit → the `test.each` in describe "the query parameters (golden)" |
| A value beginning `--` is an include of that literal value | tree → "Given a value beginning with --…"; unit → "Given a value that starts with --…" |
| Property: never more `sFilter<N>` than filters, none named `sFilter` | unit → describe "Given seeded random filters (seed …), when they become sFilter<N> parameters" (400 runs, hostile values; it also reads each filter back) |
| SSL whitelist: whitelisted works, non-whitelisted 502 `UPSTREAM_ERROR` `reason: tls` | `ifinderBrowser.facets.ssl-whitelist` → "a whitelisted host … lists the top folders"; "the host stops being whitelisted, then the folder call itself fails the handshake with 502 reason tls, and the folder view stays offered" |
| iFinder 403 → `forbidden`, no path in any log line | tree → "Given iFinder 403 on getfacetentries…"; unit → the failure `test.each` against the socket |
| 404, or 400 "Invalid action" → `reason: unsupported` | tree → the `test.each` "404" / "400 Invalid action"; metrics → "Given a folder facet (slice S4b) … this iFinder does not know the action" |
| 429, 5xx, other 400, timeout map as for E3 | tree → the `test.each` 429/500/503/400; "beyond the interactive timeout, then 504 TIMEOUT as timeout.json" |
| The client closes the socket → upstream aborted, outcome `aborted`, no error log | tree → "Given the folder call in flight, when the client closes the socket…" |
| Privacy: sentinels in `q`, a level and a filter value on no span (CLIENT URL included), metric, log line or `detail` | metrics → "Given sentinels in the query, a folder level and a filter value…"; `telemetry-span-id-redaction` → "when it lists the children of a folder (E4 getfacetentries, S4b), then the whole query string is dropped…" |
| Telemetry: operation `facet_values` for both kinds, the span counts the children | metrics → describe "the folder view (slice S4b)" (labels; one `retrieval ifinder` span) |
| Every tree answer matches S6a's `tree-*.json` in shape | tree → describe "the answer matches the S6a contract fixtures in shape" (`hasChildren` excepted, see below) |
| Gate parity: gate, limiter, JSON body, profile check as for terms | `ifinderBrowserRoutes.search` → describe "gate parity of E1, E2, E3 and E4" (`E4 folder` in `ROUTES`, and the 415 and profile-refusal `test.each(E4_KINDS)`) |
| A level over 256 code points → 400 `too_big`; 256 is sent | tree → "Given a level of 257 characters…"; unit → "Given levels that cannot be shown or sent back…" (iFinder's answer) |
| The stand-in answers what iFinder answers | unit → describe "the golden stand-in answers getfacetentries from the folder corpus" (`root.json`, `node.json`, `filtered.json` exactly) |

## What the iFinder source says (read-only checkout under `/workspace/ifinder`)

Paths below `ifinder/webapp/service/src/` unless a path says otherwise; `main`, 6.10.0-SNAPSHOT.

- **GET only, in the query string.** The internal servlet reads a body for `action` alone; every other
  parameter comes from the URL (`main/java/com/intrafind/ifinder/searchbar/api/internal/SearchbarInternalAPIServlet.java:99-107, 130-141`;
  `SearchbarServletRequest.java:33-80`). GET and POST share one handler (`:39`). So C25's "POST if iFinder
  accepts it" is answered: it does not help. S1a's URL-log fix (C5) is in place: `server/utils/httpConfig.js`
  `hostForLog`, used by the `createAgent` log lines.
- **The action** is `FacetsMoreAction` (`SearchbarInternalAPIServlet.java:57`;
  `searchbar/action/FacetsMoreAction.java:19-39`). An unknown action answers 400 `{ message: "Invalid action [x]!" }`
  (`SearchbarRequestType.java:21-29`, `ServletResponseUtil.java:34-54`); a refused user 403
  (`IllegalAccessError`, `SearchbarInternalAPIServlet.java:79-89`).
- **Parameters**: the facet from `sName`, the folder from `sPath`, filters from every parameter whose name
  starts with `sFilter` (`search/facets/FacetsConfiguration.java:51-97`; `tools/ParameterHelper.java:137-176`).
  `++`/`--` prefixes (`ParameterHelper.java:182-190, 241-249`), values in brackets split on U+001F
  (`:251-272`), escaping of the rest by iFinder (`:192-240, 1109-1137`). `sFilter` alone goes raw into the
  engine query (`FacetsConfiguration.java:292-301`), so it is never sent. The value `*` and a value in two
  pairs of quotes are read as patterns (`ParameterHelper.java:286-294, 345-361`). A geo field is read as a
  geo filter (`DataHandlerGeo.java:18-19, 49-51`).
- **Profile id** is Base64 (`Users.java:136-143`); `searchprofile.applications` as `getconfiguration`
  (`Users.java:99-134`).
- **The answer**: `{ results: [{ facetname, datepicker, expanded, hasMore, hasMonolingual, hierarchical,
  termSort, facets: [{ count, term }] }], systemData }` (`FacetHitsHandler.java:218-245`; `BasicResult`).
  `count` is a string (`:320-332`). A folder entry's `term` is its last level only (`:121-142, 334-343`;
  `test/…/FacetHitsHandlerTest.java:254-275`). Date facets follow as empty blocks (`:151-166`;
  `FacetHitsHandlerTest.java:315-333`). A level without children is `results: []` (`FacetHitsHandlerTest.java:213-219`).
  An active folder filter in the raw path gives `{ count: "", term: <full path> }` (`FacetHitsHandler.java:100-119`).
- **No paging.** iFinder asks for `maxcount + 1` values and slices to `maxcount` before `hasMore` could
  see the padding; `hasMore` is true only when the facet's own filter is active (`FacetHitsHandler.java:84-94, 261-276`;
  `FacetsConfiguration.java:149-151, 223-265`). `maxcount` defaults to -1 in `FacetConfig` and to 5000 in the
  admin UI (`FacetConfigController.java:55`); `getconfiguration` does not expose it (`SourcesHandler.java:105-141`).
- The searchbar builds the same request (`ifinder/webapp/searchbar/…/ifs-connector.ts:403, 496-531`;
  `FiltersState.ts:244-262`).

## Decisions taken in S4b

- **`value` is one level, not the full path.** The brief says "value = full path"; plan 4.3, backend.md E4
  and S6a's README (item 4) say `value` is one level and the client builds `[...node, value]`. The plan wins.
- **`hasChildren` is left out** (iFinder says nothing about children); it is `false` only at depth 32,
  where a deeper `node` is refused. S6a's `tree-*.json` hold `hasChildren`; the shape test excepts it.
- **`complete = dropped === 0 && items < limit`.** The plan's rule ("`false` when the level holds the
  profile's `maxcount` values or more") needs `maxcount`, which iHub cannot read.
- **`capabilities.tree` starts `true`.** S8 hides the folder facet while it is `false`; a `false` start would
  never call E4, so it could never become `true`.
- **Any of the three 502s hides the folder view for 10 minutes**, per base URL (at most 16, oldest dropped),
  cleared on a configuration reload.
- **Level length 256** (brief, C24), not 500 (plan and backend.md), checked at `/node/{j}` with `too_big`.
- **Left out of `sFilter<N>`** (answer `filtered: false`): date ranges (the plan; iFinder could express them,
  `isDateRangeFacet`), folder filters (threat P4), `*` alone, `""x""`, the geo field `georange`.
- **A prefix without `node`** on a folder facet keeps the top folders whose label starts with it (the S4a
  matcher on the answered level); with `node` it stays a 400.
- **Not sent**, though backend.md §1.9 lists them: `sSearchMode`, `start`, `termSort`.
- **Operation `facet_values`** for both kinds (the brief); `facet_entries` stays in the closed set unused.
- **Fixtures** in `server/tests/fixtures/ifinder/getfacetentries/` (one folder, no `<ver>/` level: nothing is
  recorded yet). `scripts/redact-ifinder-fixture.js` is left to S11.

## Known limitations and open points

- A profile `maxcount` below `limit` reads as `complete: true` although iFinder cut the level (tree →
  "Known limitation: …").
- One user's 403 hides the folder facet for every user of that installation for 10 minutes.
- The fixtures are derived from the source of `main`, not recorded from a released iFinder. S11 records
  one answer per supported version before each pilot and runs `iFinderFacetEntries.test.js` over it.
- `hasChildren` is never `true`: the client cannot tell a leaf before it opens it.
- Date range filters are left out of the folder counts (`filtered: false`), though iFinder could take them.
- `facet_entries` in `RETRIEVAL_OPERATIONS` (`server/telemetry/traces.js`) is never emitted; it is only the
  operation name of an `IFinderError` from this call.
