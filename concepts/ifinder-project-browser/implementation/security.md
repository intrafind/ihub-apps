# iFinder browser for projects: security review

> **Superseded where it differs:** this note was merged into the [implementation plan](../2026-12-02%2007%20Implementation%20plan.md). Where they disagree, the plan wins (section 8); the points the review of PR #4099 found are corrected here too.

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
**Role:** Security specialist, before implementation
**Input:** `../README.md` (all decisions up to 2026-12-02), `../2026-12-01 02 Engineering (Senior Engineer).md`,
`../2026-12-01 05 Administration (iHub Admin).md`, the code on `main` at `42d22b7`.
**Not available:** the iFinder source. Everything said here about iFinder's internal search API
(`getfacetentries`, `sFilterN`, `sPath`) is inferred from the README §3.8 and must be confirmed by the
iFinder Search team (questions at the end).

All file references are relative to the repository root. `server/…` paths are cited as read on `main`.

## 0. Verdict in five lines

1. The concept is sound in its main security choices: server-side proxy as the user, structured filters,
   snippets as segments, no iframe, the grant as the pilot gate, title redaction as a GA gate.
2. It **under-counts the privacy leaks** (F7 is one log line of at least eight; see §1.3 and §3) and the
   **shared-project leaks** (F8 names titles; saved-search query text, filter values, error messages and
   the audit log leak too).
3. Three **existing bugs** sit on the paths the browser reuses: the picker ignores a pinned profile, the
   document content route serves iFinder's own `Content-Type` (stored XSS through an indexed HTML/SVG file),
   and `httpFetch` logs full URLs at info level, which becomes a query log once §3.8's GET call ships.
4. The new internal API call (§3.8) is the **highest injection risk**: its parameter syntax
   (`--field|[value]`, U+001F levels) has no escaping contract we know of.
5. GA gates: §2 marks 14 controls **[GA]**. Slice 1 must also carry the content-type fix and the URL-log fix.

## 1. Threat model

### 1.1 Assets

| # | Asset | Why it matters |
| --- | --- | --- |
| A1 | Document **content** in iFinder | ACL-governed; iFinder enforces it per request as the user |
| A2 | Document **metadata**: title, file name, path/folder, author, snippet, size, date | Personal data on its own ("Abmahnung Müller 2026-03.docx"); not protected by iHub once copied into an item |
| A3 | **Search terms**, filter values, folder paths of a user | Behaviour data per person (works council: Leistungs- und Verhaltenskontrolle) |
| A4 | Saved searches (`ifinder-query` refs: query, filters, profile) | A3 made durable and visible to project members |
| A5 | The user's **iFinder token** (signed JWT or exchanged OIDC token) | Acts as the user in iFinder for up to `tokenExpirationSeconds` |
| A6 | The admin's governance: integration grant, profile allow-list, pinned profile | Not ACLs, but the only iHub-side gates (pilot, "no HR profile in projects") |
| A7 | iFinder and iHub capacity | Facet fan-out, deep paging, 200-item batches, per-read double calls |

### 1.2 Actors

| Actor | Capability |
| --- | --- |
| U  | Signed-in user, granted iFinder |
| U- | Signed-in user **not** granted iFinder (pilot outside), or granted but not for a profile |
| M  | Member of a shared project with fewer iFinder rights than the adder |
| E  | Editor of a shared project (can add items, name them) |
| CA / A | Content admin / full admin (admin project routes; full admin reads user projects "for compliance") |
| X  | Author of a document in an indexed source (SharePoint, file share, web crawl): controls title, file name, content type, HTML, deep link |
| O  | Operator / log reader / telemetry backend reader |
| V  | Viewer of a shared or public chat link |
| W  | Cross-site web page (CSRF) |

### 1.3 Threats (STRIDE-ish), with evidence

| # | STRIDE | Threat | Actor | Evidence in code today | L | I |
| --- | --- | --- | --- | --- | --- | --- |
| T1 | E | **Grant bypass**: U- searches iFinder through the picker | U- | `server/routes/projectItemRoutes.js:509` gate = feature + `authenticatedOnly`; `:527-582` no `mayUseIntegration`. The files route does check it: `server/services/integrations/documentAccess.js:87-93`; chat attach: `server/services/chatFiles/fileSources.js:167` | H | M |
| T2 | E | **Pinned profile bypass**: when "users may change the profile" is off, `validateScope` returns `ok` with the pinned `scopeId`, but the route searches the profile the client sent | U | `server/services/integrations/scopes/iFinderScopes.js:179` returns `{ok, scopeId: defaultScope, fixed}`; `server/routes/projectItemRoutes.js:547-564` passes `profile`, not `check.scopeId`. The item kinds do it right: `server/services/projects/kinds/linkKinds.js:103-105` | H | M |
| T3 | E | **Unvalidated profile** on metadata and preview | U | `projectItemRoutes.js:570-582` (`/ifinder/metadata`, no `validateScope`); `server/routes/integrations/files.js:82-85` (`scope` only length-checked) | H | L–M |
| T4 | E | **Grant not checked on read**: a user whose grant is withdrawn still reads iFinder items through a project chat | U- | `server/services/knowledge/ItemTextService.js:308-316` checks only "signed in"; `linkKinds.js:123,145` checks the profile at add time only | M | M |
| T5 | I | **Titles** of documents M cannot open, in the item list, the model's `unavailable` list, "About this answer", the admin view | M, A | `server/services/projects/projectView.js:61-95` serializes `name`, `title`, `description`, `ref` unchanged; `server/services/knowledge/LocalKnowledgeProvider.js:162,176`; `ItemTextService.js:145-167` records the first reader's title into the shared item; `server/routes/admin/projects.js:578-582` | M | Very H |
| T6 | I | **Saved-search query and filter values** to every member: `ref` is serialized whole, and the item **name defaults to the query** | M | `projectView.js:69` (`ref: item.ref`); `linkKinds.js:146` (`describe: ref => ({ name: ref.query … })`) | H | H |
| T7 | I | **Query text in error messages** that reach logs, the model and members | M, O | `server/sources/IFinderHandler.js:152,183-185` (`No documents found for query: …`); `ItemTextService.js:323` logs it at warn; `LocalKnowledgeProvider.js:177` puts `message` into `unavailable` | H | H |
| T8 | I | **Query and identity in logs** (F7 and more) | O | `server/services/integrations/iFinderService.js:215-220` (query + userId, info); `:310-316` (query + upstream body, error); `:503-508` (documentId + **user email** per read, info: a per-person reading log); `server/utils/iFinderJwt.js:271-274` (JWT subject per token, info); `server/utils/httpConfig.js:805,811,819-823,848-851` (full URL at info when a proxy or the SSL whitelist applies; `server/utils/logger.js:444-456,545` redacts only key/token params) | H | Very H |
| T9 | I | **Query in spans/progress**: inbound `GET …/ifinder/search?q=` and outbound GET URLs | O | Span queries are stripped by `server/telemetry/spanRedaction.js:16-37` (good). `emitToolProgress` sends the query as `message` on stream `project-picker-<userId>`: `iFinderService.js:222-226`, `projectItemRoutes.js:562` | L | M |
| T10 | T | **Filter injection** into IntraFind query syntax (public API `filters`) | U | Today `_buildFilterQueries` passes raw strings: `iFinderService.js:1186-1192`. The concept compiles them; nothing exists yet | H if done naively | M |
| T11 | T | **Parameter smuggling** in the internal API: a value with U+001F adds tree levels; `\|`, `[`, `]` in a value break `--field\|[value]`; a leading `--` flips include/exclude; `*`/`?` widen a value | U | New code (§3.8). `getconfiguration` already builds its URL with `URLSearchParams`: `server/services/integrations/iFinderSearchProfiles.js:165-170` | H | M |
| T12 | T | **`_id:(…)` injection** in the batch existence check: `looksLikeDocumentId` allows `"`, `)`, `\|` (`iFinderService.js:45-53`, ≤ 1024, no whitespace) | E | `a"\|\|*:*\|\|"b` passes it; `_id:("a"\|\|*:*\|\|"b")` matches everything the adder can see, so a forged id "exists" and gets another document's title. `getMetadata` uses the stricter `isValidId` (≤ 100): `iFinderService.js:620`, `server/utils/pathSecurity.js:45-57` | M | L–M |
| T13 | S | **Spoofed item names**: the client names the item; an editor can label a link "Gehaltsliste 2026" for co-members | E | Engineering §1.3 ("the item name is whatever the client sent"); `projectRoutes.js:755-789` | M | M |
| T14 | E | **Stored XSS through preview/open**: `content` streams iFinder's `Content-Type` and `Content-Disposition` unchanged; an indexed `text/html` or `image/svg+xml` file runs script on the iHub origin when its URL is opened directly | X | `server/services/integrations/protocols/native/connectors/ifinder/files.js:101-107`; `server/utils/sendProviderContent.js:21-26`. The safe helper exists and is not used: `server/utils/activeContentHeaders.js:41-50` | M | H |
| T15 | E | **Snippet XSS**: teasers are iFinder HTML | X | `iFinderService.js:453` (`teasers: hitMetadata.teasers`); concept converts to segments (Engineering §2.2) | M if rendered as HTML | H |
| T16 | E | **`javascript:` deep link** in "Open in iFinder" | X | Existing guard to copy: `client/src/features/projects/components/ProjectItemDocumentActions.jsx:85` (`/^https?:\/\//i`) | M | H |
| T17 | I | **Cross-user cache hit** in the 256-entry source cache | U | Keyed per user, but by `user.email \|\| user.id`: `server/sources/IFinderHandler.js:241-253`; shared pool `server/sources/SourceHandler.js:20-23`, `server/utils/cacheBudgets.js:70`. Two principals with one e-mail (local + OIDC, proxy header) share entries. The key also omits the new `filters`/`sort` | L | H |
| T18 | I | **2-hour stale ACL**: a revoked reader keeps reading from the cache | M | `IFinderHandler.js:30` (ttl 7200); `projectItemRoutes` link items `cache.ttlSeconds: 7200` (Engineering §1.3) | M | M |
| T19 | I | **`inProject` oracle**: `_search` with someone else's `projectId` reveals whether a document is in that project | U | New code; the access check to reuse is `server/middleware/projectAccess.js:236-259` (404 when `!canView`) | M | M |
| T20 | E | **Explore on a chat that is not yours**: `loadOwnedChat` also succeeds for admins and project members | U, A | `server/routes/chats.js:216-222` (`viaAdmin`, `viaProject`, `nonOwner`) | M | M |
| T21 | I | **Explore state in shares**: snapshot messages are copied to viewers almost whole | V | `server/routes/chatShares.js:280-311` strips only `usage`, `clientMessageId`, `runId` | M | H |
| T22 | D | **Resource exhaustion**: facets (≤ 10 per search), facet values ≤ 1000, deep paging, batch 200 × (prepare + existence + reads), per-item `maxLength` up to 1,000,000, saved search 100 hits | U | `linkKinds.js:121,140` (`maxLength … max(1_000_000)`), `:139` (`maxResults ≤ 100`); `iFinderService.js:897` (facet size ≤ 1000); general limiter only: `server/middleware/setup.js:618,626` | M | M |
| T23 | D | **Profile 403 storm**: failures are not cached, every browser open re-asks | U- | `iFinderSearchProfiles.js:139-150` caches only successes | H (admin pre-mortem #3) | M |
| T24 | R | **Audit with content**: the add audit names the item (title or query) | O, A | `projectRoutes.js:780`, `routes/admin/projects.js:732` | H | M |
| T25 | I | **Upstream error bodies to the client**: a non-`ServiceError` 500 shows its message when it passes `publicMessage` (≤ 200 chars, no URL/path) | U | `iFinderService.js:319` (`…failed with status N: <body>`), `:1547-1563`; `server/utils/errorResponse.js:142-148,258-262`; files route keeps 4xx messages: `server/routes/integrations/files.js:116-124` | M | L–M |
| T26 | T | **CSRF** on the new POST routes | W | Cookie `SameSite=lax`: `server/utils/cookieSettings.js:75-79`; the server parses JSON **and** form bodies (`server/middleware/setup.js:417-418`), so the browser's POST routes refuse any body that is not `application/json` with 415 `JSON_REQUIRED` before any iFinder call (`ifinderJsonBody` in `server/routes/integrations/ifinderBrowser.js`, on E3 since the S3b fix round; E5 and E6 reuse it). CORS `*` + credentials echoes any origin: `setup.js:353-366` | L | M |
| T27 | I | **Selection in `sessionStorage`** survives a user switch in the same tab without logout; logout itself clears all of `sessionStorage` (`clearSessionStorageKeepingEmbed`) | U | `client/src/shared/contexts/AuthContext.jsx:622` | L | L |
| T28 | I | **Profile filter escape**: does a raw `q` (`*) OR (*`) or `sSearchTerm` widen the profile's own filter? | U | Unknown: iFinder side | ? | H if yes |

### 1.4 SSRF and the SSL whitelist

- The iFinder base URL is admin configuration (`server/services/integrations/ifinderConfig.js:85`, env
  `IFINDER_API_URL` or the installation). No route lets a user name a host. Profile, document and facet ids
  are path segments under `encodeURIComponent` (`iFinderService.js:243-246, 497-500, 892-894`).
- All iFinder calls go through `throttledFetch` → `httpFetch` (`server/requestThrottler.js:400-408`), so the
  proxy and `ssl.domainWhitelist` apply. The document proxy also uses `httpFetch`
  (`connectors/ifinder/files.js:90`). The new `getfacetentries` call must use `_apiRequest` /
  `throttledFetch` too; nothing else is acceptable.
- `resolveDocumentLink` returns a path iFinder chose; it is appended to the base URL
  (`connectors/ifinder/files.js:83-85`), so the user's token never leaves the iFinder host. Keep it so: never
  follow an absolute URL from iFinder with the user's token.
- "Open in iFinder" is a client navigation to `accessInfo.deepLink`/`url` (attacker-influenced, T16). It
  carries no iHub token; the only risk is the scheme.

### 1.5 Concept claims that are wrong or incomplete against the code

| Claim | Code says |
| --- | --- |
| F5: preview at `connectors/ifinder/files.js:67-107` "already works" | Path is `server/services/integrations/protocols/native/connectors/ifinder/files.js:67-108`. It checks the grant (`documentAccess.js:87`) but not the profile allow-list (`routes/integrations/files.js:82-85`) and serves the upstream content type raw (T14). Reuse after fixing. |
| F7: "search terms are logged" at `iFinderService.js:215-220` | Also `:310-316`, `:503-508`, `IFinderHandler.js:152,183-185` via `ItemTextService.js:323`, `iFinderJwt.js:271-274`, and `httpConfig.js:805-851` (full URLs, which §3.8's GET makes a query log). |
| F8: titles leak via `name` | Also `ref.query`/`ref.filters` (`projectView.js:69`), the query as default name (`linkKinds.js:146`), error `message` with the query (`LocalKnowledgeProvider.js:177`), the audit summary (`projectRoutes.js:780`), the full-admin view of user projects (`routes/admin/projects.js:578-582`). |
| F12: cache "shared by all users" | Capacity is shared; entries are keyed per user (`IFinderHandler.js:241-253`), but by e-mail first (T17). |
| §2.5 (Eng.): "`createRateLimiter` + `userKeyOptions`" | `createRateLimiter` is module-private (`server/middleware/rateLimiting.js:160`); add an exported factory like `createRunSteerLimiter` (`:558-571`). `/api/projects` and `/api/integrations` already pass the general per-user limiter (`setup.js:618,626`). |
| §2.7 (Eng.): labels `operation`, `outcome`, `kind`, `origin` | Not in `ALLOWED_METRIC_LABELS` (`server/telemetry/metrics.js:47-99`); they need namespaced names (`ihub.picker.operation`, …) added there. |
| §4 hardening: "`documentId` up to 1024 as in chat" | `getMetadata` (used for "verify existence/title" and the metadata route) rejects ids over 100 or with `/` (`iFinderService.js:620`, `pathSecurity.js:51-57`). Two validators for one id; pick one charset and escape (T12). |
| §11.3: filters "only for the chat's owner" | `loadOwnedChat` is not owner-only (`routes/chats.js:216-222`); use `nonOwner === false`. |

## 2. Required controls, by slice

Each control: **what**, **where**, **test**. **[GA]** = must ship before general availability.
Slice numbers are the README's (§6).

### Slice 1: Hardening (ships first, on its own)

| # | Control | Where | Test |
| --- | --- | --- | --- |
| C1 **[GA]** | `mayUseIntegration` on every iFinder route (picker today, `/api/integrations/ifinder/*` tomorrow); reuse `resolveFilesIntegration` semantics → `403 INTEGRATION_NOT_GRANTED` (`shared/apiErrors.js:216`). Record `recordSecurityEvent` with a new closed value and no user label. | `projectItemRoutes.js:527-582`, new router; `documentAccess.js:72-93` as the model | Route test per route: granted 200, ungranted 403 with code; pilot group in `groups.json` fixture |
| C2 **[GA]** | Grant check also in the kinds' `prepare` **and on read** (`getItemText` for `ifinder-*`): an ungranted reader gets `SOURCE_FORBIDDEN`, counted, not named | `linkKinds.js:89-106`, `ItemTextService.js:308-310` | Shared project, member without grant: no iFinder call made (spy), item counted as unavailable |
| C3 **[GA]** | Use the **validated** scope: `searchProfile: check.scopeId ?? profile`; apply `validateScope` on `/ifinder/metadata` and on `files/:id[/content]?scope=` for iFinder | `projectItemRoutes.js:563`, `:570-582`; `routes/integrations/files.js:146` | Pinned profile + client sends another → iFinder stub sees the pinned one; disallowed scope on preview → 403 `INTEGRATION_SCOPE_NOT_ALLOWED` |
| C4 **[GA]** | **No search content in logs**: drop `query` from `iFinderService.js:215-220` and `:310-316` (keep status, profile hash or nothing, `filterCount`); no upstream response body at any log level (raw provider errors are banned on log lines, `docs/observability-guidelines.md`); no query in `IFinderHandler` error messages (`:152`, `:183-185`); `iFinderJwt.js:271` without the subject at info; `:503-508` without e-mail | listed lines | Log capture test: run search, failed search, saved-search miss; assert no log record contains the query, the user e-mail or the JWT subject at info/warn/error |
| C5 **[GA]** | **No URL query strings in `httpFetch` logs**: log the host and a fixed operation label only, never the path (`docs/{id}` carries a document id) or the query, in `createAgent` | `httpConfig.js:805,811,819-823,848-856` | Unit: proxy configured, SSL-whitelisted host, URL with `sSearchTerm=secret` and a document-content URL with a sentinel id → neither in any log record |
| C6 **[GA]** | **Content-type safety** for integration content: `sendProviderContent` uses `setUserFileContentType`, forces `attachment` for active types | `sendProviderContent.js:21-26` | iFinder stub returns `text/html` with `<script>` and `inline` → response has `Content-Security-Policy: … sandbox`, `nosniff`, `attachment` |
| C7 | Typed `IFinderError(status)`; map once to `ServiceError` (400 `VALIDATION_FAILED` with `errors[{pointer:'/q', code:'QUERY_SYNTAX'}]`, 403, 404, 429 + `Retry-After`, 504 `TIMEOUT`, 502 `UPSTREAM_ERROR`); `detail` is ours, never the upstream body or the query | `iFinderService.js:1547-1563`, `_apiRequest :739-746`, search `:308-318` | Per upstream status: code, `application/problem+json`, `detail` does not contain a sentinel planted in the upstream body |
| C8 | Classify by `error.status`, not regex on messages | `ItemTextService.js:326-329` | A title containing "forbidden" is not `SOURCE_FORBIDDEN` |
| C9 | Abort upstream on client close; no `emitToolProgress` for picker calls (pass no chat id or a flag) | `projectItemRoutes.js:562` pattern of `:642-645` | Abort test; no `tool/progress` event emitted |
| C10 | One document-id rule: 1–1024 characters, not spaces only, no control characters (C0, DEL, C1), line/paragraph separators, format characters (`\p{Cf}`: bidi controls, zero-width, BOM) or lone surrogates, not `.`/`..`; used by refs, `getMetadata`, existence check. **Changed 2026-12-04** (product owner): ids with whitespace, `"`, `\`, `(`, `)`, `\|` are accepted and every `_id` query is built by one function that quotes and escapes the id as iFinder's `ParameterHelper.escapeSpecialChar` does ([09 Wide document id rule](../2026-12-04%2009%20Wide%20document%20id%20rule.md)) | `utils/ifinderDocumentId.js` (`isIFinderDocumentId`, `ifinderDocumentIdQuery`) | Adversarial table (quotes, `\`, trailing `\`, `*`, `?`, `:`, `OR`, `_id:x`, 1024 chars) asserts the exact query and that the fake iFinder, parsing like iFinder, reads one id; newline and lone surrogate refused before any call |

### Slice 2: Profile config

| # | Control | Where | Test |
| --- | --- | --- | --- |
| C11 | `GET …/profiles/{profileId}`: `profileId` must be in the caller's `listScopes` result, else a uniform 403 `INTEGRATION_SCOPE_NOT_ALLOWED` for any id not in the list, whether it exists or not: no oracle, and the code the chat client already handles (plan, "2.3 Conflicts", row "Unknown profile on E2"); labels from `translations` are text, rendered as text | `routes/integrations/ifinderBrowser.js`; `iFinderScopes.js` `listScopes` | Unknown and existing-but-unlisted profile → the same 403; label `<img onerror>` renders as text (RTL) |
| C12 | Cache profile **failures** per user for a short time (e.g. 60 s) to stop 403 storms | `iFinderSearchProfiles.js:139-150` | Two opens in 60 s → one iFinder call on 403 |
| C13 | `profileId` sent to the internal API is the server's Base64 of a validated id, never a client-supplied Base64 | new code | Client sends a Base64 value → treated as an id, rejected |

### Slice 3: `POST …/_search`

| # | Control | Where | Test |
| --- | --- | --- | --- |
| C14 **[GA]** | Zod `.strict()` body; `q` ≤ 1000; `limit` ≤ 50; `filters` ≤ 20, values ≤ 50 per filter, each ≤ 512 chars, no control chars | new validator in `server/validators/` | Unknown member → 400 with `errors[]` |
| C15 **[GA]** | **Filter compiler**: `facet` must be in the profile's facet list or `getFields().filterable`; values as quoted phrases with `\` and `"` escaped; ranges only ISO dates; `node` levels joined by the server; no raw filter string ever accepted from the client | new `server/services/integrations/ifinderFilters.js` | Golden tests: quotes, backslash, `*`, `?`, `:`, `OR`, U+001F, `)`; unknown facet → 400 |
| C16 **[GA]** | **Snippets as segments**: parse teaser HTML server-side, keep only `<em>` as `match`, decode entities into text, drop everything else; client renders text nodes only, no `dangerouslySetInnerHTML` | new server mapper; `IFinderResultList` | `<script>`, `<img onerror>`, `&lt;script&gt;`, unclosed `<em>` → plain text segments; lint rule or test greps the component |
| C17 **[GA]** | **`inProject` only after a project access check** equal to `projectAccessRequired('use')`; any failure → 404 for the whole request (no silent "no marks") | new route; `projectAccess.js:236-259` | Foreign `projectId` → 404; member → marks |
| C18 | **Cursor**: opaque, decoded as untrusted; `from` integer, clamped to ≤ 1000 − `limit`; `sig` binds profile + q + filters + sort + **user id**; mismatch → `400 INVALID_CURSOR` | new | Tampered `from: 1e9` → clamped/400; cursor of user A used by B → 400 |
| C19 | **Per-user limiter** on the iFinder routes (e.g. 120/min) via a new exported factory, `ClusterRateLimitStore` (`shared: true`); plus a per-process concurrency cap for `iFinderSearch` (throttle hints) so the chat tools keep slots | `rateLimiting.js` (pattern `:558-571`), `requestThrottler.js:39` | 121st request → 429 `RATE_LIMITED` + `Retry-After`; `recordRateLimitHit` called |
| C20 | Facets only on page 1; ≤ 10 facets; facet sizes ≤ 1000 | new | Page 2 request with `facets:"profile"` → ignored |
| C21 **[GA]** | **Telemetry**: new labels namespaced and in `ALLOWED_METRIC_LABELS` with closed value sets; no query, filter value, profile id, document id, title, folder or user on any span, metric or log | `metrics.js:47-99`; `withRetrievalSpan` (`traces.js:391-402`) | Label test + privacy test: span attributes and metric labels contain no sentinel query/filter value |
| C22 | Interactive timeout shorter than the tool timeout | `iFinderService` call options | Stub delays → 504 `TIMEOUT` within bound |

### Slice 4: Facet values and folder children (internal API)

| # | Control | Where | Test |
| --- | --- | --- | --- |
| C23 **[GA]** | `facetId` path param: `isValidId`-like check **and** membership in the profile's facets; otherwise 404 | new route | `../`, `%2F`, unknown facet → 404/400 |
| C24 **[GA]** | **Internal API parameter builder**: `URLSearchParams` only (no string concatenation); `sName`/`hierarchicalFacets` from the profile config, not the client; `sPath` levels: reject U+001F, other control chars, empty levels, > 32 levels, > 256 chars per level; `sFilterN` built from the compiled structured filters with `--` only from a server-side `exclude` flag; every filter as `++`/`--` `sFilter<N>` (iFinder escapes the values, except U+001F, which is rejected); never `sFilter` (inserted raw, `FacetsConfiguration.java:298-301`), never `sSimDocId`; GET only; `sSearchTerm` from the same validated `q` | new `ifinderInternalSearch.js` | Golden URL tests for hostile levels/values; a live check per supported iFinder version (plan S11 recording) that a value with `*` or `?` matches only literally, else those characters are rejected for that version; `--` at value start stays a value; property test: no input produces more `sFilterN` params than filters |
| C25 **[GA]** | The call goes through `_apiRequest`/`throttledFetch` (SSL whitelist, proxy, outbound metrics), as the user; **POST if iFinder accepts it** (keeps the query out of URLs); else C5 is a hard prerequisite | `iFinderService.js:721-749` | Whitelisted and non-whitelisted host test (CLAUDE.md); private-CA test via `_test` |
| C26 | Facet value cache (if built) keyed by user id, profile, facet and `sig` = hash of **every** result-changing parameter (`filters`, `node`, `q`, `prefix`, `limit`, `lang`); never by e-mail; ≤ 60 s | Eng. §2.5 | User B never gets A's cached values; two folder requests with different `node` get different entries |
| C27 | Fallback on 401/403/404/5xx hides the folder facet without logging the path | new | 403 stub → `complete:false`/hidden, no path in logs |

### Slice 5: Batch add (iHub tier and admin route)

| # | Control | Where | Test |
| --- | --- | --- | --- |
| C28 **[GA]** | `projectAccessRequired('edit')` (user) / `contentAdminAuth` (admin) **plus** C1 for the caller; ≤ 200 items; one `mutate`; dedupe by `documentId` | `projectRoutes.js:755-789`, `routes/admin/projects.js:708-740` | Viewer → 404/403; 201 items → 400 |
| C29 **[GA]** | **Server-side names**: the existence check as the adder is mandatory, not optional; item `name` = the title iFinder returned; ids quoted and escaped per C10 (`ifinderDocumentIdQuery`, joined with ` OR `), ≤ 50 per call | `ProjectService.addItems` (new) | Client-sent name ignored; id `a"\|\|*:*\|\|"b` → rejected before iFinder |
| C30 | Batch `prepare` with bounded concurrency; per-batch time budget; abort on client close | new | 200 ids with slow stub → bounded parallel calls |
| C31 **[GA]** | **One audit entry without titles or queries**: count, kind, project id, profile id | `projectRoutes.js:780`, `routes/admin/projects.js:732`, new batch path | Audit capture: no title, no query string |
| C32 | `skipped[].message` is ours (code-based), never the upstream text | new | Sentinel upstream body absent |

### Slice 6: Browser UI

| # | Control | Where | Test |
| --- | --- | --- | --- |
| C33 **[GA]** | "Open in iFinder" only for `^https?://`, `rel="noopener noreferrer"`, through `openExternalUrl` | as `ProjectItemDocumentActions.jsx:85-93` | `javascript:` / `data:` deep link → no link |
| C34 | Preview through `DocumentPreviewModal` (blob fetch, pdf.js, text viewer); never `<iframe src>` of the content URL | `client/src/features/documentPreview/components/DocumentPreviewModal.jsx` | e2e: HTML document preview shows text or "no preview" |
| C35 | Selection in `sessionStorage`: key includes user id and project id; document ids and profiles only, **no titles** (titles are fetched again as the current user on restore, through E3 `documentIds`); wrapped in try/catch; cleared on logout by the existing full `sessionStorage` clear (`AuthContext.jsx:622`) and, when a different user signs in, keys of other user ids removed | `useSelection` | Logout → key gone; other user signs in in the same tab → previous user's keys gone; document revoked before restore → not named, counted as no longer available |
| C36 | No query text in client error reporting / analytics, if any | client telemetry | grep test |

### Slice 7: Saved search with filters

| # | Control | Where | Test |
| --- | --- | --- | --- |
| C37 **[GA]** | `ifinder-query.ref.filters` stored in the structured form (≤ 20) and **recompiled by C15 on every read**; never a raw string | `linkKinds.js:131-146`; `ItemTextService.js:191-203` | Old refs read; a tampered stored filter is rejected at read |
| C38 **[GA]** | Profile **and grant** re-checked for the reader on every read (Eng. §2.3); a profile the reader may not use is never sent | `ItemTextService.js` read path | Reader without the profile → "profile not available", no iFinder call |
| C39 | Source cache key includes `filters`, `sort`, reading length, and **user id** (not e-mail) | `IFinderHandler.js:241-253` | Two saved searches differing only by filter → two entries; two users with one e-mail → two entries |
| C40 | Empty saved query does not fall back to the chat question for **shared** projects without saying so | `ItemTextService.js:192` | Decision needed (Q-S6) |
| C41 | Live count and sample in the review run as the adder, never cached across users, never stored | review route | Sample absent from stored item |

### Slice 8: Folder facet in the UI

| # | Control | Where | Test |
| --- | --- | --- | --- |
| C42 | Tree labels rendered as text; node paths kept as arrays, never joined on the client with U+001F | `IFinderTree` | Label with U+001F shows as one node |

### Slice 9: Rights in shared projects (GA gate)

| # | Control | Where | Test |
| --- | --- | --- | --- |
| C43 **[GA]** | Viewer probe (`_id:(…)`, `return_fields=id`) per page load, as the viewer; `access:'denied'` items have `name`, `title`, `description`, `ref.documentId` path parts redacted in `serializeItem` | `projectView.js:61-95` | Member without rights sees "A document you cannot open"; owner who lost access too |
| C44 **[GA]** | **Saved-search query and filters are owner/editor-only** (admin doc 2.2, pre-mortem #2): members get "iFinder search (N documents)"; the default item name is not the query | `projectView.js:69`, `linkKinds.js:146` | Member GET items: no `ref.query`, no filter values |
| C45 **[GA]** | Model gets a **count** of unavailable items, never `name` or `message`; `message` is not built from the query | `LocalKnowledgeProvider.js:158-180`, `_storedEntries :207-212` | Knowledge result snapshot: no titles/queries of unavailable items |
| C46 **[GA]** | `offerItemInfo` records a title only from the **adder** at add time (C29), not from the first reader | `ItemTextService.js:145-167` | Member reads first → item title unchanged for others |
| C47 **[GA]** | Same redaction for the full-admin view of user projects and the admin project item list, unless the admin's own probe allows | `routes/admin/projects.js:578-582` | Admin without iFinder rights sees counts |
| C48 | Share dialog and review step notice; no "4 of 6 cannot open" (Q5, no impersonation) | UI | Copy test |
| C49 **[GA]** | **Cached text only after the reader's own check** (T18): the source cache serves a cached iFinder text to a reader only when that reader's access probe (C43) says readable and is no older than `accessCheckMaxAgeSeconds` (iFinder definition setting, default 60 s, 0–600, 0 = no cache); a revoked right shows within that window; the window, its default and where to change it are stated in the admin field and in `docs/projects-data-protection.md` | `IFinderHandler.js` read path, `ifinderAccessProbe.js` | Reader reads D (cached), loses access, asks again more than 60 s later → cached text not used, D unavailable (within the window the last probe may still apply, as documented; O8 answered: minutes are acceptable if stated and configurable); setting 0 → fresh probe on every read |

### Slice 10: Reading length

| # | Control | Where | Test |
| --- | --- | --- | --- |
| C50 **[GA]** | Clamp every `ref.maxLength` (today ≤ 1,000,000 from the client, `linkKinds.js:121,140`) and the tool's `maxLength` to the installation setting **and** to half the model context (÷ 4 tokens); saved-search total = hits × length bounded by `loadAllMaxTokens` | `ItemTextService.js:180-203`, migration + `server/defaults/` | Ref with 1,000,000 → read stops at setting; tiny-context model → half-window cut, marked |

### Cross-cutting (Explore, v1.1, but routes are built in release 1)

| # | Control | Where | Test |
| --- | --- | --- | --- |
| C51 | `explore: {chatId, stepId}`: chat loaded with `loadOwnedChat` **and** `nonOwner === false`; step belongs to that chat; filters read from the server record; raw filters only within the step's own profile | `routes/chats.js:216-222` | Admin / project member / other user → 404; foreign stepId → 404 |
| C52 | `explorable` and the recorded filters are stored **outside** the transcript message (run record), or stripped in `viewerMessages`, exports and evidence records; deny by default | `chatShares.js:280-311`, `routes/exports.js`, `services/chat/evidenceRecord.js` | Shared, public and exported views: no `explorable`, no filters |
| C53 | Autocomplete (`/_autocomplete`) POST only, never logged, separate tighter limiter, debounced | v1.1 | Log and span privacy test |

## 3. Gap analysis: what the concept does not say

1. **Logging beyond F7.** Seven more lines leak queries, document ids with e-mail, or JWT subjects (T8). The
   generic `httpFetch` URL log (T8, C5) turns §3.8's GET into a keystroke-level query log at exactly the
   customers who use `ssl.domainWhitelist` or a proxy. The release note "every logging change" (admin
   pre-mortem #1) must list them.
2. **iFinder's own query logging.** Search sets `query_logging=enable` by default (`iFinderService.js:204,270-272`).
   The README (Q8) documents it but does not decide whether picker browsing (facet clicks, folder walks,
   paging) should be logged by iFinder at all. That is a works-council decision, not a doc line.
3. **Saved-search text in shared projects.** README slice 9 redacts titles; it says nothing about
   `ref.query`, `ref.filters` or the query as item name (T6). The admin role asked for it (admin doc §2.2,
   pre-mortem #2).
4. **Audit content.** The audit summary names items (T24). The concept says "no query text in audit" but
   does not change the existing summary.
5. **Read-time grant check** (T4, C2). The concept puts the grant on routes and `prepare`, not on read.
6. **Pinned profile bypass** (T2) and the unvalidated profile on metadata and preview (T3).
7. **Content-type of the preview route** (T14). The concept reuses it as "already works".
8. **Escaping contract for the internal API** (T11). §3.8 shows `sFilter0=--application.keyword|[Image]` but
   not how `|`, `]`, U+001F or `*` inside a value are escaped.
9. **Profile filter integrity** (T28): no test that a crafted `q`/`sSearchTerm` cannot widen the profile.
10. **Item names come from the client** (T13); the server-side title check is "optional" in the Engineering doc.
11. **`inProject` authorization** after the routes move under `/api/integrations/ifinder` (D-10): the project
    check no longer comes from the route prefix and must be written (T19).
12. **Explore ownership** (T20) and **where `explorable` is stored** (T21): "the server does not send it" is
    not enough when snapshots copy messages.
13. **Test fixtures with customer data**: "recorded responses per iFinder version" and "parity test with two
    pilot customers' real profiles" must be anonymised before they enter the repository (folder names,
    authors, titles are personal data).
14. **Rate limiting numbers**: none are decided; the general limiter (`publicApi`) is the only one today.
15. **Admin views**: the full-admin compliance view of user projects shows titles and saved queries (T5, T6).
16. **Cache identity**: e-mail as cache key (T17).
17. **Token lifetime**: the signed JWT lives `tokenExpirationSeconds` (default 3600,
    `iFinderJwt.js:259`); nothing in the browser holds it client-side (good), but it is regenerated and
    logged per call (C4).

## 4. Security relevance of the two unconfirmed points

| Point | Relevance |
| --- | --- |
| (1) ~~A single document never takes more than half the model's context window~~ (dropped, plan O1: room per turn) | It is the only bound between a client-settable `ref.maxLength` of 1,000,000 (`linkKinds.js:121,140`) and the model. Without it, 100 saved-search hits × 50,000 characters or a single 1 M ref drive cost and latency (T22) and enable context stuffing by a document author (X) who writes instructions into a large file. If the owner drops it, C50 must still clamp to the installation setting. |
| (2) "Keep this search" is secondary | Saved searches carry the largest shared-project leak (query, filters, live hits for every member, T6). Making them secondary lowers exposure; if the owner makes them equal, C44 moves from "GA gate" to "slice 7 blocker". Either way C44 is required. |

## 5. Pre-mortem

*It is September 2027. The browser shipped in March.*

| # | What happened | Why the controls missed it | Prevention now |
| --- | --- | --- | --- |
| P1 | The works council found **folder paths and search terms** in the log archive. The query line was fixed; the internal API's GET URL was logged by `httpFetch` because the customer runs a private CA with `ssl.domainWhitelist`. | F7 was treated as one line. | C5 before slice 4; a log-privacy test that runs every iFinder operation with a sentinel query and greps all records. |
| P2 | A SharePoint user uploaded `angebot.html` with a script. A colleague clicked "Show document" → original → the script ran on iHub and read their chats. | Preview "already worked". | C6 in slice 1; C34. |
| P3 | A shared tender project listed the saved search "Kündigung Vertrieb Süd" to 40 members. Titles were redacted; the query was the item name. | Slice 9 covered titles only. | C44, C45, C31. |
| P4 | The folder facet returned another profile's subtree: a level containing U+001F was split into two levels, and a `]` in a value closed the filter early, dropping the profile's exclusion. | The internal API had no escaping contract; values were concatenated. | C24, Q-S1 to the iFinder team, golden URL tests. |
| P5 | A pilot was "gated" but an HR profile excluded from projects was used anyway: the installation pins the default, the picker searched the profile the client sent. | The route used `profile` instead of `check.scopeId`. | C3 with a test. |
| P6 | iFinder slowed during the crawl; users held "Load more" and facet clicks; one office's browser sessions used all `iFinderSearch` slots and chat tools timed out for everyone. | Only the general 500/min limiter existed. | C19 (per-user limiter + concurrency cap), C20, C22. |
| P7 | Two accounts (local admin and OIDC) with the same e-mail read each other's cached iFinder documents. | Cache key used `user.email`. | C39. |
| P8 | A shared chat snapshot contained `explorable` and the model's raw filters; a public link showed them. | The flag was omitted in the API but stored in the message. | C52. |

## 6. Questions I did not ask (and who should answer)

| # | Question | Owner |
| --- | --- | --- |
| Q-S1 | ~~What is the escaping contract of `getfacetentries`…? Does it accept POST?~~ Answered from the iFinder source (plan 4.7): iFinder escapes `sFilter<N>` values itself except U+001F; `sFilter` goes in raw and is never sent; GET only | iFinder Search team (answered) |
| Q-S2 | Does iFinder apply the profile's own filter as a separate filter (cannot be widened by `q` / `sSearchTerm`), or by string concatenation? | iFinder Search team |
| Q-S3 | Should browsing (facet clicks, folder walks, paging) run with `query_logging` off, and only "real" searches be logged by iFinder? | Product owner, works council, DPO |
| Q-S4 | ~~Is the 2-hour per-user content cache acceptable for shared projects, or must a revoked member lose access sooner?~~ Answered (plan O8): cached text is served only after the reader's own check (C49), and a window of minutes is acceptable if stated and configurable (`accessCheckMaxAgeSeconds`) | DPO (answered by the product owner) |
| Q-S5 | May a full admin see titles and saved-search queries of user projects in the compliance view? | DPO, works council |
| Q-S6 | An `ifinder-query` with an empty query today searches the **chat question** (`ItemTextService.js:192`). Keep that for shared projects? | Product owner |
| Q-S7 | Is CORS `*` with credentials (`setup.js:353-366`) in use at any customer? It weakens CSRF for every POST route, including these. | Support / admins |
| Q-S8 | Must the audit keep any document identifier for a "who linked what" investigation (then a document id, not a title)? | DPO |

## 7. Decisions I took on my own (to confirm)

| # | Decision | Reason |
| --- | --- | --- |
| S-D1 | Slice 1 also carries C5 (URL logs) and C6 (content type), not only F7. | Both are live today and the browser multiplies them. |
| S-D2 | The existence check and server-side title (C29) are mandatory, not optional. | Stops spoofed names and fixes T12 at the same time. |
| S-D3 | Saved-search query and filters are owner/editor-only and the default name is not the query (C44) as a GA gate. | Same harm class as titles. |
| S-D4 | Profile probing returns 404 (C11), and a foreign `projectId` fails the whole `_search` with 404 (C17). | No oracles. |
| S-D5 | Values and levels with U+001F or another control character are rejected in internal-API filters and levels; `\|`, `[`, `]`, `*`, `?` pass because iFinder escapes them (`ParameterHelper.java:1109-1125`); `sFilter` (raw into the query) is never sent. | Fail closed only where iFinder cannot escape. |
| S-D6 | The cursor signature binds the user id (C18). | A cursor is not shareable; cheap to add. |
| S-D7 | The grant is checked on read as well (C2). | Withdrawing a grant must take effect without deleting items. |
| S-D8 | No HMAC on the cursor: it carries no authority, only consistency; clamp and validate instead. *Kept in S3b (2026-12-03), see `backend.md` 1.3: `h` is the first 32 hex digits of a plain SHA-256; an S6a draft that asked for an HMAC with a server key was withdrawn.* | Simpler; nothing to forge that the user could not request directly. |
