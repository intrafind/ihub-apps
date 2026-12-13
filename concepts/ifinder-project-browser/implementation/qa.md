# iFinder browser for projects: QA and verification plan

> **Superseded where it differs:** this note was merged into the [implementation plan](../2026-12-02%2007%20Implementation%20plan.md). Where they disagree, the plan wins (section 2.3); the points the review of PR #4099 found are corrected here too.

> **Decided after this note was written (2026-12-02, product owner; details in the plan):**
>
> - **No fixed share per document (plan O1, S10).** The "half of the context window" bound is dropped. Each turn
>   computes the room left (context window minus the answer reserve minus what the request already holds); a
>   document that does not fit is answered from iFinder passages (a search for the question filtered to its id).
>   Where this note mentions OQ-1, P1, `PER_DOCUMENT_CONTEXT_SHARE`, `DOC_CONTEXT_SHARE` or `cut: 'context'`, read
>   the plan instead.
> - **"Keep this search" is a secondary link in release 1 (plan O2).** The Q9 wording test runs with the pilots and
>   only decides whether it later becomes an equal choice; it does not gate GA.
> - **Revocation window is an admin setting (plan O8).** `accessCheckMaxAgeSeconds`, default 60, 0–600, stated in
>   the admin field and the data-protection doc.
> - **`getfacetentries` contract read from the iFinder source (plan 4.7).** Filters need `++`/`--`; iFinder escapes
>   values except U+001F; the free-text `sFilter` is never sent; GET only; S4b no longer waits for a recording.

**Date:** 2026-12-02
**Role:** Senior QA and automation engineer (Jest, node:test, Playwright, axe, contract fixtures)
**Input:** [README](../README.md) (§2, §3.2, §3.8, §4–§7) and the acceptance criteria of the six role documents.
**Output:** what testing and release need that the concept does not say, the test strategy per slice, the
definition of done, and the release exit criteria.

Two points are **not confirmed by the product owner** and are parameters in every test below, so a different
answer changes one constant, not the tests:

| Constant (proposed home: `server/tests/helpers/ifinderBrowserParams.js`, re-exported for client tests) | Current value | Open question |
| --- | --- | --- |
| `DOC_CONTEXT_SHARE = 0.5`, `CHARS_PER_TOKEN = 4` | a single document takes at most half of the model's context window | OQ-1 |
| `KEEP_SEARCH_AS_LINK = true` | "Keep this search" is a secondary link in the review step, not an equal choice | OQ-2 |
| `DEFAULT_READ_CHARS = 50_000` | D-3, decided | – |
| `INTERACTIVE_TIMEOUT_MS = 10_000` | my choice (below the 30 s tool timeout, §7 #7) | OQ-5 |
| `PARITY_TOP_N = 20` | PM S4 ("first 20 hits") | OQ-3 |

## 0. What exists today (test infrastructure, with evidence)

| Area | What is there | Evidence |
| --- | --- | --- |
| Server tests | `server/tests/**/*.test.js`, two runners in one script: jest ESM (`jest.unstable_mockModule` + dynamic import) and `node:test`; tiers `pr` / `nightly`, quarantine list | `scripts/run-server-tests.js:6-39, 67-80`; `server/jest.config.js:4-20` (`transform: {}`, node env); `package.json:85` (`test:server`) |
| Root jest | `tests/unit/server/**`, `tests/unit/client/**/*.test.jsx` (jsdom, babel, one React copy), `tests/integration/**` | `tests/config/jest.config.js:1-75`; `package.json:89-90, 108` |
| PR gate | `npm run test:quick` = lint config access + root unit + server pr tier + 3 scripts | `package.json:84`; `.github/workflows/unit-tests.yml:45,71` |
| iFinder stand-in | Real loopback HTTP server answering `getconfiguration`, public `_search`, `docs/{id}` from a synthetic result set; records each request with bearer claims and signature check | `server/tests/golden/surfaces/ifinderStandIn.js:4-24, 137-204, 215-272`; data `tests/fixtures/stellungnahmen/ifinder/result-set.json` |
| What the stand-in does **not** do | no `facets` (`facets: null`, :176), no teasers (`teasers: []`, :68), no filters/sort, one profile only (404 for others, :160-162), no `getfacetentries` (any other action → 400, :140-141), no error/latency injection; sends `default`, not `isDefault` (:151) | same file |
| Stand-in users | the law-consultation golden only | `server/tests/golden/surfaces/legacyWorkflow.js:90, 839`; pinned by `ifinderStandIn.test.js` |
| Other iFinder fakes | `mockIFinder.js` (Smart Collections v1 + retrieval by id, HTTP/HTTPS, fault injection); `installedIFinder.js` (stub `integrations.json`) | `server/tests/helpers/mockIFinder.js:4-29`; `server/tests/helpers/installedIFinder.js:36-49` |
| iFinder tests today | service hit shape, discovery, documentId, token provider, admin search-profiles route, route/feature-gate errors, smart-collection tier (stubs, writes) | `server/tests/iFinderService.searchHits.test.js`, `admin-ifinder-search-profiles.test.js:40`, `ifinderRoutesAndFeatureGateErrors.test.js`, `projects-ifinder-{tier,stubs,writes}.test.js` |
| Client picker tests | `IFinderDocumentPicker` (5 tests: double Enter, name follows doc, profile choice, default profile) | `tests/unit/client/project-item-pickers.test.jsx:389-551` |
| Telemetry tests | in-memory span exporter, attribute filter drops ids/groups/error text, `error.type` only, stop ≠ error; metrics label allow-list | `server/tests/telemetry-privacy.test.js:110-245`; `telemetry-metrics.test.js:61`; `server/telemetry/metrics.js:47-107`; `withRetrievalSpan` `server/telemetry/traces.js:391-402`; mock `server/tests/helpers/metricsMock.js` |
| Log assertions | `jest.spyOn(logger, 'info')` pattern | `server/tests/RegistryService.integrationItems.test.js:168-169` |
| Migrations | defaults must equal the state after all migrations; last is V273 | `server/tests/migrations-defaults-current.test.js:4-16`; `server/migrations/V273__user_apps_projects_on.js` |
| Known routes | textual sync of `KNOWN_ROUTES` and `index.html` | `tests/unit/client/known-routes-sync.test.jsx` (not touched: no new route, README §3.3) |
| Playwright | one config, 7 projects incl. Pixel 5 / iPhone 12; `webServer` = `tests/config/e2e-server.mjs` on a fresh `contents-e2e/` with an LLM stub; **no iFinder** in the seed | `tests/config/playwright.config.js:38-94`; `tests/config/e2e-server.mjs`; `tests/config/e2e-contents.mjs:19-25` |
| E2E login | `POST /api/auth/local/login` `admin` / `password123` (env-overridable), cookies reused | `tests/e2e/accessibility.spec.js:283-300` |
| a11y | axe with WCAG 2.2 A/AA tags, critical+serious only, `KNOWN_VIOLATIONS` ratchet, a user project page scan | `tests/e2e/accessibility.spec.js:31-41, 98-104, 320, 450-480`; lint ratchet `scripts/check-a11y-diff.js` |
| CI on PR | unit (`test:quick`), integration, a11y (lint ratchet + `test:a11y` chromium), route crawl, response shapes, authz + injection suites, e2e gate = agents `@gate` + **`tests/e2e/chat.spec.js` only**; the full `tests/e2e` runs **nightly** | `.github/workflows/e2e.yml:6-13, 118`; `nightly.yml:181`; `accessibility.yml:52,84`; `security.yml:164,199`; `response-shapes.yml:54` |
| Contracts | GET response-shape snapshot (keys/types, 3 deep, no POST); authz route-coverage forces every parametrised route into a matrix | `scripts/check-response-shapes.js:4-27`, `tests/contract/response-shapes.json:6403-6430`; `tests/security/authz/route-coverage.spec.js:4-12` |
| Load | Node harness with scenarios and a paced stub; no iFinder scenario | `tests/load/README.md`, `tests/load/scenarios/*.mjs`, `tests/load/stub/server.mjs` |

## 1. Gap analysis

### 1.1 Concept claims that are wrong or incomplete against the code

| # | Concept says | Code says | Consequence for QA |
| --- | --- | --- | --- |
| C1 | F7: queries are logged at `iFinderService.js:215-220` | Also at **error** level with the query on every failed search, plus the raw upstream body: `iFinderService.js:310-315`; the thrown message embeds the upstream body (`:316`), `_handleError` wraps it (`:1560`), and `errorResponse.js:255-262` can surface a "showable" message as `detail`. `emitToolProgress(chatId, {message: query, data:{query}})` (`:223-227`) sends it on the progress channel too. | The privacy test must cover error paths, problem `detail` and progress events, not just the info log. |
| C2 | F3: "iFinder sends `isDefault`" | Only the Engineering doc's reading of iFinder source; the Engineering doc itself says "needs to be checked against a live response" (Eng §1.2). The stand-in sends `default` (`ifinderStandIn.js:151`), i.e. our test data encodes iHub's assumption, not iFinder's behaviour. | No fix without a recording. Parser must accept both keys; recordings decide the test default. |
| C3 | §3.2 parity "same hits in the same order" | iHub searches the **public** retrieval API with `QueryStringQuery` (`iFinderService.js:276-306`); the searchbar uses the **internal** API (`sSearchMode=multiword`, README §3.8). Different endpoints, possibly different query parsing, default operator, boosting and profile filter application. | Parity is not given by construction; it is the riskiest acceptance item and needs the harness in §2.4 early (slice 3, not at the end). |
| C4 | §3.8 filters as `sFilterN=field\|[value]`, `--` excludes | `_search` uses public `filters[].query` (`iFinderService.js:277-287`). Two filter compilers. | Test: folder child counts from `getfacetentries` equal `total` of `_search` with that folder as filter, for the same query and filters. |
| C5 | Routes: §5 `POST …/_search`; §11.5 `POST /api/integrations/ifinder/documents/_search` | Paths differ inside the concept. | Pin the final paths before slice 3; tests below use §11.5. |
| C6 | Slices 8–10 | Eng §4 still has `complete:false`, "Browse mode", slice 9 = "add from answer sources", slice 10 = ACL; PM D4 says 200,000 chars; PM S9 says "Save this search instead". README supersedes all. | Acceptance criteria are taken from the README; role docs only where the README is silent. |
| C7 | "e2e against the iFinder stand-in" (Eng slice 6) | The e2e seed has no iFinder (`e2e-contents.mjs`), and a new `tests/e2e/*.spec.js` would run **only nightly** (`e2e.yml:118` runs `chat.spec.js` only). | Add an e2e iFinder stub and a PR job (see §2.3 slice 6). |
| C8 | F6 picker lacks the integration grant | Confirmed: `projectItemRoutes.js:509` gate = feature + `authenticatedOnly`; cloud picker filters by grant (`:676-684`); chat file path checks `mayUseIntegration` (`fileSources.js:167`). | Authz test per route with an ungranted user. |
| C9 | No error codes named | `shared/apiErrors.js` has `BAD_REQUEST`, `FORBIDDEN`, `TIMEOUT`, `UPSTREAM_ERROR`, `RATE_LIMITED`, `INVALID_CURSOR`, `SERVICE_UNAVAILABLE`; no query-syntax code. | Decide codes (my proposal §4, D-QA-3); contract fixtures assert them. |
| C10 | Reading length "one default" | Refs may carry `maxLength` per item (`linkKinds.js:120, 142`, ≤ 1,000,000); today's client does not set it, migrated sources may. `documentId` max is 500 (`:118`). | Test precedence: stored item `maxLength` vs integration default vs half-context cap. |

### 1.2 Testable acceptance criteria missing or vague

| # | Gap | What I propose (to confirm) |
| --- | --- | --- |
| G1 | **Parity definition.** "Same hits, order, count" has no tolerance, no query set, no definition of facet parity. | See §2.4: compare ids of the first `PARITY_TOP_N` in order, `total`, and per facet the top 10 `(value,count)`; ties by equal score may swap; totals above iFinder's exact-count threshold compare as "≥ threshold". Pass = 28 of 30 corpus queries exact, the rest explained. |
| G2 | **Query corpus** does not exist. | 10 queries per profile, 3 profiles per pilot (30 per pilot, plan 6.4), in classes: single word, phrase, `AND/OR/NOT`, wildcard, umlaut/ß, field query (`title:`), date range, empty (`*`), syntax error, 0 hits, > 10,000 hits, folder only (no query), each with 0/1/2 filters. Stored anonymised at the pilot, never in the repo (queries can be sensitive). A synthetic twin of the 30 classes goes into the stand-in result set. |
| G3 | **Performance budgets** are alerts (PM "p95 > 1.5 s", Eng "p95 > 2 s"), not acceptance. | §2.8 budgets, measured twice: iHub overhead against the stand-in (CI-able), end-to-end at a pilot. |
| G4 | **a11y** is "WCAG 2.2 AA" plus a keyboard table. | Checklist A1–A16 in §2.7, each tied to a test. |
| G5 | "Room left shown live", "token estimate" | Which number, rounded how, when it refreshes: assert the server value is rendered verbatim (server decides). |
| G6 | Partial failure of batch add | Response per document is specified (`skipped[{documentId, code}]`); the **codes** are not. Fix the closed set: `ALREADY_MEMBER`, `QUOTA`, `NOT_FOUND`, `FORBIDDEN`, `INVALID_REF`. |
| G7 | Interactive timeout | Not specified ("shorter than 30 s"). `INTERACTIVE_TIMEOUT_MS` = 10 s, then `TIMEOUT` problem. |
| G8 | Rate limit on `_search` | Number not specified. Parameter; test only that it exists, returns 429 problem+json, is per user. |
| G9 | "Facets only on page 1" (§7 #7) | Make it a rule: requests with a `cursor` do not ask iFinder for facets (assert via stand-in request log). |
| G10 | Undo after add (flow diagram) | No API. Undo = delete of the returned item ids; test that it removes exactly those and only when still present. |
| G11 | Selection persistence ("sessionStorage per project") | Size cap and clearing after add unspecified: clear on successful add, keep on partial failure. |
| G12 | Supported iFinder versions | 6.8 (pre-mortem), 6.9, 6.10 named; no list. Needed for recordings (§2.2). |
| G13 | Data-protection doc and release note "list every logging change" | Needs a checklist item at release (§3.2). |
| G14 | Shared project "model gets a count, not names" | No format. Assert: the prompt context contains no title, no `documentId`, and the count. |

### 1.3 Test data and stand-ins needed

1. **Recordings** of the internal API (`getconfiguration`, `getfacetentries`) and public `_search` with facets and teasers, per supported iFinder version (§2.2).
2. **A browser result set** `tests/fixtures/ifinder/browser/result-set.json`: ~120 synthetic documents over 3 profiles, a 4-level `navigationTree` with one folder of 1,200 children (pagination of `getfacetentries`) and one tiny folder beside a busy one (pre-mortem #8), umlauts, `\u001F`, titles with `<script>`, `"`, `)`, `OR`, and a doc only one test principal may see (ACL). Kept separate from the law-consultation set so its goldens do not move.
3. **Stand-in extension** (§2.2): new actions, facets, filters, sort, teasers, ACL per principal, fault and latency injection.
4. **E2E stub** `tests/config/e2e-ifinder-stub.mjs` that starts the stand-in for the e2e server and seeds an iFinder installation with a JWT key pair (as `e2e-llm-stub.mjs` does for the model).
5. **Load stub**: the same `answer()` behind `tests/load/stub/server.mjs` with configurable latency per action.

## 2. Test strategy

### 2.1 Pyramid (approximate counts)

| Layer | Runner, location | Count | On PR |
| --- | --- | --- | --- |
| Server unit (parsers, filter compiler, error mapping, cursor, redaction, reading length) | `server/tests/*.test.js` (node:test for pure functions, jest ESM where mocking modules) | ~150 | yes (`test:server`) |
| Contract (recordings → parser; stand-in ↔ recordings; error fixtures) | `server/tests/ifinder-recordings.contract.test.js`, `ifinderStandIn.test.js` | ~40 | yes |
| Server route/integration (supertest + real stand-in on loopback) | `server/tests/ifinder-browser-*.test.js` | ~60 | yes |
| Privacy and telemetry | `server/tests/ifinder-browser-privacy.test.js`, `telemetry-ifinder-browser.test.js` | ~20 | yes |
| Client unit (RTL, jsdom) | `tests/unit/client/ifinder-browser-*.test.jsx` | ~90 | yes (`test:unit`) |
| Security suites (authz matrix, injection) | `tests/security/authz/resources.js` entries, `tests/security/injection/ifinder-filters.spec.js` | ~15 | yes (`security.yml`) |
| E2E (Playwright, chromium on PR, all projects nightly) | `tests/e2e/ifinder-browser.spec.js`, `ifinder-browser-subpath.spec.js` | ~20 | yes, new job |
| a11y (axe + keyboard scripts) | `tests/e2e/accessibility.spec.js` new describe | ~8 scans, ~6 keyboard scripts | yes (`accessibility.yml`) |
| Parity harness | `scripts/ifinder-parity.mjs`, run at pilots | 30 queries × ≥ 2 pilots | no (release gate) |
| Load | `tests/load/scenarios/ifinderBrowse.mjs` + profile | 1 scenario, 3 profiles | no (pre-release, nightly-able) |
| Manual | charters §2.10, screen readers | 7 charters, 2 SR × 2 browsers | no (release gate) |

### 2.2 Recordings and contract fixtures

**Layout:** `tests/fixtures/ifinder/recordings/<ifinderVersion>/<call>.<variant>.json` plus
`manifest.json` per version: `{ ifinderVersion, recordedAt, recordedBy (role, not name), source:
"reference-install"|"pilot-<letter>", anonymiser: "<version>", files: {name: sha256} }`.

| Call | Variants per version |
| --- | --- |
| `getconfiguration` | default user; user with one profile; legacy `_facet.*` names; profile with no hierarchical facet; with `translations` de/en; 403 (no `fi_ifinder_allow`) |
| `getfacetentries` | root, level 2, level 4, empty node, > 1 page (`start`), with `sSearchTerm`, with include and exclude `sFilterN`, unknown node, 403 |
| public `_search` | `*` newest first with facets; query with teasers (HTML `<em>`); filters; `from` page 2; 0 hits; > 10,000 hits; sort by date |
| errors | 400 bad query (`Vertrag (2024`), 403 profile not allowed, 404 unknown profile, 500, timeout (recorded as a delay note, replayed by the stand-in), HTML error page from a proxy |

**Who and from where.** Reference recordings: the iFinder Search/Apps team on reference installs of every
supported version (OQ-4: proposed 6.9, 6.10, current 6.11; 6.8 only if supported), with a test user, so no
anonymising is needed beyond hostnames and tokens. Pilot recordings: the pilot's iFinder admin, guided by
iHub support, with `scripts/ifinder-record.mjs` (new) that calls the four endpoints as a named user via
iHub's own token path (`ihubSigned` / token exchange), so the recording shows what iHub sees, not the browser.

**Anonymisation** (`scripts/ifinder-anonymise.mjs`, run on the customer's machine before anything leaves):
keyed HMAC pseudonyms for every string value except keys, facet field names, enum-like values
(`application.keyword` values, MIME types) and numbers; path segments pseudonymised per segment so
`\u001F` structure and depth stay; Base64 profile ids decoded, pseudonymised, re-encoded; titles, teasers,
names, emails, URLs, hostnames replaced with same-length placeholders keeping `<em>` tags; tokens, cookies,
`Authorization`, `Set-Cookie` dropped; a final scan rejects the file if any value matches an email, a URL
host of the source, or an entry of a customer-supplied deny list. The key never leaves the customer.

**How tests fail on drift:**
1. `server/tests/ifinder-recordings.contract.test.js`: every recording parses with the production parsers
   (`parseSearchProfiles`, new `parseFacetConfig`, `parseFacetEntries`, hit mapper) in **strict mode**:
   an unknown top-level key or a missing used key fails with the file and path. Assertions: profile ids,
   default profile (from `isDefault` or `default`, C2), facet kinds `terms|tree|date`, labels per language,
   child counts integers, `complete` true.
2. **Shape snapshot** per version (`tests/contract/ifinder-shapes.json`, keys and types 3 deep, as
   `check-response-shapes.js` does): adding a new version's recordings shows the diff in the PR.
3. **Stand-in vs recordings**: `ifinderStandIn.test.js` asserts that the stand-in's synthetic answers have
   the same shape as the newest recording, so the stand-in cannot drift from iFinder silently.
4. **Runtime:** a counter `ihub.ifinder.config.parse{outcome ∈ ok|fallback|unknown_shape}` and the admin
   "Test" button reporting "facets: from iFinder | fallback", so production drift is visible.
5. **Optional live check** `npm run check:ifinder-shapes -- --base-url … ` (manual / staging nightly with a
   service account) compares a live response with the newest recording.

**Stand-in extension** (`server/tests/golden/surfaces/ifinderStandIn.js`, all additive, options default to
today's behaviour so `legacyWorkflow` goldens do not change): `action=getfacetentries` (children of
`sPath` split on `\u001F`, counts under `sSearchTerm` and `sFilterN`, `--` exclusion, `start` paging);
several profiles; `return_facets` → computed facet blocks; `filters[].query` for `field:"value"` and date
ranges; `sort`; teasers with `<em>`; per-principal ACL from the JWT `sub`; `faults: {[call]: {status,
delayMs, body}}`; `defaultKey: 'isDefault'|'default'` (switch the default once recordings confirm C2; if a
golden changes, it goes through `server/tests/golden/differences.json`, `docs/run-testing.md` "The difference
list"). A `replay` option answers verbatim from a recordings directory.

### 2.3 Tests per slice

Naming: server `server/tests/<area>.test.js`, client `tests/unit/client/<area>.test.jsx`, e2e
`tests/e2e/<area>.spec.js`. Test names are sentences, as in the existing suites.

**Slice 1 – Hardening** (`ifinder-picker-hardening.test.js`, jest ESM + supertest)
- `a user whose groups may not use iFinder gets 403 FORBIDDEN on every iFinder picker route` (table over all routes)
- `a user whose groups may not use iFinder cannot add ifinder-document or ifinder-query items` (`POST /api/projects/{id}/items`)
- `no log line, at any level, carries the query` (search ok, search 400, search 500, timeout; spy on all logger levels; canary §2.5)
- `the progress event of a picker search carries no query text` (C1)
- `getconfiguration with isDefault=true marks that profile as default` / `… with default=true still works` / `… with neither marks the first`
- `upstream 400 maps to 400 problem+json code INVALID_QUERY`; `403 → 403 FORBIDDEN`; `404 profile → 404 NOT_FOUND`; `timeout → 504 TIMEOUT`; `5xx/HTML → 502 UPSTREAM_ERROR`; `detail` contains neither the query nor upstream body
- `the chat iFinder tool still reports a failed search to the model` (regression, tool path through `_handleError`)
- `a client that goes away aborts the upstream call` (stand-in `delayMs`, close the socket, assert the stand-in saw the abort and no late write)
- `documentId of 1024 characters is accepted, 1025 is 400 with errors[]`
- Client: `project-item-pickers.test.jsx` keeps passing until slice 6 replaces it.

**Slice 2 – Profile config** (`ifinder-profile-config.test.js`, node:test; `ifinder-recordings.contract.test.js`)
- `every recorded getconfiguration parses: kinds, labels, sort options` (per version)
- `legacy _facet.* names fall back to the standard facet set, source=fallback`
- `403 on getconfiguration answers fallback facets, not an error`
- `labels follow the request language, missing translation falls back to en, then to the field name`
- `GET /api/integrations/ifinder/profiles answers {items, defaultProfile, fixed, hint, capabilities}`; `GET …/profiles/{profileId}` answers 404 for a profile outside the allow-list and sends nothing upstream (stand-in log empty)
- `ETag/If-None-Match answers 304` (if adopted)
- `response-shapes.json` updated for the new GET routes; old `/api/projects/pickers/ifinder/*` rows removed (D-10, our client is the only caller)

**Slice 3 – `_search`** (`ifinder-browser-search.test.js`, `ifinder-filter-compiler.test.js`)
- Filter compiler (pure, ~40 table rows): quotes, backslash, `)`, `OR`, `*`, `?`, `:`, `/`, `\u001F`, empty value, 1,000-char value, date range open both ends, exclusion; `a value never changes the field or adds a clause`
- `a filter on a facet the profile does not have is 400 with errors[]`; `more than 20 filters is 400`
- `cursor is opaque and bound to user, profile, query, filters and sort; tampered or foreign → 400 INVALID_CURSOR`
- `page 2 does not ask iFinder for facets` (G9)
- `teaser HTML becomes text segments with highlight marks; <script>, attributes and entities never reach the client`
- `inProject marks only for a project the caller may read; otherwise 403 and no marks` (membership oracle)
- `rate limit answers 429 RATE_LIMITED problem+json per user`
- `the request iFinder gets equals the recorded searchbar request for the same query` (golden of the stand-in request log, one per corpus class)
- Telemetry (`telemetry-ifinder-browser.test.js`): `picker requests and duration carry only operation and outcome from the closed set`; `the retrieval span has ihub.retrieval.operation and ihub.result.count, error.type on failure, no message`; `an aborted search is ihub.aborted, not an error`

**Slice 4 – Facet values and folder children** (`ifinder-browser-facets.test.js`)
- `node ["Wiki","PSO"] becomes sPath=Wiki%1FPSO and profileId in Base64 of the profile id` (incl. non-ASCII id)
- `children carry value, label, count and complete=true`; `a folder of 1,200 children pages with start until done`
- `the small folder beside a busy one is listed` (pre-mortem #8)
- `the current query and filters are sent as sSearchTerm and sFilterN, exclusions with --`
- `child count equals _search total with that folder as filter` (C4, against the stand-in; at the pilot via the parity harness)
- `getfacetentries 403 or unknown action hides the folder facet (capabilities.tree=false), other facets work`
- `the call honours ssl.domainWhitelist`: whitelisted self-signed host succeeds, non-whitelisted fails (pattern `detectorClient.ssl-whitelist.test.js`, cert from `helpers/selfSignedCertificate.js`)

**Slice 5 – Batch add** (`projects-batch-add.test.js`)
- `201 + Location with {items, added, alreadyMember, skipped}`; `200 when nothing new was added`
- `dedupe against the project and inside the batch, by documentId`
- `room for 6, batch of 13: 6 added, 7 skipped with QUOTA`, order = selection order
- `> 200 items is 400`; `one repository mutate, one audit line` (lock spy, audit spy)
- `a saved search counts as its maxResults against items per project` (D-4)
- `admin route behaves the same`; `smart-collection projects keep their response shape` (regression, `projects-ifinder-writes.test.js`)
- `two concurrent batches never exceed the limit` (two parallel requests)
- metric `ihub.projects.items.linked` outcomes

**Slice 6 – Browser UI** (`tests/unit/client/ifinder-browser-*.test.jsx`, e2e)
- Hooks: `useIFinderSearch aborts the previous request and ignores a late answer`; `keeps old results visible while loading`; `useSelection survives page, query and profile changes, clears after a full add, keeps on partial failure`
- Components: profile shown as text with a lock when fixed (S2); switching profile clears filters, keeps selection, announces it (S3); chips add/remove restore results (S5); "In project" disabled (S8); rows beyond room disabled with visible text (S9); "Load 20 more" moves focus to row 21 and announces "Showing 21–40 of 143"; review shows server room/duplicates/size verbatim; "Keep this search" rendered as a link when `KEEP_SEARCH_AS_LINK` (OQ-2); partial failure keeps the overlay open with reasons and "Retry failed"; fast path Ctrl/Cmd+Enter with 1–3 and no warnings
- Empty/error states: iFinder unavailable, no profiles, limit reached, no results, `INVALID_QUERY` shows `detail` near the field
- i18n: `every new key exists in en and de` (extend the existing key check)
- E2E `tests/e2e/ifinder-browser.spec.js` (stub from §1.3): S1 open in default profile newest first; S7 collect 8 + 5 across queries; S10 add 13 in one request (assert one `POST /items`); scenario 1 of the user doc (folder › PDF › select all › add ≤ 6 clicks, count the clicks); Undo; a cold reload at `/projects/{id}` and at the subpath (`ifinder-browser-subpath.spec.js` with `playwright.subpath.config.js`)
- CI: add a step to `e2e.yml` gate (after the chat spec) running both specs on chromium, or a spec-map entry; otherwise they only run nightly (C7)

**Slice 7 – Saved search with filters** (`projects-ifinder-query-filters.test.js`)
- `ref with filters (≤ 20) and sort validates; old refs without them still read`
- `the handler compiles filters exactly like _search` (same compiler; compare stand-in request bodies)
- `review shows live total, uses best N, top 5`; `refresh refetches the count`
- `an empty-query dynamic ifinder-query item still works` (regression, Admin doc 228)
- `a stored profile the reader may not use is never sent to iFinder; the item says "search profile not available to you"` (stand-in log has no request)
- Rollback: `an older server rejects a ref with filters` is **expected** (`.strict()`): document in release notes, test that the current server reads both

**Slice 8 – Folder tree UI** (`tests/unit/client/ifinder-tree.test.jsx`, e2e)
- ARIA tree: `role=tree/treeitem`, `aria-expanded`, `aria-level`, `aria-setsize/posinset`; → expands (loads once), ← collapses or goes to parent, Enter selects as filter, Home/End
- `expanding shows a busy state and announces the number of children`; `a failed expand says so in the node and keeps the tree usable`
- `folder works with and without a query`; chip "Folder: A › B" removable

**Slice 9 – Rights in shared projects** (`projects-shared-redaction.test.js`)
- Principals: owner (sees all), member A (cannot open D3), member B (no iFinder grant)
- `A sees "1 document you cannot open" and not D3's title, in item list, API and export`
- `the prompt context for A contains the count and no title or documentId of D3` (G14)
- `B sees iFinder items as not available, no titles`; `owner unchanged`
- `share dialog and review show the fixed notice` (client)
- `the probe uses A's token, not the owner's` (stand-in bearer `sub`)
- Authz suite: entries in `tests/security/authz/resources.js` for every new parametrised route; `route-coverage.spec.js` fails otherwise

**Slice 10 – Reading length** (`ifinder-reading-length.test.js`, `migration-v274.test.js`)
- `default 50,000 characters for project documents, saved-search hits and the chat tool`
- `a document is cut at min(setting, tool maxLength, item maxLength, DOC_CONTEXT_SHARE × contextWindow × CHARS_PER_TOKEN)` (table: 8k, 32k, 128k, 1M models; C10 precedence)
- `a cut document is marked on its item and in the answer`
- `a project above loadAllMaxTokens is searched, not read whole` (regression: 5 × 50k chars now crosses 50,000 tokens; assert the user-visible notice)
- No numbered migration (plan K5): `maxDocumentChars` ships in iFinder definition release 1.3.0 in `server/defaults/integration-definitions/com.intrafind__ifinder/integration.json`; an installation at 1.2.0 is stamped 1.3.0 at start without error and reads the default when unset; a custom value is kept
- Admin UI: field validation (min/max), en/de labels

### 2.4 Parity harness (§3.2 acceptance test)

**Script** `scripts/ifinder-parity.mjs` (Node, no deps, runs at the pilot):
- Inputs: iHub base URL + a session cookie of user U; iFinder base URL + the searchbar session of the same
  U (cookie from the browser, or a token from `ifinder-record.mjs`); profile; corpus file (local, never
  committed); `--top 20`.
- Per query: call iHub `POST /api/integrations/ifinder/documents/_search` and the searchbar's internal search
  (the exact request copied from a HAR of the searchbar, OQ-6); run A-B-A (iHub, searchbar, iHub) to detect
  index changes between calls.
- Compares: ids of the top N in order; `total`; per facet top 10 `(value, count)`; folder children of the root
  and one level down. Ties: two ids may swap only if the searchbar reports equal scores (if it reports none,
  any swap is a fail and is explained by hand).
- Output: `parity-report.json` and `.md` with query **hashes** (HMAC), class, verdict and the first diff;
  query text stays in the local corpus file only.
- Pass (plan 6.4): per pilot 3 profiles × 10 queries; ≥ 28/30 exact and ≥ 9/10 per profile, every diff explained (e.g. index changed, known iFinder difference) and
  signed off by the product owner. Two pilots, three profiles each, one of them with a hierarchical facet.

**Manual fallback** (no internal API access): two testers, side by side, the full 30-query corpus with the same pass mark, screenshot
pairs of hit list, count and facets into a checklist; the empty template may live in the repository, but filled checklists and screenshots stay at the pilot customer (they show titles and metadata) and only the verdict per query hash is shared; nothing from a pilot is committed.

**In CI** (E3 of §11.7): the stand-in cannot prove parity; it proves that iHub sends the same request
semantics the recordings show (golden of the request log) and maps the recorded answer correctly.

### 2.5 Privacy tests (principle 7, F7, C1)

Canary: a unique query `ihubcanary-<random>` and filter value `ihubcanaryfilter-<random>`, profile id and a
document title canary. One test file `server/tests/ifinder-browser-privacy.test.js` drives every new route
(search ok/400/500/timeout, facets, folder, batch add, saved search create/read, chat tool search) with:
- logger: spy on every level and on the winston transport, serialise all metadata;
- spans: `InMemorySpanExporter` as in `telemetry-privacy.test.js`, serialise name + attributes + events;
- metrics: `metricsMock` recorder, all label values;
- audit: spy on `logAudit`; progress: spy on `emitToolProgress` / action tracker;
- problem bodies: response `detail`.
Assert no canary anywhere, and that metric label keys ⊂ `ALLOWED_METRIC_LABELS`. Nightly e2e: after the
e2e flow, grep the e2e server log and `contents-e2e/` (excluding project data) for the canary.

### 2.6 Security tests

| Area | Test |
| --- | --- |
| Authz on every route | anonymous 401, ungranted 403, feature off 404, other user's `projectId` (for `inProject`, batch add) 403/404; table-driven in each route test plus `tests/security/authz/resources.js` |
| Integration grant | slice 1 tests; `mayUseIntegration` also on item kinds `ifinder-document`/`ifinder-query` |
| Profile allow-list | a profile not allowed is never sent upstream (stand-in log), on search, facets, folder, saved search, read |
| Title redaction | slice 9; plus export and chat share of a shared project |
| Injection in filters | compiler table; `tests/security/injection/ifinder-filters.spec.js`: hostile values via the UI chips and via the API; facet id not in profile → 400 |
| Snippets/labels XSS | `<script>`, `<img onerror>`, `javascript:` in title, teaser, facet label, folder name: rendered as text (RTL + e2e) |
| Cursor | tampered, other user's, expired → `INVALID_CURSOR` |
| SSL whitelist | slice 4 test for `getfacetentries`; `getconfiguration` already through `httpFetch` |
| Resource abuse | `limit` > max is 400; batch > 200 is 400; rate limit 429 |

### 2.7 Accessibility (checkable items)

| # | Requirement | Check |
| --- | --- | --- |
| A1 | Dialog, review, preview: no critical/serious axe violations, light and dark | `accessibility.spec.js` new describe "the iFinder browser", 6 states (results, facets open, tree open, preview, review, error) |
| A2 | Result list `role=listbox`, `aria-multiselectable`, one tab stop, roving focus | RTL + keyboard script |
| A3 | ↑/↓/Home/End/Space/Shift+↑↓/Ctrl+A/Enter/PageDown as UX §4.8 | Playwright keyboard script |
| A4 | Options contain no focusable children | axe `nested-interactive` + DOM assertion |
| A5 | Folder tree is an ARIA tree with →/←/Enter | slice 8 |
| A6 | Facets are `fieldset` + `legend`, native checkboxes | RTL |
| A7 | One polite live region for results ("143 results", "Showing 21–40 of 143"), one for selection | RTL reads region text after actions |
| A8 | Focus: opening moves to query; review to its heading; Esc closes topmost layer and returns focus; discard prompt when selection not empty | Playwright |
| A9 | Disabled reasons as visible text, not only `title` | RTL |
| A10 | `/` shortcut can be turned off (WCAG 2.1.4) | RTL |
| A11 | Target size ≥ 24×24 (2.5.8) for checkboxes, chips ×, tree toggles | Playwright bounding boxes |
| A12 | Reflow at 320 CSS px, no horizontal scroll (1.4.10) | Playwright `scrollWidth ≤ clientWidth` |
| A13 | Contrast of highlight marks and chips ≥ 4.5:1 in both themes | axe + manual |
| A14 | Focus not obscured by sticky footer (2.4.11) | Playwright: focused row's box inside viewport minus footer |
| A15 | No drag and drop needed (2.5.7); Undo without timeout (2.2.1) | review |
| A16 | Screen readers: NVDA + Firefox, NVDA + Chrome, VoiceOver + Safari (macOS), VoiceOver iOS for the sheet | manual script: search, filter, tick 3, load more, open preview, review, add; record what is announced |

### 2.8 Performance

| Budget (p95) | Where measured | Value |
| --- | --- | --- |
| iHub overhead on `_search` (route time − upstream time) | stand-in with fixed 200 ms, 20 hits, 6 facets | ≤ 150 ms |
| `_search` page 1 with facets, end to end | pilot index, parity harness timings + `ihub.projects.picker.duration` | ≤ 1.5 s |
| next page (no facets) | same | ≤ 1.0 s |
| folder children | same | ≤ 0.8 s |
| batch add of 200 | stand-in | ≤ 3 s, one write |
| dialog open → first results rendered | Playwright `performance.mark` | ≤ 2 s on stand-in |
| client: render 20 more rows | RTL/profiler or Playwright trace | ≤ 100 ms |

**Load test:** `tests/load/scenarios/ifinderBrowse.mjs` (VU: open profiles, search, 2 filters, load more,
expand 2 folders, add 10); stub iFinder via `tests/load/stub/server.mjs` with 300 ms ± jitter; profiles
`ifinder-smoke` (5 VUs, 5 min), `ifinder-company` (50 VUs, 30 min), `ifinder-spike` (0→150 VUs). Pass: budgets
above, no 5xx other than injected, event loop lag p99 < 100 ms, picker rate limit not hit at 50 VUs.
Read amplification (F12): 3 users × project with 150 linked docs, count iFinder calls per turn and cache
hit rate; report only (slice 11 decision).

### 2.9 Viewports

- **1366×768** (`test.use({ viewport: {width:1366, height:768} })`): header collapses on the iFinder tab;
  at least 3 result rows fully visible (D-QA-6); footer and "Review and add" visible without scrolling; preview
  pane does not hide the list.
- **Phone** (existing `Mobile Chrome`/`Mobile Safari` projects, plus 360×640): below 640 px full-screen sheet;
  no horizontal scroll; preview as sheet with "← Back to results"; filters behind a button; selection bar reachable.
- **1024 px** boundary for preview-as-sheet; **1920×1080** sanity.
- Screenshots per viewport in light and dark compared by eye against `designs/mockups.html` at slice 6 review.

### 2.10 Exploratory charters (manual, timeboxed)

| # | Mission | Areas | Time |
| --- | --- | --- | --- |
| X1 | Explore real profiles at a pilot to find where the browser differs from the searchbar | facets, labels, counts, sort, odd profiles | 90 min |
| X2 | Explore collecting 40 documents for a tender to find friction and lost selections | multi-profile selection, reload, back button, partial failures | 60 min |
| X3 | Explore big folder trees to find missing or wrong folders | 10k+ child folders, deep paths, umlauts, empty folders | 60 min |
| X4 | Explore a shared project as members with different rights to find leaks | titles, answers, export, notifications, chat sources | 90 min |
| X5 | Explore failure modes to find unclear or stuck states | iFinder down, slow, 403 profile, token expired mid-session, offline | 60 min |
| X6 | Explore keyboard-only and screen-reader use to find dead ends | full flow, SR announcements | 90 min |
| X7 | Explore saved searches to find misunderstandings | count vs best N, filters, date ranges, profile removed later | 45 min |
| X8 | Explore small screens to find unreachable controls | 1366×768, tablet, phone, zoom 200 % | 45 min |

### 2.11 Regression risk list

| Existing feature | Why it can break | Covered by |
| --- | --- | --- |
| Chat iFinder tools | shared `iFinderService.search` and `_handleError`; log and error mapping changes; reading length | slice 1 regression test; existing `iFinderService.*.test.js`; tool goldens |
| Law-consultation golden | stand-in changes | stand-in options default to today; difference list |
| Smart-collection projects | batch shape, `skipped` added, same browser in collection mode | `projects-ifinder-{tier,writes,stubs}.test.js`; `project-ifinder-tier.test.jsx` |
| Existing `ifinder-query` items | ref schema, filters, empty dynamic query, stored `maxResults`/`maxLength` | slice 7 and 10 |
| Existing `ifinder-document` items | reading length 10k → 50k changes estimates and the load-all switch | slice 10; `projects-estimate.test.js` |
| Cloud picker, crawl, upload tabs | dialog widening, focus trap, header collapse | `project-cloud-item-tab.test.jsx`, `project-item-pickers.test.jsx` (Url/Page parts), e2e dialog smoke |
| Admin search-profiles route and chat profile picker | `isDefault` fix changes the default | `admin-ifinder-search-profiles.test.js` + new cases |
| Chat attach of an iFinder document | `fileSources.js` reads; reading length | `chat-files-sources.test.js` |
| Route crawl and response shapes | removed `/pickers/ifinder/*` GETs | `route-crawl.yml`, `response-shapes.yml` |

## 3. Definition of done

### 3.1 Per slice (QA view)

| Slice | Done when |
| --- | --- |
| all | tests listed in §2.3 green in `test:quick`; SPDX headers; new metrics in `docs/telemetry.md`; privacy test extended for the new route; no new `KNOWN_VIOLATIONS`; problem+json codes in `shared/apiErrors.js`; release note in `docs/releases/next/` where user-visible |
| 1 | ungranted 403 on all picker routes and kinds; zero query text across logs/progress/detail (canary test); error mapping table green; shipped alone |
| 2 | ≥ 2 iFinder versions recorded and green in strict contract test; C2 settled by a recording; fallback path tested |
| 3 | filter compiler table green; request golden per corpus class; parity harness dry-run on one internal iFinder with ≥ 28/30 |
| 4 | tree recordings green; C4 count equality on stand-in; SSL whitelist test |
| 5 | concurrency and quota tests green; smart-collection regression green |
| 6 | RTL suites; e2e at root and subpath on PR (C7); axe clean on 6 states; 1366×768 and phone checks |
| 7 | old refs read; rollback note written |
| 8 | ARIA tree keyboard script green; NVDA smoke |
| 9 | three-principal redaction tests green incl. prompt context; authz matrix entries |
| 10 | definition 1.3.0 stamping test green (no numbered migration, plan K5); precedence table green |

### 3.2 Release exit criteria

1. All slices 1–10 done; slice 9 merged (GA gate, README §4).
2. Parity: at each of two pilots ≥ 28/30 (3 profiles × 10) and ≥ 9/10 per profile, diffs explained and signed off (OQ-3).
3. Performance budgets of §2.8 met at one pilot index; load profile `ifinder-company` passed.
4. Privacy: canary test green; nightly log grep clean; data-protection section and release note list every
   logging change (G13); works-council material reviewed by the pilot admin.
5. a11y: axe clean, keyboard scripts green, SR manual script passed on NVDA and VoiceOver without blocker.
6. No open P1/P2 bugs; P3 triaged; exploratory charters X1–X8 run with notes.
7. Usability test on 1366×768 done (README §3.3); if "cramped", decide full screen before GA.
8. Rollback rehearsed: previous version reads data written by the new one or the release note says it does not
   (ref `filters` with the `.strict()` schema, slice 7).
9. Observability: dashboards/alerts for `ihub.projects.picker.duration` p95 and error outcomes exist.

## 4. Pre-mortem, questions, decisions

### 4.1 Pre-mortem (QA)

| # | What went wrong | Mitigation in this plan |
| --- | --- | --- |
| Q-P1 | Parity failed at the pilot in week 1 because public and internal APIs parse queries differently (C3); found too late to change the design | parity dry-run is a slice 3 DoD, not a release step |
| Q-P2 | The stand-in agreed with our parser, not with iFinder (C2 repeated for facets), so CI was green and production showed fallback facets | strict contract tests on recordings; stand-in shape tested against recordings; runtime parse counter |
| Q-P3 | The e2e spec was written but ran only nightly and broke for weeks | PR job for the two specs (C7) |
| Q-P4 | Query text leaked through an error path nobody tested (C1) | canary over all paths and sinks, including problem `detail` and progress |
| Q-P5 | Pilot recordings could not be shared (customer data) and we had only reference installs | anonymiser runs at the customer, with a deny list and a final scan; reference installs carry the CI suite |
| Q-P6 | Raising reading length made projects switch to search mode; answers got worse and it looked like a browser bug | slice 10 regression test and a visible notice |
| Q-P7 | Flaky e2e because the stand-in's latency and focus moves race | deterministic stub, no sleeps, wait for live-region text; zero retries on PR as the existing gate does |
| Q-P8 | iFinder upgrade at a customer changed `getfacetentries` and the tree vanished silently | fallback is tested; `capabilities.tree=false` counted; admin Test shows it |

### 4.2 Open questions

| # | Question | Owner |
| --- | --- | --- |
| OQ-1 | Is a single document capped at half of the model's context window (chars ÷ 4)? | Product owner |
| OQ-2 | Is "Keep this search" a secondary link in the review step? | Product owner / UX |
| OQ-3 | Parity tolerance: exact top 20 order, or ties allowed; 28/30 as pass; which totals are exact? | Product owner, iFinder Search team |
| OQ-4 | Which iFinder versions are supported (6.8?), and who records the reference responses? | iFinder product management |
| OQ-5 | Interactive timeout (10 s?) and `_search` rate limit per user | Engineering, admin |
| OQ-6 | Exact request of the searchbar's internal search (for the harness) and whether it may be called with an iHub-issued token | iFinder Apps team |
| OQ-7 | Which two pilots, with which profiles, and who on their side runs the recorder and harness? | Customer success |
| OQ-8 | Does `sSearchMode=multiword` vs `QueryStringQuery` matter (C3)? Should iHub search through the internal API instead? | iFinder Search team, Engineering |

### 4.3 Questions I did not ask

- Do pilot customers allow recordings of their configuration at all, even anonymised?
- Is there a staging iFinder we may hit nightly with a service account?
- Is parity also required for German stemming/compound handling across `appLanguage` values?
- Should parity hold for users with different rights (same query, two users)?
- Must the browser work with Firefox ESR / Edge only at customers (drives browser matrix)?
- Is the e2e PR budget (10 min, `e2e.yml`) enough for two more specs?

### 4.4 Decisions I took on my own

| # | Decision | Reversible |
| --- | --- | --- |
| D-QA-1 | Tests use the §11.5 paths under `/api/integrations/ifinder/*` (C5) | yes, path constants |
| D-QA-2 | New browser result set separate from the law-consultation one; stand-in changes are opt-in options | yes |
| D-QA-3 | Error codes: upstream 400 → `INVALID_QUERY` (new, 400), 403 → `FORBIDDEN`, 404 → `NOT_FOUND`, timeout → `TIMEOUT` (504), other → `UPSTREAM_ERROR` (502) | needs api-design review |
| D-QA-4 | Batch `skipped` codes closed set (G6) | yes |
| D-QA-5 | Parity pass mark 28/30 with explained diffs | needs PO |
| D-QA-6 | ≥ 3 result rows visible at 1366×768 | needs UI sign-off |
| D-QA-7 | Query corpus stays at the customer; only hashes and verdicts leave | no (privacy) |
| D-QA-8 | Facets only on page 1 as a tested rule (G9) | yes |
