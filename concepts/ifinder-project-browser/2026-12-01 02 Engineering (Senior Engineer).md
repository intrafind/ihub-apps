# Senior Software Engineer: adding iFinder documents to projects

> This is one role's view, written before the merge. The product owner's decisions and the merged
> concept are in [README.md](README.md); where they differ from this document, the README wins.

Paths are relative to `/home/user/ihub-apps` unless they start with `ifinder/`, `core/` or
`insight-plugin/`, which are in `/home/user/ifinder`. Line numbers are from the checkouts as I read
them (2026-12-01).

---

## 1. Findings

### 1.1 How iHub searches iFinder today

**`IFinderService.search`** (`server/services/integrations/iFinderService.js:133-461`) is more
capable than the picker uses:

| Capability | Service | Evidence |
|---|---|---|
| Query (IntraFind query string) | yes | body `query.query_type: QueryStringQuery`, :277-283 |
| Filters (ANDed, no effect on scoring) | yes, `filter: string[]` | `_buildFilterQueries`, :1186-1192; POST body `filters`, :284-287 |
| Facets on the hit request | yes, `returnFacets` (defaults: sourceType, application, navigationTree, creators, language, modificationDate) | :194-201, :263-265; raw `data.facets` passed through, :351 |
| Sort | yes, `sort: ['field:asc'…]` | :267-269 |
| Paging | `from` + `size`; size capped at 100 | :255-257 |
| Snippets / highlights | yes, `teasers` from `hit.metadata.teasers` (HTML with `<em>`) | :453 |
| returnFields | yes, a long default list | :153-193 |
| Facet value enumeration (up to 1000) | `getFacetValues` → `POST …/facets/{facetId}/_search` | :866-940 |
| Field catalog (which name is filterable, aggregatable, sortable) | `getFields` | :776-841 |
| Profile probe | `discover` | :1035-1127 |
| Profiles of the user | `listProfiles` | :958-1017 |

All of it goes through `throttledFetch` → `httpFetch` with `dependency` set
(`server/requestThrottler.js:400-418`), so the SSL whitelist, proxy and the
`ihub.dependency.kind=ifinder` outbound histogram already apply. Every call already runs as the
user (`iFinderTokenProvider`, `ihubSigned` JWT or OIDC token exchange).

**What the project picker route drops** (`server/routes/projectItemRoutes.js:540-568` →
`IFinderHandler.searchDocuments`, `server/sources/IFinderHandler.js:292-328`):

- No `filter`, no `sort`, no `from`/cursor, no facets (they are fetched by default and thrown away),
  no `totalFound`. Query string only, `limit` ≤ 50 (`server/validators/projectSchema.js:575-581`).
- The mapped hit keeps `teasers` but the client never renders them
  (`client/src/features/projects/components/item-dialog/ItemPickers.jsx:560-595` shows title +
  mimeType + url). `sourceName`, `navigationTree`, `creators`, `modificationDate`, `deepLink`,
  `file.size` are dropped; `author` is read from `result.author`, which iFinder rarely fills
  (the index field is `creators`).
- No cancellation: the route never passes a `signal` (contrast the crawl route, which aborts on
  `res.on('close')`, :645-648).
- Errors lose their status: `_handleError` (:1547-1563) rethrows a plain `Error`, so a 403 on a
  profile, a 400 on bad query syntax (`title:(`) and a 504 all become `500 INTERNAL_ERROR` through
  `server/utils/errorResponse.js:246-262`. That breaks the "500 is a bug" rule.
- `GET …/ifinder/profiles` answers `{profiles, defaultProfile, fixed, hint}` (:527-538), not
  `{items}`.
- **No integration grant check.** The picker routes gate on the projects feature and
  `authenticatedOnly` only (:509), and the kinds' `enabled` is `isIFinderConfigured` only
  (`server/services/projects/kinds/linkKinds.js:115,134`). `mayUseIntegration` is enforced for chat
  file attach (`server/services/chatFiles/fileSources.js:167`) but not in projects, so a user whose
  groups are not granted iFinder can still search it and link documents through a project. iFinder
  still applies its own ACLs, so no content leaks, but the admin's iHub-side gate is bypassed.
- **Privacy:** `logger.info('Searching for query in profile', { query, … })`
  (`iFinderService.js:215-220`) logs every query at info level. The project picker will multiply this.

### 1.2 What iFinder can give us (profiles, facets, browse, preview)

**A profile's facet list is available to the end user, in a call we already make.**
`GET /internal-api/v2/search?action=getconfiguration` (read by iHub as the user,
`server/services/integrations/iFinderSearchProfiles.js:163-200`) returns a `sources` block built by
`SourcesHandler.sourcesFor` (`ifinder/webapp/service/.../searchbar/handlers/SourcesHandler.java:62-88`).
Each source carries the profile's facet configuration:
`Facets{hierarchical, expanded, alphabetical, standard, knowledgemap, dateFilter, languageFilter}`
(:105-135), each a list of `{name}`, plus `filter` (the profile's search filter) and
`searchFieldConfig`. The configuration list also carries a `translations` block
(custom field labels, `ifinder/webapp/service/.../configuration/Configuration.java:67-87`).
The facet config comes from the profile's `facetsid` → `FacetConfig` (`standard`, `sorted`,
`expanded`, `hierarchical`, `datepicker`, `mincount`, `maxcount`;
`ifinder/java-api/.../configuration/FacetConfig.java:12-25`; defaults in
`ifinder/configstore/service/src/main/resources/defaultConfiguration.yaml:198-246`, e.g. standard =
`sourceName.keyword, application.keyword, labels.keyword, creators.keyword, navigationTree,
languages.keyword …`, hierarchical = `navigationTree`, datepicker = `modificationDate`).

`parseSearchProfiles` (`iFinderSearchProfiles.js:71-97`) throws all of that away and keeps only
`value`, `name`, `default`. Two caveats:

- **Serialization keys.** The response is written with Gson field serialization
  (`core/common/src/main/java/com/intrafind/common/json/Json.java:20-29`), so the JSON keys are the
  Java field names: `isDefault`, `facetConfig`, `searchFieldConfig` (the searchbar reads
  `source.isDefault` and `facetConfig`, `ifinder/webapp/searchbar/app/js/components/Searchbar/SearchProfiles/SearchProfiles.ts:243`,
  `ifs-configs.ts:216-221`). iHub reads `source.default` (`iFinderSearchProfiles.js:88`), which is
  therefore never true; the fallback "first profile is the default" (:92-94) hides this because
  iFinder sorts the default first. This needs to be checked against a live response before we build on it.
- The endpoint is the **internal** API (no contract; it needs `fi_ifinder_allow`, iFinder 6.9, and
  answers 403 without it). The public API has no profile-config endpoint.
- Facet names may be legacy aliases (`_facet.author`, `_facet.Location` in
  `SourcesHandlerTest.java:24`) on installations upgraded from older configs. Those are not valid
  public-API facet ids (the public API wants aggregatable field names such as `creators.keyword`).

**Facets in the public API are terms-only.** `SearchController.getFacetsResult` and
`FacetsController.createFacetsResultFromMetadata` (`ifinder/webapp/app/.../publicapi/SearchController.java:42-66`,
`FacetsController.java`) map term facets only (`FacetType.TERMS`). There is no date-histogram or
date-range output, and no prefix search inside facet values: `facets/{facetId}/_search` computes the
values for a *document* query, sorted `count:desc|value:asc|value:desc`, up to `size` (iHub caps at
1000). "Type to find an author" therefore means fetching ≤1000 values and filtering in iHub.
Date filters must be built as range filter queries (`modificationDate:[2025-01-01 TO *]`).

**Browse: a hierarchy exists, the public API does not expose it well.** `navigationTree` is a
`tree_keyword` field built from `sourceLocations.label` joined with `\u001F`
(`ifinder/search/service/.../preprocessing/NavigationTreeProcessor.java:21-49`). The mapper indexes
**every path prefix** as doc values
(`insight-plugin/os/linguistic/.../mapper/TreeKeywordFieldMapper.java:467-510`). The search service
has a real tree aggregation (`FacetSpecTree` → terms with an include-regex for the direct children of
a node, `ifinder/search/service/.../search/RequestBuilder.java:589-591, 915-940`), used by the
searchbar's internal `facets` action. The public facet endpoint does not offer it: a terms facet on
`navigationTree` returns prefixes of all depths ranked by count. Children of a node can be
approximated with filter `navigationTree:"<node>"` + size 1000 + keeping only depth+1 values. That is
**incomplete for large trees**: deep, busy sub-folders crowd out small direct children. A public
`tree` facet (a `node` parameter) would be a small iFinder change because `FacetSpecTree` exists.

**Preview: yes, and iHub already uses it.** iHub proxies the original or a PDF rendition
(`convertToPdf=true`) and a text form:
`server/services/integrations/protocols/native/connectors/ifinder/files.js:67-107`, served at
`GET /api/integrations/ifinder/files/:id/content?format=pdf|text` (`server/routes/integrations/files.js`).
`DocumentPreviewModal` (`client/src/features/documentPreview/components/DocumentPreviewModal.jsx`)
takes `{provider:'ifinder', ref:{id, scope}}` and highlights passages, which can be the hit teasers.
Thumbnails exist only in the searchbar's internal API with access tickets
(`ifinder/webapp/service/.../handlers/url/Thumbnails.java`); not usable from iHub. Highlights:
`hit.metadata.teasers` (`openapi.yaml:1254-1277`, HTML with `<em>`); the public API says passages are
not returned (`openapi.yaml:12`). Autocomplete and while-you-type exist publicly
(`/_autocomplete`, `/_while-you-type`, `openapi.yaml:140-233`); iHub calls neither.

### 1.3 How iFinder items are stored and read

- **Kinds** (`linkKinds.js:108-147`): `ifinder-document` ref `{documentId ≤500, searchProfile?, maxLength?}`;
  `ifinder-query` ref `{query ≤1000, searchProfile?, maxResults ≤100, maxLength?}`. Both `.strict()`,
  `storage: link`, `credentials: 'reading-user'`, `prepare: checkSearchProfile` (profile validated
  as in chat, :89-106). No filters, no sort on the saved search. `documentId` max 500 is stricter than
  the chat attach (1024, `client/src/features/apps/utils/pendingDocument.js:41`) and
  `looksLikeDocumentId` (1024).
- **Add** (`server/services/projects/ProjectService.js:582-720`): one `repository.mutate` per item,
  quota `maxFiles` checked per item (default 100, hard ceiling 200,
  `projectSettings.js:75-80`, `projectConstants.js:129`). Link items are `ready` at once with
  `item.cache = { ttlSeconds: 7200 }` (:649). **No de-duplication**: the same `documentId` can be
  linked twice. The item name is whatever the client sent (the hit title); otherwise
  `describe` → `documentId`.
- **Read** (`server/services/knowledge/ItemTextService.js:174-330`): `IFinderHandler.getCachedContent`
  with the **reading** user. `loadSingleDocument` makes **two** iFinder calls per document
  (`getContent` + `getMetadata`, `IFinderHandler.js:96-133`). Cache: per user, TTL 7200 s
  (`IFinderHandler.js:30`); a cache hit returns content without asking iFinder again, so a reader whose
  access is revoked can still read a document they loaded before for **up to two hours**. The concept
  accepts that window and states it in the data-protection documentation; a re-check on every read
  would double the read cost (pre-mortem #5), in a `BoundedSourceCache` of **256 entries per process for all users**
  (`server/sources/SourceHandler.js:19-22`, `server/utils/cacheBudgets.js:70`). Errors are classified
  by **regex on the message** (`/denied|forbidden|401|403/` → `SOURCE_FORBIDDEN`,
  `/not found|404|gone/` → `SOURCE_GONE`, :325-329).
- **Freshness:** `refreshTtl`/`readFreshness` apply only to stored snapshots
  (`refreshTtl.js:210-216`: `storage === 'text' && credentials === 'none'`). iFinder links are never
  "outdated" in that sense: they are re-read live, at most 2 h stale per user and process.
- **Search mode is per user:** the index key of a project with iFinder links includes the reader's
  id (`LocalKnowledgeProvider.js:184-195`), and building it reads every item's text
  (`TEXT_CONCURRENCY = 6`, :77). A project with 150 linked iFinder documents costs ~300 iFinder calls
  per user per 2 h, more when the 256-entry cache thrashes.
- **Estimate** (`server/services/projects/projectEstimate.js:77-160`) reads items **sequentially**
  with full content; 150 links means 300 serial calls.
- **ACL when the project is shared:** content is always read with the reader's rights; a member
  without rights gets `SOURCE_FORBIDDEN` for that item and the turn goes on
  (`LocalKnowledgeProvider._textOf`, :157-181). But the **item name (the document title) is visible
  to every member**, and `unavailable` entries carry `name` into the knowledge result (:162-176),
  which feeds the model and "About this answer". Titles of documents a member may not open leak
  through the project. `offerItemInfo` also records a title from the first successful reader
  (`ItemTextService.js:142-170`).
- The `project-item` kind (`projectItemLinks.js`) follows the same reading-user rule.

### 1.4 Batch add today

- iHub tier: **no server-side batch**. Cloud and site-crawl multi-add loop in the client, one
  `POST /api/projects/{id}/items` per item (`CloudItemTab.jsx:31-45`, `ItemFormBody.jsx:83-98`).
- `POST …/items/_import` (`projectRoutes.js:834-845`, `projectItemRoutes.js:278-334`) is for
  files and ZIPs (`{items, skipped}` with codes); not for references.
- **iFinder tier precedent:** `POST /api/projects/{id}/items` already accepts
  `{ items: [ {kind:'ifinder-document', ref}… ] }` for smart-collection projects
  (`ifinderAddItemsSchema`, `projectSchema.js:464-468`; `addIFinderDocuments`,
  `server/routes/projectIFinderHandlers.js:316-366`), answering `201`/`200` with
  `{ items, added, alreadyMember }`, cap 200 (`SmartCollectionsService.js:65`).

### 1.5 Chat attach and answer sources

- The chat attaches an iFinder document by reference with
  `source: { kind: 'ifinder-document', ref: { documentId, searchProfile } }`
  (`serverFileSourceFor`, `pendingDocument.js:158-182`). That is **the same ref shape** as the project
  kind, so the two are compatible.
- Answer-source records for iFinder hits carry `ref: { id, scope: searchProfile }`
  (`server/services/sources/producers/ifinder.js:103-110`). "Add to project" from an answer source
  can map `{id, scope}` → `{documentId, searchProfile}` and `POST` the item. Per the "server decides"
  rule, the server should send that mapping (or an `addable` action) in the source record, so the
  client does not derive it from the provider id. `CopyToProjectDialog.jsx` exists for artifacts and
  can host the project chooser.

### 1.6 Can `CloudFileBrowserShell` host iFinder?

Not for search. The shell's hook contract
(`client/src/features/upload/components/CloudFileBrowserShell.jsx:20-80`) is shaped like a file system:
OAuth status + connect card, sources → drives → folders → files, breadcrumbs, a debounced name search,
**client-side sort of one loaded list**, file-size totals, `downloadAndProcessFiles`. It has no
paging, facets, snippets, relevance, profile switch or partial results. Only the browse mode
(navigationTree as folders) fits that model, and even there iFinder "folders" are counts, not
listings. Reuse `CheckableList` (`item-dialog/CheckableList.jsx`: tick, disabled "already in project"
rows), the existing `useIFinderProfiles` / `IFinderProfileSelect` (`ItemPickers.jsx:360-445`),
`DocumentPreviewModal`, and `ItemProvenance`. Facet-driven search needs its own component.

---

## 2. Proposed architecture

### 2.1 Principles

- iHub server proxies every iFinder call as the user. The browser never talks to iFinder, and
  there is no iframe.
- All outbound calls go through `IFinderService._apiRequest` / `throttledFetch` (SSL whitelist, proxy,
  outbound metric). No new client library.
- The server decides labels, facet kinds and what is addable; the client renders.
- Additive API changes; the one breaking change (`profiles` → `items`) ships with our own client in
  the same release (no external caller; `adminApi.js:961` and `endpoints/projects.js:454` are ours).

### 2.2 Server endpoints (under `/api/projects/pickers/ifinder`, same gate + `mayUseIntegration`)

| Method & path | Purpose | Response |
|---|---|---|
| `GET …/profiles` | Profiles the user may search (allow-list applied) | `{ items:[{id,name,isDefault}], defaultProfile, fixed, hint?, capabilities:{facets, tree, autocomplete} }` |
| `GET …/profiles/{profileId}` | One profile's browser config | `{ id, name, facets:[{id, label, kind:'terms'\|'tree'\|'date', expanded, sortByValue}], sortOptions:[{id,label}], source:'ifinder'\|'fallback' }`, `ETag` |
| `POST …/_search` | Hits + facets | `{ items:[Hit], nextCursor, total, facets:[FacetBlock], profile }` |
| `POST …/facets/{facetId}/_search` | More values of one facet, value prefix filter, or tree children (`node`) | `{ items:[{value,label,count}], nextCursor:null, complete:boolean }` |
| `GET …/suggestions?q&profile` | Autocomplete (later slice) | `{ items:[{text}] }` |
| (existing) `GET /api/integrations/ifinder/files/{id}/content?format=pdf\|text` | Preview | binary/text |

`POST …/_search` body (validated with Zod, unknown members rejected, all at once with `errors[]`):

```json
{
  "q": "rahmenvertrag",
  "profile": "searchprofile-standard",
  "filters": [
    { "facet": "sourceName.keyword", "values": ["SharePoint"] },
    { "facet": "navigationTree", "node": ["Legal", "Contracts"] },
    { "facet": "modificationDate", "range": { "from": "2025-01-01", "to": null } }
  ],
  "sort": "-modificationDate",
  "limit": 20,
  "cursor": "eyJ…",
  "facets": "profile",
  "projectId": "p_…"
}
```

`Hit`: `{ documentId, title, fileName, mediaType, sizeBytes, modifiedAt, creators[], source, path[],
deepLink, snippets:[[{text, match}]], inProject?: {itemId} }`. Snippets are converted server-side from
teaser HTML to segments (only `<em>` kept as `match:true`); the client never renders iFinder HTML.
`inProject` is computed when `projectId` is sent and the caller may use it, by `documentId`
regardless of profile.

- **Filters** are structured, not raw query strings. The server compiles them to iFinder filter
  queries with escaping (`field:"value"`, `navigationTree:"A\u001FB"`, `field:[from TO to]`) and
  checks each `facet` against the profile's facet list or the field catalog's `filterable` set. A raw
  `q` remains IntraFind syntax; a 400 from iFinder becomes `400 VALIDATION_FAILED` with
  `errors:[{pointer:'/q', code:'QUERY_SYNTAX'}]`.
- **Cursor**: opaque base64url of `{from, sig}`; `sig` hashes profile + q + filters + sort.
  A mismatch is `400 INVALID_CURSOR` (existing code). `from + limit` capped at 1000; past that,
  `nextCursor: null` and `truncated: true`, so the UI asks the user to narrow the search.
  `limit` default 20, max 50 (capped, not rejected).
- **Facets**: `"facets":"profile"` requests the profile's `standard` + `hierarchical` +
  `dateFilter` facets (≤ 10); the date facet is answered from fixed buckets (7 days / 30 days /
  12 months / older), computed by 4 cheap `size=0` searches or skipped in v1. On page 2+ the client
  sends `"facets":"none"`.
- **Profile config**: extend `parseSearchProfiles` to keep `facetConfig` and the `translations`
  block from the response iHub already fetches and caches for 5 minutes per user
  (`iFinderSearchProfiles.js`), at no extra cost. Read `isDefault` (and keep `default` as a
  tolerance). Pass the UI language so `$$LANG$$` facets resolve. **Fallback** when the block is
  absent, is 403 or names `_facet.*` aliases: a built-in set intersected with `getFields().aggregatable`
  (`sourceName.keyword`, `application.keyword`, `creators.keyword`, `languages.keyword`,
  `navigationTree`, `modificationDate`), `source:'fallback'`.
- **Labels**: iFinder `translations` first, then an iHub map in `shared/i18n` for the common fields
  (Source/Quelle, Type/Typ, Author/Autor, Folder/Ordner, Language/Sprache, Modified/Geändert),
  then the field id without `.keyword`.
- **Tree browse**: `POST …/facets/navigationTree/_search {node:["Legal"], …}`. v1 uses the
  filter + depth-trim workaround and returns `complete:false` when iFinder said `has_more`. v2 uses a
  public tree facet when iFinder exposes one (feature-detected into `capabilities.tree`).
- **Facet value search**: `prefix` filters ≤1000 values server-side, case- and accent-insensitive;
  `complete:false` when iFinder had more.

Errors: a typed `IFinderError(status, kind)` thrown from `_apiRequest`/`search`, mapped once to
`ServiceError`: 400 → `VALIDATION_FAILED`; 401/403 on a profile → `INTEGRATION_SCOPE_NOT_ALLOWED`
(existing, 403); 404 document → `NOT_FOUND`; 429 → `RATE_LIMITED` + `Retry-After`;
timeout → `TIMEOUT` (504); others → `UPSTREAM_ERROR` (502). `ItemTextService` then classifies by
`error.status`, not by regex.

### 2.3 Bulk add

Reuse **`POST /api/projects/{projectId}/items`** with `{ items: [...] }`, the shape the iFinder tier
already accepts (`projectIFinderHandlers.js:316-366`), now for the iHub tier too: ≤ 200 entries,
`ifinder-document` only in v1 (other kinds later). It answers `201` + `Location: …/items` when at least
one was added, `200` when none was, with
`{ items, added:[itemId], alreadyMember:[documentId], skipped:[{documentId, code, message}] }`.
An action (`_bulk`) is not needed: a batch create on the collection is a create.

`ProjectService.addItems(projectId, inputs, ctx)`:
1. Validate every ref (`_checkKindRef`); run `prepare` with bounded concurrency (profile checks
   hit the 5-minute scope cache).
2. Optionally verify existence and title as the adder: one `_search` with
   `filter: _id:("a" OR "b" …)` per ≤ 50 ids, `size` = n, `return_fields=id,title,file.name`.
   Unknown ids are `skipped: NOT_FOUND`. Server-side titles also stop a client from naming an item
   after a different document.
3. **One** `repository.mutate`: dedupe by `documentId` against existing items and within the batch,
   take as many as `maxFiles` allows, skip the rest as `QUOTA_FILES`.
4. One audit entry ("Linked 37 iFinder documents to project …").

`ifinder-query` gains `filters` (the structured form above, ≤ 20) and `sort`; `IFinderHandler`
compiles them like the picker. **The read path checks the stored profile for the reader** with the same
`validateScope` the picker and the chat tools use (`resolveToolSearchProfile`): a profile the reader
may not use is never sent to iFinder (which would silently search the reader's default profile
instead). The item is reported to that reader as "search profile not available to you", and the
model gets a count, not the query. The same check applies to `ifinder-document` items. Old refs
without the new fields stay valid, so no migration is needed: project
items are data, not config files. **Note:** `refSchema` is `.strict()`, so an older server rejects a
new ref after a downgrade. Acceptable for a forward-only product, but say so in the release notes.
`documentId` max goes to 1024.

### 2.4 Client components

```
item-dialog/ifinder/
  IFinderBrowser.jsx         tab body; wide dialog layout (search | facets | results | basket)
  IFinderQueryBar.jsx        profile switch (reuses IFinderProfileSelect), q, autocomplete (later)
  IFinderFacetPanel.jsx      facet groups from profile config; checkboxes; "more…" + value filter;
                             date presets; tree group → IFinderTree
  IFinderTree.jsx            lazy tree (role="tree", aria-expanded), children via facet endpoint
  IFinderResultList.jsx      rows on CheckableList semantics: title, snippet segments (<mark>),
                             source · path · author · date · size, "in project" badge, Preview button
  IFinderBasket.jsx          selection across pages and profiles; remaining quota; remove
  IFinderAddChoice.jsx       link documents | save as search (q + filters) | smart collection (ifc_)
hooks/
  useIFinderProfileConfig.js GET profiles/{id}, cached per profile for the dialog's life
  useIFinderSearch.js        state machine {q, filters, sort, pages[], status}; AbortController per
                             request, sequence guard, "load more" (not infinite scroll, for a11y)
  useIFinderFacetValues.js
  useSelectionBasket.js      Map<documentId, hit>; sessionStorage per project (try/catch)
```

- Preview: `DocumentPreviewModal` with `source={provider:'ifinder', ref:{id, scope}}` and the hit's
  snippets as `passages`.
- "Add to project" in `AnswerSources.jsx` for sources the server marks addable, through a project
  chooser (from `CopyToProjectDialog`), posting one item (or the batch for "add all iFinder sources").
- The admin projects UI uses the same component (it already calls the picker, `adminApi.js:961-975`).
- No new top-level route, so `KNOWN_ROUTES` / `index.html` stay unchanged.

### 2.5 Caching, rate limiting, cancellation

- Profile config: rides on the existing 5-minute per-user `getconfiguration` cache with single-flight.
- Search results: no server cache (per user, ACL'd, cheap to repeat). Facet value lists: per-process
  LRU, key `(userId, profile, facet, sig)`, 60 s, ≤ 500 entries. Here `sig` is the facet-cache signature, not the
  cursor's: a hash of every result-changing parameter (`filters`, `node`, `q`, `prefix`, `limit`, `lang`); see
  security control C26 in `implementation/security.md`.
- A per-user limiter on the picker routes (`createRateLimiter` + `userKeyOptions`,
  `server/middleware/rateLimiting.js:160-260`), e.g. 120 requests/min, `429 RATE_LIMITED` with
  `Retry-After` and `recordRateLimitHit`. A throttle hint caps concurrent `iFinderSearch` calls per
  process so one user cannot starve the chat tools.
- Cancellation: the server aborts the upstream call when the client goes (`res.on('close')`), as
  `url/_crawl` does; the client aborts on every new keystroke, filter or profile change.

### 2.6 ACL handling

- Search, facets, preview and add run as the user; iFinder enforces document ACLs.
- Add `mayUseIntegration(iFinder instance, user)` to the picker routes and to the kinds' `prepare`.
- Shared projects: (a) never put the name of an `SOURCE_FORBIDDEN` / `SOURCE_GONE` item into the
  model's `unavailable` list; give a count instead; (b) on project page load, one batch probe
  (`_id:(…)` filter, `return_fields=id`) as the viewer marks items `access:'denied'`, and
  `serializeItem` redacts their name and description for that viewer ("A document you cannot open").
  The rule is about access, not ownership: an owner or adder who has lost access to a document gets
  the redacted form too; nobody sees a name the probe denied them. (c) The sharing dialog says that members see only the iFinder documents
  they may open.
- Smart-collection option: iFinder handles viewers itself; iHub adds nothing.

### 2.7 Telemetry

- Spans: the existing `retrieval ifinder` CLIENT span (`server/telemetry/traces.js:391-402`) covers
  search. Add `withRetrievalSpan('ifinder', …)` around facet value and tree calls with
  `ihub.retrieval.operation ∈ {search, facet_values, tree, profile_config, suggest}` (closed set,
  added to `ALLOWED_METRIC_LABELS`) and `ihub.result.count`. `error.type` only.
- Metrics in `server/telemetry/metrics.js`:
  - `ihub.projects.picker.requests` counter
    `{operation ∈ above, outcome ∈ ok|invalid_query|forbidden|upstream_error|timeout|rate_limited|aborted}`
  - `ihub.projects.picker.duration` histogram (s), same labels minus outcome detail
  - `ihub.projects.items.linked` counter `{kind ∈ registered kinds, origin ∈ picker|bulk|answer_source, outcome ∈ added|already_member|skipped_quota|skipped_not_found|forbidden}`
- Never a query, a filter value, a profile id, a document id or a title as label, attribute or log
  field. Fix `iFinderService.js:215` in the first slice.
- Audit: bulk add and "save as search" go to `logAudit`. Document entries in `docs/telemetry.md`.

### 2.8 Migrations, config, i18n

- No config migration in v1: no new platform fields. Limits reuse `projects.limits.maxFiles`; the
  rate limit is a new key in the existing rate-limiter map **only if** admins must tune it. If so, add it
  with a `V274__…` migration and the same default in `server/defaults/`.
- New `apiErrors` codes are not needed (existing `VALIDATION_FAILED`, `INVALID_CURSOR`,
  `INTEGRATION_SCOPE_NOT_ALLOWED`, `RATE_LIMITED`, `UPSTREAM_ERROR`, `TIMEOUT`, `QUOTA_FILES`).
- i18n: `projects.addItem.ifinder.*` in `shared/i18n/en.json` + `de.json`; facet fallback labels under
  `ifinder.facets.*`.
- Docs: `docs/projects*.md`, `docs/telemetry.md`, `docs/releases/next/` entry.

---

## 3. Alternatives considered

| Alternative | Why rejected |
|---|---|
| **Embed the iFinder searchbar in an iframe** with a "pick" postMessage | Cross-origin login (iFinder's session vs iHub's JWT/OIDC exchange), CSP/`frame-ancestors`, subpath deployments, a11y and theming outside our control, and a postMessage contract the searchbar does not have. It also bypasses iHub's allow-list (`allowedSearchProfiles`). |
| **Reuse `CloudFileBrowserShell`** with an iFinder hook | Its model is drive → folder → files with client-side sorting of one list (§1.6). Relevance, facets, snippets, paging and profiles would all be bolted on; the cloud pickers would pay for complexity they do not need. Reuse is limited to `CheckableList` and the preview modal. |
| **Standalone page per the 2025 blueprint** (`concepts/ifinder-document-browser/`, `GET /api/ifinder/browser/*`) | It predates projects, scopes, the kind registry and the API guidelines (bare `GET /search`, `batch-preview`). A top-level page also needs the KNOWN_ROUTES/`index.html` dance and loses the "add to *this* project" context. I kept its ideas (facets, preview, batch) and dropped the routes. |
| **Call the internal searchbar API** (`action=facets` with `sName/sPath`, `facetsandsearch`) for real tree facets and profile-driven facets | It gives exactly the searchbar's behaviour, but it is an internal, session-oriented API with no contract and has been sunset before (`SunsetHeaderFilter.java`). I use the internal API only for `getconfiguration`, which iHub already depends on, and ask iFinder for public equivalents. |
| **Client-side loop of single `POST /items`** (as cloud and crawl do) | N locks, N writes, quota races, N audit lines, no dedupe; 100 items ≈ 100 round trips. |
| **New `POST …/items/_bulk` action** | A batch create on the collection is a create, and the iFinder tier already uses `{items}` on `POST /items`. One shape for both tiers. |
| **Snapshot iFinder documents as stored text** (like web pages) | Solves read cost, but copies ACL-governed content out of iFinder; a reader's rights would need a probe on every read anyway. Kept as an option for very large link sets (pre-mortem #5), not v1. |
| **Only improve the saved-search kind** ("save the search, not documents") | Good for "all contracts in folder X", but users want hand-picked sets and "already in project" marking. Both are offered; the basket suggests "save as search" when the selection gets large. |

---

## 4. Delivery plan

| # | Slice | Size | Tests |
|---|---|---|---|
| 1 | **Hardening**: typed `IFinderError` + mapping to problem+json; pass `AbortSignal` from picker routes; `mayUseIntegration` on picker routes and kinds; drop the query from logs; `documentId` ≤ 1024; read `isDefault`; status-based classification in `ItemTextService` | S | unit: each upstream status → code + `application/problem+json`; route test: ungranted user → 403; log assertion: no query field; abort test |
| 2 | **Profile config**: parse `facetConfig`/`translations` (Gson keys, tolerate old keys), `GET …/profiles` → `{items}` (client updated in the same PR), `GET …/profiles/{id}` with labels, kinds, fallback | M | recorded `getconfiguration` fixture from a 6.9 and a 6.10 install; `_facet.*` alias → fallback; 403 → fallback; ETag; response-shape snapshot |
| 3 | **`POST …/_search`**: structured filters + escaping, sort, cursor, facets, snippet segments, `inProject`; rate limit; spans/metrics; OpenAPI block | M | Zod `errors[]` for bad bodies; filter compilation incl. quotes, `\u001F`, ranges; cursor mismatch → `INVALID_CURSOR`; teaser HTML with `<script>` → plain segments; metric labels from closed set; privacy test (no q in span/log) |
| 4 | **Facet values + tree**: `POST …/facets/{facetId}/_search` with `prefix`, `node`, `complete` | M | depth trim; `has_more` → `complete:false`; unknown facet → 400; SSL whitelist test via `httpFetch` path (whitelisted vs not) |
| 5 | **Bulk add** on `POST /api/projects/{id}/items` (`{items}`) for the iHub tier, `ProjectService.addItems`, admin route too | M | 201/200; dedupe; partial quota with `skipped`; existence check with stubbed iFinder; one mutate (lock spy); one audit line; metric outcomes |
| 6 | **IFinderBrowser UI** replacing `IFinderDocumentPicker`: query, profile, facets, results with snippets/metadata, load more, basket, in-project marks, preview | L | RTL unit tests per component; a11y (axe, keyboard: facet groups, result checkboxes, basket); e2e against the iFinder stand-in (`server/tests/golden/surfaces/ifinderStandIn.js`) at `/` and subpath; i18n en/de keys present |
| 7 | **Saved search with filters**: `ifinder-query` ref `filters`/`sort`, "save as search" from the browser with live total + first titles; handler passes filters | M | ref schema; handler compiles same as picker; estimate with filters; old refs still read |
| 8 | **Browse mode** (tree UI) | S/M | lazy load, `complete:false` notice, `role=tree` keyboard |
| 9 | **Add from answer sources** (server marks addable sources) | S | producer test for the action field; client posts the right ref |
| 10 | **Shared-project ACL**: viewer probe + name redaction; no forbidden names to the model | M | member without rights sees redacted name; model context has a count, not names; owner unchanged |
| 11 | **Read cost** (optional, after metrics): single call per document read (drop `getMetadata`), larger/partitioned source cache, or iFinder-backed retrieval for large link sets | L | load test with 150 links × 3 users; calls per turn metric |

The release is slices 1-10, as in the README. The title-redaction slice (10 here, 9 in the README's numbering) gates it: the browser and the
bulk add stay off until redaction ships, because bulk add multiplies the titles a shared project can
expose. 11 only if slice 3's metrics show the read cost.
`docs/releases/next/` entries with 6 and 7.

---

## 5. Pre-mortem: "Six months after launch it failed"

| # | Story | Likelihood | Impact | Early warning | Mitigation |
|---|---|---|---|---|---|
| 1 | **Profiles without facets.** Customers on iFinder 6.8 or users without `fi_ifinder_allow` get 403 on `getconfiguration`; others have `_facet.*` aliases; an iFinder release renames a Gson field. The browser shows a fallback facet set that does not match the searchbar, and users call it "not the iFinder search". | High | Med | `profile_config` outcome `fallback` share in the picker metric; support tickets mention missing facets | Fallback from the field catalog; fixture tests per iFinder version; ask iFinder for a public profile-config endpoint (§6) |
| 2 | **Browse tree is wrong.** Large SharePoint trees: the terms-facet workaround cuts small direct children because deep sub-trees dominate the top 1000. Users can't find folder X and stop trusting the browser. | High on big sources | Med | `complete:false` rate; tree requests per session high with no add | Show "list may be incomplete, search instead"; get the public tree facet (`FacetSpecTree` exists); feature-detect |
| 3 | **Slow facets.** 8 facets per search + hits on a 20 M doc index: p95 4-6 s; typing feels dead. | Med | High | `ihub.projects.picker.duration{operation=search}` p95 > 2 s | Hits and facets as separate parallel calls; facets only for expanded groups; no facets on page 2+; debounce 300 ms; abort; render hits first |
| 4 | **ACL leak through shared projects.** A project shared with a group lists the titles of HR documents that most members cannot open, and the model is told "document 'Kündigung Müller' unavailable". It becomes a DPO incident. | Med | High | Audit shows shares of projects with many `SOURCE_FORBIDDEN` reads | Slice 10 before broad rollout: redaction, counts not names to the model, sharing notice |
| 5 | **Read amplification.** Users add 150 documents because now they can. Every chat turn reads 300 iFinder calls per user; the 256-entry cache thrashes; `refreshWaitSeconds` timeouts; iFinder ops complain. | High | High | iFinder calls per turn; `iFinderContent` slot waits (`SLOW_SLOT_WAIT_MS` log); outbound p95 | Basket suggests "save as search" beyond ~50; quota; slice 11 (one call per doc, iFinder-backed retrieval); estimate in parallel with a cap |
| 6 | **Stale or ghost links.** Documents move or are re-indexed with new ids; items silently become `SOURCE_GONE`. Months later half of a project is dead and nobody knows. | Med | Med | `SOURCE_GONE` rate per project | Health badge from the viewer's probe (slice 10); "find again" by title in the browser; owner notification |
| 7 | **Token exchange.** In `oidcTokenExchange` mode the exchanged token's audience covers `/public-api` but not `/internal-api`, or refresh tokens expire: profiles fall back, scheduled tasks fail on every iFinder item. | Med | Med | 401 share on `iFinderSearchProfiles`; auth-failure events | Admin `_test` covers both APIs; clear error per item ("sign in again") |
| 8 | **Private CA.** Someone adds autocomplete or a facet call through a library or bare `fetch`, bypassing `httpFetch`. On-prem customers with a private CA see "unable to verify the first certificate" only in the new browser. | Low-Med | High for those customers | `ihub.outbound.tls_errors` with `kind=ifinder` | All calls via `_apiRequest`; lint/grep check in review; whitelisted vs non-whitelisted test per slice |
| 9 | **Query syntax 500s.** Users paste `Vertrag (2024` and get "Something went wrong"; ops alerting on 5xx fires all day. | High today | Med | 5xx rate on picker routes | Slice 1 mapping to 400 with a pointer; optional "plain text" mode that escapes the query |
| 10 | **Version drift.** An older iFinder without the facet endpoint, or a newer one that renames `has_more`; the parser returns `(unknown)` values. | Med | Med | `upstream_error` on `facet_values`; contract test against recorded responses fails in CI | `capabilities` probe in the admin `_test`; degrade to plain search; recorded fixtures per version |
| 11 | **Quota confusion.** 300 selected across pages; quota 100 (ceiling 200); smart collection 200; partial adds with unclear messages. | Med | Low-Med | `skipped_quota` counter | Basket shows the remaining room live; one clear summary; "save as search" offered |
| 12 | **Privacy in logs.** The picker multiplies the existing info log with queries; a customer audit finds search terms in logs. | High (exists) | Med | grep of log samples | Fix in slice 1 + test |

---

## 6. Questions I did not ask

| Question | Who answers |
|---|---|
| Can iFinder expose a **public profile configuration** (facets, labels, sort options) and a **public tree facet** (`node` parameter)? `FacetSpecTree` already exists. In which release? | iFinder Search/Apps team |
| Is `getconfiguration` a supported dependency for an external client, and are the Gson keys (`isDefault`, `facetConfig`) stable? | iFinder Apps team |
| Are document ids stable across moves, renames and re-indexing per connector? | iFinder Core team |
| How many ids may an `_id:(…)` filter carry before it hits query limits? | iFinder Search team |
| Are teasers guaranteed to contain only `<em>`? | iFinder Search team |
| Should linked iFinder documents count against `maxFiles` like uploads, or have their own cap? | PM |
| Default "how to add": link, saved search, or smart collection? Is "smart collection" in scope for iHub-tier projects at all? | PM + UX |
| May members of a shared project see the titles of iFinder documents they cannot open? | DPO / security, PM |
| Should admin projects (shared with many groups) allow hand-picked iFinder documents? | PM + iHub admin |
| Typical tree size and depth of the customers' biggest sources (is the 1000-value workaround good enough)? | Customer success / iHub admin |
| Should "Save as search" store the user's raw IntraFind query, or should the UI keep queries simple? | UX + end user |
| Is a per-user picker rate limit acceptable, or must admins be able to tune it (then a migration)? | iHub admin |
| Do we need iFinder's "while you type" (instant results) or is autocomplete enough? | UX |

---

## 7. Decisions I made on my own

| Decision | Rationale | Reversibility |
|---|---|---|
| Server proxies every iFinder call; no iframe, no browser→iFinder | Auth (JWT / token exchange), SSL whitelist, allow-list and telemetry stay in one place | High: a front end could be swapped later |
| Bulk add on `POST /items` with `{items}` rather than `_bulk` | Precedent in the iFinder tier; a batch create is a create | High: additive |
| Structured filters on the wire and in `ifinder-query` refs, compiled server-side | Escaping in one place; refs can be shown as chips and edited; no raw query injection into filters | Medium: stored refs would need a migration to change shape later |
| Snippets converted to segments server-side | No iFinder HTML in the client (XSS), and the server decides what a match is | High |
| Facet labels and kinds decided by the server | CLAUDE.md "server decides"; one place for the iFinder translations + fallback | High |
| Profile facet config from `getconfiguration`, with a field-catalog fallback | It is free (we already fetch it) and it is what the searchbar shows | Medium: depends on an internal API; replace when a public one exists |
| Tree browse via the terms-facet workaround with `complete:false` | Works with today's public API; honest about gaps | High: swap for a tree facet behind `capabilities.tree` |
| Do not extend `CloudFileBrowserShell` | Different model (§1.6); keeps the cloud pickers simple | High |
| Cursor = `{from, sig}`, capped at 1000 results | Guidelines want opaque cursors; deep paging in a picker is a UX smell | High |
| Live links in v1, no text snapshots of iFinder documents | Keeps ACL semantics simple; snapshotting copies governed content | Medium: snapshots would need a security review later |
| Dedupe by `documentId`, ignoring the profile | The same document is the same content whatever profile found it | High |
| Raise `documentId` max to 1024 | Matches chat attach and iFinder ids | High (only loosens) |
| `GET …/profiles` becomes `{items}` in the same release as the client | Our own client is the only caller (checked `adminApi.js`, `endpoints/projects.js`) | Breaking for anyone else; confirm no external caller before merging |
| No new platform config in v1 | Avoids a migration and an admin knob nobody asked for | High: add with a migration when needed |
