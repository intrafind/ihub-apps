# S1a "Privacy and access hardening": test traceability

**Date:** 2026-12-03
**Slice:** S1a of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md) (section 5.2), controls
C1–C6 and C10 of [implementation/security.md](implementation/security.md) (section 2, "Slice 1").
**Branch:** `feat/ifinder-browser-s1a`.

This page says which test proves which acceptance criterion and control, which defects the first test
round found and where the fix round fixed them, and how to continue. Read it before you change a file
listed here.

## How to run

```bash
# Node 26 (see .nvmrc); the runner refuses older versions
npm run test:server -- ifinder          # most of the files below
npm run test:server -- projects-ifinder # the grant and tier files
npm run test:server -- httpConfig.url-log-privacy
npm run test:server -- httpConfig.fetch-error-privacy
AUTHZ_SERVER_PORT=3391 AUTHZ_LLM_PORT=8997 npm run test:e2e:authz -- --trace off
```

## Criterion and control → test

| Criterion / control | Test file → test (Given/When/Then title, shortened) |
| --- | --- |
| AC1 grant, picker routes 403 `INTEGRATION_NOT_GRANTED` (C1) | `projects-ifinder-grant.test.js` (each picker route, no iFinder call, security event); `projects-ifinder-grant-reads.test.js` → "picker route through express … RFC 9457 problem" (`application/problem+json`, `title`, `detail`, no envelope); `tests/security/authz/cross-user-authz.spec.js` → "carol cannot use the iFinder project pickers" |
| AC1 grant, add of each `ifinder-*` kind (C2) | `projects-ifinder-grant.test.js` (user route); `projects-ifinder-grant-reads.test.js` → admin route per kind, admin project created with items, PATCH of a stored ref; `projects-ifinder-stubs.test.js` + `projects-ifinder-grant-reads.test.js` → smart collection add (no search, no write) |
| AC1 grant, shared-project read: no iFinder call, unavailable, unnamed (C2, O5) | `projects-ifinder-grant.test.js` (texts, no security event for a read); `projects-ifinder-grant-reads.test.js` → `unavailable` without names, `GET …/items/:itemId/text` 403 without names, `knowledge_list` without names, the `<projects>` prompt block, opening one's own smart collection; `ifinder-grant-tier.test.js` → the listing shape (`withheldDocOf`), the planner catalog, a citation's details/original/PDF 403 `INTEGRATION_NOT_GRANTED` |
| Grant on the smart-collection tier (reviewer S2) | `ifinder-grant-tier.test.js` → not offered (`NOT_GRANTED`), not listed, not opened from the cache, every write refused and counted once |
| Grant before the document id (security review #1) | `ifinder-document-link-checks.test.js` → content, text and details 403 before a 400 for a hostile id, no iFinder request |
| Grant keys `*`, installation id, definition id | `projects-ifinder-grant.test.js` → "the grant keys" |
| AC2 pinned profile P searched when Q is named (C3), pickers only | `ifinder-pinned-profile.test.js` (picker search, metadata, no profile) |
| Files routes refuse, never replace, a profile (reviewer M1) | `ifinder-pinned-profile.test.js` → `?scope=` other than the pinned one 403 with `details.available`, the pinned one read, an app-pinned profile with `appId` read, refused without it or for an app the user may not use, a bad `appId` 400 |
| Disallowed scope → 403 `INTEGRATION_SCOPE_NOT_ALLOWED` (C3) | `ifinder-pinned-profile.test.js` (picker search and metadata, files `/:id` and `/:id/content`, all with `details.available`, no iFinder call) |
| Download link in the checked profile, hit id checked (security review #8) | `ifinder-document-link-checks.test.js` → `profileId` sent (named profile, default), passed by the connector, another hit's id is "not found" and its link not followed |
| AC3 content type: `attachment`, `nosniff`, sandbox CSP (C6) | `ifinder-content-type.test.js` (HTML, SVG, XML, JS, PDF inline, comma lists, the inline allow-list, `text/xsl`, `multipart/x-mixed-replace`, script → octet-stream); `ifinder-content-type-matrix.test.js` (xhtml, text/xml, rss+xml, upper case, parameters, whitespace, every disposition form, `…/content/:filename`, missing type, text/plain, comma-joined type); `active-content-headers.test.js` |
| AC4 sentinel query: ok, 400, 500, saved-search miss (C4) | `ifinder-privacy-logs.test.js`; `ifinder-privacy-sweep.test.js` → picker ok/empty/400/500/reset, deadline, unreachable, chat tool, saved search ok/0 hits/500/reset/doc 500, `LocalKnowledgeProvider`, `IFinderHandler`, user and admin add/edit/refresh/remove audits |
| E-mail and JWT subject at every level (C4) | `ifinder-privacy-logs.test.js`; `ifinder-privacy-sweep.test.js` → "Given the iFinder token is issued for the e-mail"; `ifinder-log-privacy-units.test.js` → auth debug lines (security review #15) |
| AC5 proxy + SSL whitelist, URL logs (C5, CLAUDE.md) | `httpConfig.url-log-privacy.test.js` (incl. the matrix: whitelisted and not × proxied, `noProxy`, direct × search and document URL; proxy credentials); `httpConfig.fetch-error-privacy.test.js` (a failed request's message names the host and the reason, whitelisted and not) |
| Plan 4.8: no document id on any log line or audit entry | `ifinder-privacy-sweep.test.js` → every path, unreachable, 500 content, audit summary; `ifinder-log-privacy-units.test.js` → `auditItemName`, the error middleware's route pattern |
| `download()` removed (security review #12), `_handleError` keeps the status | `ifinder-log-privacy-units.test.js` |
| AC6 `isDefault` on the second source, and its precedence | `iFinderSearchProfiles.parse.test.js` (both keys, stand-in sends `isDefault`, `isDefault` beats `default`, one default) |
| AC7 1000-character id accepted, `a"\|\|*:*\|\|"b` refused before any call (C10). **Changed 2026-12-04:** such an id is accepted and sent quoted and escaped; control characters and lone surrogates are refused before any call ([09](2026-12-04%2009%20Wide%20document%20id%20rule.md); `ifinder-document-id-query.test.js`, adversarial block of `ifinder-document-id-routes.test.js`) | `ifinder-document-id.test.js` (rule incl. C1 controls, service, connector); `ifinder-document-id-routes.test.js` (add route, picker metadata, files routes, smart collection add of 1000-character and `/` ids; real ids incl. `/`, `:`, non-ASCII) |
| Expand first (plan 2.3 "Rollback", 4.6) | `ifinder-document-id-routes.test.js` → filters of every shape and sort stored and served, PATCH, 12 malformed shapes refused, unknown sort refused, old and new refs read |
| Filter values, dates and size (security review #11); metadata profile length | `ifinder-browser-input-checks.test.js` → `\p{Cc}`/`\p{Cf}` refused, calendar days, `from ≤ to`, 8 KiB in UTF-8 bytes, a 201-character profile 400 |

## Defects the first round found, and where they were fixed

The first test round marked these tests `test.failing`; the S1a fix round fixed the code and removed every
marker. If one of them fails again, the fix in the right column is where to look.

| Test | Defect | Fixed in |
| --- | --- | --- |
| `ifinder-privacy-sweep.test.js` → "… logs no document id" (6 paths) | `documentId` (and `userId`) on iFinder log lines | `iFinderService.js` logs `operation`, status and duration; `connectors/ifinder/files.js` logs `operation: 'download'` and the status |
| `ifinder-privacy-sweep.test.js` → "iFinder cannot be reached … no log line holds its id" | node-fetch's error message carries the URL `…/docs/<id>` | `utils/httpConfig.js` `withHostOnlyMessage`: `request to <host> failed, reason: <code>` |
| `ifinder-privacy-sweep.test.js` → "iFinder answers 500 for the document content …" | the error handler logs `req.path` | `middleware/errorHandler.js` `logPathOf`: `baseUrl` + route pattern |
| `ifinder-privacy-sweep.test.js` → "the audit summary does not hold the document id" | an unnamed `ifinder-document` is named after its id | `projectAudit.js` `auditItemName`: iFinder documents and id-named items by their kind |
| `projects-ifinder-grant-reads.test.js` → "`knowledge_list` … does not name them" | `list` returned every item with its name | `LocalKnowledgeProvider.list` + `knowledge/types.js` `withheldDocOf` |
| `projects-ifinder-grant-reads.test.js` → "the `<projects>` block … does not name them" | the catalog listed every usable item | `KnowledgeScopePlanner.js`: catalog filtered with `mayReadItemOf` |
| `projects-ifinder-grant-reads.test.js` → "opening the project makes no iFinder call" | a smart collection was read without the grant | `IFinderTier.js` `loadCollectionProject`, `availabilityFor`, `listCollectionProjects` |
| `ifinder-document-id-routes.test.js` → "… is added to a smart collection" (1000 chars, `/`) | existence check and title lookup used `isValidId` | `IFinderCollectionWriter.js` and `IFinderTier.js` use `isIFinderDocumentId` |
| `ifinder-content-type-matrix.test.js` → "`text/plain, text/html` …" | a comma-joined `Content-Type` was read by its first type | `activeContentHeaders.js` `extractMimeEssence` (WHATWG), `sendProviderContent.js` inline allow-list |

One assertion changed meaning on purpose: `projects-ifinder-grant.test.js` expected two security events for a
member's read of a shared project; reads now record none (`mayUseIFinder`), because a shared project is read on
every turn and each read is not a request the member was refused. The pickers and every write still count.

## How the tests are built (for the next person)

- **Logger capture:** replace every method of the default logger export (`error` … `silly`, `log`,
  `trace`) with a recorder in `beforeAll`, restore in `afterAll`. Levels below the configured one count.
- **Progress events:** `observeEmittedEnvelopes` from `services/loop/RunStream.js`.
- **Audit entries:** `jest.unstable_mockModule('../services/AuditLogService.js', …)` before any import
  that loads it.
- **Outbound calls:** the tier harness (`helpers/ifinderTierHarness.js`) starts a fake iFinder that records
  every request (`ifinder.requests`, `ifinder.calls('search'|'docs'|'collections')`); the sweep uses its own
  stand-in with per-call modes (`ok`, `empty`, a status, `reset`).
- **Caches:** clear `createSourceManager().getHandler('ifinder').clearCache()` and `evictItemText()`
  before each read, or a read does not reach iFinder; `resetIFinderTier()` for the smart-collection cache.
- **Admin routes:** `captureRoutes(registerAdminProjectsRoutes)` and a user with `isAdmin: true` in a group
  with `adminAccess`; add the group to `config/groups.json` through `resolveGroupInheritance`.

## Not covered here, and why

- Spans and metric labels (plan 6.3): S1a adds no span or metric; the security event counter is checked
  (`integration_not_granted`, no other label, counted for the pickers and writes, not for reads).
- The client sends no `appId` on the files routes yet, so an app-pinned profile outside the user's own list is
  still refused there (as before this slice); the server accepts it once the client sends the app.
- The e2e authz matrix cannot reach the add routes for iFinder items: the e2e contents configure no
  iFinder, so the kinds are disabled before the grant is checked. The server tests above drive those routes.
- `config.timeout` of iFinder calls is passed to node-fetch 3 as `timeout`, which node-fetch 3 ignores; a
  hung iFinder is never cut off by it. Pre-existing, S1b (interactive timeout) territory.
