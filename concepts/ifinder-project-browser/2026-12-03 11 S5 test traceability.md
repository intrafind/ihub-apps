# S5 "Batch add": test traceability

**Date:** 2026-12-10 (the series keeps the folder's 2026-12-03 prefix)
**Slice:** S5 of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md) (section 5.2 S5;
4.2 E5/E6, 4.6 D-4 and K9, 4.8 telemetry, 8.1 the CSRF/Origin row) and
[implementation/backend.md](implementation/backend.md) / [implementation/security.md](implementation/security.md)
(C28 to C32).
**Branch:** `feat/ifinder-browser-s5` (based on `feat/ifinder-browser-s2`).

This page says which test proves which acceptance line, which decisions the slice took and why,
what the iFinder source says, and how to continue. Read it before you change a file listed here.

## How to run

```bash
# Node 26 (see .nvmrc).
cd server
node --test tests/projects-batch-add.test.js       # E5, E6, Origin, telemetry, privacy
node --test tests/projects-quota-weight.test.js    # D-4 at every quota site
node --test tests/projects-routes.test.js tests/projects-ifinder-tier.test.js
node --test tests/projects-ifinder-writes.test.js tests/projects-ifinder-stubs.test.js  # regression
node --experimental-vm-modules node_modules/jest/bin/jest.js ifinderBrowser s2-qa  # the moved Origin check
```

State at the end of S5 (`npm run test:server`, `npm run test:unit`):

| Suite | Before S5 | After S5 |
| --- | --- | --- |
| Server, node:test | 11080 tests, 11077 pass, 1 fail, 2 skipped | 11135 tests, 11132 pass, 1 fail, 2 skipped |
| Server, jest | 393 suites; 6158 pass, 2 skipped | unchanged |
| Unit (`tests/unit`) | — | 687 suites, 10553 pass |

The one failure on both sides is `mdbook-search-index.test.js`: the package `elasticlunr` is not
installed in this environment. It has nothing to do with projects.

## Where the code is

| What | File |
| --- | --- |
| E5 (`POST /api/projects/:projectId/items` with `{ items }`) | `server/routes/projectRoutes.js` (batch branch after the multipart branch) |
| E6 (`POST /api/admin/projects/:id/items` with `{ items }`) | `server/routes/admin/projects.js` |
| The shared route part: Origin guard, JSON only, audit, answer | `server/routes/projectBatchAdd.js` (`batchRequestGuard`, `sendBatchAdd`) |
| The `Origin` check, moved out of the browser routes and shared | `server/middleware/requestOrigin.js` (`isAllowedOrigin`, `createOriginGuard`) |
| The browser routes now use the shared guard | `server/routes/integrations/ifinderBrowser.js` (`browserOriginGuard`) |
| Validation (all or nothing) and the existence check | `server/services/projects/batchAdd.js` (`parseBatch`, `findDocuments`) |
| The batch itself: grant, profiles, dedupe, quota fill, one write | `server/services/projects/ProjectService.js` `addItems` |
| D-4 weight | `server/services/projects/projectConstants.js` `itemQuotaWeight`, `quotaWeightOf` |
| D-4 weight in the reported usage (`usage.weight`) | `server/services/projects/ProjectRepository.js` `usageOf` (stored on every write), `withUsageWeight` (filled in on read); client `client/src/features/projects/utils/projectItems.js` `usedItemWeight`, used by `validateItemCount`, `remainingItemSlots`, `validateUploads` and `projectView.js` `projectUsage` |
| Metric outcomes of a batch | `server/services/projects/itemLinkTelemetry.js` `countedBatchAdd`; `server/telemetry/metrics.js` `recordProjectItemLinked({ ..., items })` |
| Span `projects.items.add_batch` | `server/telemetry/traces.js` `withBatchAddSpan` |
| `query_logging=disable` really sent | `server/services/integrations/iFinderService.js` `search` |
| Tier batch `Location` | `server/routes/projectIFinderHandlers.js` `addIFinderDocuments` |
| Test helpers | `server/tests/helpers/projectsHttpApp.js` (real Express app for supertest), `ifinderTierHarness.js` |

## Acceptance line → test

`projects-batch-add.test.js` is "batch", `projects-quota-weight.test.js` is "weight".

| Acceptance line (plan 5.2 S5) | Test file → test (shortened) |
| --- | --- |
| 37 new and 3 existing → 201, 37 added, 3 `alreadyMember`, one mutate, one audit line without titles or queries | batch → "Given 37 new and 3 existing ids …" |
| Room for 10, 37 sent → 10 added, 27 `skipped: QUOTA_FILES` | batch → "Given room for 10 and 37 sent …" |
| No room → 413, nothing written | batch → "Given no room, then 413 QUOTA_FILES with details { limit, used } …"; "Given no room and only documents the project holds, then 200 …" |
| An id iFinder does not return for the adder → `skipped: NOT_FOUND` | batch → "Given an id iFinder does not return for the adder …" |
| A client-sent `name` is ignored | batch → "Given a client-sent name, then it is ignored …" |
| Saved search `maxResults: 20`, project at 85 of 100 → refused (D-4) | weight → "Given a saved search with maxResults 20 and a project at 85 of 100 …" |
| One invalid entry among 50 → 400, one `errors[]` entry, nothing written | batch → "Given one invalid entry among 50 …" |
| 201 entries → 400 | batch → "Given 201 entries, then 400 VALIDATION_FAILED at /items …" |
| Existence check as the adder, ≤ 50 ids per search (C29) | batch → "Given 120 new ids … searches of at most 50 ids each, out of its query log" |
| Hostile id rejected before iFinder (C29, C10) | batch → "Given a hostile id such as a"\|\|*:*\|\|"b …" |
| Grant (C1, C28) | batch → "Given a user whose groups lack the iFinder grant …"; E6 "… content admin whose groups lack the iFinder grant"; routes → "Given an owner whose groups grant no integration …" |
| Role checks (C28) | batch → "Given a member with the use role only …", "Given a stranger …", E6 "Given a user who is not a content admin …"; routes → describe "batch add of iFinder documents (S5)" |
| Profile per distinct profile | batch → "Given a search profile the adder may not use …" |
| iFinder failure mapped, nothing written | batch → "Given iFinder fails during the existence check …" |
| 200 ids within 3 s, bounded searches (C30) | batch → "Given 200 new ids … within its budget of 3 s with at most four searches" |
| Abort on client close (C30) | batch → "Given the client closed the connection …" |
| Origin check on E5 and E6, credentialed cross-origin JSON (8.1) | batch → "Given a credentialed cross-origin JSON request from an unlisted origin …", "Given no Origin but Sec-Fetch-Site cross-site …", "Given a same-origin JSON request …", "Given an origin the CORS allow-list names …"; tier → "Given a batch to a collection from an unlisted origin …" |
| No batch from an HTML form | batch → "Given a form-encoded POST with items[0][kind]=… 415 JSON_REQUIRED" |
| Tier batch `Location` is `/items` | tier → "Given a batch added to a collection, then 201 with Location of the collection items …" |
| Metric `ihub.projects.items.linked` with `origin` and `count_bucket` | batch → "Given a batch with every outcome …", "Given an invalid batch …"; E6 test (origin `admin`) |
| Span `projects.items.add_batch`; privacy of audit, span, metric | batch → "Given a batch, then the span … carries counts only …", "Given a refused batch, then its span fails with error.type only" |
| The usage bar and the client pre-checks measure what the server measures (review finding on #4196) | weight → describe "usage.weight: the weight a project reports"; repository → "Given an admin project stored without usage.weight …"; access → "weighs a saved iFinder search by its maxResults (D-4) …"; client `tests/unit/client/project-user-utils.test.jsx` → the four "(D-4)" tests |
| D-4 at every site (K9) | weight → describes "single add and _checkItemQuota", "batch add", "updateItem", "createAdminProject", "transfer", "the room of a ZIP archive", "the receive check of an upload", "a project over the limit after the upgrade" |

## What the iFinder source says

- `query_logging` missing means **enable**: the public API declares it with the default `enable`
  (`ifinder/webapp/api/src/main/openapi/openapi.yaml`, parameter `query_logging`), and
  `SearchController` reads it as `queryLogging.orElse(QueryLoggingOptions.ENABLE)`. iHub sent
  nothing for `queryLogging: false`, so its title lookups and existence checks were logged as user
  searches. `iFinderService.search` now sends `disable` or `enable` every time.
- An id search: the searchbar writes `_id:(a || b)`. iHub's existing code (the tier's title
  lookups) and the mock write `_id:"a" OR _id:"b"`, which is the same query for the query parser;
  S5 kept iHub's form. The ids pass the strict id rule of S1a first, so no id can widen the query.

## Decisions taken in S5

- **`itemQuotaWeight` at nine places, not seven.** The seven of K9, plus `updateItem` (a saved
  search asking for more results) and the receive check of an upload (`projectItemRoutes.js`
  `receiveUpload`), which counted items. The two ingest calls pass `_checkItemQuota` and are
  weighted through it. A stored `maxResults` that is not a positive integer weighs the default 10.
- **Grant before validation.** A user without the iFinder grant gets 403 even for a malformed
  batch; nothing about the body is checked for someone who may not use iFinder.
- **A profile the adder may not use skips its entries** (`INTEGRATION_SCOPE_NOT_ALLOWED`) instead
  of failing the batch, as backend.md says; any other iFinder failure fails the whole batch.
- **No room at all is 413, but nothing new is not.** When every entry is already a member, the
  answer is 200 with `alreadyMember`, even in a full project.
- **`skipped` entries carry `{ documentId, code }` only.** No `message` (C32 asks for our own text;
  none is needed when the code says it).
- **The audit entry holds counts and the project id only**, no project name and no profile id
  (plan 4.8 over C31, which also listed the profile id).
- **The Origin check applies to batch bodies only.** Single adds and uploads keep their behaviour.
  It also guards the batch branch of a smart collection.
- **JSON only.** `express.urlencoded({ extended: true })` turns `items[0][kind]=…` into an array, so
  an HTML form could post a batch; a batch with a non-JSON content type is `415 JSON_REQUIRED`.
- **One issue per field.** An empty id fails both length and pattern; `errors[]` names the field
  once.
- **No enforced batch deadline.** The 3 s for 200 ids is a measured budget (four bounded searches
  of 50 ids, each with iFinder's request timeout), plus abort when the client goes away.
- **`error.type` of a refused batch** follows `errorTypeOf`: an HTTP-status error is `http_<status>`
  (so `http_413`, not `QUOTA_FILES`).
- **No client code.** S6a's `addProjectItems` is not on this branch; the client comes with S6a.
  Exception: the quota math of the client (below).
- **`usage.weight` beside `usage.items` (review finding on #4196).** The server weighed a saved
  search by its hits, but the usage it reported was a plain count, so the usage bar read "5 of 100"
  for a project the server held full and the client let an add through to a 413. `usageOf` now
  stores `{ items, weight, bytes }`. `items` stays the count the cards show ("n documents");
  `weight` is what the usage bar, `validateItemCount`, `remainingItemSlots` and the upload
  pre-check compare with `limits.maxFiles`. The client never falls back to `usage.items`; a usage
  without a weight counts as 0.
- **Projects stored before `usage.weight`** get it filled in on read (`withUsageWeight` in
  `_loadUser`, `_loadAdmin`, `listOwned`, `listAdmin`, `scanUser` and the no-op path of an admin
  `mutate`), from the items; the document is written with it on its next change. List summaries
  are serialized from the full stored project (`includeItems: false` only leaves the items out of
  the answer), so they carry the filled-in weight too. Smart collections come from iFinder with a
  document count and no items: there `weight` is the count, since each document weighs one.
- **The admin overview total stays a count** (`server/routes/admin/projects.js`, a statistic
  labelled items).
- **Admin UI text not changed.** The help of **Items per project** still says "Every kind of item
  counts"; the UI slices (S6, S7, K16) own the copy that explains D-4.

## How to continue

- S6a adds `addProjectItems` in the client API and mocks E5/E6 with this answer shape:
  `{ items, added, alreadyMember, skipped: [{ documentId, code }] }`, 201 + `Location` or 200.
- When a new item kind needs a different weight, change `itemQuotaWeight` only; every site reads it.
- When a new route adds items, call `_checkItemQuota(project, { weight: itemQuotaWeight(item) })`
  and add a test to `projects-quota-weight.test.js`.
- A new route that takes a body a browser form could send uses `createOriginGuard` from
  `middleware/requestOrigin.js`; do not copy the check.
