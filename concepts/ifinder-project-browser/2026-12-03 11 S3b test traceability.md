# S3b "E3 document search": test traceability

**Date:** 2026-12-03
**Slice:** S3b of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md) (section 5.2 S3b;
4.1–4.5 the E3 row, body, answer, errors and limits, 4.7 filter compilation, 4.8 telemetry, 6.3 privacy,
6.5 security) and [implementation/backend.md](implementation/backend.md) E3 and "Slice 3b".
**Branch:** `feat/ifinder-browser-s3b` (based on `feat/ifinder-browser-s2`, with
`feat/ifinder-browser-s3a` merged in).
**Follow-up round (same day):** the restore of a stored selection (`documentIds`), the S2 update
merged in again, the `INVALID_SORT` wording and the `has_more` note. See "Restore of a stored
selection" below.

This page says which test proves which acceptance line, which decisions the slice took and why,
what the iFinder source says, and how to continue. Read it before you change a file listed here.

## How to run

```bash
# Node 24. Seed contents/ first in a fresh worktree, as CI does:
node -e "import('./server/utils/setupUtils.js').then(m => m.performInitialSetup())"
npm run test:server -- ifinderBrowserRoutes.search
npm run test:server -- ifinderBrowser.search.metrics
npm run test:server -- ifinderBrowser.ssl-whitelist
npm run test:server -- ifinderBrowserSearch.unit
node --test server/tests/golden/surfaces/ifinderStandIn.test.js
npm run test:server -- ifinder          # every iFinder file, the earlier slices' included
```

## Where the code is

| What | File |
| --- | --- |
| E3 route, its swagger block, `queryPointerOf` | `server/routes/integrations/ifinderBrowser.js` |
| The search: body check, profile, cursor, project marks, the iFinder call, facets | `server/services/integrations/ifinder/browserSearch.js` `searchDocuments` |
| The restore: `_id:(…)` lookups of at most 50 ids, hits in the order sent | `server/services/integrations/ifinder/browserSearch.js` `restoreDocuments`, `restoreQuery` |
| The restore rules: the id list, which members a restore does not take | `server/validators/ifinderBrowserSchema.js` `ifinderRestoreIdsSchema`, `restoreConflicts`, `isRestoreBody` |
| `ihub.ifinder.search_kind` (`search`, `restore`) | `server/telemetry/metrics.js` `recordIFinderBrowserRequest`; passed by `runIFinderRequest` (`server/routes/integrations/ifinderRequest.js`) |
| The page cursor (`base64url({ v: 1, o, h })`, 32 hex digits of SHA-256) | `server/services/integrations/ifinder/searchCursor.js` |
| The hit view (`toHitView`, `fileTypeOf`) next to S3a's snippet segments | `server/services/integrations/ifinder/hitView.js` |
| The E3 body schema, page size limits, the `profileId` rule (S2's file folded in) | `server/validators/ifinderBrowserSchema.js` `ifinderSearchBodySchema` |
| "May this user use this project?" without an express request | `server/services/projects/projectAccess.js` `mayUseProject` |
| `INVALID_CURSOR` → outcome `invalid_request` | `server/services/integrations/ifinder/IFinderError.js` `outcomeOf` |
| Golden iFinder stand-in, now evaluating searches and `_id:(…)` lookups, with faults and https | `server/tests/golden/surfaces/ifinderStandIn.js` (`idsOfLookup`) |
| The index behind the contract fixtures | `server/tests/helpers/ifinderSearchCorpus.js` `contractCorpus`, `deepCorpus` |
| Contract fixtures (copied byte for byte from the S6a branch) | `tests/fixtures/ifinder-browser/search-page1.json`, `search-page2.json`, `search-empty.json` |

## Acceptance line → test

| Acceptance line | Test file → test (shortened) |
| --- | --- |
| Items, order and total are iFinder's answer | `ifinderBrowserRoutes.search` → "items, their order and total are the stand-in answer"; the three contract tests ("is search-page1.json", "is search-page2.json", "is search-empty.json") |
| Cursor of another search or another user → 400 `INVALID_CURSOR` | `ifinderBrowserRoutes.search` → "a cursor from search A … search B, by another user or tampered with"; `ifinderBrowserSearch.unit` → describe "searchCursor" |
| `limit: 500` → 50 items and a `nextCursor` | `ifinderBrowserRoutes.search` → "Given limit 500" |
| Past 1,000 hits → `truncated: true`, no `nextCursor` | `ifinderBrowserRoutes.search` → "1,200 hits … pages to the end"; "a cursor at 980 and limit 50"; "exactly 1,000 hits … not truncated" |
| A cursor → no facets, even with `facets: true` | `ifinderBrowserRoutes.search` → "Given a cursor, when the request says facets true" |
| Unknown facet → 400 `VALIDATION_FAILED`, `/filters/<i>/facet`, `UNKNOWN_FACET` | `ifinderBrowserRoutes.search` → "a filter on a facet the profile does not have" (equals `errors/validation-failed.json`); "several faults in one body … every issue at once" |
| `Vertrag (2024` → 400 `QUERY_SYNTAX` at `/q` | `ifinderBrowserRoutes.search` → "the query \"Vertrag (2024\"" (equals `errors/validation-query-syntax.json`); "a browse without query … points at /filters" |
| Unusable project → 404, no `inProject`; usable → `inProject.itemId`, whatever the profile | `ifinderBrowserRoutes.search` → describe "E3 inProject" |
| Client closes the socket → upstream aborted, `aborted`, no duration, no error log | `ifinderBrowserRoutes.search` → "the search in flight, when the client closes the connection" |
| Interactive timeout | `ifinderBrowserRoutes.search` → "holds the search beyond the interactive timeout … 504 TIMEOUT" |
| Whitelisted self-signed host works; another → 502 `UPSTREAM_ERROR`, `reason: tls` | `ifinderBrowser.ssl-whitelist` (real TLS handshake against the stand-in over https) |
| Hostile teaser HTML → text only, only `<em>` is a match | `ifinderBrowserRoutes.search` → "a teaser with script, img onerror, entities and nested tags" |
| Privacy sentinels in `q`, a filter value, a title, a project id | `ifinderBrowser.search.metrics` → describe "privacy"; `telemetry-span-id-redaction` → "when E3 searches", "when the browser search (E3) pages with facets" |
| Gate parity E1/E2/E3 (401, 404 not configured, 403 not granted, Origin 403, one limiter) | `ifinderBrowserRoutes.search` → describe "gate parity of E1, E2 and E3" |
| Metric labels, operation `search`, retrieval span | `ifinderBrowser.search.metrics` → "label sets", "retrieval spans" |
| Browse: empty `q` → `*`, newest first | `ifinderBrowserRoutes.search` → "Given an empty q" |
| Per-user ACL (iFinder searches as the caller) | `ifinderBrowserRoutes.search` → "a document only Ada may read" |
| `INVALID_SORT` as the fixture words it | `ifinderBrowserRoutes.search` → "a sort order the browser does not offer" (equals `errors/validation-invalid-sort.json`); `ifinderFilterCompiler` → "is refused with INVALID_SORT at /sort" |
| Response shape contract | Not possible: `scripts/check-response-shapes.js` crawls `GET` routes only (its header, lines 11 and 24) |

## What the iFinder source says (read-only checkout under `/workspace/ifinder`)

- The search is `POST /public-api/retrieval/api/v1/search-profiles/{profileId}/_search`
  (`ifinder/webapp/api/src/main/openapi/openapi.yaml:50-97`), paged with `from` and `size`, fields with
  `return_fields`, facets with `return_facets`, sort with `sort=field:asc|desc`, query log with
  `query_logging` (parameters `openapi.yaml:1607-1670`). The query and the filters go in the body.
- The answer (`SearchResult`, `openapi.yaml:1092`; `publicapi/SearchController.java:100-133`) has
  `metadata.total_hits`, `results[].document` (every field a list) with `results[].metadata.teasers`,
  and `facets.results[]` of `{ id, type, has_more, values: [{ value, count }] }`.
- The public API returns **TERMS facets only** (`SearchController.java:42-65`), and computes `has_more`
  as "more terms than the page size of the hits" (`facetTerms.size() > size`), not "more than the facet
  size". E3 passes `has_more` on as `hasMore`; with page size 20 and ten values it reads false even when
  there are more. S4b's E4 is where all values of a facet come from.
- The teaser fields are "not part of the public API" (`SearchController.java:185`); the highlight tags
  default to `<em>` (S3a's notes in `hitView.js`).
- A query iFinder cannot parse is a 400 `InvalidQuerySyntax` "The query or one of the filters could not
  be parsed" (`openapi.yaml:1781`). iHub never passes its text on.

## Decisions taken in S3b

- The cursor hash is plain SHA-256 over profile, query, filters, sort and user id, 32 hex digits, no key:
  `implementation/security.md` S-D8 says the cursor carries no authority (the search runs as the caller
  anyway). The S6a fixture README (decision 8) says HMAC with a key; the fixtures only need 32 hex
  digits, so they match either way.
- `truncated` is true on the page that reaches hit 1,000 while iFinder found more; the pages before say
  false.
- Facets: the profile's terms facets only (at most ten), in the profile's order, blocks without values
  left out, `selected` for the values of a non-excluding filter. Tree and date facets have no counts from
  the public API.
- The search asks iFinder only for the fields the hit view reads (`BROWSER_RETURN_FIELDS`), not the
  service's default list of 30.
- `documentIds` is implemented in the follow-up round; see "Restore of a stored selection".
- Problem texts of `UNKNOWN_FACET`, `FACET_KIND_MISMATCH`, `QUERY_SYNTAX`, `INVALID_CURSOR` and, since
  the follow-up round, `INVALID_SORT` ("Not a sort order of the browser.") match the S6a fixtures.
  The coordinator authorised changing the expected text in S3a's `ifinderFilterCompiler.test.js:699`.
- No `Cache-Control` on E3: the plan sets none, and a POST answer is not cached without one.

## Restore of a stored selection (`documentIds`)

Plan 4.2 (`2026-12-02 07 Implementation plan.md:166`), frontend.md "Restore" (lines 196-204) and
security C35 (`security.md:200`): the browser keeps a selection as ids and profiles only, and titles
come back only through E3 as the current user. The rules below are the coordinator's decisions of
the follow-up round.

| Rule | As built | Proving test |
| --- | --- | --- |
| 1–200 unique ids, each by the one document id rule; a bad or repeated id → 400 at `/documentIds/<i>`, every issue at once | `ifinderRestoreIdsSchema` (the rule of `utils/ifinderDocumentId.js`, as refs and E5 use it); none or more than 200 at `/documentIds` | `ifinderBrowserRoutes.search` → "Given 201 ids / no id / a quote, \"\|\|\", a control character and a repeated id"; `ifinderBrowserSearch.unit` → describe "the restore rules of E3" |
| With `documentIds`, a `q` with text, `filters`, `sort` or a `cursor` → 400, pointer at that member | `restoreConflicts`, item code `NOT_WITH_DOCUMENT_IDS` (new, next to S3a's filter codes; the S6a contract's `VALIDATION_ITEM_CODES` does not list it yet) | "documentIds with a q, filters, a sort and a cursor … all at once"; "documentIds with q / filters / cursor alone" |
| Harmless forms pass: `q` empty or blank, `filters: []` or `null`, `cursor: null`; `limit` and `facets` pass and are ignored | `restoreConflicts` | "the body S6a's client sends for a restore … each is accepted"; "120 ids … limit and facets are ignored" |
| iFinder is asked as the caller with `_id:("a" OR "b" …)`, at most 50 ids a call, one call after another, all under the request's signal | `restoreDocuments`, `restoreQuery` (`quotePhrase` of the filter compiler) | "3 stored ids … Ada can open 2" (the exact query); "120 ids … 3 lookups of at most 50 ids"; "holds the second lookup … 504 and the third lookup is never sent" |
| Answer `{ items, nextCursor: null, total, truncated: false, facets: null, profileId }`, items in the order sent, missing ids absent and never named | `restoreDocuments` | "3 stored ids … Ada can open 2"; "Rita restores them" (ACL) |
| `projectId` and `lang` apply: `inProject` as for a search, an unusable project 404 | `searchDocuments` → `projectDocuments` | "a usable projectId … inProject.itemId"; "a project the caller may not use, when Rita restores" |
| Telemetry: operation `search`, `ihub.ifinder.search_kind` `restore`; no id and no id count on any label or span | `recordIFinderBrowserRequest({ searchKind })`, new closed set `IFINDER_SEARCH_KINDS` | `ifinderBrowser.search.metrics` → describe "restore of a stored selection" (labels, three retrieval spans for 120 ids, sentinel document ids) |
| Stand-in answers `_id:(…)` under its per-user ACL | `idsOfLookup` in `ifinderStandIn.js` | `golden/surfaces/ifinderStandIn.test.js` → the two `_id:(…)` tests |

Notes for the next person:

- The S6a client (`client/src/api/endpoints/ifinderBrowser.js` `searchIFinderDocuments`) sends a
  restore as `{ q: '', documentIds, facets: false }`, plus `profileId`, `projectId` and `lang` when
  set. All of that is accepted. S6a's own notes (backend.md E3 "Decided in S6a", the fixture README
  item 9, `ifinder-browser-api-edges.test.jsx` "sends them as given (the server ignores them)") say
  the server *ignores* `q`, `filters` and `sort` on a restore; the server now refuses them instead.
  The client test only checks what the client sends, so it still passes; S6a's wording should follow.
- S6a's backend.md puts the pointer of `documentIds` + `cursor` at `/documentIds`; the server points
  at `/cursor`, the offending member, as for `q`, `filters` and `sort`.
- The lookups ask for no query logging (`queryLogging: false`), but `iFinderService.search` only
  leaves `query_logging` out for `false`, and iFinder logs by default when it is absent (iFinder
  `publicapi/SearchController.java:188`, `openapi.yaml:1676`). The title and existence checks of
  project items (`IFinderTier.js:587`, `IFinderCollectionWriter.js:352`) have the same gap, and
  `projects-ifinder-tier.test.js:569` pins the absent parameter. Fixing it means sending
  `query_logging=disable` in `iFinderService.search` and changing that test; not done here.

## Known limitations

- `hasMore` of a facet block is iFinder's `has_more`, which iFinder computes against the hit page
  size, not the facet size (iFinder `ifinder/webapp/app/src/main/java/com/intrafind/ifinder/publicapi/SearchController.java:42-65`),
  so S6c must not trust `hasMore` to decide whether to offer "show more"; E4 lists all values.

## Open points for the next slice

- The project loader looks for an admin project file named after the id asked for, and ConfigStore logs
  that path at debug when there is none (`server/services/config/ConfigStore.js:221`). This is true for
  every project route; `ifinderBrowser.search.metrics.test.js` names the one line it allows.
- `server/middleware/setup.js:418` also parses form bodies, so a form post reaches E3 with a valid body
  (`q` as text). The gate's Origin check refuses a cross-site form (tested); `security.md` T26 assumes a
  JSON-only parser.
- `tests/contract/response-shapes.json` cannot hold E3 until the crawl learns `POST` routes.
