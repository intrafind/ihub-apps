# Artifact library: Software Engineer

> **Status:** written independently, before the panel's discussion round and the first review. Where this report and the [README](../README.md) differ, the README wins (for example on the feed write order, deduplication, quota reservation, run filters and kept-file sharing).

Panel report, 2026-12-17. Paths are relative to the repository root. I did not read the other
panel reports.

## Summary

I would not move artifacts out of their scopes, and I would not ship an index alone. An index
over chat-scoped artifacts shows files that still die with their chat. Chats are deleted after
90 days or beyond 200 per user (`docs/chat-persistence.md`, Retention). So "go back and find it"
fails exactly when people need it. I propose two layers. **Kept** is a new `library` scope. A
"Keep" action copies an artifact into it, owned by the user, with its own lifetime and quota. It
reuses the copy path that "Copy to project" already uses. **Recent** is a per-owner feed index
over the existing chat and run scopes. It is an index, never the authority, and it is repaired
on read. Kept ships first because it is cheap on every storage backend: it is a plain prefix
walk. Recent ships second because it needs a new index and a backfill. Model access, workflow
outputs and full-text search come after that, in separate slices.

## What the code gives us today

| Fact | Where |
| --- | --- |
| One store, key `<scopeType>__<scopeId>__<artifactId>`, closed scope set `chat`, `run` | `server/services/artifacts/ArtifactRepository.js:97`, `:136` |
| Write-once metadata document plus raw blob; no owner, no lineage | `ArtifactRepository.js:284-342` |
| "My things" is an index read via `list(ns, { ownerId })`; the index is never the authority | `server/storage/DocumentStore.js:84-93`, filesystem `.owners/` markers (`FilesystemDocumentStore.js:10`) |
| Prefix listing reads one partition per scope on the filesystem | `server/storage/namespaces.js:488` (`KEY_PREFIX_SEGMENTS`), `prefixIndex.js` |
| Chat delete empties the artifact scope by prefix | `server/services/chat/ChatRepository.js:2179` |
| Copy-out is already authorized: own chat, project member, or a share's allow-list; 404 otherwise | `server/services/artifacts/artifactAccess.js:72-118` |
| A hashed owner scope exists for files | `userFileScope`, `server/services/chatFiles/ChatFileRepository.js:111` |
| Every runtime namespace must name its erasure step | `server/tests/namespaceErasure.table.js:64`, `server/services/userDeletion.js:40` |
| Scheduled runs become chats; sub-agent reports are chat artifacts | `docs/scheduled-tasks.md:17`, `server/services/delegation/childRun.js:296` |

## Decision 1: index, move, or a `library` scope

| Option | Verdict |
| --- | --- |
| A. Owner index over scoped artifacts only | Cheap, automatic. But the item vanishes with its chat, and project or share sources are invisible. Users lose trust the first time retention runs. Kept as the "Recent" layer, not as the library. |
| B. Move artifacts to an owner scope | Rejected. It breaks share allow-lists (`artifactAccess.js:91`), project-member reads, the chat delete cascade and the transcript descriptors. Sub-agent and workflow output has no single owner. It needs a data migration of every artifact. |
| C. New `library` scope, filled by an explicit "Keep" copy | Chosen. Same store, same blob facet, same kinds and media-type policy. Lifetime and authorization become the owner's. The scope model stays intact. |

The copy costs bytes. Two mitigations: a per-user quota, and a dedupe on `sha256` within one
owner's library (keeping the same bytes twice returns the existing item).

### ADR-A1: Kept artifacts live in a `library` scope; the chat stays the authority for the rest

- **Status:** proposed, 2026-12-17.
- **Context:** artifacts follow their chat's lifetime; chats are swept by age and count.
- **Decision:** add `library` to `ARTIFACT_SCOPES`; payloads keep using `ArtifactRepository`.
  Mutable user metadata lives in a separate `library-items` namespace. Recent is a feed index.
- **Consequences:** plus: chat, share and project authorization unchanged; works on any provider
  with prefix listing. Minus: duplicate bytes; two lists to explain.
- **Alternatives:** A and B above; a project per user ("My files") — rejected, because projects
  pay for text extraction and indexing on every item and are shared workspaces by design.

## Decision 2: how listing stays cheap

```mermaid
flowchart LR
  subgraph Producers
    CT[Chat turn / MCP app save / sub-agent]
    WF[Workflow run, later #3919]
  end
  subgraph Store["storage provider"]
    ART[(artifacts ns<br/>chat__, run__, library__ keys<br/>+ blobs)]
    FEED[(artifact-feed ns<br/>ownerScope__invTime keys)]
    LIB[(library-items ns<br/>ownerScope__itemId keys)]
  end
  CT -->|put + ownerId| ART
  WF -->|put + ownerId| ART
  ART -->|feed entry on put| FEED
  API1[GET /api/artifacts<br/>Recent] -->|prefix walk, verify each| FEED
  API1 -.->|authorize scope| ART
  KEEP[POST /api/library-items] -->|readChatArtifact| ART
  KEEP -->|put scope library| ART
  KEEP --> LIB
  API2[GET /api/library-items] -->|prefix walk| LIB
  TOOLS[library_search / library_read] --> API2
```

**Kept** is a prefix walk on `library-items` with prefix `<ownerScope>__`. The owner scope is
`u` plus 32 hex of `sha256(userId)`, as `userFileScope` does, because user ids are e-mail
addresses and OIDC subjects. Item ids start with an inverted, zero-padded base-36 timestamp
followed by 16 random hex characters. Key order is then newest-first on every backend:
filesystem sort, S3 `ListObjectsV2`, PostgreSQL `ORDER BY key COLLATE "C"`. The store's own
cursor becomes the API cursor. Key length is 60, under the 100-character cap (`pathSecurity.js:51`).

**Recent** cannot be a prefix walk over `artifacts`: the owner is not in the key. The owner index
(`list({ ownerId })`) would work, but it is ordered by key, not by time. A page would read every
document the owner has and sort in memory. I propose an `artifact-feed` namespace instead: one
tiny document per artifact, key `<ownerScope>__<invTime><rand8>`, body `{ scope, artifactId,
kind, name, mimeType, bytes, createdAt }`. It is written before the artifact document, and the
artifact document records its `feedKey`. `_delete` removes the feed entry after the document.
The listing verifies each entry against the artifact document and prunes dangling ones. That is
the same rule the owner index follows (`DocumentStore.js:86-92`).

**Search** in v1 is metadata only (name, kind, tags, app, date), filtered in memory over at most
2,000 kept items. Full-text could later reuse the corpus worker
(`server/services/knowledge/searchPool.js`) with the owner scope as corpus key, if needed.

**Multi-instance (#2313) and S3/PostgreSQL (#2318, #2906):** the design uses only create-only
writes, compare-and-set on the item document, prefix listing and the blob facet. No in-process
cache is the authority. The quota is a soft check (sum of the item documents at keep time). Two
concurrent keeps can overshoot by one item, which I accept.

## Data model sketch

```js
// library-items/<ownerScope>__<itemId>   ownerId: <userId>, mutable, CAS by etag
{
  version: 1,
  ownerScope: 'u3f9…',
  name: 'Angebot Müller.md',          // user-editable
  tags: ['offer'], note: '',          // user-editable, length-capped
  kind: 'document', mimeType: 'text/markdown',
  bytes: 18234, sha256: '…',
  versions: [                         // one entry in v1; lineage-ready (#3557)
    { artifactId: '<itemId>-1', keptAt: '…', lineageId: null, sourceVersion: null }
  ],
  source: { type: 'chat', chatId: '…', appId: 'writer', artifactId: '…', runId: '…' },
        // or { type: 'share', shareId, artifactId } | { type: 'run', runId, artifactId }
  tainted: false,                     // copied from chat taint or a share (see Decision 7)
  createdAt: '…', updatedAt: '…'
}

// artifacts/library__<ownerScope>__<artifactId>   immutable, as today, plus:
{ ..., ownerId: '<userId>' }          // also as the envelope owner, for erasure

// artifact-feed/<ownerScope>__<invTime><rand8>   ownerId: <owner>, create-only
{ scope: { type: 'chat', id: '…' }, artifactId, kind, name, mimeType, bytes, createdAt }
```

`ArtifactRepository.put` gains an `ownerId` option. It is written into the document envelope
(owner index) and drives the feed entry. Missing `ownerId` on a chat or run scope is counted
(`ihub.artifacts.unowned`), not refused, so a forgotten producer costs a feed entry, not a file.

## Decision 3: authorization

| Caller | Kept items | Recent feed |
| --- | --- | --- |
| Owner | Read, rename, tag, delete | Read, filtered to own scopes |
| Project member | Nothing of another's library; may keep a copy of a project chat's artifact (existing `authorizeChat` read) | Not listed; the feed is filed under the chat owner |
| Share recipient | May keep a copy of an artifact the share names (existing allow-list) | No |
| Admin | No bypass in v1; aggregate usage only | No |
| Anonymous, guest, service, API client | No library (anonymous principals share an id) | No |

Every refusal is `404 NOT_FOUND`, never 403, as for chats (`chatAccess.js`). Item ids are
server-minted and never capabilities. The Recent listing authorizes each entry's scope before it
is returned, so a chat that moved to someone else's project, or was deleted, drops out.

## Decision 4: lifetime, deletion, quota

- **Chat deleted:** chat-scope artifacts and their feed entries go, as today. Kept items stay.
  They are copies, as project copies already are (`artifactAccess.js:21-22`).
- **User deleted:** a new `library` step of kind `content` in `userDeletion.js`. It deletes the
  `library-items` filed under the user's ids and empties `library__<ownerScope>__` in
  `artifacts`. The `artifact-feed` goes in the `chats` step, by owner index. Both namespaces get
  rows in `namespaceErasure.table.js`, or the test fails.
- **Quota:** `platform.artifacts.library.maxUserBytes` (default 500 MB, my guess) and `maxItems`
  (default 2,000). Over the limit, keep answers `413` with `code: "quota-exceeded"`. Separate
  from the chat-file user quota, because uploads evict originals and kept items must never be
  evicted silently.
- **Age sweep:** `retentionDays`, default `0` (kept until deleted). Legal hold and compliance
  belong to #2317 and #2404, not to this design.

## Decision 5: producers

| Producer | Today | In this design |
| --- | --- | --- |
| Chat turn, generated files, MCP app save | `chat` scope | Pass `ownerId` = chat owner → feed; Keep works now |
| Sub-agent report | `chat` scope of parent (`childRun.js:296`) | Same |
| Scheduled run | Becomes a chat | Same |
| Background run in a chat (#3777) | `chat` scope | Same; nothing extra |
| Headless run (MCP gateway, A2A) | Returned to the caller | Out of scope: the caller owns it |
| Workflow deliverable | Rendered in the browser, never stored | Store server-side in `run` scope with the execution owner (#3919), then feed and Keep follow |
| Legacy `agent-artifacts/` tree | No read route | Do not import into the library. Retire with #3919 |

**Lineage (#3557):** the panel must fix the lineage fields once, in `ArtifactRepository`
(`lineageId`, `parentId`, `version`), before the library ships. A library item is one lineage.
Keeping v2 of an already-kept lineage appends to `versions` instead of creating a second item.
Kept items pin a version, like the pinned shares of #3561. A later "Newer version available"
hint reads the source lineage while the source exists.

## Decision 6: REST API

Per `docs/api-guidelines.md`: plural kebab nouns, `_action` segments, `{ items, nextCursor }`,
problem+json errors thrown as `ServiceError`.

| Method and path | Purpose | Success |
| --- | --- | --- |
| `GET /api/library-items?limit&cursor&kind&tag&q&appId` | Kept items, newest kept first; `limit` default 50, max 200 | `200 { items, nextCursor }` |
| `POST /api/library-items` | Keep. Body `{ source: { chatId, artifactId } \| { shareId, artifactId } \| { runId, artifactId } }`. Same bytes already kept returns the existing item | `201` + `Location`, or `200` |
| `GET /api/library-items/{itemId}` | Metadata | `200` |
| `GET /api/library-items/{itemId}/content?version&download` | Bytes, `private, immutable` | `200` |
| `PATCH /api/library-items/{itemId}` | `name`, `tags`, `note`; `If-Match` etag | `200` |
| `DELETE /api/library-items/{itemId}` | Remove item and payloads | `204` |
| `POST /api/library-items/_zip` | Several items as one ZIP, same limits as chat ZIPs | `200` |
| `GET /api/artifacts?limit&cursor&kind&scopeType` | Recent: what the caller's chats and runs produced. Each item links to its existing scope route for bytes | `200 { items, nextCursor }` |
| `GET /api/admin/artifacts/library-usage` | Totals only: items, bytes, users near quota (counts) | `200` |

"Use in app" and "Copy to project" do not get new actions. Their existing endpoints gain a
`library-item` source type (`POST /api/chats/{chatId}/files`, `POST /api/projects/{projectId}/items/_import`).
On the client, `/artifacts` is already in `KNOWN_ROUTES` (`client/src/utils/runtimeBasePath.js:39`),
so a library index at `/artifacts` needs no new route entry. An item page must not use two path
segments: `/artifacts/:chatId/:artifactId` would match it.

## Decision 7: model access

Two read-only tools, off unless the app enables them:

- `library_search({ q, kind, limit })` returns ids, names, kinds and dates, at most 20.
- `library_read({ itemId })` returns text as `chat_artifacts_read` does
  (`services/documents/files/fileTools.js:100-140`), with the same byte caps.

Rules: the run's principal must be a `user` principal and the owner. Both tools are refused in a
tainted run (`server/services/run/chatTaint.js`), so injected content cannot search the library
and carry it out. Reading an item marked `tainted` taints the run. Names, tags and text are
returned inside the untrusted-content wrapper. The tool display comes from
`server/utils/toolDisplay.js`, not from the client.

## Decision 8: observability

| Signal | Kind | Labels (closed sets) |
| --- | --- | --- |
| `ihub.artifacts.library.operations` | counter | `operation` (keep, read, list, update, delete, search), `outcome` (ok, not_found, quota, error), `artifact.kind` |
| `ihub.artifacts.library.duration` | histogram, `s` | `operation` |
| `ihub.artifacts.library.size` | up-down counter, `By` | `artifact.kind` |
| `ihub.artifacts.feed.repairs` | counter | `reason` (dangling, missing_owner) |
| `ihub.artifacts.unowned` | counter | `producer` (chat, mcp_app, subagent, workflow) |

Spans: `artifact_library keep` and `artifact_library list` through `server/telemetry/` helpers,
ended in `finally`, `error.type` only. Library tools are covered by the agent loop's
`execute_tool` spans. No names, tags, queries, ids or user ids on any span, metric or log line.
Keep and delete write an audit entry. User erasure reuses `recordUserCleanup`. New labels go
into `ALLOWED_METRIC_LABELS` and `docs/telemetry.md`.

## Decision 9: migration and slices

- **Config migration** `V282__add_artifact_library_settings.js`: adds `artifacts.library`
  (`enabled: true`, `maxUserBytes`, `maxItems`, `retentionDays: 0`) and the same block in
  `server/defaults/config/platform.json`.
- **No data migration for Kept.** It starts empty.
- **Recent backfill** is a background job with a marker in `runtime-imports`, not a migration.
  It walks `artifacts`, resolves each chat's owner and writes feed entries. Migrations block
  startup and are frozen by checksum; a walk over every artifact should not run there.

| # | Slice | Size | Visible |
| --- | --- | --- | --- |
| 1 | Lineage fields agreed and added to `ArtifactRepository` (with #3557) | S | No |
| 2 | `ownerId` on `put`, producers pass it, `unowned` metric | M | No |
| 3 | `library` scope, `library-items` namespace, API, quota, erasure step, V282, docs | L | API |
| 4 | Keep button in the viewer and Files index; `/artifacts` library page; walkthrough | M | Yes |
| 5 | `library-item` source for Use in app and Copy to project | S | Yes |
| 6 | `artifact-feed`, `GET /api/artifacts`, repair-on-read, backfill job | L | Yes |
| 7 | `library_search` / `library_read` with taint rules | M | Yes |
| 8 | Workflow deliverables stored in `run` scope (#3919) | L | Yes |
| 9 | Full-text search through the corpus worker, only if needed | L | Yes |

Slices 1 to 5 are one release. Each slice is deployable alone and additive on the API.

## My premortem

It is March 2028 and the library failed.

1. **Users trusted Recent and lost files.** Retention removed chats, and their files went too.
   Warning: support tickets about "vanished" files; feed repairs spike after the daily sweep.
   Mitigation: Recent shows "goes with its chat"; offer Keep before a chat expires.
2. **Storage grew without bound.** Every keep is a copy, and nothing is ever swept. Warning:
   `ihub.artifacts.library.size` grows faster than users. Mitigation: quota from day one,
   `sha256` dedupe, admin usage page.
3. **The feed drifted.** Producers forgot `ownerId`, crashes left dangling entries. Warning:
   `unowned` and `feed.repairs` above zero for a week. Mitigation: repair on read, a rebuild job,
   a conformance test per producer.
4. **The library stayed half empty.** Workflow outputs were never stored (#3919), and iHub 6 users
   work mostly in tasks and workflows. Warning: almost all feed entries are `chat` scope.
   Mitigation: plan slice 8 together with the run service work.
5. **The model tool became a leak.** An injected page made the model read and send a private
   file. Warning: a security review finding; tool calls in tainted runs. Mitigation: refuse in
   tainted runs, attended-only at first, audit entries.
6. **Two version models.** Lineage (#3557) and library versions were built apart and disagreed.
   Warning: two PRs that both add `version` fields. Mitigation: slice 1 before slice 3.

## Questions for the owner

1. Ship Recent (automatic, cross-chat) at all, or only Kept? Recent doubles the engineering cost.
2. Should admins read a user's library, as they can read chats today, or is it private?
3. What default quota per user is acceptable for your largest customer's storage?
4. May kept items outlive chat retention with no age limit, given #2317 and #2404?

## Where I expect to disagree with the others

- Product or UX may want everything kept automatically. I oppose implicit permanent retention:
  cost, compliance, and a library full of noise.
- Some may want the library inside Projects. Projects are shared, indexed knowledge; a personal
  shelf should not pay for extraction or invite members.
- UX may want full-text search on day one. I want metadata search first and evidence of need.
- UI may want a new `/library` route. `/artifacts` is already a known route and avoids touching
  `KNOWN_ROUTES` and `index.html`.
