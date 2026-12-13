# iFinder browser for projects: backend implementation plan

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

**Role:** senior backend engineer (Node/Express, iHub server). **Date:** 2026-12-02. **Input:** [README](../README.md)
(F1–F12, 3.8, 4, 5, 6, 9, 11.5), [02 Engineering](../2026-12-01%2002%20Engineering%20(Senior%20Engineer).md),
[05 Administration](../2026-12-01%2005%20Administration%20(iHub%20Admin).md). Sibling plans: [security](security.md),
[product](product.md), [qa](qa.md). Every claim below was checked against `main` (`42d22b7`); paths are repo-relative.

Two points are **not confirmed by the product owner** and are built as one-line, easy-to-change defaults (§1.10,
§1.4.E7): (P1) a single document never takes more than half of the model's context window; (P2) "Keep this
search" is a secondary link in the review step. The iFinder source repo is not in this session, so the
**`getfacetentries` response shape is unknown** and the `getconfiguration` `facetConfig` shape is unverified (§1.9).

---

## 0. Baseline: what the code says (and where the concept is wrong)

| # | Concept claim | Code | Verdict |
| --- | --- | --- | --- |
| C1 | F7: the query is logged at `iFinderService.js:215-220` | True, and **incomplete**: also `logger.error('Error fetching search results', { query })` `iFinderService.js:310-315`; raw upstream body (echoes the query on a 400) `:739-744`; `IFinderHandler.js:152` and `:184` put the query into error messages that `ItemTextService.js:323` logs at warn and `LocalKnowledgeProvider.js:177` hands to the model; the audit summary of an `ifinder-query` add is `item.name` = the query (`projectRoutes.js:780`, `admin/projects.js:732`, name from `linkKinds.js:146`) | Partly wrong |
| C2 | §4: a stored profile the reader may not use "would silently search their default" | The read path already validates: `IFinderHandler` → `tools/iFinder.js:127-155` → `resolveToolSearchProfile` (`iFinderScopes.js:265-305`) throws `SearchProfileNotAllowedError`. It passes through only when the reader's list cannot be read **and** no allow-list is set (`iFinderScopes.js:186-189`). The real defect: the error is wrapped as a plain `Error` (`IFinderHandler.js:87`) and classified by regex → falls to `SOURCE_GONE` (`ItemTextService.js:324-329`), so the item shows "gone", not "profile not available" | Wrong mechanism |
| C3 | D-3: "the new installation field needs a config migration and the same default in `server/defaults/`" | iFinder is an **integration installation** (`contents/config/integrations.json`, id `ifinder`, `ifinderConfig.js:22-25`), not platform config. An installation-only change ships a **definition release**, not a `V*.js` (`docs/integrations.md:646`). The iFinder installation is not in `server/defaults/config/integrations.json` at all; the default lives in the definition `server/defaults/integration-definitions/com.intrafind__ifinder/integration.json` (fields `:76-459`) and in code (`ifinderConfig.js:73-121`) | Wrong |
| C4 | F12 / Eng 1.3: errors classified by regex | True (`ItemTextService.js:324-329`), and everything unmatched becomes `SOURCE_GONE`, including "No documents found for query" (a saved search with **0 hits** throws, `IFinderHandler.js:151-153`) | Incomplete |
| C5 | F8: titles leak via `unavailable` | True (`LocalKnowledgeProvider.js:157-181`), and **also** via `knowledge_list` (`LocalKnowledgeProvider.js:274-286` → `docOf`, `knowledge/types.js:45-70`, names, titles and URLs of every item) and via `serializeItem` (`projectView.js:61-95`: full `ref`, so a saved search's query reaches every member) | Incomplete |
| C6 | §5: telemetry through `withRetrievalSpan('ifinder')` | Exists (`server/telemetry/traces.js:391-402`) but carries only `source.provider`; an `operation` attribute needs a helper change | Needs work |
| C7 | F11: tier batch at `projectIFinderHandlers.js:316-366` | It is `server/routes/projectIFinderHandlers.js:318-364`; answers `Location: /api/projects/{id}` and `{ items, added, alreadyMember }` with **document ids** in `added` (Eng doc 2.3 says item ids) | Path and shape detail |
| C8 | Eng 2.2: picker search is `POST …/_search` | Today it is `GET /api/projects/pickers/ifinder/search` (`projectItemRoutes.js:540`); schema `.passthrough()` and throws `BAD_REQUEST`, not `VALIDATION_FAILED` (`projectSchema.js:575-581`, `projectItemRoutes.js:543`) | Detail |
| C9 | §5: `/profiles` today has one caller | Callers: `client/src/api/endpoints/projects.js:466,478`, `client/src/api/adminApi.js:961,974`, `tests/contract/response-shapes.json:6403-6430`, `tests/unit/client/projects-api.test.jsx:120`, `server/tests/projects-ifinder-stubs.test.js:328-329`. `/ifinder/metadata` (`projectItemRoutes.js:570`) has **no** client caller | OK, list is longer |
| C10 | 3.8: getfacetentries "lists complete children" | It takes `start=0`, so it may page. Unknown until a response is recorded | Unverified. **S4b (source):** it does not page; it answers at most the profile's `maxcount` children, which iHub cannot read |

Verified as stated: F1 (`iFinderService.js:133-468`), F3 (`iFinderSearchProfiles.js:88`; the test stand-in
encodes the same wrong key, `server/tests/golden/surfaces/ifinderStandIn.js:146-150`), F5
(`connectors/ifinder/files.js:67-107`; note it calls `httpFetch` without `dependency`/timeout), F6
(`projectItemRoutes.js:509` vs `:675-688`; `linkKinds.js:115,134` gate on `isIFinderConfigured` only), F9
(`IFinderHandler.js:51`), F10 (`_handleError` `iFinderService.js:1547-1563` → `classify`
`errorResponse.js:244-262`), F12 (`SourceHandler.js:19-22`, `cacheBudgets.js:70`). Latest config migration is
`V273__user_apps_projects_on.js`; the next number would be **V274**, and this plan needs none (§1.10).

---

## 1. Gap analysis

### 1.1 Cross-cutting gaps the concept does not settle

| # | Gap | Resolution in this plan |
| --- | --- | --- |
| G1 | Two profile lists: `GET /api/integrations/{id}/scopes?appId=` (chat, `routes/integrations/scopes.js:139-175`) and the new `GET /api/integrations/ifinder/profiles` | Both call `iFinderScopes.listScopes`; `/profiles` takes an optional `appId` later (v1.1 chat attach) so a pinned scope applies. No second source of truth |
| G2 | Single-flight cache shares the **first caller's `signal`** (`iFinderSearchProfiles.js:126-150`): once abort-on-disconnect is wired, one tab closing rejects every joined request | In-flight fetch runs with its own timeout signal only; each waiter races its own `signal` |
| G3 | Errors are plain `Error`s at three layers (`_apiRequest` `:745`, `_handleError` `:1547`, `IFinderHandler.js:87,326`) | One typed `IFinderError { status, kind, retryAfterMs }` thrown at the HTTP edge and preserved through every wrapper (§1.5) |
| G4 | `IFinderHandler.getCacheKey` (`:240-255`) ignores anything but query/profile/maxResults/maxLength | Add `filters`, `sort` (canonical JSON) or two saved searches with the same query share one entry |
| G5 | 0 hits on a saved search is an exception → `SOURCE_GONE` | 0 hits returns empty content + `metadata.totalFound: 0`; item reads as "no matches now", not an error |
| G6 | `emitToolProgress(chatId, { message: query })` (`iFinderService.js:223`) with a fake chat id `project-picker-<userId>` creates a stream emitter per user for nothing | Interactive calls pass `progress: false`; no emitter, no query on any bus |
| G7 | D-4 "a saved search counts as its hits" touches **every** quota site: `ProjectService.js:303,537-545` (used at `:662,1378,1467`), `ProjectIngestService.js:695,892`, `itemImport.js:382` | One `itemQuotaWeight(item)` in `projectConstants.js`; all sites sum weights. Over-limit projects after upgrade keep every item; only adds are refused |
| G8 | Grant on **read**: a member without the iFinder grant still reads linked documents with their own iFinder rights | Reads of `ifinder-*` items check `mayUseIntegration` too (as chat attach does, `chatFiles/fileSources.js:165-169`) → `SOURCE_FORBIDDEN` reason `INTEGRATION_NOT_GRANTED`. Listed as Q-B3: it changes existing shared projects |
| G9 | Interactive vs tool timeout: one `timeout` (30 s) for all (`ifinderConfig.js:105`); D-9 allows only one new setting | Interactive routes use `min(cfg.timeout, 10 s)` as a **code constant** `IFINDER_INTERACTIVE_TIMEOUT_MS`, combined with the client signal through `AbortSignal.any` (precedent `SmartCollectionsService.js:174`) |
| G10 | Labels "decided by the server" need the request language | `lang` query param / `Accept-Language` (`sanitizeLanguageCode`, `pathSecurity.js:172`); labels from iFinder `translations` → `shared/i18n` `ifinder.facets.<field>` → field id without `.keyword` |
| G11 | Date facet: the public API is terms-only | v1 date facet = fixed presets without counts (`7d`, `30d`, `12m`, custom range); counts are a later change |
| G12 | Existence/title check on batch add (Eng 2.3 step 2) costs one search per 50 ids with an `_id:(…)` length limit nobody knows | **Resolved in the plan (section 2.3): mandatory.** One `_id:(…)` search as the adder per ≤ 50 ids, ids checked by the id rule first and quoted and escaped in the query; the item name is iFinder's title; ids iFinder does not return are `skipped: NOT_FOUND`; a client-sent name is ignored |
| G13 | Old routes `/api/projects/pickers/ifinder/{profiles,search,metadata}` | Removed in the PR that switches the client (slice 6). No shim (D-1, D-10); contract file updated |
| G14 | `files.js` preview fetch has no `dependency: 'ifinder'` and no timeout (`connectors/ifinder/files.js:84`) | Fix in slice 1b (one line each); preview is part of the browser |

### 1.2 Routes

| # | Method and path | Gate (in order) | Notes |
| --- | --- | --- | --- |
| E1 | `GET /api/integrations/ifinder/profiles` | `authenticatedOnly`, `ifinderGate`, `ifinderBrowserLimiter` | in `server/routes/integrations/ifinder.js` (mounted `startup/routes.js:183`) |
| E2 | `GET /api/integrations/ifinder/profiles/{profileId}` | same + `validateScope` | `ETag`, `Cache-Control: private, max-age=300` |
| E3 | `POST /api/integrations/ifinder/documents/_search` | same + `validateScope`; with `projectId`: project `use` | body, not query: keeps query text out of URLs and access logs (§3 decisions) |
| E4 | `POST /api/integrations/ifinder/facets/{facetId}/_search` | same + `validateScope` + facet in profile | public facet API or `getfacetentries` |
| E5 | `POST /api/projects/{projectId}/items` with `{ items }` | existing `projectAccessRequired('edit')` (`projectRoutes.js:755-760`) | iHub tier; the tier handler keeps its branch |
| E6 | `POST /api/admin/projects/{id}/items` with `{ items }` | existing `contentAdminAuth` (`admin/projects.js:708-741`) | same service method |
| E7 | review preview and count | **no new endpoint**: E3 with `limit: 5, facets: false` | §1.4.E7 |

`ifinderGate` (new, `server/routes/integrations/ifinder.js`): `isIFinderConfigured()` else
`404 INTEGRATION_NOT_CONFIGURED`; `installedInstance(IFINDER_INSTANCE_ID, IFINDER_DEFINITION_ID)` +
`mayUseIntegration(instance, req.user)` else `403 INTEGRATION_NOT_GRANTED`. Anonymous: `authenticatedOnly`
answers 401 before (iFinder needs a user; `IFinderHandler.validateSearchConfig` refuses anonymous today).
No `requireFeature(projects)`: the routes are the integration's (11.5). `ifinderBrowserLimiter`: per user,
120 requests/min, shared across workers, code default like `createRunSteerLimiter`
(`middleware/rateLimiting.js:537-575`), 429 `RATE_LIMITED` with `Retry-After`. It sits under the existing
`publicApiLimiter` on `/api/integrations` (`middleware/setup.js:626`, 300/min).

### 1.3 Shared shapes (one Zod module: `server/validators/ifinderBrowserSchema.js`)

```js
const FIELD = /^[A-Za-z_][A-Za-z0-9_.]{0,99}$/;           // facet / field id
const LEVEL = z.string().min(1).max(500).refine(s => !/[\u0000-\u001f\u007f]/.test(s)); // no U+001F
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const ifinderFilterSchema = z.union([
  z.object({ facet: z.string().regex(FIELD), values: z.array(z.string().min(1).max(500)).min(1).max(50),
             exclude: z.boolean().optional() }).strict(),
  z.object({ facet: z.string().regex(FIELD), node: z.array(LEVEL).min(1).max(32) }).strict(),
  z.object({ facet: z.string().regex(FIELD), range: z.object({ from: z.string().regex(DAY).optional(),
             to: z.string().regex(DAY).optional() }).strict().refine(r => r.from || r.to) }).strict()
]);
export const ifinderFiltersSchema = z.array(ifinderFilterSchema).max(20)
  .refine(f => JSON.stringify(f).length <= 8192, 'filters too long');
export const ifinderSortSchema = z.enum(['relevance', '-modificationDate', 'modificationDate']);
```

The same schema validates E3/E4 bodies and the stored `ifinder-query` ref (§1.7), so a stored search can never
hold what the browser could not send.

**Hit** (E3 `items[]`): `{ documentId, title, fileName, mediaType, sizeBytes, modifiedAt, creators: string[],
source, path: string[], deepLink, snippets: [[{ text, match }]], selectable?: false, inProject?: { itemId } }`.
Built from the mapped hit (`iFinderService.js:385-455`): `path` = deepest `navigationTree` entry split on
U+001F, else `sourceLocations.label`; `snippets` from `teasers` (≤ 3 × 300 chars, §1.8.3). No raw iFinder HTML
or fields leave the server. `title`, `fileName`, `creators`, `source` and the `path` levels are display text
(`displayTextOf` in `hitView.js`: no control, format or bidirectional characters, so `Rechnung‮fdp.exe` shows as
what it is); `title` and `fileName` at most 1,000 characters, the others at most 500. `selectable: false` marks a
hit whose `documentId` breaks the one document id rule (`isIFinderDocumentId`: a space, a parenthesis, …, as the
Indexing API or Confluence Data Center can produce): restore and add-to-project refuse such an id, so the browser
does not offer the hit for selection; other hits carry no `selectable` member.
*Decided in S6a (2026-12-03):* `source` is a string (iFinder's source name); the hit also carries `fileType ∈ pdf |
word | excel | powerpoint | email | web | image | other` (closed set, decided by the server); `deepLink` is an
absolute `http(s)` URL; a hit has no `access` member (E3).

**Facet block** (E3 `facets[]`): `{ id, label, kind: 'terms'|'tree'|'date', values: [{ value, label, count,
selected }], hasMore }`. A value's `label` is display text as above; its `value` is iFinder's, for the round
trip into a filter, and a value a value filter would refuse (`isIFinderFilterValue`: a hidden character, more
than 500 characters) is not offered. *Decided in S6a (2026-12-03):* confirmed as the shape of E3 `facets[]`;
`selected` marks the values the request's `filters` name.

**Cursor:** opaque `base64url(JSON.stringify({ v: 1, o: <offset>, h: <first 32 hex of sha256(canonical
{ profileId, q, filters, sort, userId })> }))`, ≤ 200 chars. Decoded, `v === 1`, integer `o ≥ 1`, `h` exactly 32
lower-case hex digits (checked before the constant-time comparison) and equal to the request's hash, else
`400 INVALID_CURSOR` (`apiErrors.js:46`). `o + limit ≤ 1000`; past that `nextCursor: null, truncated: true`. The
next offset counts every hit iFinder returned for the page, also one dropped for having no document id, so no hit
repeats on the next page. The hash binds the cursor to its search; no secret in it, nothing reversible.
*Decided in S6a (2026-12-03):* the cursor stays opaque to the client (the client sends `nextCursor` back unchanged
and never reads it) and carries no authority: it only says where the next page starts, and the profile check and the
caller's iFinder rights apply to every request as without a cursor. A cursor is never logged: not in a log line, a
span or a metric. The hash is plain SHA-256, as security.md S-D8 decides; an earlier S6a draft asked for an
HMAC-SHA-256 with a server key, which S3b did not build.

### 1.4 Endpoints

#### E1 `GET /api/integrations/ifinder/profiles?lang=`

Response `200`:
```json
{ "items": [{ "id": "contracts", "name": "Verträge (SharePoint)", "isDefault": true }],
  "defaultProfile": "contracts", "fixed": false, "hint": null,
  "capabilities": { "tree": true }, "source": "ifinder" }
```
From `iFinderScopes.listScopes({ user, app: null, signal })` (`iFinderScopes.js:150-171`); `source` is
`ifinder` or `configured-default`. `capabilities.tree`: the last `getfacetentries` outcome per base URL,
memoised 10 min (unknown → `true`; unsupported → `false`). **As built (S4b fix round):** `false` only after
evidence about the installation (iFinder's 400 "Invalid action [", or a JSON 200 whose envelope the parser does
not know), never after one user's 403; see "As built in slice S4b" under E4.

| Error | Status | Code |
| --- | --- | --- |
| not signed in | 401 | `AUTH_REQUIRED` |
| iFinder not installed/enabled | 404 | `INTEGRATION_NOT_CONFIGURED` |
| group not granted | 403 | `INTEGRATION_NOT_GRANTED` |
| rate limit | 429 | `RATE_LIMITED` |

`getconfiguration` failures are **not** errors here (today's behaviour: the default is listed, `hint` says why).
*Decided in S6a (2026-12-03):* `hint ∈ forbidden | unavailable | no-profiles`, and `hint: null` when there is none
(the member is always sent); every hint comes with `source: 'configured-default'`.

#### E2 `GET /api/integrations/ifinder/profiles/{profileId}?lang=`

`profileId`: decoded id, 1–200 chars, no control chars. Response `200`:
```json
{ "id": "contracts", "name": "Verträge (SharePoint)", "source": "ifinder",
  "facets": [ { "id": "sourceName.keyword", "label": "Quelle", "kind": "terms", "expanded": true },
              { "id": "navigationTree", "label": "Ordner", "kind": "tree", "expanded": false },
              { "id": "modificationDate", "label": "Geändert", "kind": "date", "presets": ["7d","30d","12m"] } ],
  "sortOptions": [ { "id": "relevance", "label": "Relevanz" }, { "id": "-modificationDate", "label": "Neueste zuerst" } ] }
```
`source: 'fallback'` adds `fallbackReason ∈ forbidden | unavailable | unreadable | legacy_facets`. Fallback
facets: `sourceName.keyword, application.keyword, creators.keyword, languages.keyword, navigationTree,
modificationDate`, intersected with `getFields().aggregation` when that call succeeds (cached per base URL,
10 min). At most 10 facets. `ETag` from `responseEtag()` over the body; `If-None-Match` → 304.

| Error | Status | Code |
| --- | --- | --- |
| as E1 | | |
| `profileId` malformed | 400 | `VALIDATION_FAILED` (`errors[0].pointer: "/profileId"`) |
| profile not in the caller's list / not allowed | 403 | `INTEGRATION_SCOPE_NOT_ALLOWED` (`details.available`) |

#### E3 `POST /api/integrations/ifinder/documents/_search`

```json
{ "profileId": "contracts", "q": "rahmenvertrag hosting",
  "filters": [ { "facet": "application.keyword", "values": ["PDF"] },
               { "facet": "navigationTree", "node": ["SharePoint", "Einkauf", "Verträge"] },
               { "facet": "modificationDate", "range": { "from": "2025-01-01" } } ],
  "sort": "relevance", "limit": 20, "cursor": null, "facets": true, "projectId": "p_…", "lang": "de" }
```
Zod (`.strict()`, all issues at once): `profileId` 1–200 (optional → default profile); `q` 0–1000 chars,
trimmed, empty → browse (`*`, sort defaults to `-modificationDate`); `filters` per §1.3; `sort` per §1.3;
`limit` int, default 20, **capped** at 50 (guidelines: cap, not reject); `cursor` ≤ 200; `facets` boolean,
default `true`, **ignored when `cursor` is set** (facets on page 1 only); `projectId` `zSafeId`; `lang`;
`documentIds` optional, an array of 1–200 document ids, each by the id rule of plan 4.5 (≤ 1024 chars, no
whitespace, `"`, `\`, `(`, `)`, `|` or control characters). 200 is the restore bound of the client: the cap of the
stored selection (plan decision 10), which is the batch cap. Every `filters[].facet` must be one of E2's facets for
that profile (fallback set included), else 400.

*Decided in S6a (2026-12-03), aligned with S3b as built:* **`documentIds` restores a stored selection** (plan
decision 10). A restore is a lookup, not a search: a `q` with text, `filters` that are not empty, any `sort` and a
non-null `cursor` beside `documentIds` are **refused**, not ignored: 400 `VALIDATION_FAILED` with one
`NOT_WITH_DOCUMENT_IDS` item at each such member (`/q`, `/filters`, `/sort`, `/cursor`; so `documentIds` with a
`cursor` points at `/cursor`). `limit` and `facets` are ignored. The server runs one `_id:(…)` search per ≤ 50 ids
(the query form of the E5 existence check, step 2a) in the request's profile (default profile when absent) as the
caller, and answers the hits iFinder returned, in the order of `documentIds`, with `nextCursor: null`, `total` = the
number of returned hits, `truncated: false` and `facets: null`. An id the caller can no longer open, or that no
longer exists, is simply missing; the answer does not say which. `projectId` still sets `inProject`. The client
sends a restore as `{ q: '', documentIds }` (plus `profileId`, `projectId`, `lang`, `facets` as needed), which the
server takes, and refuses a restore outside 1–200 ids or with a `cursor` before sending (`assertSearchRequest` in
`client/src/features/ifinder-browser/contract.js`); `NOT_WITH_DOCUMENT_IDS` is in its `VALIDATION_ITEM_CODES`. A hit
whose id breaks the one document id rule carries `selectable: false` (§1.3); the client keeps it on the hit
(`normalizeHit`) and never sends such an id in a restore or an add. A body that is not JSON gets 415
`JSON_REQUIRED`; the client always sends JSON (`client/src/api/client.js`), so it needs no mapping beyond the
generic problem handling.

**Restore** (`documentIds`, 1–200 ids by the one document id rule, none twice): looks the ids up again as the
caller, one `_id:("a" OR "b" …)` search per 50 ids, each asking for `min(2 × ids, 100)` hits (iFinder can
answer a document twice), and answers the hits in the order sent, with `nextCursor: null`, `truncated: false`,
`facets: null` and `total` the number of items. The profile is checked as for a search, its configuration is
not read. `documentIds` together with a `q` with text, `filters`, `sort` or `cursor` is refused: 400
`VALIDATION_FAILED` with one `NOT_WITH_DOCUMENT_IDS` issue at that member (`/q`, `/filters`, `/sort`,
`/cursor`), whatever its value (`sort: null` included). `limit` and `facets` are ignored; `projectId` and
`lang` apply as for a search.

Response `200`: `{ "items": [Hit], "nextCursor": "…" | null, "total": 143, "truncated": false,
"facets": [FacetBlock] | null, "profileId": "contracts" }`. `inProject` is set when `projectId` is sent and the
caller passes `projectAccessRequired('use')` logic (`middleware/projectAccess.js:236-290`; reuse
`loadProjectFor` + `permissionsFor`), matched by `documentId` regardless of profile.
*Decided in S6a (2026-12-03):* hits carry no `access` member: E3 searches as the caller, so iFinder returns only what
the caller may open, and a restore with `documentIds` leaves out ids that are no longer readable (plan 2.3 "Redacted
items" is about project items, S9b).

| Error | Status | Code |
| --- | --- | --- |
| body invalid, unknown member, facet not in profile | 400 | `VALIDATION_FAILED`, `errors[]` (`/filters/1/facet` `UNKNOWN_FACET`) |
| body not `application/json` (a form post: `x-www-form-urlencoded`, `multipart/form-data`, `text/plain`) | 415 | `JSON_REQUIRED`, before any iFinder call (`ifinderJsonBody`, plan §8.1 CSRF row; E5 and E6 use the same middleware) |
| iFinder rejects the query syntax (upstream 400) | 400 | `VALIDATION_FAILED`, `errors: [{ pointer: "/q", code: "QUERY_SYNTAX" }]` (`/filters` when `q` is empty) |
| cursor of another search | 400 | `INVALID_CURSOR` |
| profile not allowed (iHub check or upstream 403/404 on the profile) | 403 | `INTEGRATION_SCOPE_NOT_ALLOWED`, `details.available` from the caller's own list either way |
| `projectId` unknown or no `use` | 404 | `NOT_FOUND` (same as the project routes) |
| `projectId` of a smart collection while iFinder cannot be reached | 503 | `IFINDER_UNAVAILABLE` (as `projectAccessRequired` answers it) |
| token exchange has no stored sign-in | 409 | `INTEGRATION_AUTH_REQUIRED` |
| upstream 401 | 403 | `FORBIDDEN` (`details.reason: "upstream"`; never 401, which the client reads as an expired iHub session, as `routes/integrations/files.js:107-110`) |
| upstream 429 | 429 | `RATE_LIMITED` (`Retry-After` passed on) |
| upstream 503 | 503 | `SERVICE_UNAVAILABLE` |
| upstream other 5xx, network, TLS, unreadable body | 502 | `UPSTREAM_ERROR` (`details.reason ∈ upstream, unreachable, tls, unreadable`) |
| interactive timeout | 504 | `TIMEOUT` |
| client went away | — | no response; metric `aborted`; no error log |

#### E4 `POST /api/integrations/ifinder/facets/{facetId}/_search`

`facetId`: `FIELD` regex, must be in E2's list. Body `{ profileId, q?, filters?, prefix? (≤ 100), node?
(string[] ≤ 32, only for kind `tree`), limit? (default 100, cap 1000), lang? }`; `node` with a non-tree facet
or `prefix` with `node` → 400. The facet's own filter is removed from `filters` before the call (a facet counts
"what else is there"), as the searchbar does.

- kind `terms`: `getFacetValues` (`iFinderService.js:866-937`, `size ≤ 1000`), `prefix` filtered server-side,
  case- and accent-insensitive (`localeCompare` with `sensitivity: 'base'`); `complete = !hasMore`.
- kind `tree`: `getfacetentries` (§1.9) with `sPath` = `node` joined by U+001F (empty `node` = root).
  *Decided in S6a (2026-12-03):* **depth limit.** A value's depth is `node.length + 1`. A path has at most 32 levels
  (§1.6), so E4 never reports `hasChildren: true` for a value at depth 32 (a request `node` of 31 levels): it sends
  `hasChildren: false` there, whatever iFinder says, because listing that folder's children would need a value path
  of 33 levels. A value at depth 31 or less carries no `hasChildren` at all: iFinder does not say whether a folder has
  children (see the parser below), so the client offers every such folder as one that may open, and turns it into a
  leaf when its children come back empty (S8 review). The client applies the same depth rule (fail
  closed: `normalizeFacetValuesPage` forces `hasChildren: false` at depth 32), and `childNodeOf` refuses with a
  `RangeError` to build a path of 33 levels (`MAX_TREE_DEPTH` in `client/src/features/ifinder-browser/contract.js`).

Response `200`: `{ "items": [{ "value": "Verträge", "label": "Verträge", "count": 37, "hasChildren": false? }],
"nextCursor": null, "complete": true, "filtered": true }`. *Decided in S6a (2026-12-03):* a value carries no `node`;
the client builds a folder's path as the request's `node` plus `value`, as an array. `filtered: false` when a filter could not be
expressed as `sFilterN` and the counts ignore it (§1.8.2). Errors as E3, plus:

| Error | Status | Code |
| --- | --- | --- |
| tree call unsupported, forbidden (`fi_ifinder_allow`), or response unreadable | 502 | **new** `IFINDER_FACET_UNAVAILABLE` (`details.reason ∈ unsupported, forbidden, unreadable`); the client hides the folder facet, others keep working |
| ~~a filter value or level the internal API cannot carry (`\|`, `[`, `]`, `*`, `?`)~~ **superseded (S4b): sent as they are; only control characters, U+001F included, are refused** | 400 | `VALIDATION_FAILED` (`code: "UNSUPPORTED_CHARACTERS"`) on this call only (aligns with security S-D5) |
| `node` sent for a facet whose kind is not `tree` (*decided in S6a, 2026-12-03*) | 400 | `VALIDATION_FAILED`, `errors: [{ pointer: "/node", code: "FACET_NOT_TREE" }]` |

**As built in slice S4a (2026-12-04, terms facets only).** Where this differs from the text above, this
wins; the traceability note `2026-12-04 12 S4a test traceability.md` maps every rule to its test.

- **Unknown facet → 404 `NOT_FOUND`** (coordinator decision), not 400 `UNKNOWN_FACET`: the facet is the
  path's resource. A `facetId` that fails the `FIELD` pattern, or that the profile's facet list (E2) does
  not hold, is answered `404` with `detail` "Facet not found", whether or not iFinder knows the field.
  No facet call is made; the profile listing and configuration are read (they are cached), because the
  facet list comes from them. `UNKNOWN_FACET` stays the item code of a `filters[]` entry.
- **Fields no filter can name are no facets** (S4a fix round, security L4): E2 drops every name of a
  profile's `facetConfig` that `filterCompiler.js` `isCompilableField` refuses (a meta field starting with
  `_` such as `_index` or `_id`, an operator word such as `OR`, `AND`, `NOT`), in `profileConfig.js`
  `facetsFromConfig`. So E2 never offers such a facet, E4 answers 404 for it without a facet call, and the
  ids E2 offers and E3 compiles can never differ. If every listed name is dropped, the profile falls back
  with `fallbackReason: "unreadable"`, as for names that are no field ids.
- **`profileId` is optional** (as E3): absent, the user's default profile. The body above shows it
  without `?`.
- **Folder facet** (`kind: tree`) → 502 `IFINDER_FACET_UNAVAILABLE`, `details.reason: "unsupported"`, with
  no iFinder call, until slice 4b. Outcome `upstream_error`. **Replaced in S4b** (see below).
- **Date facet** (`kind: date`) → 400 `VALIDATION_FAILED`, item `/facetId` `FACET_KIND_MISMATCH`: it has
  no values to list (the client filters it by range).
- **`node`** on a terms facet → item `/node` `FACET_NOT_TREE` (also `node: []`); `prefix` with `node` → item
  `/prefix` `custom`, both answered with every other body issue at once. A `node` the schema already refuses
  at `/node` (`node: null`, `invalid_type`) is not reported a second time as `FACET_NOT_TREE`: one issue per
  pointer.
- **The public facet endpoint**, not `getfacetentries`: `POST
  /public-api/retrieval/api/v1/search-profiles/{profile}/facets/{facet}/_search?size=&sort=count:desc` with the
  query and the compiled `filters[]` (minus the facet's own) in the body. iFinder computes the facet in the
  same filtered no-hits search (`publicapi/FacetsController.java:48-54`, filters as
  `filter.query.public-api.<i>`, `ParameterBuilder.java:119-135`), so the counts react to every other
  filter: `filtered` is always `true` for a terms facet. `sFilter` is never sent.
- **`has_more`**: iFinder asks OpenSearch for `size + 1` terms and answers `has_more = terms > size`
  (`FacetsController.java:68,105`); a facet without terms is `results: []` (`:65-66`). iHub reads it as
  `has_more === true` only (as E3 does).
- **Prefix: iFinder is asked for 1000 values** (S4a fix round, engineering concept "fetching ≤1000 values
  and filtering in iHub"). Without a prefix, `size = limit` and nothing else changes. With a prefix, `size =
  1000` (`IFINDER_MAX_FACET_VALUES`), iHub keeps the values whose label matches and cuts them to `limit`.
  `complete = has_more !== true && matches ≤ limit`: `true` means every matching value of the facet for this
  search is in the answer. **Limitation**: only the 1000 most frequent values are searched; a rarer value
  that matches is not found, and then `complete` is `false` (iFinder had more).
- **Blank prefix**: leading whitespace of `prefix` is dropped before matching (labels are trimmed); a prefix
  that is empty after that counts as no prefix (`size = limit`, every value). Trailing whitespace counts:
  "Ada " does not match "Adams".
- **Prefix match** (`browserFacets.js` `prefixMatcher`): on the value's label, with
  `Intl.Collator('en', { usage: 'search', sensitivity: 'base' })`, case- and accent-insensitive: "hu" matches
  "Hubert", "Hünig", "HUBER", not "Schulz". The collation compares some texts of different length as equal
  ("ß" = "ss", "æ" = "ae", "ﬁ" = "fi", "q̇" = "q" in ICU 78), so a label matches when **any start of it, cut by
  code points from 1 to `2 × prefix length + 4`** and normalised to NFC, compares equal with the prefix:
  "Straßenbau" matches "strasse" and "strass", "Strassenbau" matches "straß", "Weiß, Anna" matches "weiss",
  "quark" matches "q̇". A cut that sorts after the prefix but before the prefix with U+FFFF appended also
  matches: the prefix then ends inside a letter the collation expands, so "Weiß, Anna" matches "weis" and
  "Æsop" matches "a". The cut is found by bisection (a cut that sorts before the prefix even with U+FFFF,
  the highest primary weight, appended differs from it, so no longer cut can match), so a value costs about
  `2 × log2(2n + 4)` comparisons.
- **Prefix cost is bounded** (security L1): the prefix is trimmed and normalised once per request; only the
  first `2 × prefix length + 4` code points of a label are read and normalised, so a 500-character label of
  combining marks (NFC orders a run of marks in quadratic time) costs no more than a short one.
- **iFinder's answer is read strictly** (S4a fix round, security L3): E4 calls
  `getFacetValues({ …, strict: true })`, which takes only the block whose `id` is the facet (no other block
  in its place), only entries whose `value` is a string or a finite number (no `key`, `label`,
  `'(unknown)'` or bare string), and `has_more === true`, as E3's `facetBlocks` reads a search's facets.
  The AI tool and the native connector keep the lenient default.
- **Values** are built by `hitView.js` `toFacetValueView`, shared with E3's facet blocks: a value
  `isIFinderFilterValue` refuses (control, format, bidi, zero-width character, more than 500 characters) or
  blank is not offered; the label is the cleaned display text.
- **One profile check for E3 and E4** (S4a fix round): `browserProfile.js` `resolveBrowserContext` resolves
  the profile and its configuration for a body (a `profileId` that is no profile id resolves nothing; a
  failure while the body has issues answers the issues). E3's restore passes `withConfig: false`.
- **Limit**: default 100, cap 1000. The cap is iHub's (`iFinderService.getFacetValues`, `size` clamped to
  1–1000); iFinder's own `Size` has no maximum (`openapi.yaml:1056-1061`).
- **Telemetry**: operation `facet_values`; one `retrieval ifinder` span with `ihub.retrieval.operation:
  facet_values` and `ihub.result.count` (values iFinder answered); the span redaction replaces the facet id
  in `/integrations/ifinder/facets/{facet}` and `…/search-profiles/{profile}/facets/{facet}`, in any letter
  case (express routes `/API/Integrations/IFINDER/Facets/x/_search` to E4 too; security L2).
  `getFacetValues` no longer logs the facet id, and the browser call neither emits tool progress nor logs
  its failure (the route's error handling does, without the request's text).

**As built in slice S4b (2026-12-04, folder facets).** Where this differs from the text above or from §1.8.2
and §1.9, this wins; the traceability note `2026-12-04 13 S4b test traceability.md` maps every rule to its
test. Code: `server/services/integrations/iFinderFacetEntries.js` (the call, the parser, `capabilities.tree`),
`filterCompiler.js` `toSFilters`, `browserFacets.js` `listFolderChildren`.

- **The call** (plan 4.7, read from the iFinder source): `GET {baseUrl}/internal-api/v2/search?action=getfacetentries`
  with `sName` (the facet), `hierarchicalFacets` (every tree facet of the profile, joined by U+001F), `sPath`
  (the levels of `node` joined by U+001F; blank is the root), `profileId` (Base64), `searchprofile.applications`
  (as `getconfiguration`), `sSearchTerm` (`q`, or the browse query), `appLanguage` and the filters as
  `sFilter0…`. GET only, all in the query string: the servlet reads a body for `action` alone
  (`SearchbarInternalAPIServlet.java:99-107, 130-141`). **Not sent**, unlike §1.9: `sFilter` (raw into the
  engine query), `start`, `limit`, `sSimDocId`, `sSearchMode`, `termSort`. As the user, through
  `throttledFetch('iFinderFacetEntries', …)`, so the SSL whitelist and the proxy apply.
- **Filters** (`toSFilters`, supersedes §1.8.2): a `values` filter is `++field|[a]␟[b]` ("any of these"),
  `--field|[…]` only for `exclude: true` (iFinder reads the two prefixes at `ParameterHelper.java:157-176`
  and drops a filter without one); a value that starts with `--` stays a value. The facet's own
  filter is removed first. Left out, with `filtered: false`: a date range, a filter on a folder facet
  (threat P4), the value `*` alone (iFinder passes it unescaped, as "match all", `ParameterHelper.java:1094`),
  a value `""x""` (iFinder drops the outer pair of quotes, so it matches the literal `"x"`, quotes included,
  `:1109-1137`), the geo field `georange`, and a field `isCompilableField` refuses. **Superseded:** "a level or
  value with `|`, `[`, `]`, `*`, `?` → 400 `UNSUPPORTED_CHARACTERS`". iFinder escapes those itself
  (`processDataValue` and `escapeSpecialChar`, `ParameterHelper.java:1091-1137`), so they are sent as they
  are; only U+001F and the other control characters the schema refuses are 400 `UNSUPPORTED_CHARACTERS`.
  A level longer than 500 code points is 400 `too_big` at `/node/{j}` (plan 4.2). A level iFinder would
  read as another folder is 400 `UNSUPPORTED_CHARACTERS` at `/node/{j}`: one that is blank, starts or ends
  with a character up to U+0020 or a Java whitespace character (iFinder trims `sPath`,
  `ParameterHelper.getStringParameter`, `:123-128`), or is `__ROOT__` (the top level,
  `RequestBuilder.java:1003-1005`). A request whose target (path and query, percent-encoded) passes
  6,656 bytes is 400 `too_big` at `/node` before iFinder is asked: the URL and the JWT share Tomcat's 8 KB,
  and one level of 500 four-byte characters is 6,000 bytes encoded.
- **The answer** (`parseFacetEntries`, supersedes §1.9 "Parser"): exactly
  `{ results: [{ facetname, hierarchical: true, facets: [{ count: "<digits>", term }] }, …] }`; the block
  whose `facetname` is the facet is read, other blocks (date pickers) are skipped; `results: []` or no block
  for the facet is an empty level. A `term` with U+001F (a full path, which an active folder filter in the
  raw path gives), a `count` that is not a digit string of a safe integer, or any other envelope is a
  `shape` error, and so is a block of the facet with `hierarchical: false` (502 `unreadable`, but not recorded,
  see below). Blank terms, terms the filter schema refuses, terms over 500 code points, terms iFinder would
  trim or read as the top level, and terms without display text are dropped and counted (`dropped`). There is no shape guessing (the three shapes of §1.9
  are gone).
- **Items** are `{ value, label, count }`: `value` is **one level** (the client builds `[...node, value]`,
  plan 4.3), `label` its display text. `hasChildren` is left out: iFinder says nothing about children. A child 32
  levels deep (`MAX_TREE_DEPTH`) has `hasChildren: false`, so the browser does not offer to open it: E4
  takes a `node` of 32 levels, but that folder's own children would be 33 levels deep, and a `node` of 33
  levels is refused.
- **`complete`** (supersedes §1.9 "Paging"): iFinder does not page and slices to the profile's `maxcount`,
  which `getconfiguration` does not expose (`SourcesHandler.java:105-141`). `hasMore` is not read: it is
  `true` only when the facet's own filter is active (`FacetHitsHandler.java:84-94`). So `complete =
  dropped === 0 && items < limit`. **Limitation**: a `maxcount` below `limit` reads as complete.
  `nextCursor` is always `null`.
- **`prefix` without `node`** on a folder facet keeps the top folders whose label starts with it (the S4a
  matcher); `prefix` with `node` stays a 400.
- **Failures** (S4b fix round): a JSON 200 whose envelope the parser does not know → 502
  `IFINDER_FACET_UNAVAILABLE` `reason: unreadable`, outcome `unreadable`, recorded; a block with
  `hierarchical: false` → the same 502, not recorded; iFinder 400 whose JSON `message` starts with
  `Invalid action [` (an iFinder without the action) → `reason: unsupported`, outcome `upstream_error`,
  recorded; iFinder 404 → `reason: unsupported`, not recorded; iFinder 403 → `reason: forbidden`, outcome
  `forbidden`, not recorded. A fallback profile (E2 `source: "fallback"`) is not asked at all: 502
  `unsupported`, not recorded. A 3xx (the call is sent with `redirect: 'manual'`), a 200 that is no JSON
  or cannot be parsed, and every other 400 → 502 `UPSTREAM_ERROR` `reason: upstream` (no `QUERY_SYNTAX`:
  iFinder answers a query it cannot read with 200 and an empty level, `SearchHandler.java:142-157`). Every
  other failure (429, 5xx, timeout, abort, TLS) maps as for E3. No `detail`, error message, `cause` or log
  line holds a level, a path, a value, the URL's query or iFinder's text; bodies are read with a cap (5 MB
  of JSON, 2,000 characters of an error body).
- **`capabilities.tree`** (E1): per base URL, in memory, at most 16 installations (oldest dropped), cleared
  when the configuration reloads. `true` before the first call and after a readable answer; `false` for
  10 minutes only after evidence about the installation: the 400 "Invalid action" or an unknown envelope.
  An answer read after a configuration reload records nothing (generation guard, as
  `iFinderSearchProfiles`). **Consequence** (S4b fix round): one user's 403, a 404, a redirect, a page that
  is no JSON or a `hierarchical: false` block fails that request only; the folder facet stays offered to
  every user.
- **Fixtures** (supersedes the §1.9 gate): `server/tests/fixtures/ifinder/getfacetentries/` holds answers
  **derived by hand from the iFinder source and its unit tests**, not recorded; its `README.md` gives the
  source lines. The recording per iFinder version and `scripts/redact-ifinder-fixture.js` are slice S11's.
  The golden stand-in computes the same answers from a corpus (`server/tests/helpers/ifinderFolderCorpus.js`).
- **Telemetry** (S4b fix round, plan 4.8): `ihub.ifinder.browser.requests` / `.duration` count the folder
  path as `folder_children` once the facet is known to be a folder facet; the refusals before that (gate,
  limiter, JSON check, profile check, unknown facet) stay `facet_values`. One `retrieval ifinder` span with
  `ihub.retrieval.operation: facet_entries` and `ihub.result.count` (the children iFinder answered), holding
  the outbound CLIENT span, whose `url.full` keeps no query.
- **Known limitation**: iFinder answers a search that fails (a query it cannot read, an engine error)
  with 200 and no folders (`SearchHandler.java:142-157`), so E4 answers an empty, complete level.

#### E5 `POST /api/projects/{projectId}/items` with `{ items }` (iHub tier)

Body: `{ "items": [ { "kind": "ifinder-document", "ref": { "documentId": "…", "searchProfile": "contracts" } } ] }`
(no `name`: the server sets it from iFinder; a sent `name` is ignored), 1–200 entries (`ifinderAddItemsSchema`, `projectSchema.js:464-468`,
reused), each `addItemSchema`. v1 accepts **`ifinder-document` only**, as the tier does; any other kind →
`KIND_NOT_ALLOWED` in `errors[]` (a saved search is one item, added with the single-item body). The route branches
on `Array.isArray(req.body?.items)` after `forIFinderProject` (`projectRoutes.js:760`) and before multipart.

`ProjectService.addItems(projectId, inputs, { user, authorize, origin: 'batch' })`:
1. `_checkKindRef` every entry; collect **all** failures → one `400 VALIDATION_FAILED` with `errors[]`
   (`/items/3/ref/documentId`), nothing written.
2. `prepare` per **distinct** `(kind, searchProfile)` (scope cache), plus the grant check (G8). A profile
   refused → that entry is `skipped` with `INTEGRATION_SCOPE_NOT_ALLOWED`, not the whole batch.
2a. **Existence check as the adder** (before the lock): one `_id:(…)` search per ≤ 50 ids, `return_fields=id,title`;
   the item name is iFinder's title; an id not returned → `skipped: NOT_FOUND`.
3. **One** `repository.mutate`: dedupe by `(kind, documentId)` within the batch and against stored items
   (ignoring profile); fill up to `maxFiles` by `itemQuotaWeight` (G7); rest `skipped: QUOTA_FILES`.
4. One audit entry: `Linked 37 iFinder documents to project "<name>"` (count and kind, no titles, no query).

| Outcome | Status | Body |
| --- | --- | --- |
| ≥ 1 added | 201, `Location: /api/projects/{id}/items` | `{ items: [Item], added: [documentId], alreadyMember: [documentId], skipped: [{ documentId, code }] }` |
| 0 added, all already there | 200 | same |
| 0 added, project full | 413 | `QUOTA_FILES`, `details: { limit, used }` (no write) |
| invalid entries | 400 | `VALIDATION_FAILED`, `errors[]` |
| > 200 entries | 400 | `VALIDATION_FAILED` (`/items` `too_big`) |
| no `edit` | 403/404 | existing middleware codes |

`added`/`alreadyMember` carry document ids, as the tier does (`projectIFinderHandlers.js:345-356`); `items`
holds the serialized items, so the client has the item ids.
*Decided in S6a review (2026-12-03):* `items` holds the items of `added` only, in that order: Undo removes exactly
`items`, and an `alreadyMember` item was in the project before.

#### E6 admin batch

`POST /api/admin/projects/{id}/items` with `{ items }`: same service call without `authorize`, audit
"…to admin project…". Admin picker calls (`adminApi.js:961,974`) move to E1/E3 with the admin's own iFinder
rights and grant.

#### E7 review step (preview and count)

No endpoint. "This search, kept up to date" calls E3 with the selection's `{ profileId, q, filters, sort }`,
`limit: 5, facets: false` → `total` + top 5. "Uses the best N" is client state stored as `maxResults`.
Because the read path (§1.7) compiles filters with **the same** compiler as E3, the count shown is the search the
item will run. P2 (secondary link) is UI only; backend accepts both modes identically.

### 1.5 Error model

`server/services/integrations/ifinder/IFinderError.js`: `class IFinderError extends Error { status; kind; retryAfterMs }`,
`kind ∈ http | timeout | aborted | network | tls | shape | auth`. Thrown by `_apiRequest` (`:738-746`),
`_searchTraced` (`:308-317`), `fetchSearchProfiles` (`iFinderSearchProfiles.js:178-186`, already sets
`status`), the new `getFacetEntries`; `_handleError` (`:1547`) rethrows an `IFinderError` unchanged;
`IFinderHandler.js:87,326` wrap with `{ cause }` and copy `status`/`kind`. `toServiceError(error, { operation,
hasQuery })` in the same module is the single mapping of §1.4 (table under E3). The message of a mapped error
never contains upstream text for 5xx (filtered anyway by `publicMessage`, `errorResponse.js:142`) and never the
query for 4xx logs.

`ItemTextService` (`:319-330`) classifies by `error.status`/`kind`/`code`, not regex: 401/403 →
`SOURCE_FORBIDDEN`; 404 → `SOURCE_GONE`; `INTEGRATION_SCOPE_NOT_ALLOWED` → same code (already in
`PROJECT_SERVICE_ERROR_CODES`, `apiErrors.js:425`); timeout → `SOURCE_TIMEOUT` (`:409`); other → new
`SOURCE_FAILED` usage (exists, 502, `apiErrors.js:322`) instead of `SOURCE_GONE`.

**New registry codes:** only `IFINDER_FACET_UNAVAILABLE: 502` (in `PROJECT_ERROR_CODES` or a new
`IFINDER_ERROR_CODES` block), with `apiErrors.IFINDER_FACET_UNAVAILABLE` in `shared/i18n/en.json` and `de.json`.
`QUERY_SYNTAX`, `UNKNOWN_FACET`, `FACET_NOT_TREE`, `FACET_KIND_MISMATCH`, `UNSUPPORTED_CHARACTERS` and
`INVALID_SORT` are `errors[].code` values (validation item codes), not registry codes; their pointers are in
plan 4.4 (amended after S3a). Any other refusal of a Zod schema carries the code the schema set on its check
(`params.code`) or else Zod's own code (`too_big`, `invalid_type`, …), on every route (`zodIssueCode` in
`errorResponse.js`). *Decided in S6a (2026-12-03):* an `errors[]` entry is `{ pointer, code, message }`, all strings;
`message`, like `detail`, is iHub's text and never echoes `q`, `prefix` or filter values. Everything else is existing: `VALIDATION_FAILED`, `INVALID_CURSOR`, `INTEGRATION_NOT_CONFIGURED`,
`INTEGRATION_NOT_GRANTED`, `INTEGRATION_SCOPE_NOT_ALLOWED`, `INTEGRATION_AUTH_REQUIRED`, `RATE_LIMITED`,
`UPSTREAM_ERROR`, `SERVICE_UNAVAILABLE`, `TIMEOUT`, `QUOTA_FILES`, `KIND_NOT_ALLOWED`, `SOURCE_*`.

### 1.6 Limits

| Limit | Value | Where |
| --- | --- | --- |
| `q` | ≤ 1000 chars (as the ref, `linkKinds.js:139`) | E3, E4, ref |
| filters / values per filter / value length | 20 / 50 / 500 | `ifinderBrowserSchema.js` |
| tree depth / level length | 32 / 500, no control chars | same |
| serialized filters | ≤ 8 KiB | same |
| `limit` E3 | default 20, cap 50 | E3 |
| deep paging | `offset + limit ≤ 1000` | cursor |
| E4 values | default 100, cap 1000 (iHub's clamp in `iFinderService.getFacetValues`; iFinder's `Size` has no maximum) | E4 |
| `prefix` | ≤ 100 | E4 |
| batch | 1–200 (`MAX_FILES_CEILING`, `projectConstants.js:129`) | E5/E6 |
| `documentId` | ≤ 1024, no control chars (was 500, `linkKinds.js:118`; matches `routes/integrations/files.js:46`) | ref |
| requests | 120/min/user browser limiter; 300/min `publicApiLimiter` | §1.2 |
| interactive timeout | `min(cfg.timeout, 10_000)` ms | §1.12 |
| snippets | ≤ 3 per hit, ≤ 300 chars each | E3 |

### 1.7 Data model

`ifinder-document` ref (`linkKinds.js:116-122`): `documentId` `.max(1024)` + control-char refine. Only loosens.

`ifinder-query` ref (`linkKinds.js:136-143`) gains, all optional, `.strict()` kept:

```js
filters: ifinderFiltersSchema.optional(),   // §1.3, ≤ 20
sort: ifinderSortSchema.optional(),         // default 'relevance' at read time
```
`maxResults` stays 1–100 (browser default 20). `maxLength` stays as an optional per-item override, clamped at
read time to the installation setting (§1.10). Existing items stay valid; items are data, so **no migration**.
After a downgrade an older server rejects a ref with `filters` (`.strict()`): release note.
`describe` (`linkKinds.js:146`): `name: 'iFinder search'` + count of filters, **not** the query; the query is in
`ref` only (slice 9 decides who sees `ref`).

`handlerCallOf` (`ItemTextService.js:192-206`) passes `filters`, `sort`; `IFinderHandler.loadDocumentsByQuery`
(`:141-218`) compiles them with `compileSearchFilters` (§1.8) and passes `filter: string[]` and `sort` to
`iFinder.search` (supported, `iFinderService.js:203-204, 267-269, 284-287`).

### 1.8 Filter compilation

Module `server/services/integrations/ifinder/filterCompiler.js`, pure, 100 % unit-tested.

#### 1.8.1 To the public search/facet API (`filters[]` of `QueryStringQuery`, ANDed, `_buildFilterQueries` `:1186`)

> **Superseded by plan section 4.7** (amended after S3a): the compiled forms are the searchbar's,
> `(facet:"a" OR facet:"b")` and `(-facet:"a" AND -facet:"b")`, each wrapped in parentheses. The table below is
> the original note.

| Filter | Compiles to | Escaping |
| --- | --- | --- |
| `{facet, values:[v]}` | `facet:"v"` | inside quotes escape `\` → `\\` and `"` → `\"`; nothing else is special inside a phrase |
| `{facet, values:[a,b]}` | `facet:("a" OR "b")` | same per value |
| `exclude: true` | `-facet:("a" OR "b")` | pure-negative filter query: **verify** against a real iFinder (recorded fixture) |
| `{facet, node:[A,B]}` | `facet:"A\u001FB"` | levels joined by U+001F (`navigationTree` indexes every prefix); levels never contain U+001F (schema) |
| `{facet, range:{from,to}}` | `facet:[2025-01-01 TO 2025-12-31]`, open side `*` | dates validated `YYYY-MM-DD`; inclusive; **verify** date format and `to` end-of-day semantics |
| sort `-modificationDate` | `sort=modificationDate:desc` | enum only; field must be in `getFields().sort`, else the option is not offered (E2) |

The field part is never user text beyond the `FIELD` regex and the profile's facet list. The compiler emits one
filter query per filter entry (AND across entries, OR within).

#### 1.8.2 To `sFilterN` (internal `getfacetentries`)

> **Superseded by plan section 4.7** (contract read from the iFinder source on 2026-12-02): filters need a `++`/`--` prefix, several values are joined by U+001F, iFinder escapes values itself, `sFilter` is never sent, GET only. The text below is the original note.

Known from the README (3.8) only: `sFilter0=application.keyword|[Image]`, `--` prefix excludes. Unknown:
several values in one filter (OR vs AND, one `sFilterN` per value or a list syntax), ranges, tree nodes,
escaping of `|`, `[`, `]`. Rules until a recorded request/response pair answers them:

- single-value terms filters → `sFilterN=<facet>|[<value>]` (`--<facet>|…` for `exclude`), N from 0;
- values with `|`, `[`, `]`, `*`, `?` → 400 `UNSUPPORTED_CHARACTERS` for E4 only;
- multi-value, range and node filters → **omitted**, response `filtered: false`, counts ignore them; the client
  shows "counts without the date filter";
- each rule is a named function with a TODO referencing the fixture file, so one PR flips it.

#### 1.8.3 Snippets

`teasersToSegments(html)`: tokenise; `<em>…</em>` → `{ text, match: true }`; every other tag dropped (text kept);
entities decoded (`&amp; &lt; &gt; &quot; &#39; &#NNN;`); whitespace collapsed; ≤ 3 snippets, ≤ 300 chars. Test
with `<script>`, nested `<em>`, unclosed tags, attributes.

### 1.9 `getfacetentries`: unknown shape, parser and fixture plan

> **Superseded in S4b** (see "As built in slice S4b" under E4): the parser reads one shape only, `complete`
> is computed differently, the fixtures are derived from the iFinder source, and there is no gate on a
> recording (plan 4.7); recordings and the redaction script are slice S11's. The call's parameters differ too
> (no `start`, `termSort` or `sSearchMode`). The text below is the original note.

Call (README 3.8): `GET {baseUrl}/internal-api/v2/search?action=getfacetentries&sName=<facet>&hierarchicalFacets=<facet>&sPath=<levels joined by U+001F>&profileId=<base64(profileId)>&sSearchTerm=<q|*>&sFilterN=…&start=0&termSort=&appLanguage=<lang>&sSearchMode=multiword`,
as the user (`iFinderTokenProvider.getAuthorizationHeader`), through `throttledFetch('iFinderFacetEntries', …)`
→ `httpFetch` with `dependency: 'ifinder'` (`requestThrottler.js:400-418`): SSL whitelist and proxy apply, no
new client. Implemented in `iFinderSearchProfiles.js`'s neighbour `server/services/integrations/iFinderFacetEntries.js`
(it shares `CONFIGURATION_PATH`). Whether `searchprofile.applications` is needed: unknown, send it as
`getconfiguration` does (`iFinderSearchProfiles.js:165-169`).

**Parser** `parseFacetEntries(payload)` → `{ items: [{ value, label, count, hasChildren? }], complete }` or
`throw IFinderError({ kind: 'shape' })`. Until a recording exists it accepts, in this order, and records **which**
shape matched (debug log, metric outcome `unreadable` otherwise):

1. `{ results: [ { entries|facetEntries|values: [...] } ] }` (the `getconfiguration` envelope style);
2. a bare array of entries;
3. entries as `{ value|name|term|key, count|docCount|frequency, label|displayName|translation }`.

`value` must be a non-empty string without U+001F (a full path → take the last segment and keep the full one
for the next `node`); `count` a non-negative integer; anything else → shape error. Paging (`start`): if the
response carries a total or a "more" flag, `complete = false` and the client offers "Show more" with the next
`start` in `nextCursor`; until known, `complete: true` **only** when fewer entries than a recorded page size
came back. This contradicts README 3.8 ("no may-be-incomplete note") only if iFinder pages; Q-B1.

**Fixtures** (`server/tests/fixtures/ifinder/`, one folder per iFinder version, redacted names):

| File | Source | Used by |
| --- | --- | --- |
| `<ver>/getconfiguration.json` | recorded from a pilot installation as a test user (README §3.8 "Watch") | `iFinderSearchProfiles.config.test.js`, stand-in |
| `<ver>/getconfiguration-legacy-facets.json` | an upgraded install with `_facet.*` | fallback test |
| `<ver>/getfacetentries-root.json`, `-node.json`, `-filtered.json`, `-paged.json` | recorded | `iFinderFacetEntries.test.js` |
| `<ver>/search-400-syntax.json` | recorded `Vertrag (2024` | error mapping test |
| `README.md` | how to record (curl with a test user token), redaction rules, date, iFinder version | humans |

Redaction script `scripts/redact-ifinder-fixture.js`: replaces names/paths with stable pseudonyms, keeps
structure, keys, counts and U+001F. **Gate:** slice 4b (tree) is not "done" without at least one recorded
`getfacetentries` fixture; until then the tree facet ships with `capabilities.tree: false`. The stand-in
(`server/tests/golden/surfaces/ifinderStandIn.js:136-200`) answers `getfacetentries` from the recorded file and
switches `default` → `isDefault` (`:146-150`) in slice 1a.

### 1.10 Config: reading length (D-3) and the half-window bound (P1)

| Item | Decision |
| --- | --- |
| Where | iFinder **installation** value `maxDocumentChars` (definition field, after `timeout`, `integration.json:396-405`); title en "Characters read per document" / de "Gelesene Zeichen pro Dokument"; `type: number`, `default: 50000`, `min: 1000`, `max: 1000000` |
| Code default | `ifinderConfig.js` `iFinderConfigFromInstance`: `maxDocumentChars: finite(v.maxDocumentChars, 50000)` |
| Migration | **None numbered** (V274 unused). Definition release `1.3.0` in `releases` with notes `releases/1.3.0/features.md`; no `migration` entry, so installations are stamped at start and keep "unset = default" (a later default change reaches them). If ops want the value written: `{ "setValue": { "key": "maxDocumentChars", "value": 50000, "when": "missing" } }` as migration `1.3.0` (Q-B4) |
| Admin UI | `IFinderEditor.jsx` is a custom editor (`client/.../editors/IFinderEditor.jsx`, field list `:53`): add the field (slice 10, client part) |
| Consumers | `IFinderHandler.loadContent` default (`:51`, was 10,000) for both modes; `iFinderService.getContent` default (`:475`, was 50,000); chat tool `iFinder_getContent`: `maxLength = min(args.maxLength ?? cfg, cfg)` in `tools/iFinder.js:143-145`; `parameters.json:98-106` left unchanged (a schema change would put a "Changed" badge on the action for every admin, `docs/integrations.md:232`); stored `ref.maxLength` clamped to the setting (aligns with security C50) |
| Half-window (P1) | **Superseded (plan O1, S10): no fixed share; room per turn and iFinder passages.** Original note: not a setting. One constant `PER_DOCUMENT_CONTEXT_SHARE = 0.5` in `shared/readingLimits.js`, applied where the model is known: `KnowledgeScopePlanner` per-document cap (next to `loadAllBudget`/`hardLimit`, `KnowledgeScopePlanner.js:121-147`) and `knowledge_read`; marked `cut: 'context'` on the item's entry and in the answer. Tokens via the existing `shared/tokenEstimator.js`, **not** chars ÷ 4 (concept text), so planner and cap agree. Chat tool path: only if the tool ctx carries the model (`connectors/ifinder/index.js:33-45` passes `appConfig`, not the model): verify; else the bound is project-only in v1. Removing P1 = deleting one call site per module |
| Cache | `IFinderHandler.getCacheKey` already includes `maxLength`; the clamp makes it the effective length, so one entry per length |

### 1.11 Telemetry (all in `server/telemetry/metrics.js`, behind `recordX()`)

| Metric | Instrument, unit | Labels (closed sets) | Recorded in |
| --- | --- | --- | --- |
| `ihub.ifinder.browser.requests` | Counter `{request}` | `ihub.ifinder.operation ∈ profiles, profile_config, search, facet_values, folder_children`; `ihub.ifinder.outcome ∈ ok, fallback, invalid_query, invalid_request, forbidden, not_granted, scope_denied, rate_limited, timeout, upstream_error, unreadable, aborted` | E1–E4 handlers (`recordIFinderBrowserRequest`) |
| `ihub.ifinder.browser.duration` | Histogram `s`, `SHORT_DURATION_BUCKETS` (`metrics.js:125`) | `ihub.ifinder.operation`, `error.type` (none on ok; not recorded for `aborted`) | same |
| `ihub.ifinder.profile_config.fallbacks` | Counter | `ihub.ifinder.fallback_reason ∈ forbidden, unavailable, unreadable, legacy_facets` | E2 (admin's 403-storm alarm) |
| `ihub.projects.items.linked` | Counter `{item}` | `ihub.item.kind ∈ ifinder-document, ifinder-query, page, other`; `ihub.item.origin ∈ single, batch, admin`; `ihub.item.outcome ∈ added, already_member, skipped_quota, skipped_scope, invalid` | `addItem`, `addItems` |
| `ihub.projects.items.unreadable` | Counter | `ihub.item.kind`; `ihub.item.unreadable_reason ∈ forbidden, gone, scope, not_granted, timeout, failed` | `ItemTextService.getItemText` catch |
| `ihub.ifinder.read.chars` | Histogram `{char}`, buckets 1e3…1e6 | `ihub.read.surface ∈ project, tool`; `ihub.read.cut ∈ none, setting, context` | `IFinderHandler`, tool `getContent` (D-3 tuning) |

New keys in `ALLOWED_METRIC_LABELS` (`metrics.js:47-98`): `ihub.ifinder.operation`, `ihub.ifinder.outcome`,
`ihub.ifinder.fallback_reason`, `ihub.item.kind`, `ihub.item.origin`, `ihub.item.outcome`,
`ihub.item.unreadable_reason`, `ihub.read.surface`, `ihub.read.cut`. Unknown values → `other`. Never a query,
filter value, facet value, profile id, document id, project id or title (labels **or** span attributes). The
README's `ihub.projects.picker.*` names are replaced because the routes left `/projects` (§3).

**Spans:** extend `withRetrievalSpan(provider, fn, countOf, { operation })` (`traces.js:391`) to set
`ihub.retrieval.operation` (closed set as above); wrap `getUserSearchConfiguration`, `getFacetValues`,
`getFacetEntries`, `getFields` (search is already wrapped, `iFinderService.js:133-139`). Batch add:
`withSpan('projects.items.add_batch', { attributes: { 'ihub.item.count', 'ihub.item.added' } })`. `error.type`
only; `aborted` is not an error. The outbound CLIENT spans and `ihub.outbound.request.duration{kind=ifinder}`
come from `httpFetch`. **Audit:** one entry per batch; saved-search create/change without query text. **Logs:**
§2 slice 1a. Docs: `docs/telemetry.md` reference, `docs/pii-data-handling.md` sentence for `ihub.item.kind`.

### 1.12 Failure modes and timeouts

| Situation | Behaviour |
| --- | --- |
| Interactive calls (E1–E4) | `signal = AbortSignal.any([requestSignal(res), AbortSignal.timeout(min(cfg.timeout, 10_000))])`; `requestSignal` extracted from `routes/integrations/scopes.js:98-104` to `server/utils/requestSignal.js` |
| Tool and item reads | unchanged `cfg.timeout` (30 s) and `+30 s` for content (`iFinderService.js:517`) |
| Client aborts while queued in `throttledRun` | the queued fetch starts with an aborted signal and fails at once (node-fetch); acceptable |
| `getconfiguration` 403 storm | failures are **not** cached today (only in-flight, `iFinderSearchProfiles.js:132-150`): add a 60 s negative cache per user for 403 |
| iFinder down | E1 lists the default with `hint`; E2 fallback facets; E3/E4 502/503; project reads `SOURCE_FAILED`/`SOURCE_TIMEOUT` |
| Folder call fails | `IFINDER_FACET_UNAVAILABLE`; `capabilities.tree=false` memo 10 min |
| Batch partially invalid | 400, nothing written; quota → partial with `skipped` |
| Repository lock timeout | existing `LOCK_TIMEOUT` 503 |

### 1.13 Performance budgets (pilot-sized index, measured server-side)

| Operation | p95 target | Note |
| --- | --- | --- |
| iHub overhead on any E1–E4 call (total − upstream) | ≤ 100 ms | compile, map, segment |
| E1 cached / cold | ≤ 50 ms / ≤ 1.5 s | 5-min per-user cache |
| E2 cached / cold | ≤ 50 ms / ≤ 1.5 s | rides on E1's cache + `getFields` cache |
| E3 page 1 with facets | ≤ 2.0 s | release criterion (README pre-mortem 7) |
| E3 page 2+ (`facets: false`) | ≤ 1.0 s | |
| E4 terms / tree | ≤ 1.0 s / ≤ 1.0 s | |
| E5 200 links | ≤ 3 s | one mutate, plus the existence check as the adder (4 × `_id:(…)` searches of ≤ 50 ids, run before the lock), as in plan 6.7 |

Alert: `histogram_quantile(0.95, ihub_ifinder_browser_duration_seconds{operation="search"}) > 3`.

### 1.14 Docs to update

`docs/iFinder-Integration.md` (new routes, `maxDocumentChars`, iFinder-side checklist: `fi_ifinder_allow`, the
internal API calls used), `docs/projects.md` (browser, batch, saved-search filters, D-4 counting),
`docs/projects-data-protection.md` (no query text in logs/audit, redaction, 2-hour cache window),
`docs/telemetry.md` (§1.11), `docs/pii-data-handling.md`, `docs/integrations.md` (iFinder 1.3.0), the definition's
`releases/1.3.0/features.md`, `docs/releases/next/` via `/document-feature` (slices 1, 5–7, 9, 10). Swagger blocks
on every new route.

---

## 2. Backend slices

Test runner: `npm run test:server` (`scripts/run-server-tests.js`, jest ESM with `jest.unstable_mockModule`, flat
`server/tests/*.test.js`). Client unit tests in `tests/unit/client/`, contract in `tests/contract/response-shapes.json`,
e2e in `tests/e2e/`. Each slice: `npm run lint:fix && npm run format:fix`, SPDX headers on new files.

### Slice 1a: privacy, grant, `isDefault`, `documentId` (S, ships alone, first)

- **Scope:** remove query text from logs/messages (C1 list); grant on old picker routes and on item `prepare`
  (G8 add path); `isDefault` with `default` tolerated; `documentId` ≤ 1024; audit summary of `ifinder-query`
  without query; stand-in key fix.
- **Files:** `server/services/integrations/iFinderService.js` (`:215-220` → `debug` with `queryLength` only;
  `:310-315` drop `query`; `:739-744` log `label`, `status` only); `server/sources/IFinderHandler.js` (`:152,184`
  messages without query); `server/routes/projectItemRoutes.js` (gate + `ifinderGate`); `server/services/projects/kinds/linkKinds.js`
  (`:89-106` grant check, `:118` 1024); `server/services/integrations/iFinderSearchProfiles.js` (`:88`);
  `server/routes/projectRoutes.js:780`, `server/routes/admin/projects.js:732` (summary uses `describe` name);
  `server/tests/golden/surfaces/ifinderStandIn.js:146-150`.
- **AC:**
  - Given a user whose groups do not grant `ifinder`, when they call any `/api/projects/pickers/ifinder/*` route or add an `ifinder-*` item, then 403 `INTEGRATION_NOT_GRANTED`.
  - Given any iFinder search, failed or not, when logs are captured at debug level, then no line contains the query string.
  - Given a `getconfiguration` response with `isDefault: true` on the 2nd source, then that profile is the user default.
  - Given a 1000-char document id, when added, then 201.
- **Tests:** `server/tests/ifinder-privacy-logs.test.js` (spy logger, assert no `query` key and no query substring across search ok/400/500, handler zero hits, ItemTextService warn); `server/tests/projects-ifinder-grant.test.js`; extend `server/tests/projects-ifinder-stubs.test.js`; `server/tests/iFinderSearchProfiles.parse.test.js` (both keys).
- **Telemetry:** none new (fix only). **Security:** grant test with `*`, id, definition id and type keys (`integrationAccess.js:64-74`).
- **DoD:** release note (logging change: works-council relevant), `docs/projects-data-protection.md` updated.

### Slice 1b: typed errors, abort, read classification (M, after 1a)

- **Scope:** G3, G5, G14, abort on old picker routes, `ItemTextService` status-based classification, `requestSignal` util, negative 403 cache, G2 single-flight.
- **Files:** new `server/services/integrations/ifinder/IFinderError.js`; `iFinderService.js` (`:308-317`, `:738-746`, `:1547-1563`); `IFinderHandler.js` (`:85-88`, `:151-153`, `:325-327`); `server/services/knowledge/ItemTextService.js:319-330`; `server/utils/requestSignal.js`; `iFinderSearchProfiles.js:117-150`; `connectors/ifinder/files.js:84`.
- **AC:**
  - Given iFinder answers 400 to `Vertrag (2024`, when the picker searches, then 400 `VALIDATION_FAILED` with `errors[0].pointer = "/q"`, `application/problem+json`.
  - Given upstream 403/429/503/504/ECONNREFUSED/timeout, then 403/429+Retry-After/503/502/502/504 with the §1.4 codes; never 500.
  - Given two concurrent profile reads for one user, when the first client disconnects, then the second still gets the list.
  - Given a saved search with 0 hits, when read, then the item text is empty and its status is not `SOURCE_GONE`.
  - Given a stored profile the reader may not use, then the knowledge result reports `INTEGRATION_SCOPE_NOT_ALLOWED`.
- **Tests:** `server/tests/ifinderErrorMapping.test.js` (table-driven over statuses and kinds), `server/tests/iFinderSearchProfiles.singleflight.test.js`, extend `server/tests/iFinderSourceHandler.test.js`, `server/tests/projects-item-read-classification.test.js`, `server/tests/ifinder-picker-abort.test.js` (supertest, close socket, assert upstream signal aborted and no error log).
- **Telemetry:** `ihub.projects.items.unreadable` (+ labels). **DoD:** `docs/error-responses.md` unchanged (codes exist); telemetry doc.

### Slice 2: profile config, E1, E2 (M; after 1b)

- **Scope:** parse `facetConfig` + `translations` (tolerant, §1.9) into `getUserSearchConfiguration()` sharing the profile cache (callers of `getUserSearchProfiles` keep the array); fallback via `getFields`; labels (G10); E1, E2; `ifinderGate`, limiter; metrics.
- **Files:** `iFinderSearchProfiles.js`; new `server/services/integrations/ifinder/profileConfig.js`; `server/routes/integrations/ifinder.js`; `server/middleware/rateLimiting.js` (`createIFinderBrowserLimiter`); `server/telemetry/metrics.js`, `traces.js`; `shared/i18n/{en,de}.json` (`ifinder.facets.*`); `server/validators/ifinderBrowserSchema.js`.
- **AC:**
  - Given the recorded 6.x `getconfiguration`, when E2 is called, then facets, kinds and labels match the profile's `standard`/`hierarchical`/`dateFilter`, `source: "ifinder"`.
  - Given 403 / legacy `_facet.*` / no block, then `source: "fallback"` with the reason, and `ihub.ifinder.profile_config.fallbacks{reason}` +1.
  - Given `If-None-Match` with the last `ETag`, then 304.
  - Given 121 calls in a minute by one user, then the 121st is 429 `RATE_LIMITED` with `Retry-After`.
- **Tests:** `server/tests/iFinderProfileConfig.test.js` (fixtures), `server/tests/ifinderBrowserRoutes.profiles.test.js` (gate order, codes, problem+json, metric labels), `server/tests/ifinderBrowser.metrics.test.js` (label sets, privacy: no profile id), contract entries in `tests/contract/response-shapes.json`.
- **Parallel:** slice 5, 9a, 10.

### Slice 3a: filter compiler and schemas (S; parallel with 2)

- **Files:** `server/services/integrations/ifinder/filterCompiler.js`, `ifinderBrowserSchema.js`, `teasersToSegments` in `server/services/integrations/ifinder/hitView.js`.
- **AC:** Given values with `"`, `\`, `:`, `(`, `*`, `OR`, then each compiles to one quoted phrase that a Lucene query-string parser reads as a literal (property test with a small parser stub); given `<script>` in a teaser, then segments carry text only.
- **Tests:** `server/tests/ifinderFilterCompiler.test.js`, `server/tests/ifinderHitView.test.js`.

### Slice 3b: E3 `documents/_search` (M; after 2, 3a)

- **Scope:** route, cursor, facets on page 1, hit view, `inProject`, interactive timeout, abort, metrics, swagger.
- **Files:** `server/routes/integrations/ifinder.js`; new `server/services/integrations/ifinder/browserSearch.js` (calls `iFinderService.search` with `filter`, `sort`, `from`, `returnFacets` = profile facets, `queryLogging: true` unchanged since iFinder logs by its own flag, Q8; a restore
and every other id lookup (`_id:`, the title and existence checks of project items) send `queryLogging: false`, which
`iFinderService.search` leaves out today, so iFinder still logs them by default; a separate fix on main makes
`false` send `query_logging=disable`); `server/services/projects/projectAccess.js` helper `mayUseProject(user, projectId, 'use')`.
- **AC:**
  - Given profile P and query Q, when E3 is called, then items, order and `total` equal the iFinder public API for P/Q (parity test against the stand-in recording; the searchbar parity test runs at pilots, qa.md).
  - Given a cursor from search A sent with search B, then 400 `INVALID_CURSOR`.
  - Given `projectId` the caller may not use, then 404 and no `inProject`.
  - Given `limit: 500`, then 50 items and `nextCursor`.
  - Given `documentIds` of three documents, one the caller cannot open, and `limit: 1`, then the two readable hits in
    the order asked, `nextCursor: null`, `facets: null`, `total: 2`; given `documentIds` with a `cursor`, a `q` with
    text, `filters` or a `sort`, then 400 `VALIDATION_FAILED` with `NOT_WITH_DOCUMENT_IDS` at that member; given 0
    or 201 ids, then 400 `VALIDATION_FAILED` at `/documentIds` (§1.3 E3, decided in S6a).
  - Given a cursor whose `h` was changed, or one of another user, then 400 `INVALID_CURSOR`; given a cursor whose
    `o` decodes to 5000 (outside 1–999), then 400 `INVALID_CURSOR`; no log line, span or metric carries a cursor
    (§1.3).
  - Given the client closes the socket, then the upstream request is aborted, `outcome=aborted`, no duration sample.
  - Given a whitelisted self-signed iFinder host, then the search succeeds; a non-whitelisted one fails with `UPSTREAM_ERROR details.reason=tls`.
- **Tests:** `server/tests/ifinderBrowserRoutes.search.test.js`, `server/tests/ifinderBrowser.ssl-whitelist.test.js` (pattern of `httpConfig.fetch-ssl-whitelist.test.js`), golden: extend `ifinderStandIn.js` with filters and facets.
- **Security:** facets only from the profile's list; filters never raw; `q` never logged; span privacy test.

### Slice 4a: E4 terms values (S; after 3b)

- **Files:** route; `browserFacets.js`. **AC:** Given `prefix: "hu"`, then only values starting with "Hu"/"hü" (accent-insensitive) and `complete` reflects iFinder's `has_more`; given a facet not in the profile, ~~400 `UNKNOWN_FACET`~~ **404 `NOT_FOUND`** (coordinator decision, 2026-12-04; see "As built in slice S4a" under E4). **Tests:** `server/tests/ifinderBrowserRoutes.facets.test.js`.

### Slice 4b: E4 folder children via `getfacetentries` (M; after 4a; ~~**gated by a recorded fixture**~~ not gated: plan 4.7; recordings are S11's)

- **Files:** `server/services/integrations/iFinderFacetEntries.js`, `filterCompiler.js` (`toSFilters`), fixtures under `server/tests/fixtures/ifinder/<ver>/`, `scripts/redact-ifinder-fixture.js`, stand-in.
- **AC:**
  - Given the recorded root/node fixtures, when E4 is called with `node: []` and `node: ["Wiki","PSO"]`, then the direct children with counts are returned, `complete` per §1.9.
  - Given an unreadable shape, then 502 `IFINDER_FACET_UNAVAILABLE reason=unreadable`, outcome `unreadable`, and E1 reports `capabilities.tree: false` for 10 min.
  - Given a date filter, then `filtered: false`.
  - ~~Given a level with `|`, then 400 `UNSUPPORTED_CHARACTERS` on E4 only.~~ **Superseded (S4b):** a level with `|` is sent as it is; a level with U+001F is 400 `UNSUPPORTED_CHARACTERS` on E4 only.
  - **As built:** see "As built in slice S4b" under E4 and `2026-12-04 13 S4b test traceability.md`. The fixtures live in `server/tests/fixtures/ifinder/getfacetentries/` (derived, not recorded); the redaction script is not written.
- **Tests:** `server/tests/iFinderFacetEntries.test.js` (parser over every fixture; request URL assertion incl. U+001F and Base64 profile), SSL whitelist case.

### Slice 5: batch add, iHub tier and admin (M; after 1a; parallel with 2–4)

- **Scope:** E5/E6, `ProjectService.addItems`, `itemQuotaWeight` (G7, D-4) everywhere, dedupe, one audit, metrics, Location fix on the tier batch (`projectIFinderHandlers.js:347` → `/items`; additive).
- **Files:** `server/services/projects/ProjectService.js`, `projectConstants.js`, `ProjectIngestService.js:695,892`, `itemImport.js:382`, `server/routes/projectRoutes.js:755-790`, `server/routes/admin/projects.js:708-741`, `server/validators/projectSchema.js`.
- **AC:**
  - Given 37 new and 3 existing document ids, when posted, then 201, `added` 37, `alreadyMember` 3, one mutate (lock spy), one audit line without titles.
  - Given room for 10 and 37 sent, then 201 with 10 added and 27 `skipped: QUOTA_FILES`; given room 0, then 413 and nothing written.
  - Given an `ifinder-query` with `maxResults: 20` in a project with 85 items and `maxFiles: 100`, then adding it is refused (85 + 20 > 100) (D-4).
  - Given one invalid ref among 50, then 400 with one `errors[]` entry and nothing written.
  - Given 201 entries, then 400.
  - Given an id iFinder does not return for the adder (existence check as the adder, ≤ 50 ids per `_id:(…)` call), then that entry is `skipped: NOT_FOUND` and nothing is stored for it.
  - Given an entry with a client-sent `name`, then the stored item name is the title iFinder returned, not the sent one.
  - Given a hostile id such as `a"||*:*||"b`, then it is sent quoted and escaped (`_id:"a\"\|\|\*\:\*\|\|\"b"`) and asks for that one id; given an id with a control character, then 400 before any iFinder call (id rule of slice 1a as widened on 2026-12-04, see [09](../2026-12-04%2009%20Wide%20document%20id%20rule.md)).
- **Tests:** `server/tests/projects-batch-add.test.js` (existence check with the stand-in's per-user ACL), `server/tests/projects-quota-weight.test.js` (all sites), extend `server/tests/projects-routes.test.js`, `projects-ifinder-tier.test.js` (Location).
- **Parallel:** fully parallel with 2–4 after 1a.

### Slice 6 backend part: remove old picker routes (S; with the client PR)

- **Files:** `server/routes/projectItemRoutes.js:522-581` (delete iFinder routes), `server/validators/projectSchema.js:575-581`, `tests/contract/response-shapes.json:6403-6430`, `server/tests/projects-ifinder-stubs.test.js:328-329`.
- **AC:** Given the release, then `/api/projects/pickers/ifinder/*` answer 404 and no client code references them (grep test).

### Slice 7: saved search with filters (M; after 3a, 5)

- **Scope:** ref fields (§1.7), `IFinderHandler` filters/sort, cache key (G4), `describe` without query, `prepare` checks facets against the profile config when available (soft: unknown → accept).
- **Files:** `linkKinds.js:127-147`, `IFinderHandler.js:141-255`, `ItemTextService.js:192-206`.
- **AC:** Given a saved search with filters, when read, then the iFinder request carries the same compiled filters as E3 for that state (golden on the stand-in's recorded request); given two items with equal query and different filters, then two cache entries; given an old ref without filters, then read unchanged.
- **Tests:** `server/tests/projects-saved-search-filters.test.js`, extend `iFinderSourceHandler.test.js`.

### Slice 8: folder facet UI

Backend: none beyond 4b.

### Slice 9a: no names to the model (M; after 1b; GA gate)

- **Scope:** `unavailable` entries carry `document`, `reason` only (no `name`, no `message`) (`LocalKnowledgeProvider.js:157-181`); the prompt says "N documents could not be read"; `knowledge_list` omits items the reader failed to read in this turn, or lists them as "a document you cannot open" (`LocalKnowledgeProvider.js:274-286`).
- **AC:** Given member M without access to doc D in a shared project, when M asks, then neither prompt nor `knowledge_list` nor "About this answer" contain D's name, title, URL or the saved query.
- **Tests:** `server/tests/projects-knowledge-redaction.test.js` (capture the rendered prompt).

### Slice 9b: per-viewer item redaction (M; after 9a)

- **Scope:** probe on project/items load: one iFinder search per ≤ 50 `ifinder-document` ids with query `_id:("a" OR …)` (the `_id:` query form is already used, `iFinderService.js:321`), `return_fields=id`, as the viewer; cache per `(userId, projectId, itemsHash)` for **≤ `accessCheckMaxAgeSeconds`** (definition setting, default 60, 0–600; plan O8); reads of cached iFinder text check the reader's probe first (plan S9b); `serializeItem(item, project, settings, { access })` redacts `name`, `title`, `description`, `ref`, `provenance.source` to "A document you cannot open"; on probe failure `access: 'unknown'` (fail closed, Q-B2).
- **Files:** `server/services/projects/projectView.js:61-95`, new `server/services/projects/ifinderAccessProbe.js`, `server/routes/projectRoutes.js` (GET project, GET items), `server/services/knowledge/types.js:45-70`.
- **AC:** Given D readable by owner, not by M, then M's `GET /items` shows D redacted, the owner's does not; an owner who lost access sees it redacted too.
- **Tests:** `server/tests/projects-ifinder-access-probe.test.js`. **Telemetry:** span `retrieval ifinder` op `access_probe` (add to closed set).

### Slice 10: reading length (S; independent after 1b)

- **Files:** `server/defaults/integration-definitions/com.intrafind__ifinder/integration.json` (field, `version: 1.3.0`, release entry, `releases/1.3.0/features.md`), `ifinderConfig.js:73-121`, `IFinderHandler.js:51`, `iFinderService.js:475`, `tools/iFinder.js:143-145`, `shared/readingLimits.js`, `KnowledgeScopePlanner.js:121-147`, `knowledgeTools.js` (read), `client/.../IFinderEditor.jsx`.
- **AC:**
  - Given no value set, when a linked document of 80,000 chars is read, then 50,000 chars and `truncated: true`, `ihub.read.cut=setting`.
  - Given `maxDocumentChars: 20000` and the tool asks for 40,000, then 20,000.
  - Given a model with `contextWindow: 8192` and a 50,000-char document (P1 on), then the injected text is ≤ 4,096 tokens by `estimateTokens` and marked `cut: 'context'`.
  - Given an installation at definition 1.2.0, when the server starts, then it is stamped 1.3.0 without a migration failure.
- **Tests:** `server/tests/ifinder-reading-length.test.js`, extend `server/tests/projects-estimate.test.js`, definition validation test (existing registry tests).

### Dependency graph

```
1a ──► 1b ──► 2 ──► 3b ──► 4a ──► 4b* ──► (8 UI)
  │     │     ▲      │
  │     │    3a ─────┴──► 7
  │     ├──► 9a ──► 9b (GA gate)
  │     └──► 10
  └──► 5 ──────────► 7
2,3b,4a,5 ──► 6 (UI; backend: remove old routes)        * no longer gated (plan 4.7; S4b built)
```
Parallel lanes after 1b: {2→3b→4}, {3a}, {5}, {9a→9b}, {10}. The client (6) starts against the contract in
§1.4 once 2 and 3b merge; 4b can land last.

---

## 3. Pre-mortem, questions, decisions

### 3.1 Pre-mortem (June 2027)

| # | What went wrong | Mitigation here |
| --- | --- | --- |
| 1 | The folder facet broke after an iFinder update: `getfacetentries` changed shape, the tolerant parser guessed, counts were wrong but no error showed | Parser fails closed (`unreadable` → hidden facet, metric); fixtures per version; contract test in CI; admin alert on `outcome=unreadable` |
| 2 | Query text still reached logs through a path nobody listed (a library debug log, an upstream 400 body, `authDebugService`) | Privacy test over **all** log calls in the iFinder modules with a sentinel query; `authDebugService.log` audited in slice 1a; grep check in review |
| 3 | Abort wiring made things worse: shared in-flight profile reads failed for everyone when one tab closed | G2 fix and test before any route passes a client signal |
| 4 | D-4 counting surprised admins: after upgrade projects with saved searches showed "over limit", adds failed | Never delete; release note; `QUOTA_FILES details.used`; admin list shows weight; Q-B5 |
| 5 | Facet counts in the folder tree disagreed with the result list because filters were dropped from `sFilterN` | `filtered: false` surfaced and tested; flip rules as soon as fixtures prove the syntax |
| 6 | Batch add of 200 timed out on the lock in clustered storage | One mutate; scope checks before the lock; budget test with 200 |
| 7 | Redaction probe doubled iFinder load on every project page view | 5-min cache per viewer and items hash; probe only `ifinder-document` items; metric on probe calls |
| 8 | 10 s interactive timeout too short on a slow pilot index, browser "always times out" | Constant, not a setting; `ihub.ifinder.browser.duration` p95 watched in pilot; raising it is a one-line change |

### 3.2 Questions I did not ask

| # | Question | Owner |
| --- | --- | --- |
| Q-B1 | Does `getfacetentries` page (`start`) and with what page size? What is the response shape per iFinder version? Multi-value, range, node syntax and escaping of `sFilterN`? | iFinder Search/Apps team, via a recorded response. **Answered from the source for `main` (S4b, "As built" under E4); the shape per released version stays open until S11 records it** |
| Q-B2 | When the access probe fails, redact for everyone (fail closed) or show titles? | DPO, product owner |
| Q-B3 | Should a member **without** the iFinder grant still read linked documents of a shared project (G8)? Today yes | Product owner, admin |
| Q-B4 | Write `maxDocumentChars: 50000` into existing installations (definition migration) or keep "unset = default"? | Product owner, ops |
| Q-B5 | D-4 for existing over-limit projects: is "keep, refuse adds" right, and is the weight `maxResults ?? 10`? | Product owner |
| Q-B6 | Should a later batch also take saved searches and other link kinds (v1: `ifinder-document` only)? | UX |
| Q-B7 | Who may see a saved search's query in a shared project (`ref.query` goes to every member today)? | DPO, product owner |
| Q-B8 | Does the chat tool ctx carry the model so P1 can apply to `iFinder_getContent`? | Engineering (verify) |
| Q-B9 | Are pure-negative filter queries and `[a TO b]` date ranges accepted by iFinder's `QueryStringQuery` filters? | iFinder Search team, via fixture |
| Q-B10 | P1 and P2 confirmation (open per brief) | Product owner |

### 3.3 Decisions I took on my own

| Decision | Why | Reversible |
| --- | --- | --- |
| No numbered migration for D-3; a definition release 1.3.0 instead | `docs/integrations.md:646`; the iFinder setting is an installation value | Yes (add migration `1.3.0`) |
| Search and facet calls are `POST …/_search` with a body | Query text stays out of URLs, proxies and access logs; filters are structured | Medium |
| Metrics named `ihub.ifinder.browser.*`, not `ihub.projects.picker.*` | Routes live under the integration (D-10) | Yes, before release |
| Interactive timeout 10 s as a code constant | D-9 allows one new setting only | Yes |
| Browser limiter 120/min/user, code default | No config, no migration | Yes |
| One new error code (`IFINDER_FACET_UNAVAILABLE`); validation detail via `errors[].code` | Guidelines: `VALIDATION_FAILED` + pointers | Yes |
| Untranslatable filters are dropped from `sFilterN` with `filtered: false` | Search must keep working; honesty over guessing | Yes, per rule |
| Date facet without counts in v1 | Public API is terms-only | Yes |
| ~~No existence/title check on batch add~~ **Reversed in the plan: the check is mandatory** | Forged names must not reach other members; proves the adder can see each document | — |
| Stored `ref.maxLength` clamped to the setting | One reading length (D-3), aligns with security C50 | Yes |
| Token estimate via `shared/tokenEstimator.js`, not chars ÷ 4 | Planner already uses it | Yes |
| P1 as one constant in `shared/readingLimits.js`; P2 has no backend impact | Unconfirmed; one-line change | Yes |
| Batch `added`/`alreadyMember` hold document ids; tier batch `Location` becomes `/items` | Match the tier; guidelines | Yes |
| Batch accepts `ifinder-document` only, validation all-or-nothing, quota partial | Same as the tier; ingest kinds have `_import` | Yes |
| Read path checks the iFinder grant too (pending Q-B3) | Pilot gating must hold for reads | Yes, one check |
