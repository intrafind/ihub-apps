# S1b "Typed errors, abort, read classification, baseline metrics": test traceability

**Date:** 2026-12-03
**Slice:** S1b of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md) (section 5, S1b;
section 4.4 for the error mapping, 4.8 for telemetry), findings K6 and K7, controls C12 and C21 of
[implementation/security.md](implementation/security.md), and six carry-overs from the S1a review.
**Branch:** `feat/ifinder-browser-s1b` (based on `feat/ifinder-browser-s1a`).

This page says which test proves which acceptance criterion and carry-over, which decisions the slice
took and why, and how to continue. Read it before you change a file listed here.

## How to run

```bash
# Node 24 (see .nvmrc). Seed contents/ first in a fresh worktree, as CI does:
node -e "import('./server/utils/setupUtils.js').then(m => m.performInitialSetup())"
npm run test:server -- ifinderErrorMapping
npm run test:server -- iFinderSearchProfiles.singleflight
npm run test:server -- ifinder-picker-abort
npm run test:server -- projects-item-read-classification
npm run test:server -- telemetry-ifinder-browser
npm run test:server -- httpConfig.fetch-timeout
npm run test:server -- telemetry-span-id-redaction
npm run test:server -- request-id.test
npm run test:server -- ifinder-files-detail
npm run test:server -- ifinder          # every iFinder file, S1a's included
npx jest --config tests/config/jest.config.js tests/unit/client/api-retry-policy
# The review round (see "Review round: findings → fix → test" below)
npm run test:server -- s1b-qa-               # the independent QA tests (jest files)
node --test server/tests/s1b-qa-profiles-singleflight.test.js server/tests/loop/llmClientRequestIdLog.test.js
npm run test:server -- ifinder-picker-review-fixes
npx jest --config tests/config/jest.config.js tests/unit/client/project-item-pickers tests/unit/client/projects-api
```

## Where the code is

| What | File |
| --- | --- |
| `IFinderError`, `fromResponse`, `fromFailure`, `factsOf`, `toServiceError` (the one mapping of 4.4), `outcomeOf`, `knowledgeCodeOf` | `server/services/integrations/ifinder/IFinderError.js` |
| Abort on client disconnect, interactive deadline | `server/utils/requestSignal.js` (`requestSignal`, `interactiveSignal`); `ifinderConfig.js` `interactiveTimeoutMs` (at most 10 s) |
| The old picker routes: deadline, abort, mapping, metrics | `server/routes/projectItemRoutes.js` `runPickerRequest`, `ifinderPickerGate` |
| Single flight with its own deadline, negative 403 cache | `server/services/integrations/iFinderSearchProfiles.js` (`untilAborted`, `failures`) |
| Errors thrown at the HTTP edge and kept through wrappers | `iFinderService.js` (`fetchIFinder`, `readJson`, `_handleError`), `sources/IFinderHandler.js` (`wrapIFinderError`), `connectors/ifinder/files.js` (`statusOf`, `rethrow`) |
| Read classification by facts; 0 hits is empty and not cached | `services/knowledge/ItemTextService.js`; `IFinderHandler.loadDocumentsByQuery`, `IFinderHandler.isCacheable`, `SourceHandler.isCacheable` |
| `timeout` on `httpFetch` | `server/utils/httpConfig.js` `withDeadline`, `deadlineError` |
| `X-Request-Id`, `requestId` in problem bodies and log lines | `middleware/setup.js`, `utils/errorResponse.js`, `middleware/errorHandler.js`, `utils/logger.js` |
| No retry of a timed-out interactive GET | `client/src/api/utils/retryPolicy.js`, used by `client/src/api/client.js` |
| Document and profile ids on spans | `server/telemetry/spanRedaction.js` `redactIdSegments` |
| Metrics | `server/telemetry/metrics.js` (`recordIFinderBrowserRequest`, `recordProjectItemLinked`, `recordProjectItemUnreadable`); `services/projects/itemLinkTelemetry.js` (`countedAdd`) |

## Criterion and carry-over → test

| Criterion / carry-over | Test file → test (Given/When/Then title, shortened) |
| --- | --- |
| AC1 upstream 400 → 400 `VALIDATION_FAILED`, pointer `/q` | `ifinderErrorMapping.test.js` → "Given iFinder answers 400, when the picker searches …" and the table row "an upstream 400 on a query call" |
| AC2 403/429/503/504/refused/timeout → 403/429 + `Retry-After`/503/502/502/504, never 500, no upstream body in `detail` | `ifinderErrorMapping.test.js` → route tests per status (sentinel body checked), "refuses the connection", "never answers"; the mapping table; `Retry-After` in seconds, as an HTTP date, capped, defaulted to 5 s |
| AC3 single flight survives the first caller's disconnect (K7) | `iFinderSearchProfiles.singleflight.test.js` → "when the first caller goes away, then the second still gets the list", "every caller goes away … cached for the next caller", "deadline passes … timeout" |
| AC4 socket close aborts upstream, outcome `aborted`, no error log | `ifinder-picker-abort.test.js` (real express app and socket; the stand-in sees its caller hang up; no duration recorded) |
| AC5 0 hits is not `SOURCE_GONE`; a disallowed stored profile is `INTEGRATION_SCOPE_NOT_ALLOWED` (K6) | `projects-item-read-classification.test.js` → "a saved search with 0 hits", "read again after a document arrives (0 hits is not cached)", "stored profile the reader may not use"; also "a title containing forbidden is SOURCE_FAILED" |
| Negative 403 cache, 60 s (C12) | `iFinderSearchProfiles.singleflight.test.js` → "asked once", "older than 60 s … asked again", "500 or cannot be reached … not remembered"; `iassistantConversationWire.test.js` → "remembered for a minute", "a failed profile read … is not cached" |
| No `emitToolProgress` for interactive calls | `ifinder-files-detail.test.js` → "an interactive call (progress: false) emits no progress event at all"; the picker routes pass `progress: false` |
| Preview fetch with `dependency: 'ifinder'` and a timeout | `connectors/ifinder/files.js` `content` (headers-only deadline); covered by `ifinder-files-detail.test.js` (403 path) and the S1a content-type tests |
| Carry-over 1: `requestId` and `X-Request-Id` (incl. a 5xx) | `request-id.test.js` (200, 404, 400, 502, 500, a client-sent id not echoed, the log line carries the id, the OAuth shape unchanged) |
| Carry-over 2: no retry of a timed-out GET on the iFinder routes | `tests/unit/client/api-retry-policy.test.jsx` |
| Carry-over 3: `timeout` → `AbortSignal.timeout` + `AbortSignal.any`, a 504 | `httpConfig.fetch-timeout.test.js` (slow server, caller abort first, TLS whitelisted and not) |
| Carry-over 4: document ids on CLIENT and SERVER spans (C21) | `telemetry-span-id-redaction.test.js` (real SDK spans through `RedactingSpanProcessor`) |
| Carry-over 5: `ihub.projects.items.unreadable{reason}`, `not_granted` included | `projects-item-read-classification.test.js` (each reason); `telemetry-ifinder-browser.test.js` → "items.unreadable: kind and reason are closed" |
| Carry-over 6: no document id in the getContent progress event; generic files 404 `detail` | `ifinder-files-detail.test.js`; the golden `legacy-workflow/law-consultation-ifinder.json` with the row `ifinder-content-progress-without-document-id` in `server/tests/golden/differences.json` |
| Baseline metrics, labels closed and allowed, no sentinel in any label, span attribute or log | `telemetry-ifinder-browser.test.js` |

## Tests changed to the new behaviour

| Test | Before | Now |
| --- | --- | --- |
| `ifinder-privacy-sweep.test.js`, `ifinder-privacy-logs.test.js` (saved search) | 0 hits threw `SOURCE_GONE`; 500, reset, doc 500 were `SOURCE_GONE` | 0 hits is an empty text; the failures are `SOURCE_FAILED` |
| `iFinderSourceHandler.test.js` | "throws when the query matches nothing" | answers an empty text, not cacheable |
| `iassistantConversationWire.test.js` | "A failure is not cached" with a 403 | 403 is cached 60 s; a 500 is not cached |

## Decisions taken in this slice

- The old picker routes wait at most 10 s for iFinder (`min(timeout, 10000)`), because the client gives up
  after 30 s and a picker is typed into.
- `metadata` is an operation label: the old metadata picker route needs one.
- An upstream 403 or 404 on a profile-bound search is `INTEGRATION_SCOPE_NOT_ALLOWED` (backend.md, E3); on a
  document call it is `FORBIDDEN` / `NOT_FOUND`.
- A missing sign-in for the token exchange is 409 `INTEGRATION_AUTH_REQUIRED`.
- 429 and 503 without a usable `Retry-After` (missing, malformed, 0 or a date in the past) default to 5 s; a
  sent value is capped at 120 s. Only delay-seconds and the three HTTP date forms of RFC 9110 are read.
- The negative cache keeps only iFinder's own 403, not token errors, so a fixed sign-in works at once.
- The shared profile read runs with its own deadline (30 s by default) and no caller's signal.
- The download deadline covers the response headers only, so a large file is not cut off half way.
- Search profile path segments are redacted on spans too (plan 4.8: no profile id on spans).
- The request id is always minted by the server; an inbound `X-Request-Id` is not echoed. The logger now
  adds `requestId` to every log line of a request, so the id a user quotes finds the lines.
- `ihub.projects.items.linked` counts the JSON adds of the user and admin routes (`origin` `single` /
  `admin`, `count_bucket` `1`); uploads are counted by `ihub.upload.requests`.
- Only iFinder items are classified by the typed error's status (`knowledgeCodeOf`). A page item keeps
  S1a's rule, `fetchFailureCode(message)`, which reads the fetch message. S1a and S1b both changed this
  catch, and the merge of S1a at 9e549d0fe kept both rules.
- A saved search with 0 hits is not cached ("no matches now"); any other result keeps the handler's TTL.
- The outcome label is taken from the mapped answer, so a 400 on the search is `invalid_query`.

## Review round: findings → fix → test

The review of PR #4126 (tester, reviewers, code review) was fixed in one round. The tester's tests
(`server/tests/s1b-qa-*.test.js`, commit 3314da6a2) were not changed apart from renaming the blocks
that were marked DEFECT; all of them pass. Every other fix has a test that fails without it.

| Finding | Fix | Test |
| --- | --- | --- |
| T1 a POST whose signal already fired crashed the process (node-fetch destroys the body) | `httpConfig.js` `sendHttpFetch` throws an `AbortError` before connecting; `iFinderScopes.listScopes` rethrows when the caller's signal fired instead of offering the default | `s1b-qa-aborted-post-crash.test.js`, `s1b-qa-picker-abort-profile-read.test.js` |
| T1 follow-up: the chat scope list must end quietly when its client leaves | `routes/integrations/scopes.js` `answer` drops the failure once the client left | `integrationScopesRoute.test.js` → "when the client leaves, then the route ends without an error" |
| RV5 changed by T1: a profile list cut off by the picker's deadline | answered 504 `timeout`; iFinder's own failure still offers the default | `ifinder-picker-review-fixes.test.js` → "RV5" |
| T2 / I1 / CR-nit2 malformed or 0 `Retry-After` | `IFinderError.js` `retryAfterMsOf` (RFC 9110 forms only), `waitOf` | `s1b-qa-error-mapping.test.js` (Retry-After blocks) |
| T3 a 2xx search answer whose body is `null` | `iFinderService.search` throws `IFinderError` kind `shape` | `s1b-qa-error-mapping.test.js` → "JSON body is `null`" |
| T4 / CR-nit7 a read started before `reset()` still wrote; a shared read started for an aborted caller | `iFinderSearchProfiles.js` `generation`, `startLookup`; an aborted caller starts nothing | `s1b-qa-profiles-singleflight.test.js` → "a read that started before reset()" |
| T5 a timeout above 2^31-1 ms aborted after 1 ms | `httpConfig.js` `deadlineMsOf`, `MAX_TIMER_MS` | `s1b-qa-telemetry.test.js` → "a timeout above 2^31-1 ms is capped" |
| L3 download deadline with 0, negative or huge timeout | `files.js` uses `deadlineMsOf` | `ifinder-picker-review-fixes.test.js` → "L3" |
| CR1 the client never cancelled a picker request | `retryPolicy.js` `isCancelledRequest`; `apiErrors.js` `isCancelled`; `requestHandler.js`; `projects.js` passes `signal`; `ItemPickers.jsx` aborts on unmount, on profile change and before a different search | `tests/unit/client/project-item-pickers.test.jsx` → "cancels what it no longer needs (CR1)"; `projects-api.test.jsx`; `api-retry-policy.test.jsx` |
| CR3 the picker deadline did not cover the throttle queue | `requestSignal.js` `untilAborted` (250 ms grace) in `runPickerRequest` | `ifinder-picker-review-fixes.test.js` → "CR3" |
| RV4 / CR5 a TypeError in a picker was answered 502 "iFinder could not answer" | `IFinderError.js` `isIFinderFailure`; `runPickerRequest` rethrows other failures (500, outcome `other`) | `ifinder-picker-review-fixes.test.js` → "RV4 / CR5" |
| CR-nit8 "not configured" 404 was not counted | outcome `not_configured` (closed set in `metrics.js`) | `ifinder-picker-review-fixes.test.js` → "CR-nit8" |
| I2 the files connector emitted progress under shared chat ids | `files.js` passes `progress: false`; `tools/iFinder.js` skips the profile-name read for `progress: false` | `ifinder-picker-review-fixes.test.js` → "I2"; `s1b-qa-picker-abort.test.js` deadline test |
| L1 a refused profile was named in `detail` | `SEARCH_PROFILE_NOT_AVAILABLE_MESSAGE` in the picker and the files connector | `ifinder-picker-review-fixes.test.js` → "L1" |
| L2 profile ids in log lines | dropped from the `IFinderService` lines, `authDebugService` and `resolveToolSearchProfile` | `ifinder-privacy-logs.test.js` → the PROFILE_SENTINEL block |
| RV1 the LLM client overwrote the request's `requestId` on its log lines; the translations route minted its own | `LLMClient.js` logs `llmRequestId`; `dataRoutes.js` logs none | `loop/llmClientRequestIdLog.test.js`; `translations-route.test.js` |
| RV2 / CR-nit6 span redaction rewrote every `/docs/` path | `spanRedaction.js` patterns anchored on `/search-profiles/` | `telemetry-span-id-redaction.test.js` (swagger and foreign paths unchanged) |
| CR4 what `ihub.projects.items.unreadable` counts | `ItemTextService.js` `countUnreadable` (no estimate reads; page refusals and gone link originals counted) | `projects-item-read-classification.test.js` → "CR4" |
| CR-nit5, Sonar S3358 / S3776 | `IFinderError.js` `KIND_BY_NETWORK_TYPE`, `causeChain`, `FACT_READERS`; `httpConfig.js` `outboundFailure`, `assertHttpScheme`; `isAbortedIFinderError` and `upstreamError` removed | covered by the tests above, behaviour unchanged |
| RV3 / CR2, CR-nit1, CR-nit3, CR-nit4 | release notes (`breaking-changes.md` timeout entry, `fixes.md`, `features.md`), `iFinder-Integration.md`, `telemetry.md`, `logging.md` | `mdbook-release-notes.test.js` |

Tests changed to the decided behaviour in this round: `telemetry-span-id-redaction.test.js` (a bare
`/x/docs/…` path is no longer redacted, RV2) and `ifinder-privacy-logs.test.js` ("Searching in profile"
carries no `profileId`, L2).

## How the tests are built (for the next person)

- **Stand-in iFinder:** an `http.createServer` with a `mode` variable (`ok`, `empty`, `hang`, a status),
  pointed at by `h.setPlatform({ iFinder: { baseUrl, defaultSearchProfile: 'standard', timeout } })`. Keep
  `timeout` small (300 ms) to test deadlines; a document fetch waits `timeout + 30 s`, so test deadlines on a
  search.
- **Metrics:** a fake meter through `initializeMetrics({ getMeter })`, recreated in `beforeEach`.
- **Spans:** `TracerProvider` with `RedactingSpanProcessor(new SimpleSpanProcessor({ exporter }))` and an
  `InMemorySpanExporter`.
- **Real sockets:** `ifinder-picker-abort.test.js` mounts `registerProjectPickerRoutes` on express with a
  middleware that sets `req.user`; the files tests mount `routes/integrations/files.js` and register the
  connector as `ifinder-document-id-routes.test.js` does.
- **A fresh worktree** has no `contents/config/groups.json`; tests that do not use the tier harness read it.
  Seed `contents/` as shown under "How to run".

## Not covered here, and why

- The request throttler does not drop a queued entry whose signal fired: the picker stops waiting for it
  (`untilAborted` in `runPickerRequest`), and the entry sends nothing once it gets its slot, because
  `httpFetch` refuses an aborted signal before it connects.
- Log lines of the iAssistant integration still carry search profile ids; they are outside this slice.
- The e2e authz matrix was not changed: no route was added or removed, and the answers of the changed routes
  are covered by the server tests above.
