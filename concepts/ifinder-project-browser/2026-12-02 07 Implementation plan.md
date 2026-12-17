# iFinder browser for projects: implementation plan

**Date:** 2026-12-02
**Status:** Ready to build; implementation starts 2026-12-03 with S1a. The product owner answered O1, O2 and O8 on
2026-12-02 and O3, O6 and O7 on 2026-12-10; O4 was closed on 2026-12-10 by the team, to whom the product owner
left it (section 2.1). O5 is built with the stricter default and should be confirmed before the S1a release ships.
**Update 2026-12-10:** slice S12 "Add to a project from a chat's iFinder results" is planned after S7 (5.2).
**Update 2026-12-13:** the product owner asked for S13 "Exclude a filter group" and S14 "Add a filter on any field" (5.2).
Later the same day S13 was reworked: the exclusion is set by one toggle in the group header, also for the Folder group
(2.4-16, S13).
**Builds on:** the merged concept in this folder ([README](README.md), PR #4093).
**Issue:** [#4098](https://github.com/intrafind/ihub-apps/issues/4098), a sub-issue of epic #1036 (section 10).

## How this plan was made

Five roles read the concept and the code on `main` (42d22b7) independently and wrote their notes. This
document merges them; where they disagreed, section 2.3 says how it was resolved. Every claim about the code
carries a `file:line` from those notes; the ones that change the plan were re-read for this merge.

| Notes | Role | Main content |
| --- | --- | --- |
| [implementation/backend.md](implementation/backend.md) | Senior backend engineer | Endpoint contracts E1–E7, error model, limits, filter compilation, `getfacetentries` parser plan, telemetry, backend slices |
| [implementation/frontend.md](implementation/frontend.md) | Senior frontend engineer | Component tree, hook contracts, keyboard and focus model, state ↔ error-code map, ~150 i18n keys en/de, client slices F0–F7 |
| [implementation/qa.md](implementation/qa.md) | Senior QA and automation engineer | Test pyramid, recordings and anonymiser, stand-in extension, parity harness, a11y checklist, performance and load, charters, exit criteria |
| [implementation/product.md](implementation/product.md) | Senior product manager | Issue decision, success metrics, MVP cut line, rollout and go/no-go, release notes, docs, communication |
| [implementation/security.md](implementation/security.md) | Security specialist | Threat model (28 threats), 53 controls by slice, GA gates |

Each note ends with its own pre-mortem, the questions the role did not ask and the decisions it took alone.

The contract of the internal `getfacetentries` call was read from the iFinder source (`intrafind/ifinder`,
2026-12-02; section 4.7). It is an internal API without an OpenAPI spec, so the parser still fails closed and a
recording per supported version is checked before each pilot (6.2), but S4b no longer waits for one.

## 1. What the code says that the concept does not

Corrections and additions found while planning. They change scope; all are folded into the slices.

| # | Finding | Evidence | Where it lands |
| --- | --- | --- | --- |
| K1 | **Query text reaches far more places than F7 names**: the error log of every failed search (with the raw iFinder body), `emitToolProgress`, error messages that go to the model, the audit summary of a saved-search add, and `httpFetch`'s info-level URL log, which would turn the GET `getfacetentries` call into a log of search terms and folder paths | `iFinderService.js:215-227, 310-316, 739-744`; `IFinderHandler.js:152, 184`; `ItemTextService.js:323`; `LocalKnowledgeProvider.js:177`; `projectRoutes.js:780`; `admin/projects.js:732`; `httpConfig.js:805-851` | S1a |
| K2 | **The picker ignores a pinned profile.** `validateScope` answers with the pinned id; the route searches the id the client sent. `/ifinder/metadata` and `files/:id?scope=` do not check the allowed profiles at all | `iFinderScopes.js:178`; `projectItemRoutes.js:545-564, 570-582`; `routes/integrations/files.js:82-85` | S1a |
| K3 | **The document content route serves iFinder's own `Content-Type` and `Content-Disposition`.** An indexed HTML or SVG file opened through it runs on the iHub origin; the safe helper `setUserFileContentType` is not used | `services/integrations/protocols/native/connectors/ifinder/files.js:101-103`; `utils/sendProviderContent.js:21-22`; `utils/activeContentHeaders.js:41-50` | S1a |
| K4 | **Shared projects leak more than titles**: `serializeItem` sends the whole `ref` (a saved search's query and filters) to every member; a saved search's default name is its query; `knowledge_list` names unreadable items | `projectView.js:61-95`; `linkKinds.js:146`; `LocalKnowledgeProvider.js:274-286` | S9a, S9b |
| K5 | **Reading length is an installation value, so it needs no numbered config migration.** iFinder is an integration installation; its values change with a release of the integration definition (`1.2.0` → `1.3.0`), not with `server/migrations/V*.js` | `docs/integrations.md` "Migrations"; `server/defaults/integration-definitions/com.intrafind__ifinder/integration.json:4`; `ifinderConfig.js:22-25` | S10 (README section 4 corrected) |
| K6 | **"A missing profile silently searches the default" is not what happens on read.** The read path validates the profile; the refusal is wrapped into a plain error and a regex classifies it as `SOURCE_GONE`. A saved search with 0 hits also reads as "gone" | `tools/iFinder.js:127-155`; `iFinderScopes.js:265-305`; `IFinderHandler.js:87, 151-153`; `ItemTextService.js:324-329` | S1b |
| K7 | **The profile cache shares one in-flight request using the first caller's abort signal.** Once abort-on-disconnect is wired, one closed tab fails every waiting caller | `iFinderSearchProfiles.js:126-150` | S1b (before any route passes a client signal) |
| K8 | **The saved-search cache key ignores filters and sort** and is keyed by `email \|\| id` | `IFinderHandler.js:240-255` | S7 |
| K9 | **D-4 touches seven quota sites**, not one | `ProjectService.js:303, 537-545, 662, 1378, 1467`; `ProjectIngestService.js:695, 892`; `itemImport.js:382` | S5 |
| K10 | **`documentId` limits disagree**: refs cap at 500, `getMetadata` at 100, the files route at 1024; and `looksLikeDocumentId` lets `a"\|\|*:*\|\|"b` through into an `_id:(…)` query | `linkKinds.js:118`; `iFinderService.js:45-53, 620`; `routes/integrations/files.js:46` | S1a (one id rule) |
| K11 | **"Same hits as the searchbar" is not guaranteed by the design.** iHub searches the public API (`QueryStringQuery`); the searchbar uses the internal API with `sSearchMode=multiword`; folder counts come from the internal API, totals from the public one | `iFinderService.js:276-306`; README section 3.8 | Parity harness (section 6.4) as a measurement, not a GA gate (O3); the main search stays on the public API (O4, closed 2026-12-10) |
| K12 | **The stand-in sends `default`, not `isDefault`**, so F3 is not proven by our tests; the stand-in also lacks facets, teasers, filters, several profiles, `getfacetentries` and fault injection | `server/tests/golden/surfaces/ifinderStandIn.js:140-176` | S1a, S11 |
| K13 | **New e2e specs would only run nightly**: on a PR, `e2e.yml` runs `chat.spec.js` only, and the e2e contents have no iFinder | `.github/workflows/e2e.yml:118`; `tests/config/e2e-contents.mjs` | S6 (new PR job) |
| K14 | **Client reuse is smaller than the concept says**: `IFinderProfileSelect` is private and renders nothing for a fixed profile or one profile; `CheckableList` is checkbox labels, not a listbox; `DocumentPreviewModal` handles Escape outside the overlay stack (one Escape closes both dialogs and loses the selection); `ProjectItemsSection` strips the profile choice in smart-collection projects (undoes D-8); `EditItemDialog` uses the same iFinder pickers | `ItemPickers.jsx:429-451, 673-690`; `CheckableList.jsx:20-31`; `DocumentPreviewModal.jsx:94-118`; `ProjectItemsSection.jsx:212-217`; `EditItemDialog.jsx:106` | S6 |
| K15 | **The repo has one polite live region** through `useAnnounce`; the concept's "one region for results, one for the selection" breaks that rule | `AnnouncerProvider.jsx:22-30` | S6 (one region, two message kinds) |
| K16 | **Mockup s7c and UX 4.9 say a kept search "counts as 1 item"**, which contradicts D-4; the UI doc still carries the dropped "may be incomplete" folder note | UX document section 4.9; UI document | S6, S7 (build D-4) |
| K17 | Metric labels `operation`, `outcome`, `kind`, `origin` are not in `ALLOWED_METRIC_LABELS`; `createRateLimiter` is not exported | `metrics.js:47-99`; `rateLimiting.js:160` | S1b, S2 |
| K18 | Explore's "owner only" needs `nonOwner === false`: `loadOwnedChat` also admits admins and project members; shared views copy snapshot messages almost whole | `routes/chats.js:216-222`; `chatShares.js:280-311` | v1.1 (Explore); recorded here so the run record is designed right in release 1 |

## 2. Questions and decisions

### 2.1 Open for the product owner

| # | Question | Default built | What changes with the other answer | Blocks |
| --- | --- | --- | --- | --- |
| O1 | ~~A single document never takes more than half of the model's context window~~ **Answered by the product owner (2026-12-02): no fixed share.** Whether a document goes in whole depends on the model's context window, the room the answer needs and what the request already holds; a document that does not fit is searched in iFinder for its passages (S10) | — | — | — |
| O2 | ~~In the review step "Keep this search" is a secondary link, not an equal choice~~ **Answered by the product owner (2026-12-02): a link in release 1.** The Q9 wording test runs with the pilots; if at least 80 % of test users explain both choices correctly in en and de, `REVIEW_SEARCH_CHOICE` flips to `'cards'` (the two equal cards of mockup s5) in a later update | — | — | — |
| O3 | ~~**Q2: "like in the app"** — the iFinder searchbar or iFinder inside an iHub chat~~ **Answered by the product owner (manzke, 2026-12-10): iFinder inside an iHub chat**, not the iFinder searchbar. So the browser does not have to return the same hits as the searchbar, and the parity sign-off leaves the GA criteria (7.4 item 2). The parity harness of 6.4 stays as a measurement: it still shows whether iHub's folder counts (internal API) and result totals (public API) disagree (K11, pre-mortem 5) and whether iHub drifts away from the searchbar after an iFinder upgrade (README risk E3). Its result is reported at the pilots and no longer needs a pass mark or a sign-off | The concept did both; parity with the searchbar was a GA gate | — | — |
| O4 | ~~**Search through the internal API to guarantee parity?** (new, from K11)~~ **Closed with O3 (2026-12-10).** The product owner left it to the team; the coordinator decided: **the main search stays on the public API**, and E3 does not move to the internal API. iHub takes no new dependency on an unversioned API for the main search | Public API | — | — |
| O5 | **Do existing iFinder items still read for a user who lacks the iFinder grant?** (new) | No: reads check the grant too (`SOURCE_FORBIDDEN`, counted, not named), so a pilot group really gates; release note in `breaking-changes.md` | "Yes": drop one check in `ItemTextService`; the grant gates adding only | S1a release |
| O6 | ~~**Who may see a saved search's query and filters in a shared project?** (new, K4)~~ **Answered by the product owner (manzke, 2026-12-10): everyone with edit right on the project.** In the code that is whoever gets `permissions.canEdit === true` from `projectPermissions` (`server/services/projects/projectAccess.js`, branch `feat/ifinder-browser-s6c`), so S9b checks that flag, not a role name. The flag is true for: the **owner** of a user project (line 340); a **member whose strongest role is `editor`**, reached as a user, through a group or through "everyone" (lines 165-181, 340), but only while the owner's account is active (lines 337-340); and a **content admin** for an admin project (lines 304, 315). It is false for: members with the `user` role, people who took the project from the catalog, users who reach an admin project through a linked app, and a **full admin in the compliance view of a user project** (`projectAccess.js:340`; the admin route forces `canEdit: false`, `server/routes/admin/projects.js:580-584`). The answer differs from the default first written here ("editors and the owner") in two places: content admins see the query of an admin project's saved search, and editors of a project whose owner is deactivated or deleted no longer see it, because they lose edit right then | Everyone with edit right (`permissions.canEdit`); everyone else sees "iFinder search (N documents)" | — | GA (S9b) |
| O7 | ~~**When the access check of a viewer against iFinder fails, show titles or redact?** (new)~~ **Answered by the product owner (manzke, 2026-12-10): titles are hidden (fail closed)**, as S9b specifies: when the viewer's access check against iFinder fails, every `ifinder-document` item of that page load counts as `access: 'denied'` | Redact (fail closed) for that page load | — | GA (S9b) |
| O8 | ~~How long may a revoked right still show in iHub?~~ **Answered by the product owner (2026-12-02): a window of minutes is fine ("even 5–10 min") as long as it is stated clearly and is configurable.** | Admin setting `accessCheckMaxAgeSeconds` on the iFinder definition (default 60, 0–600; 0 = check on every load and read); the admin field, `docs/projects-data-protection.md` and the release note state the window | — | — |

Only O5 is still open. It is small, listed for the product owner and the data protection officer, and does not
stop work: the default is the stricter choice and one check. O1–O4 and O6–O8 are answered; the rows stay so that
the reason for each choice remains readable.

### 2.2 Questions for other teams

| # | Question | Owner | Until answered |
| --- | --- | --- | --- |
| T1 | ~~Response shape, paging, filter syntax, escaping, POST~~ **Answered from the iFinder source (2026-12-02), see 4.7.** Still to confirm on a live system: the tree term format (inferred from code) and parent-folder levels of 10 or more | iFinder Search/Apps team, through the pilot recording | Parser fails closed; the folder facet hides itself on an unreadable shape |
| T2 | Are pure-negative filter queries and `[a TO b]` date ranges accepted by the public API's `filters[]` | iFinder Search team, through a recorded response | Exclude and range filters behind a recorded fixture before S3b merges |
| T3 | Supported iFinder versions for release 1 (6.9+ with `fi_ifinder_allow`? 6.8?) and who records reference responses | iFinder team, product | Release note states "6.9+, with `fi_ifinder_allow`; older: standard filters, no folder facet" |
| T4 | Is `getconfiguration` written to iFinder's query log? (`getfacetentries` is not: facet searches force `QUERY_LOGGING=DISABLE`, `DataHandlerFacets.java:145-160`) | iFinder team | Works-council text says browsing may create searches in iFinder's log |
| T5 | The exact request the searchbar sends for a search (for the parity harness) | iFinder Apps team, or a HAR from a pilot | Manual side-by-side parity fallback |

### 2.3 Conflicts between the roles and how they were resolved

| Topic | Positions | Resolution |
| --- | --- | --- |
| Item names on batch add | Backend: take the client-sent title, no existence check in v1. Security: server-side existence check as the adder is mandatory (C29) | **Server check, in S5.** One `_id` search per 50 ids with the id rule of S1a (K10), each id quoted and escaped (`ifinderDocumentIdQuery`, see [09](2026-12-04%2009%20Wide%20document%20id%20rule.md)); the item name is iFinder's title; ids iFinder does not return are `skipped: NOT_FOUND`. It stops forged names reaching other members and proves the adder could see each document. Batch budget raised to 3 s for 200 |
| Unknown profile on E2 | Security: 404 to avoid probing. Backend: 403 `INTEGRATION_SCOPE_NOT_ALLOWED` as the chat does | **403 for any id not in the caller's list, whether it exists or not**: no oracle, and the same code the chat client already handles |
| Unknown `facetId` | Backend: 400 `UNKNOWN_FACET`. Security: 404 | **Path parameter → 404 `NOT_FOUND`; a facet inside `filters[]` → 400 `VALIDATION_FAILED` with `errors[].code: UNKNOWN_FACET`** |
| Cursor binding | Backend: hash of profile, query, filters, sort. Security: also the user | **Includes the user id** (C18) |
| `facets` request field | Frontend: `'profile'`/`'none'`. Backend: boolean | **Boolean**, default `true`, ignored on page 2+ (backend contract wins; fixtures are shared) |
| Redacted items | Frontend: server sends `{ redacted, count }`. Backend: the item with `access: 'denied'` and blanked fields | **The item with `access: 'denied'`**; the client groups denied rows into "N documents you cannot open". The server decides, the client renders |
| Metric names | Product and concept: `ihub.projects.picker.*`. Backend: `ihub.ifinder.browser.*` | **`ihub.ifinder.browser.*`**: the routes live under the integration (D-10). Product's `count_bucket` and session counters are added (section 4.8) |
| Performance gate | Product and QA: p95 search ≤ 1.5 s, overhead ≤ 150 ms. Backend: ≤ 2.0 s, overhead ≤ 100 ms | **GA gate: p95 page 1 with facets ≤ 1.5 s on a pilot index, iHub overhead ≤ 150 ms; alert at 3 s.** Backend's tighter overhead stays an engineering target |
| Parity pass mark | Product: 30 of 30. QA: ≥ 28 of 30, every difference explained | **Per pilot, 3 profiles × 10 queries: ≥ 28 of 30 and ≥ 9 of 10 per profile, every difference explained** (index changes between calls are real). **Since O3 (2026-12-10) this is a target for the measurement, not a GA gate** |
| Rollback | Product: the old version reads new data. Backend and QA: `.strict()` makes an older server reject a ref with `filters` | **Expand first:** S1a (which ships a release earlier) lets `ifinder-query` refs carry `filters` and `sort` (accepted, not yet used). Rolling back to that release is then safe |
| Where the grant is checked | Backend: open question. Security: GA control (C2) | Read and add both check it (O5 default) |

### 2.4 Decisions taken on my own

Each is reversible; the slice that carries it says so in its PR.

1. **One unified slice numbering** (section 5): the README's 1–10 kept, split where one PR would be too big (1a/1b, 3a/3b, 4a/4b, 9a/9b), plus S11 for release readiness, which the product role added because docs and the works-council text gate the pilot.
2. **K2, K3 and the URL-log part of K1 go into S1a**: they are live bugs today, independent of the browser.
3. **Baseline metrics ship in S1b** against today's picker, so success metrics have a "before".
4. **Search and facet calls are `POST …/_search` with a body**: query text stays out of URLs, proxies and access logs.
5. **Interactive timeout 10 s and browser rate limit 120 requests/min per user as code constants**, not settings (D-9 allows only one new setting).
6. **Only one new registry code**, `IFINDER_FACET_UNAVAILABLE` (502); everything else reuses `shared/apiErrors.js`; validation detail goes into `errors[].code`.
7. **Reading length ships as definition release 1.3.0** with no definition migration ("unset = default"), so a later default change reaches existing installations. Stored `ref.maxLength` and the tool's `maxLength` are clamped to it. It caps how much text iHub fetches per document; how much of that reaches the model is decided per turn (S10, O1).
8. **Token estimates use `shared/tokenEstimator.js`**, not characters ÷ 4, so the planner and the cut agree.
9. **The batch takes `ifinder-document` only**; validation is all-or-nothing, quota is partial (`skipped: QUOTA_FILES`), a full project answers 413.
10. **The selection lives in `sessionStorage`** (key `ihub.ifinderBrowser.selection.v1.<userId>.<destination>`, ≤ 200 entries, ≤ 64 KB, 8 hours, **document ids and profiles only, no titles**, cleared on logout and when another user signs in), and is only *offered* for restore. Accepting the offer calls E3 with `documentIds` as the current user; ids that do not come back are dropped with a count ("2 documents are no longer available") and never shown by title.
11. **No virtual scrolling**; "Load 20 more" is capped at 1,000 hits (`offset + limit ≤ 1000`, `truncated: true`).
12. **The S6 browser core merges unwired** (tests only) and the tab swap lands in one later PR, because D-1 allows no flag.
13. **The date facet has presets without counts in v1** (the public API's facets are terms only).
14. **Passages of a long iFinder document come from iFinder, not from iHub's copy** (S10): a search for the question filtered to the document's id returns the passages iFinder's highlighter picks, at the size the search profile sets (`IfCommonSearchParameterAssembler.java:165-173` in `intrafind/ifinder`; the public API takes no teaser options, `SearchController.java:185`). ragtime does the same against OpenSearch with the same highlighter (`PassageRetrievalState.java:85-125`). How far into a document the highlighter looks is an iFinder installation setting (`searchservice.highlighter.max_analyzed_offset`); iHub adds no handling for it.
14. **A new e2e job runs the iFinder browser specs on every PR** with `page.route` mocks (K13).
15. **Recorded iFinder responses are anonymised on the customer's machine** with a keyed script; the key and the query corpus never leave the customer.
16. **Exclusion is per filter group, not per value, and is set from the group header** (S13), as in the iFinder searchbar (`filter-actions.hbs:26-34`, `--field|…` in `SearchQuery.ts`): one group either keeps or leaves out what is ticked in it. It applies to terms groups (the profile's and added ones) and to the Folder group, whose filter `{ facet, node, exclude: true }` means "everything outside this folder and its subfolders". Date groups have no exclusion. The toggle works with or without ticks: without, it sets the mode for the next tick.
17. **Added filters come from iFinder's field list, never from free text** (S14): E8 lists the fields the public `/fields` endpoint marks as filterable (an `aggregation` field for terms, type `date` for a date range), minus the profile's own facets and a fixed denylist; E3, E4 and a saved search accept such a field only when the current list has it. Labels: iFinder's `ifs.filter.<field>`, then iHub's `ifinder.facets.<field>`, then the field name without `.keyword`.

## 3. Gap analysis by role (summary)

Full tables in the notes. What the concept did not say and this plan now does:

| Role | Gaps closed here (section) |
| --- | --- |
| Backend | Exact request/response/error contracts for E1–E7 (4.2–4.4); one typed `IFinderError` and one mapping (4.4); limits (4.5); data model with expand-first (4.6); filter compilation to both APIs with escaping (4.7); `getfacetentries` parser and fixture gate (4.7); interactive vs tool timeout (4.5); single-flight abort fix (K7); D-4 quota weight at seven sites (K9); reading length as a definition release (K5) |
| Frontend | Component tree and state ownership, hook contracts with abort + sequence guard, destination interface, collapsing header, complete keyboard and focus model, one announcer, state ↔ error-code map, snippets from segments, ~150 i18n keys en/de, removal list for D-1, lazy chunk ≤ 45 KB gzip ([frontend.md](implementation/frontend.md) sections 1.1–1.17) |
| QA | A testable definition of parity (6.4), a query corpus kept at the customer, recordings per iFinder version with drift detection (6.2), stand-in extension, a11y as checkable items (6.6), performance budgets as measurements (6.7), a PR e2e job (K13), charters (6.8), exit criteria (7.4) |
| Product | Baseline metrics, M1–M10 within the telemetry rules (7.5); MVP cut line per slice (5.3); per-installation pilots because the grant also gates chat (7.1); go/no-go (7.4); seven release notes (7.6); five docs to update (7.7); works-council text; support FAQ and request id in error states |
| Security | Threat model and 53 controls (section 8); three live bugs (K1–K3); internal-API injection rules; controls marked as GA gates |

## 4. Contracts

The binding contract is [backend.md](implementation/backend.md) sections 1.2–1.11; the client builds
against shared fixtures in `tests/fixtures/ifinder-browser/` that the backend tests import too, so a contract
change fails both sides. Summary:

### 4.1 Routes

| # | Method and path | Gate, in order | Slice |
| --- | --- | --- | --- |
| E1 | `GET /api/integrations/ifinder/profiles?lang=` | `authenticatedOnly` → `ifinderGate` (configured: else 404 `INTEGRATION_NOT_CONFIGURED`; `mayUseIntegration`: else 403 `INTEGRATION_NOT_GRANTED`) → `ifinderBrowserLimiter` | S2 |
| E2 | `GET /api/integrations/ifinder/profiles/{profileId}?lang=` | same + `validateScope` | S2 |
| E3 | `POST /api/integrations/ifinder/documents/_search` | same + `validateScope`; with `projectId`: project `use` | S3b |
| E4 | `POST /api/integrations/ifinder/facets/{facetId}/_search` | same + `validateScope` + facet in the profile | S4a, S4b |
| E5 | `POST /api/projects/{projectId}/items` with `{ items }` | existing `projectAccessRequired('edit')` + the iFinder grant + the same `Origin` check as `ifinderGate` (8.1) | S5 |
| E6 | `POST /api/admin/projects/{projectId}/items` with `{ items }` | existing `contentAdminAuth` + the iFinder grant + the same `Origin` check as `ifinderGate` (8.1) | S5 |
| E7 | Review step: count and top 5 of a search | no new route: E3 with `limit: 5, facets: false` | S7 |
| E8 | `GET /api/integrations/ifinder/profiles/{profileId}/fields?lang=` | same as E2 | S14 |

Routes live in `server/routes/integrations/ifinder.js` (mounted at `server/startup/routes.js:183`); they do not
require the projects feature, because the chat and the search app use them later (README 11.5). The old
`/api/projects/pickers/ifinder/*` routes are removed in the PR that swaps the client (S6c); no shim (D-1, D-10).

### 4.2 Request shapes (Zod, `server/validators/ifinderBrowserSchema.js`, `.strict()`)

```js
// one filter: terms, folder node, or date range
{ facet: FIELD, values: string[1..50], exclude?: boolean }
{ facet: FIELD, node: LEVEL[1..32] }                       // LEVEL: 1..500 chars, no control chars, no U+001F
{ facet: FIELD, range: { from?: 'YYYY-MM-DD', to?: 'YYYY-MM-DD' } }
filters: ≤ 20 entries, serialized ≤ 8 KiB
sort: 'relevance' | '-modificationDate' | 'modificationDate'

E3 body: { profileId?, q (0..1000, empty = browse newest first), filters?, sort?, limit? (default 20, capped 50),
           cursor? (≤ 200), facets? (boolean, default true, ignored with a cursor), projectId?, lang?,
           documentIds? (≤ 200, id rule of S1a; restores a stored selection: returns only the ids the caller can open now) }
E4 body: { profileId, q?, filters?, prefix? (≤ 100, terms only), node? (tree only), limit? (default 100, cap 1000), lang? }
E5 body: { items: [{ kind: 'ifinder-document', ref: { documentId, searchProfile? } }] }   // 1..200; name set by the server
         + chatId? (S12, E5 only: the chat whose sources the add came from; telemetry only, see 4.9)
```

The same schema validates the stored `ifinder-query` ref, so a saved search can never hold what the browser
could not send. Every `filters[].facet` must be one of the profile's facets (E2), fallback set included.

### 4.3 Response shapes

```jsonc
// E1
{ "items": [{ "id": "contracts", "name": "Verträge (SharePoint)", "isDefault": true }],
  "defaultProfile": "contracts", "fixed": false, "hint": null,
  "capabilities": { "tree": true }, "source": "ifinder" }            // or "configured-default"
// E2 (ETag, Cache-Control: private, max-age=300)
{ "id": "contracts", "name": "…", "source": "ifinder",                // "fallback" adds "fallbackReason"
  "facets": [{ "id": "navigationTree", "label": "Ordner", "kind": "tree" }, …],   // kind: terms | tree | date
  "sortOptions": [{ "id": "relevance", "label": "Relevanz" }, …] }
// E3
{ "items": [{ "documentId", "title", "fileName", "mediaType", "fileType", "sizeBytes", "modifiedAt",
              "creators": [], "source", "path": [], "deepLink",
              "snippets": [[{ "text": "…", "match": false }, { "text": "Rahmenvertrag", "match": true }]],
              "inProject": { "itemId": "…" } }],
  "nextCursor": "…", "total": 143, "truncated": false, "facets": [ /* page 1 only */ ], "profileId": "contracts" }
// E4
{ "items": [{ "value": "Verträge", "label": "Verträge", "count": 37, "hasChildren": true }],
  "nextCursor": null, "complete": true, "filtered": true }
// E5 / E6: 201 + Location when ≥ 1 added, 200 when nothing new
{ "items": [Item], "added": [documentId], "alreadyMember": [documentId], "skipped": [{ "documentId", "code" }] }
```

Snippets are segments built on the server from iFinder's teaser HTML (only `<em>` becomes `match`; every other
tag dropped; entities decoded; ≤ 3 × 300 chars). No iFinder HTML or unknown field leaves the server. The cursor
is opaque `base64url({ v: 1, o: offset, h: hash(profileId, q, filters, sort, userId) })`.

### 4.4 Errors (`application/problem+json`, codes from `shared/apiErrors.js`)

| Situation | Status | Code |
| --- | --- | --- |
| Body invalid, unknown member, facet in `filters` not in profile | 400 | `VALIDATION_FAILED` (`errors[]` with `pointer` and `code`: `UNKNOWN_FACET`; the filter item codes below) |
| iFinder rejects the query syntax (`Vertrag (2024`) | 400 | `VALIDATION_FAILED`, `errors: [{ pointer: "/q", code: "QUERY_SYNTAX" }]` |
| Value or folder level iHub cannot put into a query (E3, E4, stored refs) | 400 | `VALIDATION_FAILED`, `code: "UNSUPPORTED_CHARACTERS"` at `/filters/i/values/j` or `/filters/i/node/j` |
| Cursor of another search or user | 400 | `INVALID_CURSOR` |
| Not signed in | 401 | `AUTH_REQUIRED` |
| iFinder not configured | 404 | `INTEGRATION_NOT_CONFIGURED` |
| No iFinder grant | 403 | `INTEGRATION_NOT_GRANTED` |
| Profile not in the caller's list, or iFinder refuses it | 403 | `INTEGRATION_SCOPE_NOT_ALLOWED` (`details.available`) |
| Unknown `facetId` (path), unknown or unusable `projectId` | 404 | `NOT_FOUND` |
| Token exchange has no stored sign-in | 409 | `INTEGRATION_AUTH_REQUIRED` |
| Upstream 401 | 403 | `FORBIDDEN` (`details.reason: "upstream"`; never 401, which the client reads as an expired iHub session) |
| Rate limit (ours or iFinder's) | 429 | `RATE_LIMITED` + `Retry-After` |
| Upstream 503 | 503 | `SERVICE_UNAVAILABLE` |
| Other upstream 5xx, network, TLS, unreadable body | 502 | `UPSTREAM_ERROR` (`details.reason`: `upstream`, `unreachable`, `tls`, `unreadable`) |
| Folder call unsupported, forbidden or unreadable | 502 | **new** `IFINDER_FACET_UNAVAILABLE` (`details.reason`); the client hides the Folder facet |
| Interactive timeout | 504 | `TIMEOUT` |
| Batch: no room at all | 413 | `QUOTA_FILES` (`details: { limit, used }`), nothing written |
| Client went away | — | no response, metric outcome `aborted`, no error log |

**Filter item codes** (amended after S3a; `errors[].code`, not registry codes; built by
`resolveSearchFilters` in `filterCompiler.js`, the pointer moves with the body, e.g. `/ref/filters/…` for a
stored ref):

| Item code | Pointer | When |
| --- | --- | --- |
| `UNKNOWN_FACET` | `/filters/i/facet` | The facet is not in the profile's list, or its id cannot be written as a field (`isCompilableField`) |
| `FACET_NOT_TREE` | `/filters/i/node` | A folder filter on a facet that is not a tree |
| `FACET_KIND_MISMATCH` | `/filters/i/values` or `/filters/i/range` | Values on a non-terms facet, a range on a non-date facet |
| `UNSUPPORTED_CHARACTERS` | `/filters/i/values/j` or `/filters/i/node/j` | Control, format or default-ignorable characters, U+2800, or a lone surrogate |
| `INVALID_SORT` | `/sort` | A sort order the browser does not offer |
| Zod's issue code (`too_big`, `invalid_type`, `unrecognized_keys`, `custom`, …) | where Zod puts it | Any other refusal of the schema, as on every other route (`classifyZod`) |

All issues of a body are answered together; no message repeats a value or a member name. The client tells
a folder level from a value by the pointer (`/node/` or `/values/`).

`detail` is always ours: never iFinder's body, never the query. Reads of linked items classify by
`error.status` / `kind` / `code`, not by message regex: 401/403 → `SOURCE_FORBIDDEN`, 404 → `SOURCE_GONE`,
profile refused → `INTEGRATION_SCOPE_NOT_ALLOWED`, timeout → `SOURCE_TIMEOUT`, other → `SOURCE_FAILED`.

### 4.5 Limits and timeouts

| What | Value |
| --- | --- |
| `q` | ≤ 1000 characters |
| Filters / values per filter / value length / folder depth | 20 / 50 / 500 / 32 levels |
| Page size | default 20, cap 50; deep paging to 1,000 hits |
| Facet values | default 100, cap 1000; facets only on page 1; ≤ 10 facets |
| Batch | 1–200 entries; existence check ≤ 50 ids per iFinder call |
| `documentId` | ≤ 1024, allow-list charset (no whitespace, `"`, `\`, `(`, `)`, `\|`, control characters), one rule for refs, metadata and the existence check |
| Rate limit | 120 requests/min per user on E1–E4 (shared across workers), under the existing 300/min `publicApiLimiter` |
| Interactive timeout (E1–E4) | `min(installation timeout, 10 s)`, combined with the client's abort signal |
| Tool and item reads | unchanged installation timeout (30 s) |
| Profile config failures | 60 s negative cache per user for 403 |

### 4.6 Data model

- `ifinder-document` ref: `documentId` up to 1024 with the S1a id rule (widened on 2026-12-04: any id without control characters, quoted and escaped in queries; see [09](2026-12-04%2009%20Wide%20document%20id%20rule.md)). Only loosens.
- `ifinder-query` ref gains optional `filters` and `sort` (S1a accepts them; S7 uses them). `maxResults` stays
  1–100 (browser default 20). `maxLength` stays as an optional per-item override, clamped to the installation
  setting at read time. Existing items stay valid; items are data, so **no migration**.
- A saved search's default name is "iFinder search" plus the filter count, **not** its query (K4).
- Quota: one `itemQuotaWeight(item)` in `projectConstants.js` (`ifinder-query` weighs `maxResults ?? 10`, others
  1), used at all seven sites (K9). Projects over the limit after the upgrade keep every item; only adds are
  refused, with `QUOTA_FILES details.used`.

### 4.7 Filter compilation and the internal API

One pure module `server/services/integrations/ifinder/filterCompiler.js` compiles structured filters, never
raw strings:

| Filter | Public API (`filters[]`, `QueryStringQuery`) | Internal `getfacetentries` (`sFilterN`) |
| --- | --- | --- |
| one value | `(facet:"v")` (`\` and `"` escaped inside the phrase) | `++facet\|[v]` (without `++` or `--` iFinder drops the filter silently, `ParameterHelper.java:156-175`) |
| several values | `(facet:"a" OR facet:"b")` | `++facet\|[a]\u001F[b]` (OR) |
| `exclude` | `(-facet:"a" AND -facet:"b")` (the searchbar's form, `SelectedFilterNode.java:32-42`) | `--facet\|[a]\u001F[b]` (none of them) |
| folder node | `(facet:"A\u001FB")` (levels joined by the server) | `sPath` = levels joined by U+001F |
| folder node, `exclude` (S13) | `(-facet:"A\u001FB")`: everything outside the folder and its subfolders | not sent as a filter, like any folder filter (threat P4); `filtered: false` |
| date range | `(facet:[2025-01-01 TO 2025-12-31])`, open side `*` (`DateTimes.java:65-104`; time zone open, Q-B9) | omitted (iFinder quotes every value, so a range cannot be expressed); `filtered: false` |

*Amended after S3a:* the public-API column uses the searchbar's forms, not the shorthand `facet:("a" OR "b")`
and `-facet:(…)` this table first had. The meaning is the same, but iFinder's query interpretation reads only
the searchbar's forms (`queryinterpretation/UserFilter.java:25-44`), and the exclude form is the one the
searchbar runs in production, which settles the "verify (T2)" of exclude. Two filters on the same facet (two
folder nodes, say) are two filters and so ANDed. See the
[S3a handover](implementation/2026-12-03%20S3a%20filter%20compiler%20(handover).md).

Field names come only from the profile's facet list, match `^[A-Za-z_][A-Za-z0-9_.]{0,99}$`, are never one
of the parser's operator words (`AND`, `OR`, `NOT`, `UND`, `ODER`, `NICHT`) and never start with `_` (meta
fields such as `_id`, and `_exists_`, which reads the value as a field name). Internal-API
parameters are built with `URLSearchParams` only; `sName` / `hierarchicalFacets` come from the profile config;
`profileId` is the server's Base64 of a validated id. Facets listed in `hierarchicalFacets` (U+001F-joined) get
their values split on `]\u001F[`, the others on U+001F (`ParameterHelper.java:251-272`).

**What iFinder does with the values (read from the source, 2026-12-02):**

- `sFilter<N>` values are quoted and backslash-escaped by iFinder (`\ + - ! ( ) : ^ [ ] " { } ~ * ? | &`, `/`, CR,
  LF; `ParameterHelper.java:1109-1125`). U+001F cannot be escaped, and values are trimmed. So E4 refuses only
  values or levels containing U+001F or another control character; `|`, `[`, `]`, `*` and `?` pass (golden URL
  tests for each). Field names are not escaped by iFinder: they come only from the profile config (above).
- **Never send `sFilter`** (the facet's free-text filter): iFinder puts it raw into the engine query as
  `(field:(<value>*))` (`FacetsConfiguration.java:298-301`). Prefix search stays in iHub (S4a). No other
  parameter whose name starts with `sFilter` is sent, and never `sSimDocId` (switches to similar documents).
- **GET with a query string only**: the servlet reads the body for `action` alone, so a form body is lost
  (`SearchbarServletRequest`). Paths `/internal-api/v2/search?action=getfacetentries`; `sPath` (levels joined by
  U+001F, blank = root), `sName` from the profile, Base64 `profileId`, `sSearchTerm`, `appLanguage`.
- **Response** (`FacetHitsHandler.java:218-245, 326-342`): `{ results: [{ facetname, hierarchical, hasMore,
  facets: [{ term, count }] }] }`. `count` is a string; for a tree `term` is the last level only, so iHub
  builds the child path from `node` plus `term`. One call returns one level.
- **Paging**: iFinder asks the engine for the profile's `maxcount + 1` values and slices them; nothing beyond
  them is reachable, and `hasMore` is also true for any facet with an active filter
  (`FacetHitsHandler.java:84-93, 261-276`). iHub therefore sends no `start`/`limit`, ignores `hasMore`, and sets
  `complete: false` when the level holds `maxcount` values or more.
- **Errors**: 403 with `{message}` for a missing grant or profile, 400, 429 under back-pressure, 500. Mapped as
  in 4.4.

The `getfacetentries` parser (`server/services/integrations/iFinderFacetEntries.js`) reads the shape above
and otherwise throws a `shape` error (→ `IFINDER_FACET_UNAVAILABLE`, Folder facet hidden,
`capabilities.tree: false` for 10 minutes). The API is internal and has no spec, so a recording per supported
version is checked before each pilot (S11, 6.2); S4b itself is built against fixtures taken from the iFinder
code and tests (`FacetHitsHandlerTest`).

### 4.8 Telemetry

All in `server/telemetry/metrics.js` behind `recordX()`; every label a closed set added to
`ALLOWED_METRIC_LABELS`; unknown values map to `other`.

| Metric | Instrument | Labels | Slice |
| --- | --- | --- | --- |
| `ihub.ifinder.browser.requests` | Counter | `ihub.ifinder.operation` (`profiles`, `profile_config`, `search`, `facet_values`, `folder_children`), `ihub.ifinder.outcome` (`ok`, `empty`, `fallback`, `invalid_query`, `invalid_request`, `forbidden`, `not_granted`, `scope_denied`, `rate_limited`, `timeout`, `upstream_error`, `unreadable`, `aborted`) | S1b (old picker routes, baseline), S2–S4 |
| `ihub.ifinder.browser.duration` | Histogram `s` | `ihub.ifinder.operation`, `error.type` | S1b, S2–S4 |
| `ihub.ifinder.browser.sessions` | Counter | `ihub.ifinder.session_event` (`opened`, `completed`) | S6 (flag on the request; no session id) |
| `ihub.ifinder.profile_config.fallbacks` | Counter | `ihub.ifinder.fallback_reason` (`forbidden`, `unavailable`, `unreadable`, `legacy_facets`) | S2 |
| `ihub.projects.items.linked` | Counter | `ihub.item.kind`, `ihub.item.origin` (`single`, `batch`, `admin`, `empty_state`, `edit_search`; `chat` from S12), `ihub.item.outcome` (`added`, `already_member`, `skipped_quota`, `skipped_scope`, `skipped_not_found`, `invalid`), `ihub.item.count_bucket` (`1`, `2-5`, `6-20`, `21+`) | S1b (baseline), S5 |
| `ihub.projects.items.unreadable` | Counter | `ihub.item.kind`, `ihub.item.unreadable_reason` (`forbidden`, `gone`, `scope`, `not_granted`, `timeout`, `failed`) | S1b |
| `ihub.ifinder.read.chars` | Histogram `{char}` | `ihub.read.surface` (`project`, `tool`), `ihub.read.cut` (`none`, `setting`, `room`) | S10 |
| `ihub.projects.items.linked` (no new metric) | Counter | `ihub.item.origin` gains `chat` | S12 |

Spans: `withRetrievalSpan('ifinder', …, { operation })` around `getconfiguration`, `getFacetValues`,
`getFacetEntries`, `getFields`, the access probe; `withSpan('projects.items.add_batch')` with count attributes.
`error.type` only; a user's abort is not an error. Outbound CLIENT spans and
`ihub.outbound.request.duration{kind=ifinder}` come from `httpFetch`. **Never** a query, filter or facet value,
folder, profile id, document id, project id, title, user or group on any span, metric, log line or audit entry.
Audit: one entry per batch (count, kind, project id). Alerts (S11): p95 `operation=search` > 3 s; outcome
`unreadable` or `fallback` above 5 % of sessions.

### 4.9 Chat sources that can be added to a project (S12)

S12 lets a user add the iFinder documents an answer found to a project. Two contract changes carry it. Both are
additive: an older client ignores them, and an older stored answer simply lacks them.

**A new field on a source: `linkKind`.** Today the server already sends every source of an answer as a `Source`
(`shared/sources/source.js:18-56`) on `sources/added` and stores it with the message (`docs/answer-sources.md`,
"On the wire, in the ledger, in storage"). An iFinder document arrives as `provider: 'ifinder'`, `kind:
'document'`, `ref: { id: <documentId>, scope: <search profile id> }`, `scopeName` and `private: true`
(`server/services/sources/producers/ifinder.js:103-118`). The repository rule says the server decides what a source
is and the client never infers it from a tool id. So "this source is an iFinder document that a project can link,
with this id and profile" becomes a field the server sends:

```jsonc
// Source (sourceSchema, server/services/loop/contracts/runLogEvents.js:348-392; normalizeSource, shared/sources/source.js:238-299)
{ "id": "ifinder:doc-7", "provider": "ifinder", "kind": "document",
  "ref": { "id": "doc-7", "scope": "contracts" }, "scopeName": "Verträge", "title": "…", "private": true,
  "linkKind": "ifinder-document" }    // new, optional; closed set: only 'ifinder-document' today
```

- **Who sets it:** only the built-in iFinder producers. `iFinderSourceProducer.fromToolResult` sets it on the
  documents of `iFinder_search`, `iFinder_getContent` and `iFinder_getMetadata` (`producers/ifinder.js:172-211`),
  and `iAssistantDocument` on the documents of an iAssistant answer (`producers/ifinder.js:229-247`), in both cases
  only when the id passes the strict id rule of S1a (`server/utils/ifinderDocumentId.js:52` on the S6c branch). The
  untitled iAssistant items with invalid ids such as `publicpush-*` are not listed as sources at all
  (`producers/ifinder.js:275-281`); if one with such an id is listed, E5 skips it as `NOT_FOUND`.
- **Who cannot set it:** a tool definition that declares a mapping (`producers/declared.js`), a tool that returns
  `sources` in its result (`producers/envelope.js`), and an MCP server. `extractToolSources`
  (`server/services/sources/index.js:208-253`) removes `linkKind` from the sources of those paths, even when they
  name `provider: 'ifinder'`. `finalizeSourceFrame` (`index.js:167-193`) removes it from any source without a `ref`
  or whose provider is not `ifinder`. A forged field would gain nothing anyway, because E5 checks every document
  again as the adder (S5); the rule keeps the meaning of the field exact.
- **Normalization and merging:** `normalizeSource` keeps `linkKind` only when the value is in the closed set and
  the source has a `ref`; it stays idempotent. When two sightings of a document merge (`mergeSources`), the field
  survives if either sighting carries it.
- **Shares:** a source with a `ref` is private and never part of a share (`index.js:179-181`), so a shared view of
  a chat has no `linkKind` and offers no "Add to project".
- **What the client derives from it:** "Add to project" is offered for a source that has `linkKind`, when the
  kind is in `GET /api/projects/_config` → `kinds` (the installation has not switched iFinder items off) and the
  user is signed in. Whether the user may write to a given project comes from the project list
  (`permissions.canEdit`), as everywhere else.

**A new optional member on the E5 batch: `chatId`.** `ihub.item.origin` must say whether an add came from a chat
(4.8), and a metric label must be decided by the server, never taken from what a client says about itself
(`server/telemetry/channel.js:4-13`, `docs/observability-guidelines.md` section 4). So the chat sends the id of the
chat it adds from, and the server checks it:

- `{ items, chatId? }` on `POST /api/projects/{projectId}/items` (E5) and on the smart-collection branch of the same
  route (`forIFinderProject(addIFinderDocuments)`, `server/routes/projectRoutes.js:822` on the S6c branch).
  `chatId` is a safe id (`zSafeId`); the batch schema `ifinderAddItemsSchema`
  (`server/validators/projectSchema.js:464-468` on the S6c branch) gains it as an optional member and stays
  `.strict()`. E6, the admin route, does not accept it (400 `VALIDATION_FAILED`, unknown member).
- The server reads the chat with `authorizeChat(chatId, user, { intent: 'read' })`
  (`server/services/chat/chatAccess.js:93`). When the answer is `ok` with a stored chat, the add counts as `origin: chat`;
  when the chat does not exist or the caller may not read it, the add still runs and counts as `batch`. `chatId` never
  changes what is added, never refuses an add, and is never written to a span, a metric, a log line or the audit
  entry.

## 5. Slices

### 5.1 Order and lanes

| Slice | Content | Size | Needs merged | Runs in parallel with |
| --- | --- | --- | --- | --- |
| **S1a** | Privacy and access hardening (live bugs) | S | — | S6a, S6b |
| **S1b** | Typed errors, abort, read classification, baseline metrics | M | S1a | S6a, S6b |
| **S2** | Profile config, E1, E2 | M | S1b | S3a, S5, S9a, S10 |
| **S3a** | Filter compiler, schemas, snippet segments | S | S1a | S2, S5 |
| **S3b** | E3 search | M | S2, S3a | S5, S9a, S10 |
| **S4a** | E4 facet values (terms) | S | S3b | S5, S7 |
| **S4b** | E4 folder children (`getfacetentries`) | M | S4a | S6c, S7 |
| **S5** | Batch add (iHub tier and admin), D-4 quota weight | M | S1a | S2–S4 |
| **S6a** | Client: contract fixtures, API client, mocks | S | — (shapes agreed with S2/S3b/S4/S5 owners) | S1–S5 |
| **S6b** | Client: dialog groundwork, then browser core (unwired) | L (two PRs) | S6a | S1–S5 |
| **S6c** | Client: review, add, tab swap, removal of the old pickers and routes | L | S6b, **S1b, S2, S3b, S5** | S4b, S8 |
| **S7** | Saved search with filters (server + client) | M | S3a, S5, S6c | S8, S9 |
| **S8** | Folder facet as a tree (client) | S/M | S6b; builds and tests against the synthetic E4 contract fixtures of S6a (`tests/fixtures/ifinder-browser/tree-*.json`), hidden at runtime while `capabilities.tree` is `false`; tests on recorded responses join when S4b lands | S7, S9 |
| **S9a** | No names to the model | M | S1b | S2–S8 |
| **S9b** | Per-viewer redaction, saved-search query visibility (server + client) | M | S9a, S6c | S7, S8 |
| **S10** | Reading length, room per turn, iFinder passages | M | S1b | S2–S9 |
| **S11** | Release readiness: docs, recordings, parity harness, e2e PR job, load test, alerts | M | runs alongside; done before the pilot | all |
| **S12** | Add to a project from a chat's iFinder results (server + client); planned 2026-12-10, not part of the GA criteria (7.4) | M (one server PR, size S; one client PR, size M) | S5, S6c, S7 (the product owner placed it after S7; technically it needs only S5 and S6c) | S8, S9a, S9b, S10, S11. Blocks nothing |
| **S13** | Exclude a filter group (client; server already compiles `exclude`) | S | S7 | S14 (S14 starts on S13's merge, same files) |
| **S14** | Add a filter on any field: E8, catalog-checked facets in E3/E4/saved search, "+ Add filter" | M (one PR) | S13 | — |

```mermaid
flowchart LR
  S1a --> S1b --> S2 --> S3b --> S4a --> S4b
  S4b -.->|shows the Folder facet| S8
  S1a --> S3a --> S3b
  S1a --> S5
  S1b --> S9a --> S9b
  S1b --> S10
  S6a --> S6b --> S6c
  S1b & S2 & S3b & S5 --> S6c
  S3a & S5 & S6c --> S7
  S6c --> S9b
  S6b --> S8
  S5 & S6c & S7 --> S12
```

Three people can work from day one: backend on S1a → S1b, a second backend engineer on S3a → S5 (after S1a),
frontend on S6a → S6b against fixtures. **S1a and S1b ship alone in the next release** (they fix live bugs);
S2–S11 ship together, exposed through the iFinder grant (section 7.1). S12 ships in the first release after it
merges; it does not hold back GA.

### 5.2 Slice details

Tests run with `npm run test:server` (flat `server/tests/*.test.js`, jest ESM), `npm run test:unit`
(`tests/unit/client/`, Jest + RTL), Playwright `tests/e2e/`. Every PR: `npm run lint:fix && npm run format:fix`,
SPDX headers on new files, i18n keys in `shared/i18n/en.json` and `de.json`, a release note through
`/document-feature` where user-visible, new signals in `docs/telemetry.md`, and the PR's **Impact** section
naming its signal (CLAUDE.md "Observability").

#### S1a Privacy and access hardening (S, ships first)

- **Scope:** no query text, upstream body, e-mail or JWT subject in logs, progress events, error messages or
  audit (K1: `iFinderService.js:215-227, 310-316, 503-508, 739-744`; `iFinderJwt.js:271-274`;
  `IFinderHandler.js:152, 184`; `projectRoutes.js:780`; `admin/projects.js:732`); `httpFetch` logs the host and a fixed operation label only, never the path (it can carry a document id) or the
  query string (`httpConfig.js:805-856`); no upstream response body at any log level; the iFinder grant on the old picker routes, on add (`linkKinds.js:89-106`)
  and on read (`ItemTextService.js:308-310`, O5); the validated profile is the one searched
  (`projectItemRoutes.js:563`), and `/ifinder/metadata` and `files/:id?scope=` check the allowed profiles (K2);
  `sendProviderContent` uses `setUserFileContentType` and forces `attachment` for active types (K3); one
  document-id rule ≤ 1024 (K10); `isDefault` read, `default` tolerated (`iFinderSearchProfiles.js:88`); stand-in
  sends `isDefault`; `ifinder-query` refs accept `filters` / `sort` (expand-first, 2.3).
- **Acceptance:**
  - Given a user whose groups lack the iFinder grant, when they call any `/api/projects/pickers/ifinder/*` route or add an `ifinder-*` item, then 403 `INTEGRATION_NOT_GRANTED`; when they read a shared project with an iFinder item, then no iFinder call is made and the item counts as unavailable, unnamed.
  - Given a pinned profile P and a request naming profile Q, when the picker searches, then iFinder receives P.
  - Given iFinder returns `text/html` with a script for a document, when its content route is opened, then the response is `attachment` with `nosniff` and a sandboxing CSP.
  - Given a sentinel query, when a search succeeds, fails with 400 and fails with 500, and a saved search misses, then no log record at any level, no progress event and no error `detail` contains the sentinel.
  - Given a proxy and an SSL-whitelisted host, when a URL with `sSearchTerm=<sentinel>` or a document-content URL with a sentinel document id is fetched, then no log record at any level contains the sentinel.
  - Given `getconfiguration` with `isDefault: true` on the second source, then that profile is the default.
  - Given a 1000-character id, then it is accepted; given `a"||*:*||"b`, then it is refused before any iFinder call.
- **Tests:** `server/tests/ifinder-privacy-logs.test.js` (spy on the logger and the progress bus), `httpConfig.url-log-privacy.test.js`, `projects-ifinder-grant.test.js` (grant keys `*`, id, definition id), `ifinder-pinned-profile.test.js`, `ifinder-content-type.test.js`, `ifinder-document-id.test.js` (table of hostile ids, real ids from fixtures pass), `iFinderSearchProfiles.parse.test.js` (both keys); authz matrix entries in `tests/security/authz/resources.js`.
- **Telemetry:** none new; `recordSecurityEvent` for a refused grant with a closed reason.
- **Security:** C1–C6, C10 of [security.md](implementation/security.md) (all GA gates).
- **Done when:** the above green; release notes `breaking-changes.md` "iFinder documents in projects follow the iFinder grant" and `fixes.md` "Search terms are no longer written to the server log"; `docs/iFinder-Integration.md` troubleshooting no longer points at the removed log line; `docs/projects-data-protection.md` and `docs/logging.md` updated.

#### S1b Typed errors, abort, read classification, baseline metrics (M)

- **Scope:** `IFinderError { status, kind, retryAfterMs }` thrown at the HTTP edge and kept through every wrapper; `toServiceError` as the single mapping of 4.4; abort on client disconnect for the old picker routes (`server/utils/requestSignal.js`, extracted from `routes/integrations/scopes.js:98-104`); single-flight that does not share one caller's signal (K7); negative 403 cache; `ItemTextService` classification by status (K6); 0 hits is "no matches now"; no `emitToolProgress` for interactive calls; preview fetch with `dependency: 'ifinder'` and a timeout; baseline metrics on today's picker.
- **Acceptance:**
  - Given iFinder answers 400 to `Vertrag (2024`, when the picker searches, then 400 `VALIDATION_FAILED` with `errors[0].pointer = "/q"`.
  - Given upstream 403 / 429 / 503 / 504 / connection refused / timeout, then 403 / 429 with `Retry-After` / 503 / 502 / 502 / 504 with the codes of 4.4; never 500; `detail` never contains a sentinel planted in the upstream body.
  - Given two concurrent profile reads for one user, when the first client disconnects, then the second still gets the list.
  - Given the client closes the socket during a search, then the upstream request is aborted, outcome `aborted`, no error log.
  - Given a saved search with 0 hits, then its item is not `SOURCE_GONE`; given a stored profile the reader may not use, then the item reports `INTEGRATION_SCOPE_NOT_ALLOWED`.
- **Tests:** `ifinderErrorMapping.test.js` (table over statuses and kinds), `iFinderSearchProfiles.singleflight.test.js`, `ifinder-picker-abort.test.js` (supertest, socket closed), `projects-item-read-classification.test.js` (a title containing "forbidden" is not `SOURCE_FORBIDDEN`), `telemetry-ifinder-browser.test.js` (labels, no sentinel in any label or attribute); regression: existing `iFinderService.*` and chat tool tests.
- **Telemetry:** `ihub.ifinder.browser.requests` / `.duration` on the old routes, `ihub.projects.items.linked`, `ihub.projects.items.unreadable`.
- **Done when:** release note `fixes.md` "iFinder errors name the cause"; `docs/telemetry.md`.

#### S2 Profile config, E1, E2 (M)

- **Scope:** parse `facetConfig` and `translations` from `getconfiguration` (tolerant, strict in tests) into `getUserSearchConfiguration()` sharing the profile cache; fallback facets intersected with `getFields().aggregation`; server-decided labels (iFinder translation → `shared/i18n` `ifinder.facets.<field>` → field id); E1, E2; `ifinderGate`; `createIFinderBrowserLimiter`; the new label keys.
- **Acceptance:**
  - Given the recorded `getconfiguration` of a supported version, when E2 is called, then the facets, their kinds and labels match the profile's configuration, `source: "ifinder"`.
  - Given 403, a legacy `_facet.*` config or no facet block, then `source: "fallback"` with the reason, and the fallback counter rises.
  - Given an id not in the caller's list, then 403 `INTEGRATION_SCOPE_NOT_ALLOWED`, whether or not it exists.
  - Given `If-None-Match` with the last `ETag`, then 304.
  - Given 121 calls within a minute from one user, then the 121st answers 429 `RATE_LIMITED` with `Retry-After`.
- **Tests:** `iFinderProfileConfig.test.js` (every recording), `ifinderBrowserRoutes.profiles.test.js` (gate order, problem+json, metric labels), contract entries in `tests/contract/response-shapes.json`.
- **Security:** C11–C13; labels from iFinder are text (rendered as text in S6); the `Origin` check of section 8.1 (CSRF row) in `ifinderGate`.
- **Done when:** ≥ 2 iFinder versions recorded and green in the strict contract test (S11 provides them); swagger blocks.

#### S3a Filter compiler, schemas, snippet segments (S)

- **Scope:** `ifinderBrowserSchema.js`, `filterCompiler.js` (4.7), `hitView.js` with `teasersToSegments`.
- **Acceptance:** Given values with `"`, `\`, `:`, `(`, `*`, `OR`, U+001F, then each compiles to one literal phrase or is refused; given a teaser with `<script>`, `<img onerror>`, nested or unclosed `<em>`, then segments carry text only.
- **Tests:** `ifinderFilterCompiler.test.js` (table and property tests), `ifinderHitView.test.js`; `tests/security/injection/ifinder-filters.spec.js`.
- **Security:** C14–C16 (GA gates).

#### S3b E3 search (M)

- **Scope:** route, cursor, facets on page 1, hit view, `inProject` after a project `use` check, interactive timeout, abort, metrics, swagger; extend the stand-in with filters, facets, teasers, several profiles, per-user ACL and fault injection (S11 owns the stand-in work; S3b needs its search part).
- **Acceptance:**
  - Given profile P and query Q, when E3 is called, then items, order and `total` equal the recorded iFinder answer for P / Q (request golden on the stand-in; searchbar parity is measured at the pilots, 6.4).
  - Given a cursor of another search or another user, then 400 `INVALID_CURSOR`; given `limit: 500`, then 50 items and a `nextCursor`.
  - Given a `projectId` the caller may not use, then 404 and no `inProject` anywhere.
  - Given a whitelisted self-signed iFinder host, then the search succeeds; a non-whitelisted one fails with `UPSTREAM_ERROR`, `details.reason: tls`.
- **Tests:** `ifinderBrowserRoutes.search.test.js`, `ifinderBrowser.ssl-whitelist.test.js` (pattern of `httpConfig.fetch-ssl-whitelist.test.js`), span privacy test.
- **Security:** C17–C22.

#### S4a Facet values (S)

- **Acceptance:** Given `prefix: "hu"`, then only values starting with "Hu" or "Hü" (accent-insensitive) and `complete` reflects iFinder's `has_more`; given a `facetId` not in the profile, then 404; given the facet's own filter in `filters`, then it is ignored for its counts.
- **Tests:** `ifinderBrowserRoutes.facets.test.js`.

#### S4b Folder children (M)

- **Scope:** `iFinderFacetEntries.js` (call through `throttledFetch` → `httpFetch`, GET only, with S1a's URL-log fix in place), `toSFilters` (with `++`/`--`), parser, fixtures from the iFinder code under `tests/fixtures/ifinder/getfacetentries/`, stand-in `action=getfacetentries`.
- **Acceptance:**
  - Given the root and node fixtures, when E4 is called with `node: []` and `node: ["Wiki", "PSO"]`, then the direct children with numeric counts and full paths (`node` + `term`) are returned, and the request URL carries `sPath` joined by U+001F, the Base64 profile id, every filter as `++`/`--` `sFilter<N>`, and no `sFilter`, `start` or `limit`.
  - Given a level holding the profile's `maxcount` values, then `complete: false`; given `hasMore: true` with fewer values, then `complete: true`.
  - Given an unreadable shape, then 502 `IFINDER_FACET_UNAVAILABLE` (`unreadable`), and E1 reports `capabilities.tree: false` for 10 minutes.
  - Given a date filter active, then `filtered: false`; given a value or level containing U+001F or another control character, then 400 `UNSUPPORTED_CHARACTERS` on E4 only; values with `|`, `[`, `]`, `*` or `?` are sent (golden URL cases for each). Given the pilot recording of a filter value with `*` and one with `?`, then iFinder counts only the literal value, not the values the wildcard would match (S11; if not, these characters join the reject list for that version).
  - Given a whitelisted and a non-whitelisted host, then the SSL whitelist applies as for E3.
- **Tests:** `iFinderFacetEntries.test.js` (parser over every recording; URL golden; property test: no input yields more `sFilterN` parameters than filters).
- **Security:** C23–C27 (C23–C25 GA gates).
- **Done when:** the fixtures pass and the stand-in serves the call. Before each pilot S11 checks a recording of that iFinder version; if it fails, the folder facet ships hidden (`capabilities.tree: false`) and the rest of the release is unaffected.

#### S5 Batch add (M)

- **Scope:** E5 and E6; `ProjectService.addItems`: validate all entries (all-or-nothing), grant and profile per distinct profile, **existence check as the adder** (≤ 50 ids per `_id:(…)` call, item name = iFinder's title), one `repository.mutate`, dedupe by document id within the batch and against stored items, fill to the limit by `itemQuotaWeight`, the rest `skipped`; `itemQuotaWeight` at all seven sites (D-4); one audit entry; `Location` of the tier batch fixed to `/items` (additive).
- **Acceptance:**
  - Given 37 new and 3 existing ids, then 201, 37 added, 3 `alreadyMember`, one mutate, one audit line without titles or queries.
  - Given room for 10 and 37 sent, then 10 added and 27 `skipped: QUOTA_FILES`; given no room, then 413 and nothing written.
  - Given an id iFinder does not return for the adder, then `skipped: NOT_FOUND`; given a client-sent `name`, then it is ignored.
  - Given a saved search with `maxResults: 20` and a project at 85 of 100, then adding it is refused (D-4).
  - Given one invalid entry among 50, then 400 with one `errors[]` entry and nothing written; given 201 entries, then 400.
- **Tests:** `projects-batch-add.test.js`, `projects-quota-weight.test.js` (all sites), extend `projects-routes.test.js` and `projects-ifinder-tier.test.js`; smart-collection regression (`projects-ifinder-{tier,writes,stubs}.test.js`).
- **Telemetry:** `ihub.projects.items.linked` with `origin: batch | admin` and `count_bucket`; span `projects.items.add_batch`.
- **Security:** C28–C32 (C28, C29, C31 GA gates); the `Origin` check of 8.1 on E5 and E6 too (one shared middleware), with the credentialed cross-origin JSON test run against both batch routes.
- **Done when:** release note `breaking-changes.md` "A saved iFinder search counts as its hits"; `docs/projects.md` API section.

#### S6a Client contract, API client, mocks (S)

- **Scope:** `client/src/api/endpoints/ifinderBrowser.js` (`fetchIFinderProfiles`, `fetchIFinderProfileConfig`, `searchIFinderDocuments`, `searchIFinderFacetValues`, all with `signal`), `addProjectItems` / `addAdminProjectItems`; `features/ifinder-browser/contract.js` (`normalizeHit`, `isAbort`, which recognises an abort wrapped by `enhanceApiError`, `apiErrors.js:96-105`); fixtures `tests/fixtures/ifinder-browser/*.json` imported by the server route tests too; `tests/unit/client/helpers/ifinderBrowserApiMock.js`; `tests/e2e/helpers/ifinderBrowserRoutes.js` (`page.route`).
- **Acceptance:** Given a fixture, then the hook-facing value equals `normalizeHit`; given an aborted call, then `isAbort` is true and no message is shown.
- **Done when:** fixtures reviewed by the S2, S3b, S4, S5 owners.

#### S6b Dialog groundwork and browser core (L, two PRs, merged unwired)

- **PR 1, groundwork:** tab keyboard pattern and `initialTab` in `AddProjectItemDialog.jsx`; per-tab dialog sizing (`max-w-6xl`, 88 vh, full-screen sheet below 640 px) and the collapsing header; Escape of `DocumentPreviewModal` through the overlay stack, with `role="dialog"`, `aria-modal` and a focus trap (K14); `ProjectUsageBar` `pending` segment ("14 + 12 of 50"); `CheckableList` text badge instead of `opacity-60`.
- **PR 2, core:** everything under `client/src/features/ifinder-browser/` except review and tree: hooks `useIFinderProfiles`, `useIFinderProfileConfig`, `useIFinderSearch` (abort + sequence guard, facets on page 1 only), `useIFinderFacetValues`, `useSelection` (decision 10), `useRovingListbox`; a new "Search in" control (text when one profile, lock when fixed, listbox when ≥ 2); query bar, facet panel (terms, date), chips, result list as a multi-select listbox with roving focus, snippet text from segments, selection bar, state notices, preview pane. One announcer through `useAnnounce` (K15).
- **Acceptance (core):**
  - Given a running search, when another filter is ticked within 300 ms, then the first request is aborted, one request is sent, and a late answer of the first is ignored.
  - Given 20 of 143 hits and focus on row 20, when `PageDown` is pressed, then page 2 is requested with the cursor and `facets: false`, focus lands on row 21 and the announcer says "Showing 21–40 of 143".
  - Given a hit with `inProject`, then its option is `aria-disabled`, checked and labelled "In project" in text.
  - Given 2 active filters, when the profile changes, then the query and the selection stay, the filters are cleared and the user is told, with "Switch back".
  - Given each error code of 4.4, then the mapped notice renders, with the request id for 5xx (table-driven).
  - Given a selection saved while document D was readable, when access to D is revoked and the selection is restored after the access-check window (`accessCheckMaxAgeSeconds`, default 60 s) has passed, then D's title is not shown and D is counted as no longer available; `sessionStorage` never holds a title.
  - Given user A's stored selection, when user B signs in in the same tab, then A's keys are removed.
  - Given a snippet segment containing `<img onerror>`, then it renders as text; no `dangerouslySetInnerHTML` in the feature folder (grep test).
- **Tests:** `tests/unit/client/ifinder-browser-*.test.jsx` (search hook with fake timers and deferred mocks; selection storage including blocked storage; roving listbox keys; facet panel; states table; i18n keys present in en and de); `add-item-dialog-tabs.test.jsx`; `document-preview-escape.test.jsx`.
- **Done when:** lazy chunk ≤ 45 KB gzip, no new dependency; dark mode on every surface; a manual VoiceOver/NVDA check of the listbox inside `aria-modal`.

#### S6c Review, add, tab swap, removal (L)

- **Scope:** review step (`DocumentsReview`, `CollectionReview`; `SearchReview` lands in S7), `destinations/projectDestination.js` (user and admin), one lazy `ifinder` tab replacing the two old tabs, dirty guard "Discard N selected documents?", fast path Ctrl+Enter for up to 3 documents without warnings, outcome and "Retry failed", Undo banner without timeout and "New" badges, the empty-project tile "Search iFinder", smart-collection mode with the normal profile picker (removes the D-8 strip, `ProjectItemsSection.jsx:212-217`), the sharing notice in the review; removal of `IFinderDocumentPicker` and of the `ifinder-document` case of `LinkKindPicker` / `EditItemDialog` (a linked document's reference is no longer edited; rename and remove stay), `IFinderQueryPicker` stays until S7 replaces it, keeps `IFinderProfileSelect` and `useInitialProfile` until then, and reads its profiles from E1 (adapted to `{ items, defaultProfile, fixed }`; a unit test edits a saved search in this state), and removal of the server routes `/api/projects/pickers/ifinder/*` (`projectItemRoutes.js:522-581`, `projectSchema.js:575-581`, contract entries); `REVIEW_SEARCH_CHOICE` (O2).
- **Acceptance:**
  - Given 12 selected from two profiles, when "Review and add (12)" is activated, then the review heading has focus, the list is grouped by profile, room reads "14 + 12 of 50" and the primary button reads "Add 12 documents".
  - Given the server adds 9 and skips 3, then the review stays open, the 9 leave the selection, an alert says "9 of 12 added. 3 could not be added.", each failed row names its reason, and "Retry failed (3)" resends only those.
  - Given all added, then the dialog closes, focus is on the Documents heading, the banner is announced, new rows show "New", and Undo removes exactly those items.
  - Given a smart-collection project, then the review offers only "Add to this collection" against 200 and the profile select offers the user's profiles.
  - Given the release, then `/api/projects/pickers/ifinder/*` answer 404 and no client code references them.
  - Given a 1366 × 768 viewport (and 125 % scaling), then the header collapses, at least 3 result rows are fully visible, and the selection footer with "Review and add" is visible without scrolling; given 390 px, then a full-screen sheet without horizontal scrolling.
- **Tests:** unit (review checks, outcome mapping, destination adapters, Undo); Playwright `tests/e2e/ifinder-browser.spec.js` with `page.route` mocks, signed in as the default local admin, keyboard-only flow (tab → query → Enter → ↓ → Space ×3 → PageDown → Review → Add → Undo), at `/` and under a subpath, viewports 1366 × 768 and 390 × 844; axe scans in `tests/e2e/accessibility.spec.js` for results with filters, preview, review, partial failure, the "iFinder unavailable" state and the phone filter sheet, with no new `KNOWN_VIOLATIONS`; the new e2e PR job (K13).
- **Security:** C33–C36 ("Open in iFinder" only for `http(s)` through `openExternalUrl`; preview never as an iframe of the content URL; selection storage keyed by user and cleared on logout).
- **Done when:** S1b, S2, S3b, S5 merged; release note `features.md`; `docs/projects.md` "Adding documents"; usability round 1 on 1366 × 768 recorded (README 3.3 condition); `a11y-audit` skill run.

#### S7 Saved search with filters (M)

- **Server:** `handlerCallOf` and `IFinderHandler.loadDocumentsByQuery` pass `filters` and `sort` through the same compiler as E3; the cache key includes filters, sort, effective length and the user id (K8); `prepare` checks the facets against the profile config when available.
- **Client:** `SearchReview` (definition chips, "143 documents match now" and the top 5 through E3 with `limit: 5`, "uses the best [20 ▾]" 1–100, "Counts as 20 items of the project" (D-4), name from filter labels, not the query); "Keep this search" from the results header; editing a saved search opens the browser with profile, query, filters and sort restored and saves through the existing `PATCH`; `buildItemChanges` compares arrays structurally; removes `IFinderQueryPicker`, `IFinderProfileSelect`, `initialProfile`, `useInitialProfile` and the `ifinder-query` case of `LinkKindPicker`.
- **Acceptance:**
  - Given a saved search with two filters, when read, then the iFinder request carries the same compiled filters as E3 for that state (request golden).
  - Given two items with equal query and different filters, then two cache entries.
  - Given an old ref without filters, then it reads unchanged.
  - Given an existing saved search, when Edit is chosen, then the browser opens with its state and Save updates the same item; an unchanged edit sends no request.
- **Security:** C37–C41 (stored filters recompiled on every read; profile and grant re-checked for the reader; count and sample run as the adder and are never stored).

#### S8 Folder facet as a tree (S/M)

- **Scope:** `IFinderTree.jsx` (ARIA tree, children loaded once per node), kind `tree` first in the facet panel, chip "In: A › … › C" (middle-truncated, full path in the accessible name), "Counts include subfolders", newest first without a query; inside the filter sheet on phones. Node paths stay arrays; the client never joins them.
- **Acceptance:** Given a profile with a tree facet, when a node is expanded with →, then its children load once with counts and focus moves to the first child; when Enter, then the node becomes the filter and results reload with or without a query. Given the folder call fails or the profile has no tree facet, then no Folder group renders and other facets work.
- **Tests:** tree keyboard script (all keys), lazy load once, failure hides; e2e step with the synthetic E4 contract fixtures of S6a (a recorded-response variant is added when S4b lands, not a merge condition for S8); axe with the tree expanded.

#### S9a No names to the model (M, GA gate)

- **Scope:** `unavailable` entries carry the document reference and reason only (`LocalKnowledgeProvider.js:157-181`); the prompt says "N documents could not be read"; `knowledge_list` does not name items the reader cannot read (`:274-286`); the title recorded at add time is the adder's (C46).
- **Acceptance:** Given member M without access to document D in a shared project, when M asks, then neither the rendered prompt, `knowledge_list`, nor "About this answer" contains D's name, title, URL or a saved query.
- **Tests:** `projects-knowledge-redaction.test.js` (captures the rendered prompt), three principals (owner, member without rights, admin).

#### S9b Per-viewer redaction (M, GA gate)

- **Server:** an access probe per project load (one `_id:(…)` search per ≤ 50 `ifinder-document` ids, `return_fields=id`, as the viewer; a result is cached per user, project and items hash for **at most `accessCheckMaxAgeSeconds`** (iFinder definition setting, default 60, 0–600, 0 = no cache; O8), so a revoked right shows within that window; fail closed, O7); **reads of linked iFinder content check the same probe first**: the source cache (`IFinderHandler`, default 2 hours) serves a cached text to a reader only when that reader's probe, no older than the same window, says the document is readable, otherwise the item is unavailable for that reader; `serializeItem(item, …, { access, canEdit })` blanks `name`, `title`, `description`, `ref` and source for `access: 'denied'`; saved-search `ref.query` and `ref.filters` only for a caller with edit right, that is `permissions.canEdit === true` (O6, answered 2026-12-10; the list of who that is stands in 2.1); the same rule for the admin views: the compliance view of a user project (`routes/admin/projects.js:580-584` on the S6c branch, `canEdit: false`) gets no query or filters, the admin project editor (content admins, edit right) gets them. **A saved search's `name` is redacted on the server too:** an item made by the old picker may carry its query as its name (K4, `linkKinds.js:146`), so for a caller without edit right `serializeItem` replaces the `name` of an `ifinder-query` item with the generic label "iFinder search (N documents)" whenever the stored name contains the stored query (case-insensitive, after trimming); a name given in S7 from filter labels stays.
- **Client:** denied rows grouped as "N documents you cannot open" with no title in the DOM; "Search profile not available to you" from a server status, "Choose another" for callers with edit right only; the share-dialog notice.
- **Acceptance:** Given D readable by the owner but not by M, then M's item list shows D redacted and the owner's does not; an owner who lost access sees it redacted within the configured window (tested at 60 s and at 0); M never receives a saved search's query or filters. Given a legacy saved search whose stored name is its query, then a caller without edit right receives the generic name and no part of the query anywhere in the response, and a caller with edit right receives the stored name. Given a saved search in a user project, then the owner and a member with the `editor` role (directly, through a group and through "everyone") receive `ref.query` and `ref.filters`; a member with the `user` role, a catalog user and a full admin in the compliance view do not; given the owner's account is deactivated, then the editors no longer receive them. Given a saved search in an admin project, then a content admin receives them and a user who reaches the project through a linked app does not. Given the probe fails, then denied for that load, and no title of that load reaches the client (O7, answered 2026-12-10). Given D's text is in the source cache from an earlier read and the reader has since lost access, when the reader asks after the configured window has passed since the revocation, then the cached text is not used and D counts as unavailable (within the window the last probe result may still apply, as documented; O8). Given the setting is 0, then every load and read probes afresh. Given a value outside 0–600, then the admin save is rejected with 400.
- **Tests:** `projects-ifinder-access-probe.test.js`, client table test asserting the title is absent from the DOM, axe on a project with a redacted row, X4 charter.
- **Telemetry:** retrieval span operation `access_probe`.
- **Done when:** release note `fixes.md` "Members no longer see titles of iFinder documents they cannot open"; `docs/projects-data-protection.md` (the window after a revoked right, its default and where an admin changes it, and that cached text is only served after the reader's own check); the admin field's help text states the window in plain words (en "A revoked iFinder right can still show in iHub for up to this many seconds", de "Ein entzogenes iFinder-Recht kann in iHub bis zu so viele Sekunden noch sichtbar sein"); `docs/iFinder-Integration.md` field.

#### S10 Reading length and passages (M)

- **Scope:**
  - Fields `maxDocumentChars` and, for S9b, `accessCheckMaxAgeSeconds` (O8) on the iFinder definition (`maxDocumentChars`: en "Characters read per document", de "Gelesene Zeichen pro Dokument", number, default 50,000, 1,000–1,000,000), definition `version: 1.3.0` with a release entry and `releases/1.3.0/features.md`; `ifinderConfig.js` default; consumers `IFinderHandler.js:51` (was 10,000), `iFinderService.js:475`, the chat tool (`min(args.maxLength ?? setting, setting)`, `tools/iFinder.js:143-145`), stored `ref.maxLength` clamped; admin fields in `IFinderEditor.jsx`. This setting caps what iHub fetches from iFinder; it does not decide what reaches the model.
  - **Room per turn, no fixed share (O1).** `KnowledgeScopePlanner` gets the room left in the request: the model's `contextWindow`, minus the room reserved for the answer (the model's `maxOutputTokens`), minus what the request already holds (system prompt, history, tool definitions, documents already placed), estimated with `shared/tokenEstimator.js`. A document that fits the room goes in whole; one that does not is not cut to a fixed share. The caller passes the tokens already used (`planKnowledgeScope(…, { usedTokens })`); `loadAllMaxTokens` stays the admin's upper bound. The fixed shares `CONTEXT_SHARE` and `HARD_CONTEXT_SHARE` (`KnowledgeScopePlanner.js:71-74`) remain only as the fallback for a model without a known `contextWindow`. This applies to every project document, not only iFinder ones: one rule for all sources.
  - **Passages first for iFinder documents that do not fit.** The project provider's `search` for an `ifinder-document` item asks iFinder: the question as query, a filter `_id:"<documentId>"` (escaped as in 4.7), the item's profile, `size: 1`, `queryLogging: DISABLE`, as the reader. The hit's `teasers` become the passages of `knowledge_search`, cited like any other passage; no iHub copy of the full text is needed for this. When iFinder returns no teaser, the planner's existing local excerpt (`focusedRemainder`) runs on the fetched text. `knowledge_read` still reads the document in full, up to `maxDocumentChars`, when the task needs all of it (summarise, translate).
- **Acceptance:**
  - Given no value set, when an 80,000-character linked document is fetched, then 50,000 characters are fetched, marked cut, and `ihub.read.cut=setting` counted.
  - Given a setting of 20,000 and the tool asking for 40,000, then 20,000; given a stored `ref.maxLength` of 1,000,000, then the setting.
  - Given a model with a 200,000-token window, 8,000 tokens reserved for the answer and 30,000 already used, when a 60,000-token document is in scope, then it goes in whole. Given the same document and a model with a 32,000-token window, then it does not, and `knowledge_search` answers from iFinder passages of that document.
  - Given a question and an iFinder document that does not fit, then one iFinder search is sent with the `_id` filter, `queryLogging` disabled, as the reader, and only that document's teasers come back as passages. Given iFinder answers 403 for the reader, then the document is unavailable and no local copy is searched.
  - Given a model without `contextWindow`, then the current shares apply unchanged.
  - Given an installation at definition 1.2.0, when the server starts, then it is stamped 1.3.0 without a migration.
- **Tests:** `ifinder-reading-length.test.js`; `ifinder-passages.test.js` (request shape against a stub: `_id` filter, profile, `queryLogging`, user token; teasers mapped to passages); extend `projects-estimate.test.js` and the planner tests (room from window, answer reserve and used tokens); the definition validation tests; the editor unit test.
- **Telemetry:** retrieval span operation `passages` under the existing knowledge-search span; `ihub.read.cut` gains `room` (the document did not fit the turn) in place of `context`.
- **Security:** C50 (GA gate); the passage search runs as the reader, so iFinder's own rights apply; no query text in logs (K1).
- **Done when:** release note `breaking-changes.md` "Linked iFinder documents are read up to 50,000 characters" (before/after, how to keep 10,000, and that a document too long for the turn is answered from iFinder passages); `docs/iFinder-Integration.md` fields; `docs/integrations.md` mentions iFinder 1.3.0; `docs/projects.md` explains the room per turn.

#### S11 Release readiness (M, done before the pilot)

- Recordings per supported iFinder version (T3) with `scripts/ifinder-record.mjs` and the anonymiser `scripts/ifinder-anonymise.mjs`; strict contract test and shape snapshot; stand-in extension (6.2). Required before the pilot: `getconfiguration` and search; the `getfacetentries` recording is not (without it the Folder facet stays hidden, 5.3).
- Parity harness `scripts/ifinder-parity.mjs` and the manual checklist (6.4), as a measurement (O3).
- New e2e PR job for the iFinder browser specs; nightly smoke against the stand-in.
- Load scenario `tests/load/scenarios/ifinderBrowse.mjs` (6.7).
- Alerts and a dashboard on `ihub.ifinder.browser.*`.
- Docs (7.7), release notes (7.6), works-council text, support FAQ, version matrix.

#### S12 Add to a project from a chat's iFinder results (M, after S7)

**Why.** The product owner asked whether documents can be added to a project from a search, and approved planning
this slice after S7 (2026-12-10). Today a document reaches a project only through the iFinder browser in the
project's "Add documents" dialog (S6c). A user who found the right documents in a chat must search for them a
second time there. The README lists this entry point as "Chat answer source card → Add to project…" (README 3.7).
The searchbar's "Add to iHub project" stays under "Later": it needs the iFinder Apps team and is not this slice.

**How a chat finds iFinder documents today (main).**

- The app `ifinder-search` (`server/defaults/apps/ifinder-search.json`) has no tool list of its own. Its block
  `integrations.ifinder` (lines 108-112) gives the chat the iFinder tools and the "Search in" profile menu. The tools
  are defined in `server/defaults/tools/iFinder.json` (`search`, `getContent`, `getMetadata`, `discover`,
  `getFields`, `getFacetValues`, `listProfiles`) and implemented in `server/tools/iFinder.js`.
- `iFinder_search` (`tools/iFinder.js:127-136`) resolves the profile it may search in, with the chat's chosen
  profile winning over the model's (`resolveToolSearchProfile`, `iFinderScopes.js:265`), and calls
  `iFinderService.search` (`server/services/integrations/iFinderService.js:133`). The result holds `searchProfile`
  (the profile id actually searched, line 346), `totalFound`, and per hit `id`, `title`, `deepLink`, `url`,
  `sourceName`, `application`, `filename`, `teasers` and more (lines 386-447). `withSearchProfileName`
  (`tools/iFinder.js:39-51`) adds the profile's display name.
- The server turns each hit into a source: `iFinderSourceProducer` (`producers/ifinder.js:138-212`) builds
  `{ provider: 'ifinder', kind: 'document', ref: { id, scope: searchProfile }, scopeName, title, url, site,
  fileName, type, snippet, private: true }`. The same happens for `iFinder_getContent` and `iFinder_getMetadata`, and
  for the documents of an iAssistant answer (`iAssistantSourceFrame`, `producers/ifinder.js:267-295`, used by
  `server/adapters/iassistant-conversation.js:113` and `server/services/integrations/iAssistantAsk.js:366`).
- `finalizeSourceFrame` (`server/services/sources/index.js:167-193`) keeps a `ref` only when a source provider
  serves it, and marks such a source private. The sources go to the client on `sources/added`
  (`server/services/chat/chatChannel.js:118`), are folded by the run reducer (`shared/run/runReducer.js:985`) and
  stored with the message (`client/src/features/chat/runToMessage.js:112-116`).
- What a tool call was is decided on the server and sent on `tool/started` (`title`, `integration`, `activityKind`,
  `activityOrigin`; `server/utils/toolDisplay.js:88-120`); the answer's basis comes on `run/ended.answerBasis`
  (`shared/runEvents.js:54-65`). S12 uses neither: it needs a fact about each source, not about the call.
- The client shows the sources in `AnswerSources.jsx` (rendered from `ChatMessage.jsx:1158`): the panel
  `SourcesPanel` (line 559) with its header (line 716), the cards `SourceCard` (line 992) and the per-card menu
  `ActionsMenu` (line 1207). Which actions a card offers follows from the source's data alone
  (`client/src/features/chat/sources/sourceActions.js:50-94`): a `ref` gives Preview, Download, Details.
- The chat knows its container project and its attached projects (`AppChat.jsx:493-497`, `attachedProjectIds`;
  server `server/services/knowledge/chatProjects.js`).

**What can be reused from S5 and S6c (branch `feat/ifinder-browser-s6c`).**

- E5 (`POST /api/projects/{projectId}/items` with `{ items }`, `server/routes/projectRoutes.js:816-838`) takes
  document ids and profiles only. The server ignores any client-sent name, checks every id as the adder in iFinder
  (`findDocuments`, `server/services/projects/batchAdd.js:196`) and names the item with iFinder's title. So a
  title never comes from the chat client. The route already has the `Origin` check and the JSON-only rule
  (`batchRequestGuard`, `server/routes/projectBatchAdd.js:66-74`), one audit entry without titles
  (`projectBatchAdd.js:124-136`), the metric and the span.
- `buildProjectDestination` (`client/src/features/ifinder-browser/destinations/projectDestination.js:155-187`)
  turns a loaded project into the destination object: room, documents already linked, and an `add` that handles
  both a project and a smart collection (`addSkippingUnreadable`, lines 86-103).
- `useDestinationAdd` (`hooks/useDestinationAdd.js:49`) runs the add with abort, outcome, "Retry failed" and the
  partial case; it takes any selection object with `entries`, `removeMany` and `reset`. The review parts
  (`components/review/DocumentsReview.jsx`, `ReviewEntryList.jsx`, `ReviewChecks.jsx`, `AddOutcome.jsx`) and the
  reason texts (`review/outcome.js:20-77`) render the result.
- `IFinderAddedBanner` (`client/src/features/projects/components/IFinderAddedBanner.jsx`) is the Undo banner
  without timeout; Undo removes exactly the items the add created.

**Entry points.**

1. **Per source:** "Add to project…" in a card's actions menu (`ActionsMenu`), for every source with `linkKind`.
2. **All sources:** "Add N documents to a project…" in the panel's header, where N counts the sources with
   `linkKind` in the panel's current view (after the origin and profile filters). Disabled with N = 0.
3. Both open one dialog: **"Add to project"**, owned by the panel like Preview and Details (the panel's `dialog`
   state, `AnswerSources.jsx:579-582`).

**The dialog.**

- **Destination.** A list of the projects the user may write to: `GET /api/projects` filtered by
  `permissions.canEdit` (user projects as owner or editor, the user's own smart collections where writes are on).
  Admin projects are not offered: content admins add to those in the admin editor (E6). Each entry shows the room
  ("14 of 50"). The **default** is chosen in this order: (1) the chat's container project, when the user may edit
  it; (2) the first attached project the user may edit, in the chat's stored order; (3) the project chosen last in
  this chat (kept in memory for the chat); (4) none, and the list has focus. Projects in the chat (container and
  attached) are listed first under "In this chat".
- **Review.** Once a project is chosen, the client loads it (`fetchProject`) and builds the destination with
  `buildProjectDestination`. The list shows each document by the title the chat showed (display only), grouped by
  profile (`scopeName`). Documents already in the project are marked "In project" and left out of the add. The room
  check of S6c applies ("14 + 6 of 50").
- **Add.** The client sends E5 with `items: [{ kind: 'ifinder-document', ref: { documentId: source.ref.id,
  searchProfile: source.ref.scope } }]` and `chatId`. Nothing else from the source is sent.
- **Result.** All added: the dialog closes, focus returns to what opened it, and the panel shows the Undo banner
  "6 documents added to «Tender X» · Undo · Open project" without a timeout. Some failed: the dialog stays, the
  failed rows name their reason and offer "Retry failed (N)" (S6c behaviour).

**Edge cases.**

| Case | What happens |
| --- | --- |
| No project yet | When `_config.userProjects.canCreate` is true, the list ends with "New project…": a name field, `POST /api/projects` (existing route), then the add. When the user may not create projects and may edit none, the dialog says so and links to the projects page; nothing is sent |
| Project full | Room 0: the project is listed as "Full (50 of 50)" and cannot be chosen. Less room than documents: the server adds up to the limit and skips the rest (`QUOTA_FILES`), shown per row as in S6c; a project without any room answers 413 |
| Documents already in the project | Marked "In project" before sending (`existingDocumentIds`); if another user added one meanwhile, the server reports it in `alreadyMember` and the row reads "Already in the project" |
| A source the user can no longer read | The existence check as the adder does not find it: `skipped: NOT_FOUND`, row "You can no longer open this document". This also covers a member who reads another member's chat inside a shared project and tries to add a document found with the other member's rights |
| Profile not allowed for the user | `skipped: INTEGRATION_SCOPE_NOT_ALLOWED`, row "Search profile not available to you". Projects use the chat's profiles (README Q10), so this happens only when an admin removed the profile since the search, or for an iAssistant document whose access link names another profile |
| iFinder items switched off for projects | `_config.kinds` lacks `ifinder-document` (`platform.projects.kinds`): no "Add to project" anywhere |
| User without the iFinder grant | Possible when reading another member's chat in a project, or when an admin revoked the grant after the answer. E5 answers 403 `INTEGRATION_NOT_GRANTED`; the dialog says "Your account may not add iFinder documents to projects" |
| Anonymous user | Never offered: anonymous users hold no projects (`canHoldProjects`, `projectAccess.js:110-115`), and E5 refuses them (`authenticatedOnly`) |
| Outlook add-in and browser extension | Never offered: they sign in with a delegated OAuth token, and such a principal holds no projects (`projectAccess.js:113`) |
| Shared view of a chat | No `ref`, so no `linkKind` and no action (4.9) |
| Answer stored before S12 | No `linkKind`, so no action. No backfill |
| More sources than one batch | Cannot happen: an answer keeps at most 100 sources (`MAX_SOURCES`, `shared/sources/sourceSet.js:38`), a batch takes 200 |
| An invalid id among the sources | Cannot reach E5: a source whose id fails the S1a id rule gets no `linkKind` (4.9), so one bad id never makes the all-or-nothing validation refuse the whole batch |

- **Server:**
  - `linkKind` on sources as specified in 4.9: set in `iFinderSourceProducer` and `iAssistantDocument`
    (`producers/ifinder.js`), kept by `normalizeSource` (`shared/sources/source.js:238-299`) and the merge, removed
    in `extractToolSources` from the sources of the declared path and of the envelope path (which also carries what
    a tool without a built-in producer reports beside its result), and in `finalizeSourceFrame` from sources without
    an iFinder `ref`; the built-in iAssistant `ask` producer keeps it on the items it reports; added to `sourceSchema` (`runLogEvents.js:348-392`), which the SSE contract reuses
    (`server/services/loop/contracts/sseV2.js:476`).
  - `chatId` on E5 and on the smart-collection branch, as specified in 4.9; `sendBatchAdd` receives
    `origin: 'chat'` when the chat checks out (`projectBatchAdd.js:105`); `'chat'` joins `PROJECT_ITEM_ORIGINS`
    (`server/telemetry/metrics.js:1685` on the S6c branch) and `BATCH_ADD_ORIGINS` (`server/telemetry/traces.js:552`
    on the S6c branch); the audit summary reads "… in one batch of N from a chat", without the chat id.
  - Swagger of E5: the new member.
- **Client:**
  - `sourceActions.js`: a new action `addToProject`, available when the source has `linkKind` and the host says
    adding is possible (`host.canAddToProject`: signed in, `_config.kinds` contains the kind). The client checks
    `linkKind`, never `provider` or a tool id.
  - `AddSourcesToProjectDialog.jsx` in `client/src/features/chat/components/`, lazy-loaded so the chat's main chunk
    does not grow; it imports `buildProjectDestination`, `useDestinationAdd` and the review components from
    `features/ifinder-browser`, with an in-memory selection built from the chosen sources.
  - The header button and the menu entry in `AnswerSources.jsx`; the banner after the add reuses
    `IFinderAddedBanner` with the destination's name and "Open project" instead of "Show"; the Undo logic of the
    project page moves into a hook in `features/projects` so both places use one implementation.
  - i18n keys in `shared/i18n/en.json` and `de.json`.
- **Acceptance:**
  - Given an answer with 6 iFinder sources from `iFinder_search`, when the sources arrive, then each carries
    `linkKind: 'ifinder-document'`; given a source from a declared tool mapping or an MCP server that names
    `provider: 'ifinder'` and `linkKind`, then the field is removed; given an iAssistant reference whose id fails
    the S1a id rule (it contains a space or a quote), then it has no `linkKind`.
  - Given a chat inside project P that the user may edit, when "Add 6 documents to a project…" is activated, then
    P is preselected; given P is use-only for the user and one attached project Q is editable, then Q is
    preselected; given neither, then no project is preselected and the list has focus.
  - Given 6 documents of which 2 are in P already, then the review marks the 2 "In project" and the primary button
    reads "Add 4 documents"; E5 receives exactly 4 entries with `documentId` and `searchProfile` and no name.
  - Given the server adds 3 and skips 1 with `NOT_FOUND`, then the dialog stays, says "3 of 4 added. 1 could not be
    added.", and the row reads "You can no longer open this document".
  - Given all added, then the dialog closes, focus returns to the button that opened it, the banner names P, and
    Undo removes exactly the 4 new items.
  - Given the user's own chat id in `chatId`, then `ihub.projects.items.linked` counts `origin=chat`; given another
    user's chat id or an unknown one, then the add succeeds the same way and counts `origin=batch`; given `chatId`
    on E6, then 400 `VALIDATION_FAILED`.
  - Given a client that sends a `name` or a `title` in an entry, then the stored item carries iFinder's title for the
    adder.
  - Given a shared view of the chat, an anonymous user, or `ifinder-document` switched off in
    `platform.projects.kinds`, then no "Add to project" is shown.
- **Security:** who may add is unchanged from E5: a signed-in person with edit right on the project
  (`projectAccessRequired('edit')`) and the iFinder grant. The server checks again on every add: the grant, each
  profile against the user's allowed profiles, and each document id with an iFinder search as the adder (S5, C28,
  C29). No title, file name, URL or snippet from the chat is sent or stored. The `Origin` check of E5 refuses a
  credentialed cross-origin request, and a form post is refused with 415 (`projectBatchAdd.js:66-74`); the chat page
  is same-origin. `chatId` only labels a metric and cannot widen anything. It is attribution, not provenance: the server checks
  that the caller may read that chat, so nobody can label an add with another user's chat, but it does not check
  that the documents came from that chat's sources. `linkKind` cannot be forged by an integration (4.9) and would grant nothing if it were.
- **Privacy:** nothing new on spans, metrics, logs or the audit entry. The one new value is the closed label
  `ihub.item.origin=chat` on the existing `ihub.projects.items.linked` and on the span `projects.items.add_batch`
  (`docs/observability-guidelines.md` section 4: a closed set, decided by the server). Never the chat id, a document
  id, a title, a profile or a project name.
- **Accessibility:** the menu entry is a `menuitem` of the existing actions menu; the header button names the count
  in its accessible name ("Add 6 documents to a project"). The dialog has `role="dialog"`, `aria-modal`, a focus
  trap and Escape through the overlay stack (S6b), also when it opens from the phone bottom sheet. The project list
  is a single-select listbox with roving focus; a full project is `aria-disabled` with the reason in text. Outcomes
  are announced through the one announcer `useAnnounce` (K15). The banner has no timeout (WCAG 2.2.1). Targets at
  least 24 px; 200 % zoom without loss; dark mode on every surface.
- **Tests:** server: `sources-ifinder-linkkind.test.js` (each producer, the id rule, removal for declared, envelope,
  reported and MCP sources, normalization idempotent, merge, shares drop it), a contract entry for `sources/added`,
  `projects-batch-add-chat.test.js` (`chatId` of the caller's chat, of another user's chat, unknown, on E6; the
  smart-collection branch; metric and span labels; no chat id in audit or logs); extend the authz matrix
  (`tests/security/authz/resources.js`) for E5 with `chatId`. Client: `source-actions-add-to-project.test.js`
  (the action only with `linkKind`), `add-sources-to-project-dialog.test.jsx` (default destination table, room,
  "In project", partial outcome, Undo, the edge cases above), i18n keys present in en and de. E2E:
  `tests/e2e/chat-add-to-project.spec.js` with `page.route` mocks, signed in as the default local admin,
  keyboard-only (open sources → header button → choose project → Add → Undo), at `/` and under a subpath, at
  1366 × 768 and 390 × 844; axe scans of the dialog, the partial outcome and the banner in
  `tests/e2e/accessibility.spec.js`, with no new `KNOWN_VIOLATIONS`; the e2e PR job of K13 runs it.
- **Telemetry:** `ihub.projects.items.linked{origin=chat}` with outcome and count bucket answers "is it used" for adds
  started from the chat's own buttons (a hand-made request with a readable `chatId` would also count; that only
  inflates the metric with the caller's own adds, so the plan accepts it rather than check each id against the stored
  sources) and
  "does it fail" (outcomes `skipped_not_found`, `skipped_scope`, `skipped_quota`); the existing span
  `projects.items.add_batch` carries `ihub.item.origin=chat`. The client sends no telemetry.
- **Out of scope:** the searchbar's "Add to iHub project" (iFinder Apps team, README section 4 "Later"); keeping
  the chat's search as a saved search (`ifinder-query`) from a chat; adding web pages or other non-iFinder sources;
  adding to admin projects from a chat; adding to several projects at once; adding from a shared view; giving
  answers stored before S12 the action.
- **Done when:** release note `features.md` "Chat: Add iFinder Documents from an Answer to a Project" through
  `/document-feature`; `docs/answer-sources.md` (the field `linkKind`, who sets it, and that integrations cannot);
  `docs/projects.md` "Adding documents" (from a chat answer, the default project, what happens to documents the user
  can no longer open); `docs/telemetry.md` (`origin=chat`); the E5 swagger block; README 3.7 points to S12.

#### S13 Exclude a filter group (S, client; Folder: server too)

Asked by the product owner on 2026-12-13. The first build put a two-option row "Include · Exclude" under the header of a
group with ticks; it was reworked the same day into the header toggle described here, and the Folder group was added. The server already accepts and compiles `exclude` (`ifinderBrowserSchema.js:270-276`, `filterCompiler.js:346-350` for the public API and `:486-506` for the internal one); the browser never sets it (`filters.js:22`) and the facet panel ignores an excluding filter (`IFinderFacetPanel.jsx:271-274`).

- **Client (header toggle):** every terms group and the Folder group have one icon toggle (funnel with a slash, `ExcludeToggle` in `IFinderFacetPanel.jsx`) at the right of their header row, next to the fold chevron. It is a `button` with `aria-pressed`, named "Exclude ticked values" ("Ausgewählte Werte ausschließen"; Folder: "Exclude chosen folder"), described by the group's label (several toggles share the name), with the tooltip "Exclude (is not)" (`title`; there is no tooltip component). Hit area 28 px (44 px on touch), never below 24 × 24.
  - Pressed state, never by colour alone: danger tokens on the toggle, a badge "not" ("nicht") after the heading (screen readers hear "(excluded)"), the ticked values struck through with the tick kept and named "not PDF", the chosen folder struck through and named "not Verträge"; chips "File type: not PDF", "Folder: Not in: SharePoint › Verträge".
  - Pressing it on a group with ticks turns the group's filter into `{ facet, values, exclude: true }` (or the folder's into `{ facet, node, exclude: true }`) and searches once; the guard of more than 50 merged values stays. On a group without ticks it only sets the mode for the next tick (a pending mode, kept per group in `useIFinderSearch`, `excludeModes`); nothing is searched, the change is announced.
  - The group keeps its mode when its last value, folder or chip goes. Clear all, Reset, a profile switch and "Switch back" forget the modes; Edit search re-derives them from the saved filters. Removing an added group forgets its mode.
  - Added groups (S14): the remove button ✕ sits in the same header row, after the toggle ("Remove filter Media type").
  - The phone filter sheet has the same header row. Date groups get no toggle.
  - The count line says "134 documents outside Verträge" for an excluded folder ("… in Verträge" when included).
  - A saved search keeps `exclude`; its generated name says "without PDF" or "without SharePoint › Einkauf".
- **Server (Folder):** the folder filter takes an optional `exclude: boolean` (`ifinderBrowserSchema.js`). The public API compiler writes `(-navigationTree:"SharePoint\u001FEinkauf")`: the same quoted, escaped phrase as an included folder, negated. The internal API (`sFilter`) leaves a folder filter out whether it excludes or not, as before (threat P4: a path can carry the bracket characters that split an `sFilter` value), so `--` is not used for folders.
- **Not in v1:** date groups; excluding single values inside an including group.
- **Acceptance:**
  - Given File type with PDF ticked, when its header toggle is pressed, then E3 is called once with `{ facet: "application.keyword", values: ["PDF"], exclude: true }`, the chip says "not PDF", the heading shows "not" and PDF is struck through.
  - Given no ticks in Source, when its toggle is pressed, then nothing is searched and the next ticked value is sent with `exclude: true`.
  - Given an excluding group, when its last value is unticked, then no filter for it is sent and the toggle stays pressed for the next tick; Clear all releases it.
  - Given a chosen folder, when the Folder toggle is pressed, then E3 gets `{ facet, node, exclude: true }`, the public API query carries `(-navigationTree:"…")` and the count line says "outside".
  - Given a saved search with an excluding filter, when Edit search opens it, then the group shows the values ticked and the toggle pressed; saving unchanged sends no PATCH.
  - Given the internal-API profile path, then the compiled `sFilter` of a terms group starts with `--` (existing golden extended) and an excluded folder is left out.
- **Tests:** facet panel and browser unit (toggle, keyboard, pending mode, announcement, wire filter, struck values, folder), search hook and filter helpers (modes), saved-search name, compiler goldens for both APIs and the route, e2e in `tests/e2e/ifinder-browser.spec.js` (desktop keyboard, Folder, phone sheet), axe with the toggle pressed and a folder excluded, walkthrough screens 28 and 32.
- **Telemetry:** none new; E3's existing span and metrics cover the search. **Security:** none new (the compiler escapes the folder path as before; the internal API never carries a folder).
- **Done when:** release note entry in the iFinder browser section of `features.md`; `docs/projects.md` "Adding documents from iFinder".

#### S14 Add a filter on any field (M, server + client)

Asked by the product owner on 2026-12-13. Which filters a profile shows is set in iFinder's search profile (`profileConfig.js`, at most `MAX_FACETS` = 10), or the fallback list; iHub has no setting for it, and E3 rejects a filter on a field the profile does not name (`UNKNOWN_FACET`, `filterCompiler.js:125`). iFinder itself allows a filter and a terms facet on any aggregatable field (`return_facets`, `/facets/{facetId}/_search`, no allowlist) and lists the fields at `GET /retrieval/api/v1/schema-types/document/fields` (index-wide, no labels, cached 10 minutes in `profileConfig.js`, `FIELD_CATALOG_TTL_MS`).

- **Server:**
  - **E8** `GET /api/integrations/ifinder/profiles/{profileId}/fields?lang=` → `{ items: [{ id, label, kind }] }`, `kind` `terms` (a field with an `aggregation` field; `id` is that aggregation field) or `date` (type date; range filter without counts, 2.4-13). Built from the cached field catalog; leaves out the profile's own facets, fields that fail `isCompilableField`, and a denylist constant (security and system fields: names starting with `_`, and the ACL/permission fields the catalog shows; the list is in code with a test). At most 300 entries, sorted by label. When the catalog cannot be read: `{ items: [] }` and the "+ Add filter" button hides.
  - **E3, E4 and the saved-search read** accept a facet id that is a profile facet **or** an entry of the current E8 list for that profile (one shared resolver next to the profile config). Anything else stays `UNKNOWN_FACET`. A saved search whose added field has left the catalog is reported like any filter that no longer fits its profile (existing S7 path).
  - **Limits:** at most 5 added fields in one request (400 `VALIDATION_FAILED` beyond), on top of the profile's facets.
- **Client:**
  - "+ Add filter" below the last group of the filter panel and of the phone filter sheet. It opens a combobox popover with type-ahead over E8's list (labels, with the field id as secondary text), keyboard per the combobox pattern, Escape returns focus to the button.
  - Choosing a field adds an open group at the end of the panel, focused on its heading, with a remove button ("Remove filter File type"). Values load through E4 (terms) or show the date presets (date). Removing the group removes its filter.
  - Added groups live in the browser state for the dialog session. A saved search stores its filters as today; Edit search re-creates the groups for filters on added fields, from E8's list.
  - S13's header toggle works on added terms groups too; their remove button follows it in the header row.
- **Acceptance:**
  - Given a profile whose facets are Source and File type and a catalog with `creators.keyword` and `modificationDate`, when E8 is called, then both come back with labels and kinds, and no profile facet, no denylisted field and no field failing `isCompilableField` does.
  - Given "Author" added and "Doe, Jane" ticked, then E3 is called with that filter and succeeds; given a field id not in E8's list, then E3 answers 400 `UNKNOWN_FACET`.
  - Given a saved search with an added filter, when it is read for the project, then the compiled filter equals E3's (request golden); when Edit search opens it, then the added group is shown with its value ticked.
  - Given six added fields in one request, then 400.
  - Given the catalog read fails, then E8 returns an empty list, no button shows, and the profile's own filters work.
  - Given the catalog read fails, when E3 or E4 names a field that is not a profile facet (a filter, or E4's path facet), then the answer is `503 SERVICE_UNAVAILABLE` with `Retry-After` (iFinder's outage, the browser's retryable "unavailable" notice), not `UNKNOWN_FACET` or `404`: whether the field is on the list cannot be told. Other issues of the body are answered first (400). With a readable catalog an id it does not offer stays `UNKNOWN_FACET` / `404`. (Review of PR #4270, 2026-12-14.)
- **Tests:** E8 route (gates, denylist, cache reuse, failure), resolver, E3/E4/saved-search acceptance and rejection, compiler golden; client: combobox keyboard, add/remove group, saved-search restore; e2e step; axe with the popover open; walkthrough screens.
- **Telemetry:** E8's catalog read already runs in the retrieval span `ihub.retrieval.operation=fields`. Add a counter for added filters used in E3 (`ihub.ifinder.browser.added_filters`, label `kind` = `terms`|`date`) through `server/telemetry/metrics.js`, so the owner sees whether the feature is used; never the field name as a label.
- **Security:** field ids are checked against iFinder's own list, never taken as free text into the query (4.7); values are quoted and escaped by the compiler; a filter only narrows the result, iFinder's rights apply unchanged. The field list exposes field names, not values, to users who may already search the profile.
- **Done when:** release note entry; `docs/projects.md`; `docs/iFinder-Integration.md` (where filters come from: the search profile, plus "+ Add filter" from iFinder's field list); swagger block for E8; `docs/telemetry.md` for the counter.

### 5.3 What can slip from release 1

From [product.md](implementation/product.md) section 4; the three complaints stay fixed without these:
abort on disconnect for the *old* routes (moves into S3b), facet-value prefix search, further sort options,
translations beyond en/de, the fast path, selection restore from `sessionStorage`, Undo (Remove still works),
editing a saved search (users delete and save again), the admin project editor's entry point (admins use the
project page), and the iFinder passage search of S10 (the local excerpt covers it). Nothing in S1, S5 or S9 can slip.
S12 is not part of release 1's GA criteria; it ships in the first release after it merges. S8's code ships in
release 1 either way; if a pilot's `getfacetentries` recording does not match the contract read from the source
(4.7), the Folder facet stays hidden through `capabilities.tree: false` until the parser is fixed, so it never
blocks the release.

## 6. Test and verification strategy

Details: [qa.md](implementation/qa.md).

### 6.1 Pyramid

| Layer | Where | About | On PR |
| --- | --- | --- | --- |
| Server unit (parsers, compiler, error mapping, cursor, redaction, reading length) | `server/tests/*.test.js` | 150 | yes |
| Contract (recordings → production parsers, strict; stand-in ↔ newest recording) | `server/tests/ifinder-recordings.contract.test.js`, `ifinderStandIn.test.js` | 40 | yes |
| Route / integration (supertest against the stand-in on loopback) | `server/tests/ifinder-browser-*.test.js` | 60 | yes |
| Privacy and telemetry (sentinel query, labels) | `server/tests/ifinder-browser-privacy.test.js`, `telemetry-ifinder-browser.test.js` | 20 | yes |
| Client unit (Jest + RTL) | `tests/unit/client/ifinder-browser-*.test.jsx` | 90 | yes |
| Security (authz matrix, injection) | `tests/security/` | 15 | yes |
| E2E (Playwright, `page.route` mocks; one nightly smoke against the stand-in) | `tests/e2e/ifinder-browser*.spec.js` | 20 | yes, new job |
| Accessibility (axe per state, keyboard scripts) | `tests/e2e/accessibility.spec.js` | 8 scans, 6 scripts | yes |
| Parity, load, manual | scripts and charters | — | release gate |

### 6.2 Recordings, fixtures and the stand-in

- **Layout:** `tests/fixtures/ifinder/recordings/<ifinderVersion>/<call>.<variant>.json` plus a `manifest.json`
  (version, date, source `reference-install` or `pilot-<letter>`, anonymiser version, file hashes). Variants for
  `getconfiguration` (default user, one profile, legacy `_facet.*`, no hierarchical facet, translations, 403),
  `getfacetentries` (root, level 2 and 4, empty node, more than one page, with a query, include and exclude
  filters, a filter value containing `*` and one containing `?` next to values that the wildcard would
  match, unknown node, 403), public search (browse newest first with facets, teasers, filters, page 2, 0 hits,
  more than 10,000 hits, date sort) and errors (400 bad query, 403, 404, 500, timeout, an HTML error page).
- **Who:** the iFinder team records reference installs of every supported version with a test user; pilot
  admins record with `ifinder-record.mjs` through iHub's own token path, and `ifinder-anonymise.mjs` runs on
  their machine (keyed pseudonyms that keep keys, field names, enum-like values, numbers, U+001F structure and
  `<em>` tags; tokens and cookies dropped; a deny-list scan refuses the file).
- **Drift fails:** the strict parser test per recording; the shape snapshot per version
  (`tests/contract/ifinder-shapes.json`) shows the diff in the PR that adds a version; the stand-in test keeps
  the stand-in in the newest recording's shape; at runtime the fallback and `unreadable` outcomes and the admin
  "Test" button ("facets: from iFinder | fallback") make production drift visible.
- **Stand-in** (`server/tests/golden/surfaces/ifinderStandIn.js`): additive options, defaults equal today's
  behaviour so the existing goldens do not change: `getfacetentries`, several profiles, facet blocks, filters,
  sort, teasers, per-user ACL from the JWT subject, fault injection, `defaultKey`, and a `replay` mode from a
  recordings directory.

### 6.3 Privacy

One sentinel query per test, run through search ok / 400 / 500, a saved-search miss, facet and folder calls and
the batch; assert it is absent from every log record (all levels), progress event, problem `detail`, span
attribute, metric label and audit entry. A nightly grep over the e2e server log for the e2e sentinel. The same
for e-mail addresses and JWT subjects at info and above.

### 6.4 Parity with the searchbar (a measurement since O3)

Since O3 (2026-12-10) "like in the app" means iFinder inside an iHub chat, so parity with the searchbar is no
longer a GA gate (7.4). The harness stays because it measures two things the team still needs to see: whether
iHub's folder counts (internal API) and result totals (public API) disagree (K11, pre-mortem 5), and whether
iHub's hits drift away from the searchbar's after an iFinder upgrade (README risk E3). The pass mark below is the
target the report is read against; missing it is reported and explained, not a reason to stop the release.


- **What is compared:** for each query, the ids of the top 20 in order, `total`, the top 10 `(value, count)` of
  each facet, and the folder children of the root and one level down.
- **How:** `scripts/ifinder-parity.mjs` at the pilot runs the same query as the same user against iHub (E3) and
  the searchbar's internal search (request taken from a HAR, T5), A-B-A to detect index changes. Query text stays
  in a local corpus file; the report carries HMAC hashes, class and the first difference.
- **Corpus:** per pilot, 3 profiles (one with a hierarchical facet) × 10 queries across classes (keyword, phrase,
  IntraFind syntax, umlauts, browse without a query, with filters, folder) = 30, written by the pilot's key user.
- **Target (not a gate):** at each of two pilots, ≥ 28 of 30 exact and ≥ 9 of 10 per profile, every difference
  explained in the pilot report. No sign-off by the product owner is needed. A systematic difference (K11) is
  reported; it does not move E3 to the internal API (O4, closed 2026-12-10).
- **Fallback:** two testers run the same 30 queries side by side with a screenshot checklist; the same target
  applies. Screenshots and the filled checklist stay at the pilot customer, like the corpus; only the verdict per
  query hash is shared, and nothing from a pilot is committed to the repository.
- **In CI:** the stand-in cannot prove parity; it proves that iHub sends the recorded request semantics and maps
  the recorded answer correctly.

### 6.5 Security tests

Authz matrix entries for E1–E6 (anonymous, signed in without grant, with grant, admin), grant keys `*` / id /
definition id; injection tables for filters, folder levels and document ids; cursor tampering; XSS for
snippets, labels and the content route; three-principal redaction (S9); SSL whitelist with a whitelisted and a
non-whitelisted host for every new iFinder call (CLAUDE.md).

### 6.6 Accessibility (checkable)

Result list: `role="listbox"` with `aria-multiselectable`, roving `tabindex`, Space toggles, Shift+↓ extends,
`aria-disabled` plus text for "In project". Folder: `role="tree"` with `aria-expanded`, `aria-level`, lazy
children announced. Facets: `fieldset` / `legend`. One polite announcer: result counts, "Showing 21–40 of 143",
selection changes, profile switch. Focus: review heading on open; first new row after "Load 20 more"; Documents
heading after adding; returned to the trigger after the preview. No drag and drop; Undo without a timeout;
contrast of badges ≥ 4.5:1; 200 % zoom without loss; target size ≥ 24 px (WCAG 2.2). Manual: NVDA + Firefox and
VoiceOver + Safari through the full flow (charter X6).

### 6.7 Performance

| Budget | Measured where | Value |
| --- | --- | --- |
| iHub overhead on E3 (route − upstream) | stand-in with a fixed 200 ms upstream | p95 ≤ 150 ms |
| E3 page 1 with facets, end to end | pilot index; `ihub.ifinder.browser.duration` | p95 ≤ 1.5 s (GA gate), alert 3 s |
| Next page | same | p95 ≤ 1.0 s |
| Facet values / folder children | same | p95 ≤ 1.0 s / ≤ 0.8 s |
| Batch of 200 with the existence check | stand-in | ≤ 3 s, one write |
| Dialog open → first results | Playwright `performance.mark` on the stand-in | ≤ 2 s |
| Render 20 more rows | RTL profiler / trace | ≤ 100 ms |
| Browser chunk | bundle report | ≤ 45 KB gzip, lazy |

Load: `tests/load/scenarios/ifinderBrowse.mjs` (open, search, two filters, load more, expand two folders, add 10)
against `tests/load/stub/server.mjs` at 300 ms ± jitter; profiles 5, 50 and a spike to 150 virtual users. Pass:
budgets met, no 5xx except injected, event-loop lag p99 < 100 ms, the per-user limit not hit at 50 users. Read
amplification (F12): 3 users × 150 linked documents, iFinder calls per turn and cache hit rate, reported.

### 6.8 Exploratory charters

X1 real profiles vs the searchbar (90 min) · X2 collecting 40 documents for a tender (60) · X3 big folder trees
with umlauts and deep paths (60) · X4 a shared project as members with different rights (90) · X5 failure modes:
iFinder down or slow, 403 profile, expired token mid-session, offline (60) · X6 keyboard and screen readers (90)
· X7 saved searches: count vs best N, filters, a removed profile (45) · X8 small screens: 1366 × 768 at 125 %,
tablet, phone, 200 % zoom (45).

### 6.9 Regression watch

Chat iFinder tools (shared search, error mapping, reading length), the law-consultation golden (stand-in),
smart-collection projects, existing `ifinder-query` and `ifinder-document` items (schema, quota weight,
estimates), the other add-dialog tabs (sizing, focus), the chat profile picker and the admin search-profiles route
(`isDefault`), chat attach of an iFinder document, route crawl and response-shape checks (removed routes).

## 7. Ship plan

### 7.1 Exposure

No flag (D-1). Exposure is the existing iFinder grant (`permissions.integrations`), which S1a makes the picker,
the item kinds and reads respect. Because the same grant gates the chat, a **group pilot** works only where
iFinder is not yet granted broadly in chat; elsewhere the pilot is **per installation** (staging or a
pre-release build). Emergency off at an installation: `platform.projects.kinds` switches the two iFinder kinds
off (exists today, hides the tab).

### 7.2 Phases

| Phase | Who | Duration | Ships | Exit |
| --- | --- | --- | --- | --- |
| 0 | Every customer, next release | — | S1a, S1b (live bugs, baseline metrics) | release notes published; 4 weeks of baseline data at the internal installation |
| 1 | IntraFind's own iHub with iFinder (bid and pre-sales teams) | 2 weeks | S2–S11 | no open blocker; parity dry run done internally and its differences reported (a measurement since O3); usability round 2 done |
| 2 | Pilot: two customers, one with a works council and a large SharePoint tree, one with many profiles per user; iFinder 6.9+ with `fi_ifinder_allow`; user projects and sharing in use | 6 weeks (one tender cycle) | release candidate | go/no-go (7.4) |
| 3 | General availability | — | the release; What's New; docs | 90-day metric review |

### 7.3 Monitoring during pilot and after GA

Dashboard on `ihub.ifinder.browser.requests` by operation and outcome, `.duration` p95 by operation,
`profile_config.fallbacks` by reason, `projects.items.linked` by origin and count bucket,
`projects.items.unreadable` by reason, `ifinder.read.chars` by cut. Alerts: search p95 > 3 s for 10 minutes;
`upstream_error + timeout` > 2 % of searches; `unreadable` on `folder_children` > 0 after an iFinder upgrade;
fallback > 5 % of sessions. The pilot customers export these series weekly (counts and histograms only; no user
labels exist).

### 7.4 Go/no-go for GA

1. All slices of release 1 done (S12 is not one of them: it is not a GA criterion and ships when it is ready), except that the Folder facet may ship hidden when a pilot's `getfacetentries` recording does not match the contract (5.3); S9a and S9b verified in a shared project with a member lacking rights.
2. ~~Parity at both pilots: ≥ 28 of 30 (3 profiles × 10 queries) and ≥ 9 of 10 per profile, differences explained and signed off (or O3 answered "parity not required").~~ **Removed by O3 (2026-12-10): parity with the searchbar is not required.** The parity run still takes place at both pilots and its report is part of the go/no-go material (6.4), without a pass mark. The number is kept so that the other items keep theirs.
3. p95 search ≤ 1.5 s and errors ≤ 2 % over the last two pilot weeks; load profile at 50 users passed.
4. A log review at both pilots finds no query text, filter value or document title in iHub's logs, spans or audit at the default level; the sentinel tests green.
5. axe clean with no new known violations, keyboard scripts green, NVDA and VoiceOver passes without blocker.
6. Usability round 2 meets M1; at most one critical finding open, none at 1366 × 768 or 125 % scaling (else the same component goes full screen, README 3.3).
7. The Q9 wording test is scheduled with the pilots (it decides only whether "Keep this search" later becomes an equal choice, O2; it does not gate GA).
8. The works council / data protection officer at the pilot customer accepted the data-protection text.
9. No open severity 1 or 2 bug; rollback rehearsed to the S1 release.

### 7.5 Success metrics

| # | Metric | Target 90 days after GA | Source |
| --- | --- | --- | --- |
| M1 | Time to add 20 known documents from one profile | under 2 minutes, under 30 clicks | usability study, before and after |
| M2 | Documents per iFinder add (median bucket) | `2-5` or higher | `ihub.projects.items.linked` `count_bucket` |
| M3 | Share of active projects with an iFinder item | ×2 | gauge over stored projects (counts only) |
| M4 | Browser sessions ending without an add or a saved search | under 40 % per week | `ihub.ifinder.browser.sessions` |
| M5 | Searches with zero hits | under 15 % | `requests{outcome=empty}` |
| M6 | iFinder reads that are cut | halved | `ifinder.read.chars{cut}` |
| M7 | p95 search latency | ≤ 1.5 s | `browser.duration{operation=search}` |
| M8 | Saved searches with filters as a share of iFinder adds | ≥ 5 % while it is a link; ≥ 15 % once it is an equal choice (O2) | `items.linked{kind=ifinder-query}` |
| M9 | Support tickets "iFinder in projects" per pilot and month | halved; none about titles or logs | support tags |
| M10 | Parity with the searchbar | reported per pilot, no target since O3 (2026-12-10) | parity harness |

### 7.6 Release notes in `docs/releases/next/`

Written with `/document-feature` in the PR that ships each capability; admins are the readers.

| File | Title (draft) | Slice |
| --- | --- | --- |
| `breaking-changes.md` | Projects: iFinder Documents in Projects Follow the iFinder Grant | S1a |
| `fixes.md` | iFinder: Search Terms Are No Longer Written to the Server Log | S1a |
| `fixes.md` | Projects: iFinder Errors Name the Cause (Bad Query, Profile Not Allowed, Timeout) | S1b |
| `features.md` | Projects: Search, Filter and Browse iFinder and Add Many Documents at Once | S6c (S2–S8) |
| `breaking-changes.md` | Projects: A Saved iFinder Search Counts as Its Hits Against "Items per Project" | S5 / S7 |
| `fixes.md` | Shared Projects: Members No Longer See Titles of iFinder Documents They Cannot Open | S9b |
| `breaking-changes.md` | iFinder: Linked Documents Are Read up to 50,000 Characters (One Setting for Projects and Chat) | S10 |
| `features.md` | Chat: Add iFinder Documents from an Answer to a Project | S12 |

A downgrade below the S1a release makes saved searches with filters unreadable; the S7 note says so.

### 7.7 Docs to update (no new file, so `docs/SUMMARY.md` stays)

`docs/projects.md` (adding documents, reading length, what members see, smart collections, D-4, API),
`docs/iFinder-Integration.md` (prerequisites and version matrix, the new field, the internal calls used,
troubleshooting), `docs/projects-data-protection.md` (titles, iFinder row, logs, audit, iFinder's own query log),
`docs/telemetry.md` (every new metric and label), `docs/logging.md` (the changed log lines), `docs/integrations.md`
(iFinder 1.3.0), `docs/answer-sources.md` (the source field `linkKind`, S12). Customer communication (works-council one-pager, admin pre-upgrade checklist, intranet text en/de)
and the support FAQ are in [product.md](implementation/product.md) section 5.

### 7.8 Rollback

Per installation: switch the iFinder kinds off in `platform.projects.kinds`, or revoke the grant for a group.
Per release: downgrade to the S1 release, which already accepts `filters` and `sort` on saved searches
(expand-first). Below it, saved searches with filters fail validation; the release note says so. No data
migration runs in either direction.

## 8. Security review

Details, evidence and all 53 controls: [security.md](implementation/security.md).

### 8.1 Threat model (summary)

| Threat | Today | Control (slice) |
| --- | --- | --- |
| **ACL leak in shared projects**: titles, saved queries, filter values, error messages, audit entries, `knowledge_list`, cache entries | Leaks (K4, F8) | Per-viewer probe and redaction (S9b), counts not names to the model (S9a), names from the adder's check (S5), audit without titles (S1a, S5), cache key per user (S7) |
| **Query privacy**: logs, progress events, error bodies, URL logs, spans, metrics, audit | Leaks (K1) | Sentinel tests over every sink (S1a, S1b, every slice); POST bodies; no query in labels or attributes |
| **Injection** into iFinder query syntax through filters, folder levels, document ids, cursor | Possible for ids (K10) | Structured filters compiled on the server (S3a); `URLSearchParams` only and refused characters on the internal call (S4b); one id rule (S1a) and one escaping function for every `_id` query (2026-12-04, [09](2026-12-04%2009%20Wide%20document%20id%20rule.md)); signed, user-bound cursor (S3b) |
| **Authorization bypass**: grant, pinned profile, project membership for `inProject`, admin views | Present (F6, K2) | `ifinderGate` on every route (S1a, S2); validated profile used (S1a); project `use` check before marks (S3b); `edit` on batch (S5); admin redaction (S9b) |
| **Stored XSS** through the content route, snippets, labels, deep links | Present for the content route (K3) | Safe content types (S1a); segments only, no `dangerouslySetInnerHTML` (S3a, S6b); labels as text; `http(s)` deep links only (S6c) |
| **SSRF / TLS**: base URL is admin config; every call through `httpFetch` | Correct today | New calls through `throttledFetch` → `httpFetch` with the SSL whitelist; tests with a whitelisted and a non-whitelisted host (S3b, S4b) |
| **Resource exhaustion**: facet fan-out, deep paging, batch of 200, 403 storms | No limits on the picker | Per-user limiter, caps, facets on page 1, 1,000-hit ceiling, negative cache, bounded existence check (S2–S5) |
| **CSRF and cross-origin reads** on the new routes | `authToken` is `SameSite=lax` (`utils/cookieSettings.js:75-79`) and bodies are JSON only (`middleware/setup.js:471`); but a CORS `*` with credentials echoes any origin (`setup.js:353-366`), so a same-site sibling origin can send a credentialed JSON request and read the answer | The `ifinderGate` refuses a request whose `Origin` is present and neither the iHub origin (`isSameOriginRequest`, as `jwtAuth.js` uses for the embed cookie) nor in the configured CORS allow-list with an explicit host (S2), and the batch-add routes E5 and E6 use the same middleware (S5); tests on E1–E6: a credentialed cross-origin JSON request from an unlisted origin is refused, a form-encoded POST is refused, a same-origin request passes; support checks whether any customer runs CORS `*` with credentials (security Q-S7) |
| **Explore** (v1.1): another user's chat or a shared view reaching recorded filters | Not built | Owner only with `nonOwner === false`; `explorable` and filters stored outside the transcript (K18) |
| **Selection in `sessionStorage`** on a shared computer | Not built | Keyed by user, document ids and profiles only (no titles), 8-hour expiry, cleared on logout and on a change of user; titles are fetched again as the current user on restore, so a document opened no longer is never named (S6b) |

### 8.2 GA-gating controls by slice

| Slice | GA-gating controls |
| --- | --- |
| S1a | C1 grant on every route, C2 grant on add and read, C3 validated profile, C4 no search content in logs, C5 no URL queries in `httpFetch` logs, C6 safe content types |
| S3a, S3b | C14 strict body, C15 filter compiler, C16 snippet segments, C17 project check before `inProject`, C21 privacy-safe telemetry |
| S4b | C23 `facetId` membership, C24 internal-API parameter builder, C25 call through `httpFetch` |
| S5 | C28 batch authorization, C29 server-side names, C31 audit without titles |
| S7 | C37 stored filters recompiled, C38 profile and grant re-checked on read |
| S9a, S9b | C43 viewer probe, C44 saved query only for callers with edit right (O6), C45 counts to the model, C46 adder's title, C47 admin views, C49 cached text only after the reader's own check |
| S10 | C50 every length clamped |

### 8.3 Security relevance of the product owner's choices

- **O1 (answered: room per turn):** a client-set `ref.maxLength` up to 1,000,000 (`linkKinds.js:121, 140`) is
  clamped to the installation setting (C50); the passage search runs as the reader.
- **O2 (answered: a secondary link in release 1):** a secondary link means fewer saved searches in shared projects, so less
  exposure; it does not replace C44.
- **O6 (answered 2026-12-10: everyone with edit right):** C44 checks `permissions.canEdit`, the server's own edit
  flag, so every rule that takes edit right away (a member with the `user` role, the compliance view of a full
  admin, editors of a project whose owner is gone) also hides the saved search's query and filters. Someone who
  may change a project's sharing can always see what its saved searches look for; nobody else can.
- **O7 (answered 2026-12-10: fail closed):** an iFinder outage hides titles for that page load instead of showing
  titles the viewer may not be allowed to see (C43).

## 9. Consolidated pre-mortem

*It is June 2027. The browser shipped in March.* The roles' 38 failure stories collapse into eight that the
concept's own pre-mortem (README section 7) did not already cover.

| # | What went wrong | Mitigation in this plan |
| --- | --- | --- |
| 1 | **Query text still reached a log** through a path nobody listed (an upstream 400 body, a URL log behind a proxy, a library's debug line) | K1 inventory in S1a; sentinel tests over every sink in every slice; pilot log review is a GA gate |
| 2 | **The folder facet broke silently after an iFinder update**: the tolerant parser guessed, counts were wrong | Parser fails closed; recordings per version in CI; `unreadable` alert; admin "Test" shows the state |
| 3 | **Abort made things worse**: one closed tab failed everyone's profile list | K7 fixed and tested in S1b, before any route passes a client signal |
| 4 | **The upgrade surprised admins**: projects with saved searches were suddenly "full", small projects switched from loaded to searched, users without the grant lost iFinder in projects | Three `breaking-changes.md` notes with before/after; over-limit projects keep their items; admin pre-upgrade checklist; O5 |
| 5 | **Folder counts disagreed with result totals** because the two APIs filter differently | `filtered: false` surfaced in the UI; omission rules flipped per recording; parity harness compares folder counts |
| 6 | **The e2e suite never ran on PRs** and the tab swap broke the subpath deployment | New PR job (K13), specs at `/` and under a subpath |
| 7 | **The redaction probe doubled iFinder load** on every project view | 5-minute cache per viewer and items hash; probe only document items; probe span and calls watched in the pilot |
| 8 | **The 10-second interactive timeout was too short** on a slow pilot index | A constant, one-line change; p95 watched in the pilot before GA |

## 10. GitHub issue

**Decision (product owner, relayed 2026-12-02): a new issue** under epic #1036, not an extension of #2909.
#2909 is the cross-integration UX spec whose "done when" is a reviewed brief; this issue is the delivery of its
iFinder part. #2903 (item model), #2904 (knowledge provider) and #2908 (smart-collection iterations) are
referenced; #2908's iteration 2 would extend the old picker, so the two are sequenced: collection mode is built
once, in S6c. The issue, [#4098](https://github.com/intrafind/ihub-apps/issues/4098), carries the slices as a task
list, the acceptance criteria, test plan, security controls, rollout and open questions of this plan; #2909 points to it.
