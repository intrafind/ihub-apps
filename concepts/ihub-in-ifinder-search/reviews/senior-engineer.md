# Review: senior engineer (2026-12-01)

Scope: technical plan, claims checked against the code, open questions, pre-mortem. Read against
`ihub-apps` and `ifinder` at `main` on 2026-12-01. iHub paths start with `server/`, iFinder paths with
`ifinder/` or `core/`. D1-D8 stand unless a row is marked **Challenge**.

## 1. Claims that are wrong or incomplete

| # | Concept says | Code says | Evidence |
|---|---|---|---|
| C1 | The generic HTTP retriever cannot authenticate. | `ACLRetrieverHttpAuth` exists: preemptive auth, credentials scoped to the target host, redirects can be off. Custom retrievers are Groovy beans (`svsearch.permissionsearch.retriever.<name>`). But it expects a bare JSON array and does not URL-encode the user id. | `ifinder/search/security/.../http/ACLRetrieverHttpAuth.java:26-51`, `ACLRetrieverHttp.java:94`, `README.adoc` "Custom" |
| C2 | Chats carry the owner's iFinder principal; "no retriever is involved". | Tokens come only from the retriever of the matching source check. The user id itself is never a token. A chat with `aclAllows=<sub>` under the `ihub` check is invisible to its owner. | `ACLBasedPermissionCheck.java:142-145,262-271` |
| C3 | Chats are impossible under pseudonymized `identityMode`. | Not if the retriever returns an owner token: iHub computes the owner id per mode from the user (`resolvePrincipal`). | `server/services/chat/chatOwner.js:174-181` |
| C4 | Set `application: iHub` and `sourceName: ihub-<inst>`, breadcrumbs "iHub" > project > item. | `application` is deleted and recomputed on every write (only `application_hint` survives), and it is the file-type facet. `sourceName` is overwritten by `sourceLocations.label[0]`, so it becomes "iHub". The source check and job query would miss. | `.../preprocessing/FacetApplicationProcessor.java:49`, `SourceNameProcessor.java:20` |
| C5 | `contentHash` is a locality-sensitive hash. | It is FAST64 (a plain 128-bit digest) over `content` with every non-`\p{Graph}` character removed. It is set by the search service on every write, from the document id when `content` is empty. | `core/common/.../IFinderDocumentFactory.java:91-117`, `BasicIndexWrapper.java:34` |
| C6 | A pushed document with `status: pending` is picked up. | The job reads whatever its configured `query` selects. Any document without a final status counts as to-do. Projects, apps and chats pushed without a final status will also be fetched. | `ContentExtractionJobConfiguration.java:47-53`, `document-processor/service/.run/application.yaml` |
| C7 | `404` makes the processor mark the document failed. | Any download or conversion error becomes `ConverterException` and `status: failed`. That includes a `503` while iHub restarts. `failed` is final for a `pending`-only query. The tier concept saw "stays pending" for a missing blob. **Unverified, spike.** | `FlatteningConverter.java:135-150`, `ContentExtractionItemProcessor.java`, `DocumentSkipping.java:33` |
| C8 | `DownloadHandlerHttp` sends the credential to whatever URL is in the item id. | Worse: it is a network interceptor on a client that follows redirects, so a `302` from iHub (an SSO proxy, http to https) sends the Bearer to the redirect target. | `DownloadHandlerHttp.java:90-99,206` |
| C9 | Sharing touches no document. | True for members. Toggling "everyone" or publishing changes the Global token, so the project and all its items are re-PUT and re-extracted. | concept section 6 |
| C10 | Outbox in the storage provider "so every instance shares it". | Only the filesystem provider exists: `multiInstance: false`, in-process notifier per worker. It works across cluster workers on one host, not across hosts. | `FilesystemStorageProvider.js:660-668`, `docs/storage.md:727` |
| C11 | Copy kinds hold "often the original". | Only `upload`, and only with `storageMode: original_and_text`. Every other copy serves plain text, sometimes truncated (`text.truncated`). | `ProjectIngestService.js:867-876`, `ItemTextStore.js:236-244` |
| C12 | (Not stated) | Field values must be strings or booleans. A number gets `400`. Keys are flat: `"processing.contentExtraction.status"`. | `HessianIndexingService.java:96-107` |
| C13 | A credential with `fa_index_write` is new risk. | With `authMode: ihubSigned`, iFinder maps the JWT `scope` claim to authorities with an empty prefix. iHub's signing key can already mint `fa_index_write`. | `core/security-spring-boot-starter/.../jwt-authority-prefix.properties`, `IFinderRolesJwtGrantedAuthoritiesConverter.java` |

Correct as written: PUT replaces the whole document, `_bulk` is `x-internal`, the processor writes without
`seq_no` (`IndexDocumentItemProcessor.java:29`), all cited iHub line numbers.

## 2. Open questions (section 13)

1. **Offline groups.** The `ACLRetriever` interface gets only the user id. But a retriever that implements
   `UserInfoRetriever` gets the user document, filled by the retrievers that ran before it in the same
   refresh (`UserInfoIndex.java:150-160`, `PermissionConfig.java:68-70`). So the `ihub` retriever can
   forward the groups `ldap` or `azure` resolved. They are SIDs or Entra object ids, so `groups.json`
   `mappings` must name those. iHub does not persist login groups (`userManager.js:722-726`: "never
   persisted"). **Answer: forward groups.**
2. **Refresh call.** `UserInfo.refresh` exists, but only over Hessian on the search service's internal port
   (`/hessian/userinfo`, `EndpointConfiguration.java:57-58`). There is no REST call. A second layer caches
   tokens in memory for 15 min per search node (`ACLRetrieverUserInfo.java:19`). Options: a per-retriever
   expiry via `UserInfoRetrievers.refresh(r, expiry, retry)` (`UserInfoRetrievers.java:14-16`), and a new
   public refresh endpoint (D6). Today's worst-case unshare lag is 24 h + 15 min.
3. **`contentHash`.** FAST64 over iFinder's own extracted `content` (C5). Porting FAST64 is trivial. The
   input is not: iHub's extractor and iFinder's converter produce different text. **Answer: do not match
   uploads by `contentHash`.** Use name and size with a confirmation, or add a hash of the original bytes
   to the index (iFinder change).
4. **Handler credential.** Restrict it. Add an allowed-host list per source and turn redirects off
   (C8). It is a small change and closes a leak that does not need `fa_index_write`.
5. **Indexing API status.** The code cannot decide it. The GA gaps it shows: no partial update, no
   optimistic concurrency, silently overwritten application fields (C4), and a `400` for numbers (C12).

**Failing retriever: fails closed.** An exception gives an empty list, then `NO_MATCH`
(`ACLBasedPermissionCheck.java:117-119,262-271`). A failed background refresh keeps the old tokens
(`UserInfoRetrieverRefresh.java:61-68`). So a never-seen user finds nothing, and a known user keeps stale
access while iHub is down.

**PUT and processing fields.** PUT replaces everything, including `content`, passages and every
`processing.*` field. The processor then writes back the whole document it read before the PUT.

## 3. Technical plan

### 3.1 iHub modules

| File | Purpose | Size |
|---|---|---|
| `services/searchIndex/docIds.js` | ids and tokens, pure | S |
| `services/searchIndex/mappers/{project,item,app,chat}.js` | source to flat iFinder fields, pure, tested | M |
| `services/searchIndex/outbox.js` | dirty markers, namespace `search-index-outbox` | S |
| `services/searchIndex/ledger.js` | pushed state, namespace `search-index-ledger` | S |
| `services/searchIndex/changeSubscriber.js` | `ChangeNotifier` subscriber, ignores its own namespaces | S |
| `services/searchIndex/indexingClient.js` | PUT, DELETE, GET via `httpFetch()`, CLIENT span | M |
| `services/searchIndex/pushWorker.js` | scheduler owner only (`isSchedulerOwner`), token bucket, backoff | M |
| `services/searchIndex/reconciler.js` | etag compare, orphan delete, verify queue | M |
| `services/searchIndex/principals.js` | user + groups to tokens | M |
| `services/searchIndex/contentSource.js` | docId to stream | S |
| `routes/searchIndex.js` | two service routes, admin status and `_reconcile` | M |
| `telemetry/metrics.js` | `ihub.search_index.*` | S |
| `migrations/V{NNN}__add_search_index_config.js` + `server/defaults/` | config block | S |

### 3.2 Data model

- **docId**: `ihub-<inst>-prj-<projectId>`, `-itm-<projectId>-<itemId>`, `-app-<appId>`, `-uapp-<id>`,
  `-chat-<chatId>`. The same string is the ledger key, so a prefix lists a project's items.
- **Outbox marker** `{ docId, entity, sourceNs, sourceKey, dirtyAt }`. No payload: the worker reads the
  source when it pushes. A marker is an unconditional put, which coalesces by key.
- **Ledger** `{ docId, entity, sourceEtag, pushedHash, pushedAt, state: pushed|tombstone|failed, attempts,
  verifyAt }`. `pushedHash` = sha256 of the canonical mapped fields. For items it includes
  `text.sha256` and the version id, so change detection never decrypts.
- **Tokens**: `ihub-<inst>-prj-<id>`, `-app-<id>`, and new `-usr-<sha256(ownerId)[0:32]>` for chats (C2, C3).

### 3.3 PUT body (item)

```json
{
  "title": "Q3 report.pdf",
  "aclAllows": ["ihub-a1b2-prj-p42"],
  "url": "https://ihub.example.com/projects/p42?item=i7",
  "accessInfo.deepLink": "https://ihub.example.com/projects/p42?item=i7",
  "accessInfo.source": "ihub-a1b2",
  "accessInfo.download.itemType": "file",
  "accessInfo.download.itemId": "https://ihub.example.com/api/search-index/documents/ihub-a1b2-itm-p42-i7/content?v=20261201T101500-3f2a",
  "accessInfo.lastModifiedDate": "2026-12-01T10:15:00Z",
  "processing.contentExtraction.status": "pending",
  "sourceType": "ihub-document",
  "sourceLocations.label": ["ihub-a1b2", "Project Alpha"],
  "cust.ihub.inst": "a1b2", "cust.ihub.entity": "item", "cust.ihub.projectId": "p42",
  "cust.ihub.excludedFromAi": false
}
```

Projects, apps and chats carry their text inline in `content` with a final status, so extraction skips
them. **Challenge to section 4 (chat transcript through the content endpoint):** the access service keeps
decrypted content for 10 h with no ACL check (tier concept, section 7), and inline text needs no round trip.

### 3.4 API shapes

- `GET /api/search-index/documents/{docId}/content?v=` returns the original
  (`Content-Disposition` with the file name, which the handler uses for type detection), or
  `text/plain; charset=utf-8`. `404` when the item, project or entity switch is gone. Caller: an OAuth client
  with scope `search-index.content`, static API key (`oauthTokenService.js:233`).
- `POST /api/search-index/principals/_resolve`, body `{ userId, groups: [] }`, returns
  `{ items: ["ihub-…"] }`. **Changed from the concept's GET**: the groups do not fit a URL, and an email in a
  path lands in access logs. Caller: scope `search-index.principals`.
- `GET /api/admin/search-index/status`, `POST /api/admin/search-index/_reconcile`.

### 3.5 Sequences

| Event | iHub | iFinder |
|---|---|---|
| Upload or new item version | `user-projects` put, marker `prj` | |
| Worker tick | reads project, diffs items with the ledger by prefix, PUTs changed docs | doc indexed, title only |
| Job run (30 s cron) | content endpoint decrypts and streams | access service, converter, embedding |
| Item removed | diff finds a ledger entry without an item: DELETE, tombstone, `verifyAt` +15 min | |
| Project deleted | `document.delete`: DELETE project and every ledger prefix entry | |
| Member added or removed | project put, hash unchanged, nothing pushed | retriever answer changes at next refresh |
| Shared with everyone or published | Global token changes: PUT project and items | re-extraction |
| Verify | GET `/docs/{id}`: if it exists after a delete, DELETE again; if `failed`, re-PUT up to 3 times | |

### 3.6 Concurrency and idempotency

- One pusher: the scheduler lock owner. A takeover can overlap for up to 30 s (`schedulerLock.js` TTL), and
  PUT and DELETE are idempotent by docId. The worker re-reads the source right before each request.
- Lost marker race: the worker reads the marker (etag E), pushes, then puts `{done}` with `etag: E`. A
  mismatch means a newer change, so it keeps the marker. Done markers are deleted under
  `locks.withLock('search-index:<docId>')`.
- Processor overwrite (lost update, section 4 of the concept): the verify queue repairs it. A resurrected doc of a deleted
  project is invisible, because nobody gets its token. Published projects and chats are the exception.

### 3.7 Failure handling

| Failure | Handling |
|---|---|
| `503`, network, `409` | backoff 30 s to 30 min, marker stays |
| `400` | park the marker with `error.type`, metric, no retry |
| `401`/`403` | stop the worker, admin status shows it, alert |
| Content endpoint cannot decrypt | `500`, the item turns `failed` in iFinder, verify re-PUTs |
| Retriever cannot reach iHub | fails closed (section 2) |

### 3.8 Config, migration, kill switch

`platform.searchIndex`: `enabled` (false), `installationId` (minted by the migration, immutable),
`entities.{projects,apps,chats}`, `globalToken` (`S-1-1-0`), `pushPerSecond` (5),
`chatDebounceMinutes` (10), `reconcileMinutes` (60). Platform is re-read on a 5-minute TTL, so the worker
checks `enabled` on every tick. Turning an entity off sets its ledger entries to `purging`, and the worker
deletes them in a resumable way.

### 3.9 iFinder side

- A Java `IHubAclRetriever implements UserInfoRetriever`. It reads the groups from the user document, sends
  `_resolve` with a Bearer token, has a short expiry of its own, and has a timeout.
- A source check `filter-field: cust.ihub.inst`, `acl-based`, `cached: true`.
- An `ihub-<inst>` access source with `DownloadHandlerHttp` and Bearer, plus the host allow-list.
- A content extraction job with query `cust.ihub.inst:<inst> AND cust.ihub.entity:item AND NOT
  processing.contentExtraction.status.keyword:(success OR failed)` and its own schedule.

### 3.10 Capacity (assumed installation, not measured)

5,000 users, 10,000 projects, 100,000 items, 1,000 apps, chats opt-in with 3,000 messages an hour.

| Load | Estimate |
|---|---|
| Backfill PUTs | 111k at 5/s ≈ 6 h |
| Backfill extraction | converter-bound: 2-5 docs/s ≈ 6-14 h, plus embedding. Plan a window. |
| Content endpoint | equals the extraction rate, plus previews |
| Principals | one call per user per expiry: about 5,000 a day at 24 h, 5.5/s at 15 min |
| Tokens per user | usually under 200. A group shared into thousands of projects gives thousands; the ACL snapshot optimisation trims them. |
| Chat pushes | at most one per active chat per 10 min. Keep the markers in memory and flush every 30 s, not one fsync'd write per message. |

### 3.11 Work breakdown (section 12)

| Step | iHub | iFinder | Size |
|---|---|---|---|
| 0 Spike | script; checks C4, C6, C7, C8 | flag, job query, access source | S |
| 1 Already in iFinder? | url match, name+size confirm | none | M |
| 2 Apps and projects | outbox, ledger, worker, reconciler, `_resolve`, OAuth scopes, config, migration, metrics | Java retriever, source check, cards | L |
| 3 Documents | content endpoint, verify queue, `?item=` | host allow-list, no redirects, evict | M-L |
| 4 Search in iHub | Cmd/Ctrl+K | profile | M |
| 5 Knowledge | provider, threshold, fallback | none | M |
| 6 Chats | owner token, inline transcript, debounce | embedding exclusion | M |

## 4. Pre-mortem: it broke 12 months later

| # | What happened | Detection | Mitigation |
|---|---|---|---|
| 1 | The static API key expired after 365 days. Every extraction failed with `401`, and new items became title-only. | content endpoint `401` counter, failed count | expiry warning in admin status 30 days before, rotation runbook |
| 2 | iHub restarted during a backfill. 4,000 items were `failed` for good (C7). | verify queue | re-PUT `failed`, bounded |
| 3 | iHub sits behind an SSO proxy. The access service got a `302` to the IdP, followed it, and sent the Bearer along (C8). | IdP logs | exempt `/api/search-index/*` at the proxy, handler without redirects |
| 4 | A staging copy restored from a prod backup kept `installationId` and the iFinder link. Its reconciler deleted prod documents. | DELETE spike | marker doc `ihub-<inst>-meta` with iHub's public URL, checked before any push |
| 5 | `DOMAIN\user` subjects: the retriever built an invalid URL, every lookup failed, and those users found no iHub content. Silent. | zero `_resolve` calls for that user group | POST body, test with `\`, `+`, umlauts, mixed case |
| 6 | Principals reused `projectPermissions(..., { isAdmin })`. Admins got tokens for every private project. | none until reported | separate function, no bypass, a test that asserts it |
| 7 | A migration rewrote every project. Hashes included `updatedAt`, so 100k items were re-extracted and connector crawls waited for days. | outbox age gauge | hash only indexed fields, rate limit, own job schedule |
| 8 | A user was removed from a confidential project and still found its documents the next morning. | complaint | per-retriever expiry, refresh endpoint, lag shown in the share dialog |
| 9 | iFinder was reindexed. The ledger said "pushed", so nothing was pushed again. | sample of GETs per reconcile | more than 5% missing starts a re-push |
| 10 | iFinder ids were lowercased (`to-lower`) but iHub matched them case-sensitively. | empty answers | case-insensitive user lookup |

## 5. Questions nobody asked

1. A user without iHub project rights (`canHoldProjects` false) is a member through a group. Do they get
   the token? `principalMemberKeys` says no.
2. With `S-1-1-0`, "published" reaches iFinder users who cannot use iHub at all. Is that intended?
3. Which iFinder tenant gets iHub documents (`TenantProcessor` default `public`)?
4. Who configures Ragtime to honour `cust.ihub.excludedFromAi`?
5. Do iHub documents appear in every existing search profile on day one? Who tells the users?
6. Retention parity includes OpenSearch snapshots. Who deletes there?
7. Will iHub's rate limiter throttle the access service during a backfill (`429` becomes `failed`)?
8. Should iHub receive the processor's `Callback-Url` status instead of polling?

## 6. Decisions I took

| Decision | Why | If wrong |
|---|---|---|
| Markers without payload | the source is the truth, no stale payloads | store payloads, larger outbox |
| Version in the content URL | busts the 10 h access-service caches | needs evict calls |
| Owner token for chats | C2, C3 | needs the `user-list-based` check |
| Inline content for projects, apps, chats | no extraction, no cached transcripts | pull them, set job query |
| `_resolve` as POST with groups | Q1, privacy in logs | GET with a URL-encoding ID processor |
| Java `UserInfoRetriever` | forwards groups, controls expiry | Groovy `ACLRetrieverHttpAuth` with a parser |
| iHub-signed JWT for pushing in `ihubSigned` mode | no new secret (C13) | technical user, secret in the encrypted config |
| Filter on `cust.ihub.inst`, not `sourceName` | C4 | needs `sourceLocations.label[0]` to be the source id |
| Verify queue | C7 and lost updates | reconciler only, slower repair |
