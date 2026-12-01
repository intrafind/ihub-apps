# Indexing iHub projects, chats and apps in iFinder

Status: idea, nothing implemented. This document collects what both code bases already give us, proposes
an architecture, and lists the decisions that are still open. It complements
`concepts/projects/2026-10-26 iFinder tier - upload into smart collections (design).md`. That design makes
**iFinder the store** for private uploads. This one keeps **iHub as the store** and makes iFinder the
**index**, so shared projects, chats and apps become searchable.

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
| iHub itself | Project knowledge retrieval through iFinder, with passages and embeddings, instead of rebuilding an in-memory BM25 index after every change (section 9). |

Four kinds of things get indexed. They are listed by value and in delivery order:

1. **Project documents.** This is where most of the value is.
2. **Projects** as containers: name, description and the list of their documents.
3. **Apps** (admin and personal): name, description, starter prompts. These are metadata only and cheap.
4. **Chats**: title and transcript. This is the most sensitive and the most frequently changing content,
   so it is opt-in and comes last.

## 2. What exists today

**iHub**

| Area | Today | Consequence |
|---|---|---|
| Storage | User projects, items, chats and messages are documents in the storage provider (`contents/data/<ns>/<key>.json` on the filesystem). Item text is encrypted per item and read with `ItemTextStore.readText` / `readOriginal` (`server/services/projects/ItemTextStore.js:276,344`). | The text is already extracted. iFinder does not need to convert again. Only iHub can decrypt it. |
| Item kinds | `upload`, `url`, `web-file`, `office365`, `google-drive`, `nextcloud` are **copies** (snapshot text, often the original). `ifinder-document`, `ifinder-query`, `page`, `project-item` are **links** read on use (`docs/projects.md:37-48`). | Mixed setups split cleanly into "iHub holds a copy" and "the content lives elsewhere" (section 5). |
| Project ACL | Owner, plus members of type `user`, `group` (inherited groups count) or `everyone` ("Global"), with roles `user`/`editor`. There is also a catalog (published). `projectPermissions()` in `server/services/projects/projectAccess.js:278`. | It maps onto principal tokens (section 6). |
| Chat ACL | Owner, plus members of the project the chat lives in (`readsAllChats`), unless the chat is `temporary` or `projectPrivate`. Admins can read for compliance. `authorizeChat()` in `server/services/chat/chatAccess.js:93`. Owner ids may be pseudonymized (`runLog.identityMode`). | Pseudonymized chats cannot be mapped to an iFinder user. |
| App ACL | Group `permissions.apps` lists (or `*`), with inheritance (`server/utils/authorization.js:445`). Personal apps have their own member model (`userAppAccess.js:529`). | It maps onto group tokens. |
| Change events | The document store publishes `document.put` / `document.delete` with `{ns, key, ownerId, etag}` (`server/storage/ChangeNotifier.js`). This is an **in-process** emitter, and the blob store publishes nothing. There is no domain event bus. | An indexing outbox can be fed from it, but a reconcile pass must cover lost events. |
| Background work | A scheduler with pluggable sources (`server/services/scheduler/SchedulerService.js:90`), and singleton sweeps on the lock owner (the ingest reconciler runs every 15 minutes). | There is a place for the outbox writer and the reconciler. |
| Project search | An in-memory BM25 index per project, keyed by an item fingerprint and rebuilt on every change at about 1 s per 10 MB (`server/services/knowledge/LocalKnowledgeProvider.js`). No embeddings. | This is the "rebuild" cost that indexing in iFinder can remove. |
| iFinder calls | Reads only, always as the end user (iHub-signed RS256 JWT or token exchange, `server/utils/iFinderJwt.js`). Writes go to smart collections only. **No content push exists.** | The identity alignment (`jwtSubjectField` to iFinder `sub`) is already solved and can be reused for ACL tokens. |
| Deep links | `/projects/:projectId`, `/apps/:appId`, `/apps/:appId/c/:chatId`. **No deep link to a project item.** | A project item needs a link (section 8). |

**iFinder**

| Area | Today | Consequence |
|---|---|---|
| Push | Public Indexing API `POST/PUT/DELETE /public-api/indexing/api/v0/docs[/{id}]`, plus `_bulk` (internal). It is a **preview feature, off by default** (`IndexingApiPreviewFilter.java:11`). `fa_index_write` writes any field of any document id. The caller does all change detection. | Usable, but a broad credential in iHub, and no backpressure. |
| Pull connectors | Hermes indexers (`ifinder/source-systems/base/indexer-base`) keep per-item data and metadata hashes, and support CREATE / CONVERT / META_ONLY / **CHANGE_META** (an ACL-only change without re-conversion) / DELETE_STALE. They do delta crawls with checkpoints, and full recrawls when no checkpoint exists. | Change detection, stale deletion and ACL-only updates come for free. |
| Closest precedent | **Nextcloud**: a server app inside Nextcloud keeps an **outbox**. A Hermes indexer claims and acks items over a signed REST API (`content-indexer-api.yaml`: `outbox/claim|ack|fail|release|rescan`, `items/content`, `items/acl`, `users/principals`). | The same pattern fits iHub almost one to one. |
| ACL | Flat `aclAllows` / `aclDenies` tokens. Per-source checks are selected by a filter field (`svsearch.permissionsearch.configuration.source-checks.<name>`). Retrievers exist for ldap, azure, nextcloud, and a generic HTTP one (a URL template that returns a JSON list of tokens). JWT `groups` claims are honored. `S-1-1-0` is the public token. | iHub principals can be expressed either as directory tokens or as prefixed tokens with an iHub retriever (section 6). |
| Previews | Fetched **on demand** from the source through the access service and a per-source `DownloadHandler`, then cached (10 h). There is an archetype for new handlers. | iHub needs no new storage. A handler calls iHub for the original. |
| Schema | Document classes include `project` (`project.id`, `project.name`), `container.entries.*` and `attachment.parent.*`, plus custom `cust.*` fields and per-source namespaces (`source.nextcloud.*`). Result cards are chosen by `application` / `sourceType`. | No schema change is needed for a first version. |
| RAG | Ragtime retrieves from the same index, with permission filters. The passage-embedding job embeds anything that matches its query, including pushed documents. There is **no public passages endpoint**. | "iHub retrieves project knowledge from iFinder" needs a retrieval scope or endpoint (section 9). |
| iHub references | UI embedding only (`fi_ihub`, AppBar view, start-page tiles). | No content integration yet. |

## 3. Push or pull

| | A. iHub pushes (Indexing API) | B. iFinder crawls iHub | **C. iHub announces, iFinder pulls** (recommended) |
|---|---|---|---|
| How | iHub calls `PUT /docs/{id}` and `DELETE` on every change. | A Hermes connector lists everything on a schedule and compares hashes. | iHub keeps an **outbox** of changed entities. A Hermes connector `ihub` claims them, fetches metadata, ACL and content, and acks. A periodic full listing repairs lost events. |
| Credential | iHub holds `fa_index_write`: it can write **any** document and ACL in the index. | iFinder holds a read credential for an iHub feed. | Same as B. |
| Freshness | Seconds. | Hours (default 24 h recrawl). | Seconds to a minute (the claim interval). |
| Load control | iHub decides. A bulk edit floods iFinder. | iFinder decides. | **iFinder decides** (batch size, claim interval). iHub only answers. |
| Change detection | Built in iHub. | Hermes hashes. | Outbox for "what", Hermes hashes for "really changed". |
| Deletes | iHub must never miss one. | DELETE_STALE on a full run. | Outbox delete, plus DELETE_STALE on the reconcile run. |
| Preview | A download handler is still needed. | A handler calls iHub. | A handler calls iHub. |
| Maturity | Preview feature, off by default. | Standard. | Standard. The Nextcloud indexer is the template. |

**Recommendation: C.** It is the Nextcloud design with iHub in Nextcloud's role.

- iHub never gets write access to the iFinder index.
- iFinder paces the extra load.
- The connector inherits checkpoints, hashes, CHANGE_META and stale deletion from Hermes.
- A lost event is repaired by the next reconcile run instead of staying wrong forever.

A is still the right tool for a single customer prototype, because it needs no Java work. It should not
be the product path.

## 4. The iHub side: an indexing feed

A new, read-only, service-to-service API. It follows `docs/api-guidelines.md`: plural nouns, `{ items,
nextCursor }`, and problem+json errors. The names below are illustrative.

| Endpoint | Returns |
|---|---|
| `GET /api/search-index/changes?cursor=&limit=` | `{ items: [{ docId, entity, op: upsert\|delete, changedAt }], nextCursor }`. An empty cursor or an expired one (`410`, code `search_index_cursor_expired`) tells the connector to run a full listing. |
| `GET /api/search-index/documents?cursor=&limit=` | The full listing for reconcile runs: `docId`, `dataHash`, `metaHash`. |
| `GET /api/search-index/documents/{docId}` | Metadata, ACL tokens, links, and the extracted text (or a reference to it). |
| `GET /api/search-index/documents/{docId}/original` | The original binary, when one is kept. The download handler uses it for previews. |
| `GET /api/search-index/principals/{userId}` | Only for ACL option P2 (section 6). |

- **Caller:** a dedicated service principal (signed requests like Nextcloud, or a client-credentials JWT),
  never a user token. It reaches no other route.
- **Outbox:** one record per `docId`, so the latest change wins. Ten edits to a project become one claim.
  It is written by a `ChangeNotifier` subscriber on the worker that made the write (in-process is enough,
  because every write passes through one worker). It is stored in the storage provider so all instances
  share it. Lease and retry semantics follow the Nextcloud outbox (claim, ack, fail, release).
- **A cursor feed or claim/ack?** Claim/ack scales to several connector workers. A cursor is simpler and
  maps directly onto a Hermes delta checkpoint. Start with the cursor feed. Move to claim/ack only if one
  worker is not enough.
- **Kill switch:** an admin setting `searchIndex.enabled`, plus per-entity switches (projects, chats,
  apps). Turning an entity off emits deletes for everything of that kind.
- **Several iHub installations, one iFinder:** every `docId`, token and `sourceName` carries the
  installation id (`ihub-<installationId>`).

## 5. What gets indexed, per entity and per item kind

| Entity | Content | ACL source | Link | Preview | Default |
|---|---|---|---|---|---|
| Project | Name, description, instructions (optional), list of items (`container.entries.*`) | Project members (section 6) | `/projects/:id` | The rendered project card | On |
| Project item, copy kinds | The extracted text iHub already holds. iFinder does **not** convert again. | The project's ACL, not the source's | `/projects/:id?item=:itemId` | Original through the handler, or text | On |
| Project item, link kinds | Not indexed (see below) | — | — | — | — |
| Admin project | As a project | Users of linked apps, or "Global" when published | `/projects/:id` | As above | On |
| App (admin) | Name, description, category, starter prompts, icon (`accessInfo.thumbnailContent`) | Groups whose `apps` permission contains it | `/apps/:id` | Card | On |
| App (personal) | As above | Owner and members | `/apps/:id` | Card | On |
| Chat | Title, app, project, user and assistant messages. No tool payloads, no attachments' text. | Owner, plus project members when `readsAllChats` applies | `/apps/:appId/c/:chatId` | Rendered transcript | **Off** |

**Mixed setups, item by item.**

- **`upload`, `url`, `web-file`.** iHub is the only holder of this content. These are indexed with full
  text and the project's ACL.
- **`office365`, `google-drive`, `nextcloud`.** iHub holds a snapshot that one user picked with their own
  rights. Sharing the project already shares that snapshot in iHub today, so indexing it with the
  project's ACL changes nothing about who can read it. The risk is a **duplicate** next to the original,
  when iFinder also crawls that SharePoint or Drive. The original carries the source's ACL, while the copy
  carries the project's ACL.
  - The item stores the origin (`provenance.source.url`, `fileId`). Index it as `cust.ihub.originUrl` so
    the search bar can collapse a copy into its original when the user may read both.
  - An admin setting per kind decides whether to index content or only a reference: "index content" or
    "title and link only".
- **`ifinder-document`, `ifinder-query`.** These are already in iFinder. They are never re-indexed. The
  project document lists them in `container.entries`, so "documents in project X" can include them. iHub
  does not write a project id onto the iFinder document, because the crawler owns it and would overwrite
  it.
- **`page`, `project-item`.** A `page` is iHub configuration. Index it once as its own entity, if at all.
  A `project-item` points at another project's item, so index only the target, once.
- **Smart-collection (iFinder tier) projects.** Their documents are already in iFinder. Only the project
  entity is indexed.
- **`excludedFromAi` items.** These stay searchable for people, but get `cust.ihub.excludedFromAi=true`.
  Retrieval for RAG (Ragtime, and iHub in section 9) filters them out.

## 6. ACLs

This is the hardest part. iHub shares with users, iHub groups (with inheritance and external mappings)
and "Global". iFinder checks flat tokens against the searching user's principals.

**Two ways to map iHub sharing onto tokens.**

| | P1. Expand at index time (recommended) | P2. Project tokens with an iHub retriever |
|---|---|---|
| Tokens on a document | The principals iFinder already knows: the user's iFinder login, directory group names, the Global token | One opaque token `ihub-<inst>-prj-<id>` (and `-user-<hash>` for chats) |
| Query time | The existing LDAP / Azure / JWT-groups checks. **iHub is not involved.** | iFinder calls iHub's principals endpoint for each user (cached by the UserInfo service). |
| Share or unshare | CHANGE_META for the project's documents (at most 50 items plus its chats). No re-conversion. | Nothing to re-index. Effective after the UserInfo cache TTL. |
| iHub down | Search still works. | The `ihub` source check fails, so iHub hits disappear (fail closed). |
| Needs | A rule for iHub group to directory tokens | iHub to know the groups of a user who is not signed in (it does not persist them today) |

P1 wins because iFinder search keeps working when iHub is down, and because iHub cannot answer "which
groups does this user have" for a user who is offline. A share change is rare, and it costs a metadata
update of at most a few dozen documents.

**Mapping rules for P1.**

| iHub principal | Tokens |
|---|---|
| Owner, user member | The user's iFinder principal, computed with the same rule that signs the iFinder JWT `sub` (`resolveJwtSubject`, `jwtSubjectField`). Applying one rule in both places keeps the case-sensitivity issue the tier concept found (section 8 there) out. |
| Group member `G` | The external names in `G.mappings`, plus the mappings of every group that inherits from `G` (directly or transitively). A group without mappings (a purely local iHub group) has **no** token. The share is then not visible in iFinder and the admin view says so. It is never widened. |
| Global ("everyone signed in") | A configured token list, set per installation. It defaults to the mappings of `authenticated`. `S-1-1-0` only if an admin chooses it explicitly. iHub's "everyone signed in" is not the same as "everyone in iFinder". |
| Catalog (published) project | As Global. Subscribers are not members, and their chats stay private. |
| Admin project | The groups that may use an app, workflow or agent linking it, or Global when published. |
| Admin app | Groups with the app id or `*` in `permissions.apps`, expanded as above. Anonymous-only access maps to nothing unless an admin opts in. |
| Chat | The owner. Add the project's tokens only when the chat lives in a user project, is not `temporary`, not `projectPrivate`, and the project grants `readsAllChats`. |
| Admin compliance read | Not mirrored. iHub admins are not iFinder admins. |

**Fail closed everywhere.** A principal that cannot be mapped is dropped and never widened. A document
without any token is not indexed. The `ihub` source check uses `acl-based`, not `acl-based-folder-level`
(the Nextcloud README explains why the folder variant breaks additive sharing).

**Mapping changes.** Editing `groups.json` (`mappings`, `inherits`) or `jwtSubjectField` changes tokens
for many documents. The outbox gets a "re-ACL all" request, and the connector handles it as a CHANGE_META
run.

## 7. Updates and extra load

**Volume.** These are the inputs for estimating load, not measurements:

- **Projects and items.** At most 50 items per project. Every item is extracted once by iHub already.
- **Apps.** Hundreds at most. They change rarely.
- **Chats.** The bulk. A busy installation writes thousands of messages an hour, and each message
  rewrites the transcript document.

**How to keep it cheap.**

| Measure | Effect |
|---|---|
| Send iHub's extracted text as the content | No second extraction, no OCR in iFinder for iHub documents. The converter runs only for previews, on demand. |
| Coalescing outbox (one record per `docId`) | A burst of edits becomes one fetch. |
| Chats debounced | A chat is indexed after `N` minutes without a new message (for example 10), not per message. |
| Hermes data and meta hashes | A fetch that finds no change writes nothing. |
| CHANGE_META for share changes | No re-conversion, no re-embedding. |
| Own job query for embeddings | `sourceName:ihub-*`, its own schedule. Chats can be excluded from embedding. |
| Separate connector instance | A crawl of a large SharePoint does not delay iHub updates, and the reverse. |
| iFinder paces claims | iHub sees a steady, bounded read load: one decrypt per claimed item. |

**Lag.** A change becomes searchable after the claim interval, plus the index refresh (10 s), plus the
embedding job for semantic retrieval. iHub must keep that lag in mind wherever it reads its own content
back from iFinder (section 9).

**Deletes and retention.** Every iHub delete path emits an outbox delete:

- project, item and chat delete (`chatDeletion.js:73`)
- chat retention and the per-user cap (`chatRetention.js`)
- project retention (`projectRetention.js:51`)
- user deletion (`server/services/userDeletion.js`)
- turning an entity kind off

A deleted project keeps its chats, detached. Those chats lose the project's tokens through CHANGE_META.
The reconcile run's DELETE_STALE catches anything missed. The access service's 10 h preview cache needs
an evict on delete, the same gap the tier concept lists (its section 9).

## 8. Links, previews and "open in iHub"

- **Link fields.** `url` and `accessInfo.deepLink` point at the iHub route. The base URL comes from the
  iHub installation (`iHub.url` is already configured on the iFinder side for `fi_ihub`).
- **Project item link.** No route exists. Add `?item=<itemId>` to `/projects/:projectId`, to open the
  project with that item's preview. A query parameter on an existing route needs no `KNOWN_ROUTES` change.
- **Chats.** `/apps/:appId/c/:chatId` already works. A chat whose app no longer exists needs a fallback
  route (`/chats/:chatId` would be a new top-level route, with the `KNOWN_ROUTES` and `index.html` rule
  from CLAUDE.md).
- **Previews.** A `DownloadHandler` for source `ihub`, configured as
  `intrafind.access.sources.ihub.download.reference`.
  - For an item with a kept original, it calls `/api/search-index/documents/{docId}/original`.
  - For text-only items and chats, it returns rendered HTML or Markdown, which the converter turns into a
    PDF.
  - The access ticket the webapp hands out after the search ACL check authorizes the download. iHub trusts
    the service principal, the same way every other handler's source trusts it.
- **Result cards.** Use `application: iHub` with `sourceType` `ihub-project`, `ihub-document`, `ihub-chat`
  and `ihub-app`. Each gets a card template (`resultCardTemplateFactory.ts`) with an **Open in iHub**
  action, and **Open beside** for the embedded iHub panel. For apps, **Start chat** passes the query as
  the first message.
- **Breadcrumbs.** `sourceLocations` are "iHub", then the project, then the item. They feed the navigation
  tree and facets.

## 9. Using the index from iHub

**Global search in iHub.** Cmd/Ctrl+K queries iFinder with the user's JWT and a search profile limited
to `sourceName:ihub-<inst>`, and merges the results with today's client-side app list. iFinder enforces
the ACLs. iHub adds nothing of its own. Anonymous iHub users keep the local app search.

**Offloading project knowledge.** This is the "no more rebuilding projects" part.

- A new knowledge provider queries iFinder scoped to `project.id = <id>` (plus `ifinder-document` items
  by id), as the user. It replaces the in-memory BM25 rebuild for projects above a size threshold, and
  gets passages and embeddings from iFinder's jobs.
- **Gap:** the public search API returns no passages. It needs either a retrieval scope in Ragtime like
  the planned `ifinder_smart_collection` (RAG-892), for example `ihub_project`, or a passages endpoint.
  This is the main iFinder-side dependency.
- **Lag:** items not yet acknowledged as indexed stay on the local provider until the connector confirms
  them, so a fresh upload is usable in the very next chat. This is a hybrid until each item is indexed.
- **Fallback:** if iFinder is unreachable, the local provider takes over. Projects keep working without
  iFinder.
- **Later step:** once retrieval runs through iFinder, the expensive part of a project is the index, and
  iHub could stop keeping the per-project BM25 at all. Storage stays in iHub. Moving storage into iFinder
  is what the tier concept does, for private projects only.

## 10. Security and privacy

- **Encryption at rest changes.** iHub encrypts item text per item. In OpenSearch it is plaintext, like
  every other iFinder source. This must be stated in `docs/projects-data-protection.md` and in the admin
  switch. Per-entity opt-in lets a customer keep chats out.
- **Chats.**
  - Off by default.
  - Never `temporary` chats.
  - Never chat shares: those are frozen copies with their own audience, `public` included.
  - Not available when `identityMode` pseudonymizes owners, because no iFinder principal exists for a
    pseudonym. The admin switch says why.
  - Tool payloads and retrieved document text are left out of the transcript. This keeps document text
    from leaking through a chat into a wider audience.
- **Service credential.** It is read-only, reaches only `/api/search-index/*`, and appears in the audit
  log. Outbound calls on either side honor the SSL whitelist (`httpFetch()` in iHub).
- **Retention parity.** iFinder must not keep anything longer than iHub does. Section 7 covers delete
  propagation. User deletion must also reach the preview cache.

## 11. Observability (iHub side)

- Outbox size gauge and oldest-entry age: "is the connector keeping up?"
- Feed request duration histogram with `endpoint` and `error.type`, and a counter of served documents by
  `entity`.
- Reconcile run root span with an outcome counter.
- No project names, titles, user ids or tokens as labels or attributes. The iFinder side uses its
  existing connector metrics.

## 12. Delivery in steps

| Step | Scope | iHub | iFinder |
|---|---|---|---|
| 0. Spike | Push a few projects through the Indexing API (preview flag on) to test result cards, ACL tokens and links on a real installation | Script | Enable the flag on a test system |
| 1. Apps and projects | Feed, outbox, P1 tokens, apps and project entities | Feed API, outbox, token mapping, `?item=` link | `ihub` Hermes connector (from the Nextcloud indexer), source check, result cards |
| 2. Project documents | Copy kinds with text, previews, dedupe field | `original` endpoint, delete propagation | `ihub` download handler, cache evict |
| 3. Search in iHub | Cmd/Ctrl+K across iHub content | Search UI, profile | Search profile |
| 4. Project knowledge via iFinder | Hybrid knowledge provider | Provider, threshold, fallback | `ihub_project` retrieval scope or passages endpoint |
| 5. Chats | Opt-in chat indexing | Debounce, transcript rendering, privacy switches | Embedding exclusion option |

## 13. Open questions

1. Is P1 acceptable for purely local iHub groups, which are then invisible in iFinder? Or does it need
   P2 (an iHub retriever, plus iHub persisting the last known groups of each user)?
2. What should "Global" map to per customer: the `authenticated` mappings, a fixed directory group, or
   `S-1-1-0`?
3. Copies of SharePoint or Drive files: index content (duplicate, project ACL) or title and link only?
   Should it be per kind, per project, or per installation?
4. Should chats be searchable by project members at all, or only by their owner, even when
   `readsAllChats` applies?
5. Is the cursor feed enough, or is claim/ack needed from the start (several connector workers)?
6. Who owns the `ihub` connector and handler: the Apps team (Nextcloud precedent) or the Core team?
7. For the project-knowledge offload, should the scope be a Ragtime retrieval scope (`ihub_project`) or
   a public passages endpoint?
8. Should iFinder documents (`ifinder-document` items) be findable "by project", which would need a
   project field on crawler-owned documents? Or is the project's `container.entries` list enough?
