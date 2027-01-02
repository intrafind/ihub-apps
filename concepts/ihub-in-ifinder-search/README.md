# Indexing iHub projects, chats and apps in iFinder (2026-12-01)

Status: idea, nothing implemented. The decisions taken on 2026-12-01 are in section 3. Tracked in issue
#4096.

**Reviewed on 2026-12-01** by seven roles (product, UX, UI, engineering, quality, administration,
security). Their findings, the corrections they forced in this document, and the decisions still open
are merged in [`plan.md`](plan.md). Read it before this document. The single reviews are in
[`reviews/`](reviews/), the designs in [`designs/`](designs/).

This document complements `concepts/projects/2026-10-26 iFinder tier - upload into smart collections (design).md`.
That design makes **iFinder the store** for private uploads. This one keeps **iHub as the store** and makes
iFinder the **index**, so shared projects, chats and apps become searchable.

The facts come from `intrafind/ihub-apps` and `intrafind/ifinder` at `main` (iFinder 6.10.0-SNAPSHOT) on
2026-12-01. Paths are relative to the repository they belong to.

## 1. The idea

iHub already searches iFinder. The reverse does not exist. iHub content lives in iHub only, and is found
only by opening it.

| Who | Gets |
|---|---|
| An iFinder user | Documents of iHub projects they may read appear in normal iFinder search, with preview, next to SharePoint, file shares and the rest. |
| An iHub user | One search box (Cmd/Ctrl+K) that finds projects, project documents, their own chats and apps, instead of today's client-side app filter (`client/src/shared/components/SmartSearch.jsx`). |
| Both | An iHub hit opens in iHub: the project, the chat, or the app. From the iFinder search bar it can also open in the iHub panel that iFinder already embeds (`fi_ihub`, `AppIHub.ts`). |
| iHub itself | Project knowledge retrieval through iFinder, instead of rebuilding an in-memory BM25 index after every change (section 9). |
| Every project | Before a file is copied into a project, iHub checks whether it is already in iFinder and offers to link it instead (section 5). |

Four kinds of things get indexed. They are listed by value and in delivery order:

1. **Project documents.** This is where most of the value is.
2. **Projects** as containers: name, description and the list of their documents.
3. **Apps** (admin and personal): name, description, starter prompts. These are metadata only and cheap.
4. **Chats**: title and transcript, visible to their owner only. Now a separate feature (D13); the
   notes on chats below stay for that concept. This is the most frequently changing
   content, so it is opt-in and comes last.

## 2. What exists today

**iHub**

| Area | Today | Consequence |
|---|---|---|
| Storage | User projects, items, chats and messages are documents in the storage provider (`contents/data/<ns>/<key>.json` on the filesystem). Item text is encrypted per item and read with `ItemTextStore.readText` / `readOriginal` (`server/services/projects/ItemTextStore.js:276,344`). | Only iHub can decrypt. iFinder fetches content through an iHub endpoint. |
| Item kinds | `upload`, `url`, `web-file`, `office365`, `google-drive`, `nextcloud` are **copies**: extracted text, sometimes truncated. Only `upload` with `storageMode: original_and_text` also keeps the original (`ProjectIngestService.js:867-876`). `ifinder-document`, `ifinder-query`, `page`, `project-item` are **links** read on use (`docs/projects.md:37-48`). | Mixed setups split cleanly into "iHub holds a copy" and "the content lives elsewhere" (section 5). |
| Project ACL | Owner, plus members of type `user`, `group` (inherited groups count) or `everyone` ("Global"), with roles `user`/`editor`. There is also a catalog (published). `projectPermissions()` in `server/services/projects/projectAccess.js:278`. | iHub can answer "which projects may this user read" (section 6). |
| Chat ACL | Owner, plus members of the project the chat lives in (`readsAllChats`), unless the chat is `temporary` or `projectPrivate`. `authorizeChat()` in `server/services/chat/chatAccess.js:93`. Owner ids may be pseudonymized (`runLog.identityMode`). | Indexed chats carry the owner only (decision D4). |
| App ACL | Group `permissions.apps` lists (or `*`), with inheritance (`server/utils/authorization.js:445`). Personal apps have their own member model (`userAppAccess.js:529`). | iHub can answer "which apps may this user use". |
| Change events | The document store publishes `document.put` / `document.delete` with `{ns, key, ownerId, etag}` (`server/storage/ChangeNotifier.js`). This is an **in-process** emitter, and the blob store publishes nothing. There is no domain event bus. | An indexing outbox can be fed from it, but a reconcile pass must cover lost events. |
| Background work | A scheduler with pluggable sources (`server/services/scheduler/SchedulerService.js:90`), and singleton sweeps on the lock owner (the ingest reconciler runs every 15 minutes). | There is a place for the push worker and the reconciler. |
| Project search | An in-memory BM25 index per project, keyed by an item fingerprint and rebuilt on every change at about 1 s per 10 MB (`server/services/knowledge/LocalKnowledgeProvider.js`). No embeddings. | This is the "rebuild" cost that iFinder can take over (section 9). |
| iFinder calls | Reads only, always as the end user (iHub-signed RS256 JWT or token exchange, `server/utils/iFinderJwt.js`). Writes go to smart collections only. **No content push exists.** | The identity alignment (`jwtSubjectField` to iFinder `sub`) is solved and gives the user id that iFinder later asks iHub about. |
| Deep links | `/projects/:projectId`, `/apps/:appId`, `/apps/:appId/c/:chatId`. **No deep link to a project item.** | A project item needs a link (section 8). |

**iFinder**

| Area | Today | Consequence |
|---|---|---|
| Indexing API | `POST/PUT/DELETE /public-api/indexing/api/v0/docs[/{id}]`, plus `_bulk` (internal). A **preview feature, off by default** (`IndexingApiPreviewFilter.java:11`). Requires `fa_index_write`, which writes any field of any document id. `PUT` replaces the whole document. The caller does all change detection. | iHub pushes metadata through it (decision D1). |
| Asynchronous content | A document pushed with `processing.contentExtraction.status: pending` and `accessInfo.source`, `accessInfo.download.itemType` and `accessInfo.download.itemId` is picked up by the document processor's content extraction job. The job downloads the original through the access service, converts it and writes `content` (`Indexing-API.md:140-170`, `ContentExtractionJobConfiguration.java`). The job is **not enabled by default**. The passage-embedding job then embeds the document like any other. | iFinder pulls the content itself, so no connector is needed. |
| HTTP download handler | `DownloadHandlerHttp` (`ifinder/access/download-handler-standard`) treats the item id as a URL and fetches it, with Basic or Bearer authentication from a configured credential. The credential is added by a network interceptor on a client that follows redirects, so it goes to any host in the item id and to every redirect target (`DownloadHandlerHttp.java:90-99,206`). | An `ihub` source can use it, after a small change: an allowed-host list per source and no redirects (plan.md, B1). |
| ACL | Flat `aclAllows` / `aclDenies` tokens. Per-source checks are selected by a filter field (`svsearch.permissionsearch.configuration.source-checks.<name>`). Retrievers exist for ldap, azure, nextcloud, and a generic HTTP one, which only knows a URL template with the user id and has no authentication (`ACLRetrieverHttp.java`). Results are cached in the UserInfo index, refreshed in the background, with a default expiry of one day (`ifinder/search/security/README.adoc`). `S-1-1-0` is the public token. | iFinder can ask iHub which tokens a user has (decision D2). |
| Duplicates | `contentHash` is FAST64 over iFinder's own extracted `content`, with every non-graphic character removed. The search service sets it on every write (`IFinderDocumentFactory.java:91-117`). The webapp can filter by it (`ParameterHelper.java:365`). Every document has a `url`. | A duplicate check by `url` works today. A check by content does not: iHub's extractor and iFinder's converter produce different text (section 5). |
| Schema | Document classes include `project` (`project.id`, `project.name`), `container.entries.*` and `attachment.parent.*`, plus custom `cust.*` fields. Result cards are chosen by `application` / `sourceType`. | No schema change is needed for a first version. |
| RAG | Ragtime retrieves from the same index, with permission filters. There is **no public passages endpoint**. | iHub retrieval works with whole documents first (section 9). |

## 3. Decisions

| # | Decision | Status |
|---|---|---|
| D1 | **iHub pushes metadata, iFinder pulls the content.** iHub writes each document through the Indexing API with `processing.contentExtraction.status: pending` and an `accessInfo` pointing at an iHub endpoint. The document processor fetches the content through the access service. There is no `ihub` connector. | Taken 2026-12-01 |
| D2 | **iFinder asks iHub for permissions.** Project documents carry a project token. A per-source permission check with an `ihub` retriever asks iHub which project and app tokens a user has, cached in the UserInfo index like every other retriever. | Taken 2026-12-01 |
| D3 | **"Global" is `S-1-1-0`**, iFinder's default marker for public content. (On 2026-12-01 a dedicated directory group was also an option; dropped on 2026-12-02.) | Taken 2026-12-01, narrowed 2026-12-02 |
| D4 | **Chats are visible to their owner only**, even when project members can read them in iHub. Indexing chats is planned, but as a **feature of its own** with its own concept (D13). | Taken 2026-12-01 |
| D5 | **Before a copy is made, iHub checks whether the file is already in iFinder.** This applies to uploads and to files picked through an integration. It is a feature of its own, useful without indexing. | Taken 2026-12-01 |
| D6 | **The iHub team builds the iFinder parts too**: retriever, source check, job and handler configuration, result cards. | Taken 2026-12-01 |
| D7 | **No passages at first.** iHub retrieves whole documents from iFinder, as its iFinder tool does today. | Taken 2026-12-01 |
| D8 | **iFinder documents in a project are not tagged with the project.** The project document lists them in `container.entries`. | Taken 2026-12-01 |
| D9 | **Admins set the default index mode.** Admins decide whether projects are indexed by default and can change it per project; user projects follow the default. Optionally, indexing switches on automatically once a project passes a size or item-count limit. | Taken 2026-12-02 |
| D10 | **Project search uses iFinder when the project's documents are indexed.** The local BM25 search stays only for small projects and for installations without iFinder, as a fallback (section 9). | Taken 2026-12-02 |
| D11 | **Ctrl/Cmd+K stays local and does not query iFinder for now.** | Taken 2026-12-02 |
| D12 | **Matching uploads is deferred.** When it comes, it matches by a hash of the file. `contentHash` cannot be that hash, because it is computed over iFinder's extracted text, so the index needs a hash of the original bytes. | Taken 2026-12-02 |
| D13 | **Chats are out of scope here**: a separate feature with its own concept. | Taken 2026-12-02 |
| D14 | **The Indexing API is used as it is** (preview feature included). | Taken 2026-12-02 |
| D15 | **Access tickets are regenerated on every preview load**, after a fresh permission check. A ticket serves one preview load and cannot be reused, and **redeeming it checks the user's current permission again**, so a ticket issued just before a permission change cannot be used afterwards either. Only with both guarantees does preview access end together with search access. Whether today's tickets behave this way, and the change needed if they do not, is checked in the spike. Until then the ticket lifetime is a separate, unmeasured bound on previews. | Taken 2026-12-02 |
| D16 | **Document ACLs follow the current sharing.** When indexing is turned on, existing shares, "everyone" included, are pushed as they are; later sharing changes update the documents' ACLs where their tokens change. | Taken 2026-12-02 |
| D17 | **Projects and their documents ship as one release** (steps 2 and 3). Indexing apps is optional for it. | Taken 2026-12-02 |
| D18 | **Unsharing takes effect as fast as technically possible**: the shortest feasible retriever expiry, a refresh call on unshare, and a stale limit after failed refreshes. No fixed number; the lag is measured and reported. | Taken 2026-12-02 |
| D19 | **Snapshots of SharePoint, Drive and Nextcloud files are not indexed in the first release.** | Taken 2026-12-02 |
| D20 | **"Open in iHub" only in the first release.** A side panel in iFinder ("Open beside") comes later. | Taken 2026-12-02 |
| D21 | **The project card lists linked iFinder documents by title**, like every other item. Members may see the title of a linked file they cannot open themselves. | Taken 2026-12-02 |
| D22 | **iHub pushes with a token it signs itself**, which acts as the technical user. No separate password. | Taken 2026-12-02 |
| D23 | **The iHub team owns the iFinder parts after launch** too (retriever, handler change, source check, result cards). | Taken 2026-12-02 |

## 4. Flow

```
iHub                                     iFinder
────                                     ───────
change ─▶ outbox ─▶ push worker ──PUT /docs/{id}──▶ index (status: pending)
                                                         │ content extraction job
          GET /api/search-index/          ◀──HTTP──── access service (ihub source,
              documents/{id}/content                    DownloadHandlerHttp, Bearer)
                                                         │ converter, passage embedding
                                                         ▼
                                                     searchable
search by user ─────────────────────────────────▶ permission check, ihub source
          GET /api/search-index/          ◀──────── ihub retriever (UserInfo cache)
              principals/{userId}
```

**iHub side.**

- **Outbox.** One record per `docId`, so the latest change wins: ten edits to a project become one push.
  It is written by a `ChangeNotifier` subscriber on the worker that made the write, and stored in the
  storage provider. Today only the filesystem provider exists (`multiInstance: false`), so the outbox is
  shared by the cluster workers of one host, not across hosts (`FilesystemStorageProvider.js:660-668`).
- **Push worker.** It runs on the scheduler lock owner. It sends `PUT /docs/{docId}` (or `DELETE`) with a
  bounded rate and retries with backoff. It records the hash of what it pushed, so an unchanged document
  is never pushed again.
- **Reconciler.** It compares iHub's content against the recorded hashes on a schedule, pushes what
  differs and deletes what no longer exists. This repairs events lost in a crash. The recorded hashes
  cannot see a document that is missing or resurrected in iFinder (an index rebuild, a restore, a
  processor overwrite), so the reconciler also checks iFinder itself: a verify queue `GET`s each
  recently pushed or deleted document, and every run samples older ones. More than 5 % missing in a
  sample, or a changed marker document `ihub-<inst>-meta`, starts a full re-push (plan.md, R4).
- **Content endpoint.** `GET /api/search-index/documents/{docId}/content` returns the kept original, or
  the extracted text, or a rendered transcript for chats. Only the service principal of iFinder's access
  service reaches it. It answers `404` for a deleted document. The processor turns every download error
  into `failed`, including a `503` while iHub restarts (`FlatteningConverter.java:135-150`), so the
  verify queue re-pushes `failed` documents a bounded number of times. Projects, apps and chats carry
  their text inline in `content`, so only project items go through this endpoint.
- **Principals endpoint.** `GET /api/search-index/principals/{userId}` returns `{ items: [tokens] }`
  (section 6). Only the service principal of the `ihub` retriever reaches it.
- **Credential to iFinder.** A technical user with `fa_index_write`, used by the push worker only. It is
  a broad right: it can write any document. That is the price of having no connector, so it stays in
  iHub's encrypted platform secrets and is never used on a user's behalf. Note: with `authMode:
  ihubSigned`, iFinder maps the JWT `scope` claim to authorities, so iHub's signing key can already mint
  `fa_index_write` today (`IFinderRolesJwtGrantedAuthoritiesConverter.java`, plan.md B4).
- **Kill switch.** An admin setting `searchIndex.enabled`, plus per-entity switches (projects, chats,
  apps). Turning an entity off deletes everything of that kind in iFinder.
- **Several iHub installations, one iFinder.** Every `docId`, token and the field `cust.ihub.inst` carry
  the installation id. Source checks and job queries filter on `cust.ihub.inst`, not on `sourceName` or
  `application`: the index pipeline overwrites `sourceName` from `sourceLocations.label[0]` and
  recomputes `application` as the file-type facet on every write (`SourceNameProcessor.java:20`,
  `FacetApplicationProcessor.java:49`).

**iFinder side**, which is configuration plus one retriever:

- Enable the Indexing API preview flag (`intrafind.ifinder.activate-preview-feature.indexing-api`).
- Enable the content extraction job.
- Configure the `ihub` access source with `DownloadHandlerHttp` and a Bearer credential for iHub.
- Add the `ihub` retriever and source check (section 6). Defining a source check replaces iFinder's
  built-in `allow-public` and `ldap` checks, so the deployment lists them again explicitly
  (`ifinder/search/security/README.adoc`).
- Add result cards for `sourceType: ihub-*` (section 8).
- Restrict the content extraction job to `cust.ihub.entity:item`: the job fetches every document its
  query selects that has no final status.

**Known limits of the Indexing API path.**

| Limit | Effect | Handling |
|---|---|---|
| `PUT` replaces the whole document | A rename or description change wipes `content` and starts extraction and embedding again. | Acceptable because member changes no longer touch documents (D2). Changes that alter the tokens on a document (sharing with everyone, publishing) still re-push it (section 6). Renames are rare. A partial update in the API would remove the cost later. |
| The document processor writes without `primary_term` / `seq_no` | A push during extraction can be undone by the processor's write. A delete during extraction can make the document reappear. The tier concept lists the same gap (its section 7). | The reconciler repairs it on its next run. Optimistic concurrency in the processor fixes it for good. |
| `DownloadHandlerHttp` sends the credential to any URL in the item id, and along every redirect | Anyone with `fa_index_write` can point an `ihub` document at another host and receive the iHub credential. Without stealing anything, they can also push a copy of an iHub item id with `S-1-1-0`, and iFinder fetches and publishes the decrypted original. A `302` from an SSO proxy in front of iHub leaks it too. | **Blocking (plan.md B1).** An allowed-host list per source, no redirects, and item ids that iHub signs and serves only from its push ledger. Accepting the risk is no longer an option: it turns index-write into read-all of iHub. |
| Field types | Field values must be strings or booleans; a number gets `400`. Keys are flat, such as `"processing.contentExtraction.status"` (`HessianIndexingService.java:96-107`). | The mappers send strings only. |
| Preview feature | Not covered like a GA API. | Becomes GA before customers depend on it, or the iHub team makes it GA as part of this work. |

## 5. What gets indexed, per entity and per item kind

| Entity | Content | ACL | Link | Default |
|---|---|---|---|---|
| Project | Name, description, list of items (`container.entries.*`) | Project token, plus the Global token when shared with everyone or published | `/projects/:id` | On |
| Project item, copy kinds | Original or extracted text, pulled by the document processor | As the project | `/projects/:id?item=:itemId` | On |
| Project item, link kinds | Not indexed (see below) | — | — | — |
| Admin project | As a project | Admin-project token, or Global when published | `/projects/:id` | On |
| App (admin and personal) | Name, description, category, starter prompts, icon (`accessInfo.thumbnailContent`) | App token | `/apps/:id` | On |
| Chat | Title, app, project, user and assistant messages. No tool payloads, no attachments' text. | The owner token only (D4, section 6) | `/apps/:appId/c/:chatId` | **Off** |

**Mixed setups, item by item.**

- **`upload`, `url`, `web-file`.** iHub is the only holder of this content. These are indexed with the
  project's ACL.
- **`office365`, `google-drive`, `nextcloud`.** iHub holds a snapshot that one user picked with their own
  rights. When iFinder also crawls that SharePoint or Drive, the copy would duplicate the original. D5
  prevents most of these copies before they exist. A copy that remains carries `cust.ihub.originUrl`.
- **`ifinder-document`, `ifinder-query`.** These are already in iFinder. They are never indexed again,
  only listed in the project document (D8).
- **`page`, `project-item`.** A `page` is iHub configuration and is not indexed. A `project-item` points
  at another project's item, so only the target is indexed.
- **Smart-collection (iFinder tier) projects.** Their documents are already in iFinder. Only the project
  entity is indexed.
- **`excludedFromAi` items.** These stay searchable for people, but get `cust.ihub.excludedFromAi=true`.
  Retrieval for RAG (Ragtime, and iHub in section 9) filters them out.

**Already in iFinder? (D5).** When a user uploads a file or picks one through an integration, iHub
searches iFinder with the user's JWT before it makes a copy:

- **Picked files** (SharePoint, OneDrive, Google Drive, Nextcloud): match by `url`, which the crawler
  sets to the file's web URL. The match is exact.
- **Uploads:** not by `contentHash`, because it hashes iFinder's own extracted text, which differs from
  iHub's. Match by file name and size with a confirmation from the user, or add a hash of the original
  bytes to the index (an iFinder change). Whether name and size are worth asking about at all is open
  (plan.md, decision Q6).
- **Found and readable by the user:** iHub offers to add the iFinder document (an `ifinder-document`
  item) instead of the copy. The link stays current, follows the source's permissions, and is indexed
  only once. The user can still keep a copy, for example to freeze a version.
- **Not found:** iHub copies as today.

## 6. ACLs

iHub shares with users, iHub groups (with inheritance and external mappings) and "Global". iFinder
checks flat tokens against the searching user's principals. The project token sits between the two
(D2).

**Tokens on documents.**

| Entity | Tokens |
|---|---|
| Project and its items | `ihub-<inst>-prj-<projectId>`. Also the Global token (D3) when the project is shared with everyone or published. |
| Admin project | `ihub-<inst>-prj-<projectId>`, or the Global token when published. |
| App | `ihub-<inst>-app-<appId>`. |
| Chat | An owner token `ihub-<inst>-usr-<hash of the owner id>`, returned by the `ihub` retriever. The user id itself is never a token: under the `ihub` check a chat carrying the owner's login is invisible to the owner (`ACLBasedPermissionCheck.java:142-145`). iHub computes the owner id per `identityMode`, so pseudonymized chats work too (`chatOwner.js:174-181`). |

**The `ihub` retriever.** It answers "which `ihub-*` tokens does this user have" by calling the
principals endpoint. iHub resolves the user's groups, applies `projectPermissions()` and
`getPermissionsForUser()`, and returns:

- a project token for every user project the user owns or is a member of (directly, through a group, or
  through `everyone`)
- an admin-project token for every admin project the user may read
- an app token for every app the user may use

The source check uses `acl-based`, filtered on `cust.ihub.inst`. The `ihub` retriever is a Java
`UserInfoRetriever`: it receives the user document filled by the retrievers that ran before it, so it can
send iHub the groups `ldap` or `azure` already resolved (`UserInfoIndex.java:150-160`). It calls
`POST /api/search-index/principals/_resolve` with `{ userId, groups }`, so no email lands in a URL or an
access log. (`ACLRetrieverHttpAuth` could authenticate, but it gets only the user id.)

**Source checks are combined with OR.** A document is visible when any enabled check lets the user
through. The shipped `ldap` check has no filter, so it also applies to iHub documents, and a document
carrying `S-1-1-0` passes `allow-public` without the `ihub` check. Tokens must therefore be opaque
(an HMAC of the project id, not the plain id) so that no directory principal can equal one (plan.md B2).

**Effects.**

- **Adding or removing members touches no document.** Only the retriever's answer changes.
- **Sharing with everyone, or publishing, does touch documents.** The Global token sits on the documents,
  so turning "everyone" on or off re-pushes the project and all its items, and each push starts
  extraction again. Turning it off must remove the token from the documents: a retriever refresh cannot
  take it away. ("Global" is `S-1-1-0` (D3). A retriever-issued `ihub-<inst>-everyone` token would have avoided the
  re-push; it was considered and not chosen.)
- **Admins get no compliance tokens.** `projectPermissions()` gives full admins `canView` on every
  project. The principals endpoint uses its own function without that bypass, with a test that asserts
  it (plan.md B3).
- **Offline users.** iFinder asks about users who are not signed in to iHub, and iHub resolves groups
  from the IdP at login only. Two ways out, to be decided (question 1 in section 13):
  - the retriever sends the groups iFinder already resolved for the user, and iHub maps them through
    `groups.json` `mappings` and inheritance, exactly as at login
  - iHub stores the groups of each user at login and answers from that record. A user who never signed in
    to iHub then only finds documents shared with "Global".
- **Lag.** A change takes effect when the UserInfo entry is refreshed: the default expiry is one day,
  refreshed in the background. That is too slow for unsharing. iHub should ask iFinder to refresh the
  affected users when a share is removed (question 2).
- **iHub down.** A user whose entry was never retrieved finds nothing: an exception gives an empty list,
  then no match (`ACLBasedPermissionCheck.java:117-119`). A known user keeps the last answer, because a
  failed background refresh keeps the old tokens with no age limit (`UserInfoRetrieverRefresh.java:61-68`).
  So the `ihub` retriever needs a maximum stale age: an entry older than that after failed refreshes
  answers with no tokens (proposed: 1 hour, plan.md R2). Until that exists, "up to one day" is not a
  true bound on unsharing.
- **Second cache.** Each search node also caches tokens in memory for 15 minutes
  (`ACLRetrieverUserInfo.java:19`), on top of the UserInfo expiry.
- **Fail closed everywhere.** A document without any token is not pushed. A principal iHub cannot map
  gives no token.

## 7. Updates and extra load

**Volume.** These are the inputs for estimating load, not measurements:

- **Projects and items.** At most 50 items per project.
- **Apps.** Hundreds at most. They change rarely.
- **Chats.** The bulk. A busy installation writes thousands of messages an hour.

**How to keep it cheap.**

| Measure | Effect |
|---|---|
| Coalescing outbox (one record per `docId`) | A burst of edits becomes one push. |
| Recorded hash per pushed document | An unchanged document is never pushed. |
| Sharing through project tokens (D2) | A share change pushes nothing and starts no extraction. |
| Chats debounced | A chat is pushed after `N` minutes without a new message (for example 10), not per message. |
| Rate-limited push worker | Bulk changes (a project import, a migration) reach iFinder at a steady rate. |
| Own job query for iHub documents | `cust.ihub.inst:<inst> AND cust.ihub.entity:item` on its own schedule, so iHub documents do not delay connector crawls and the reverse. Chats can be excluded from embedding. |

**Cost of D1.** iFinder converts content that iHub already extracted. This doubles the extraction work,
but gives one converter, previews and passages that match iFinder's other sources.

**Lag.** A change becomes searchable after the push, the next run of the content extraction job, and the
index refresh (10 s). Embeddings follow with the embedding job. iHub must keep that lag in mind wherever it
reads its own content back from iFinder (section 9).

**Deletes and retention.** Every iHub delete path pushes a `DELETE`:

- project, item and chat delete (`chatDeletion.js:73`)
- chat retention and the per-user cap (`chatRetention.js`)
- project retention (`projectRetention.js:51`)
- user deletion (`server/services/userDeletion.js`)
- turning an entity kind off

The reconciler catches anything missed. The access service caches previews for 10 h. It needs an evict
on delete, the same gap the tier concept lists (its section 9).

## 8. Links, previews and "open in iHub"

- **Link fields.** `url` and `accessInfo.deepLink` point at the iHub route. The base URL comes from the
  iHub installation (`iHub.url` is already configured on the iFinder side for `fi_ihub`).
- **Project item link.** No route exists. Add `?item=<itemId>` to `/projects/:projectId`, to open the
  project with that item's preview. A query parameter on an existing route needs no `KNOWN_ROUTES` change.
- **Chats.** `/apps/:appId/c/:chatId` already works. A chat whose app no longer exists needs a fallback
  route (`/chats/:chatId` would be a new top-level route, with the `KNOWN_ROUTES` and `index.html` rule
  from CLAUDE.md).
- **Previews.** The same `ihub` access source that feeds the content extraction serves previews and
  thumbnails. A preview needs no extra work.
- **Result cards.** Use `sourceType` `ihub-project`, `ihub-document`, `ihub-chat` and `ihub-app`
  (`application` is recomputed by the index pipeline and cannot carry "iHub"; `application_hint` survives).
  Each gets a card template (`resultCardTemplateFactory.ts`) with an **Open in iHub** action. For apps,
  **Start chat** opens the app with the query **filled in but not sent**: the user confirms before
  anything reaches a model (`designs/ux-flows.md`, S3). Whether **Open beside** is possible is open,
  because `AppIHub` switches the whole view rather than opening a side panel (plan.md, decision Q8).
- **Breadcrumbs.** `sourceLocations` are "iHub", then the project, then the item. They feed the navigation
  tree and facets.

## 9. Using the index from iHub

**How iHub uses iFinder today.**

- **The iFinder tool.** It searches the public retrieval API with the user's JWT and a search profile. A
  hit carries metadata only (title, URL, source, dates, `contentHash`), no text (`iFinderService.js:153`).
  The model then fetches a document's full `content` with `getContent`, cut at `maxLength` (50,000
  characters by default, `iFinderService.js:475`).
- **`ifinder-document` items in projects.** These are fetched the same way, with the reading user's
  rights, cut at 10,000 characters, and added to the project's local BM25 index
  (`server/services/knowledge/ItemTextService.js`).

Nothing uses passages.

**Global search in iHub: deferred (D11).** Ctrl/Cmd+K stays local for now. A later version could query
iFinder with the user's JWT and a search profile limited to `cust.ihub.inst:<inst>`; mockup S2 shows that
future state.

**Project search through iFinder (D7, D10).** This is the main search path for indexed projects.

- A knowledge provider searches iFinder, filtered to `cust.ihub.projectId = <id>` (plus the project's
  `ifinder-document` ids), as the user. It fetches the content of the top hits with `getContent`, as the
  iFinder tool does, and passes it on.
- It replaces the BM25 rebuild for every project whose documents are indexed. The local BM25 search
  remains for small projects, where loading every item is cheaper than a search, and for installations
  without iFinder.
- **Lag:** items not yet searchable in iFinder stay on the local provider, so a fresh upload is usable in
  the very next chat.
- **Fallback:** if iFinder is unreachable, the local provider takes over.
- **Trade-off:** whole documents cut at a length are coarser than BM25 chunks over all items. Passages
  through a Ragtime scope (like the planned `ifinder_smart_collection`, RAG-892) are the later step.

## 10. Security and privacy

- **Encryption at rest changes.** iHub encrypts item text per item. In OpenSearch it is plaintext, like
  every other iFinder source. This must be stated in `docs/projects-data-protection.md` and in the admin
  switch.
- **Chats.**
  - Off by default.
  - Owner only (D4).
  - Never `temporary` chats.
  - Never chat shares: those are frozen copies with their own audience, `public` included.
  - Available when `identityMode` pseudonymizes owners too: the retriever computes the same owner id
    from the signed-in user, so the index never holds a clear identity.
  - Tool payloads and retrieved document text are left out of the transcript.
- **Credentials.**
  - iHub's `fa_index_write` user can write any document (section 4).
  - The two service principals that call iHub (access service, retriever) reach only their endpoint.
  - All calls appear in the audit log.
  - Outbound calls honor the SSL whitelist (`httpFetch()` in iHub).
- **Retention parity.** iFinder must not keep anything longer than iHub does. Section 7 covers delete
  propagation. User deletion must also reach the preview cache.

## 11. Observability (iHub side)

- Outbox size gauge and oldest-entry age: "is the push worker keeping up?"
- Push duration histogram with `operation` (`put`, `delete`) and `error.type`, and a counter of pushed
  documents by `entity`.
- Duration histograms for the content and principals endpoints, with `error.type`.
- Reconcile run root span with an outcome counter.
- No project names, titles, user ids or tokens as labels or attributes. The iFinder side uses the
  existing document processor and UserInfo metrics.

## 12. Delivery in steps

| Step | Scope | iHub | iFinder (built by the iHub team, D6) |
|---|---|---|---|
| 0. Spike | Push a few projects, check extraction, preview, result cards and links on a test system | Script | Indexing API flag, extraction job, `ihub` access source |
| 1. Already in iFinder? | The duplicate check on upload and pick (D5). Ships without indexing. | Check in the upload and picker flows, "link instead" UI | None |
| 2. Apps and projects | Outbox, push worker, reconciler, principals endpoint, apps and project entities | As listed, plus `?item=` link | `ihub` retriever and source check, result cards |
| 3. Project documents | Copy kinds, previews, delete propagation | Content endpoint | Cache evict on delete |
| 4. Project search via iFinder | Whole-document provider for indexed projects (D7, D10) | Provider, size threshold, fallback | None |
| — | Ctrl/Cmd+K through iFinder: deferred (D11). Chats: a separate feature (D13). | | |

## 13. Open questions

The review answered most of the original questions. The answers, and the questions still open, are in
[`plan.md`](plan.md):

1. **Offline users' groups:** answered. A `UserInfoRetriever` receives the groups `ldap` or `azure`
   resolved, and forwards them (section 6). `groups.json` mappings must then name those SIDs or Entra
   object ids.
2. **Unsharing lag:** partly answered. `UserInfo.refresh` exists only over Hessian on the search service's
   internal port; there is no REST call. A per-retriever expiry is possible (`UserInfoRetrievers.java:14-16`).
   Today's worst case is 24 h plus 15 min, and unbounded while iHub is down. See plan.md R2.
3. **`contentHash`:** answered. FAST64 over iFinder's own text; not usable for uploads (section 5).
4. **The HTTP handler's credential:** answered. Restrict it; blocking (section 4).
5. **Indexing API status:** decided, it is used as it is (D14). The known gaps stay on the list for the
   iFinder side: no partial update, no optimistic concurrency, overwritten `application` and
   `sourceName`, `400` for numbers.
