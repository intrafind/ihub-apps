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
# Node 24. Seed contents/ first in a fresh worktree, as CI does:
node -e "import('./server/utils/setupUtils.js').then(m => m.performInitialSetup())"
npm run test:server -- ifinderBrowserRoutes.facets
npm run test:server -- ifinderBrowserFacets.unit
npm run test:server -- ifinderBrowser.facets.metrics
npm run test:server -- ifinderBrowser.facets.ssl-whitelist
npm run test:server -- ifinderBrowserRoutes.search   # the gate parity of E1–E4 lives here
npm run test:server -- telemetry-span-id-redaction
node --test server/tests/golden/surfaces/ifinderStandIn.test.js
npm run test:server -- ifinder          # every iFinder file, the earlier slices' included
```

## Where the code is

| What | File |
| --- | --- |
| E4 route, its swagger block, `facetQueryPointerOf` (`/q` or `/filters` for `QUERY_SYNTAX`) | `server/routes/integrations/ifinderBrowser.js` |
| The facet values: body check, profile, facet lookup, kind rules, the iFinder call, prefix, answer | `server/services/integrations/ifinder/browserFacets.js` `listFacetValues` |
| The prefix match and the limit | `browserFacets.js` `matchesPrefix`, `facetValuesLimit` |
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
- `complete = !has_more`, and a prefix does not change it: a matching value can lie beyond `size`.
- The prefix is matched on the label (what the user sees), not the raw value.
- `filtered` is always `true` for a terms facet (see the source notes).
- `getFacetValues` keeps its other callers' behaviour (progress and failure log on by default); the
  browser turns both off, and the info line names no facet for anyone.
- The S3b E3 tests' corpus changed: the one archive hit's `application` is `PDF` (no `ZIP`), and the
  filler documents take their applications from `facet-values.json`. E3's own fixtures still match.

## Known limitations and open points

- iHub asks for `limit` values even when a prefix is given, so a rare value that matches the prefix can
  be missing while `complete` is false. Asking for 1000 whenever a prefix is set would narrow this.
- "No iFinder call" for an unknown facet means no *facet* call: the profile listing and configuration
  are read (and cached), because the facet list comes from them.
- `iFinderService._normaliseFacets` turns a value-less entry into `(unknown)`; such a value would be
  offered as the text "(unknown)", and a filter on it would find nothing. Not seen in the iFinder source
  for terms facets.
- backend.md's E4 error table refuses `|`, `[`, `]`, `*`, `?` with `UNSUPPORTED_CHARACTERS` on E4 only;
  that is the internal API's (`sFilter`) concern and belongs to S4b's folder call. S4a sends filters
  through the public API, as E3 does, and applies E3's rules.
- `server/tests/client-api-contract.test.js` passes with S6a's `client/src/api/endpoints/ifinderBrowser.js`,
  but does **not** check its E4 call (nor E2): the checker reads only a path written inside the call,
  and S6a builds `const path = …` first. S6a needs an entry in `DYNAMIC_CALLS`
  (`scripts/check-client-api-contract.js`) or an inline path.
- `tests/contract/response-shapes.json` cannot hold E4 until the crawl learns `POST` routes.
