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
- 429 and 503 without `Retry-After` default to 5 s; a sent value is capped at 120 s.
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

- Retrying a request the user cancelled in the client: unchanged, out of scope.
- `X-Request-Id` is not in the CORS exposed headers; the web client is same-origin. Add it when a cross-origin
  caller needs it.
- The e2e authz matrix was not changed: no route was added or removed, and the answers of the changed routes
  are covered by the server tests above.
