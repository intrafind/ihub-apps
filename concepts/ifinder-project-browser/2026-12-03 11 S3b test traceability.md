# S3b "E3 document search": test traceability

**Date:** 2026-12-03
**Slice:** S3b of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md) (section 5.2 S3b;
4.1–4.5 the E3 row, body, answer, errors and limits, 4.7 filter compilation, 4.8 telemetry, 6.3 privacy,
6.5 security) and [implementation/backend.md](implementation/backend.md) E3 and "Slice 3b".
**Branch:** `feat/ifinder-browser-s3b` (based on `feat/ifinder-browser-s2`, with
`feat/ifinder-browser-s3a` merged in).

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
| The page cursor (`base64url({ v: 1, o, h })`, 32 hex digits of SHA-256) | `server/services/integrations/ifinder/searchCursor.js` |
| The hit view (`toHitView`, `fileTypeOf`) next to S3a's snippet segments | `server/services/integrations/ifinder/hitView.js` |
| The E3 body schema, page size limits, the `profileId` rule (S2's file folded in) | `server/validators/ifinderBrowserSchema.js` `ifinderSearchBodySchema` |
| "May this user use this project?" without an express request | `server/services/projects/projectAccess.js` `mayUseProject` |
| `INVALID_CURSOR` → outcome `invalid_request` | `server/services/integrations/ifinder/IFinderError.js` `outcomeOf` |
| Golden iFinder stand-in, now evaluating searches, with faults and https | `server/tests/golden/surfaces/ifinderStandIn.js` |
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
- `documentIds` (restore, S6a contract) is not implemented: S3a's schema has no E3 body; the strict body
  refuses it as an unknown member. It needs a plan decision first.
- Problem texts of `UNKNOWN_FACET`, `FACET_KIND_MISMATCH`, `QUERY_SYNTAX` and `INVALID_CURSOR` now match
  the S6a fixtures. `INVALID_SORT` keeps S3a's text without the final period, because
  `ifinderFilterCompiler.test.js:699` asserts it; the fixture `validation-invalid-sort.json` has the period.
- No `Cache-Control` on E3: the plan sets none, and a POST answer is not cached without one.

## Open points for the next slice

- The project loader looks for an admin project file named after the id asked for, and ConfigStore logs
  that path at debug when there is none (`server/services/config/ConfigStore.js:221`). This is true for
  every project route; `ifinderBrowser.search.metrics.test.js` names the one line it allows.
- `server/middleware/setup.js:418` also parses form bodies, so a form post reaches E3 with a valid body
  (`q` as text). The gate's Origin check refuses a cross-site form (tested); `security.md` T26 assumes a
  JSON-only parser.
- `tests/contract/response-shapes.json` cannot hold E3 until the crawl learns `POST` routes.
