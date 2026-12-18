# A central home for artifacts: find, keep and reuse what iHub made

**Date:** 2026-12-17 · **Status:** proposal, not implemented · **Input:** [`panel/`](panel/) ·
**Related:** [Workspace pane](../2026-11-10%20Workspace%20Pane%20for%20Artifacts,%20Files%20and%20Sources.md),
epic #3556 (versions), #3919 (workflow files), #2805 (media gallery), #2318 / #2906 (blob storage),
#2317 / #2404 (compliance), roadmap #4092.

## The problem, in the owner's words

> "I have the feeling artifacts become more and more important and people want to go back, find
> and use them again."

The code confirms it, and shows a second problem the owner did not name: iHub **deletes** the files
people want to go back to.

| Fact | Where |
| --- | --- |
| An artifact belongs to its chat or run and is deleted with it | `docs/artifacts.md` "Lifetime", `server/services/chat/ChatRepository.js` delete cascade |
| Chats are deleted 90 days after their last message, and beyond 200 per user | `docs/chat-persistence.md` (`retentionDays`, `maxChatsPerUser`) |
| A scheduled task keeps its last 20 run chats; older ones go after each run | `docs/scheduled-tasks.md` (`maxRunChatsPerTask`) |
| The only list of artifacts is per chat | `GET /api/chats/:chatId/artifacts`; the Files index in the workspace pane (`ArtifactsPanel.jsx`) |
| Chat history search matches the chat title and app name only | `client/src/features/chat/pages/ChatHistoryPage.jsx:399-405` |
| Keeping a file today means copying it into a project or into another chat | `docs/artifacts.md` "Keeping a file beyond its chat" |
| Workflow deliverables are rendered in the browser and never stored | `docs/artifacts.md` "What has not moved yet", #3919 |
| No metric counts how often people reopen an artifact, or how many expire | `server/telemetry/metrics.js` |

So a daily scheduled report loses its file after 20 days. A person who opens five chats a day
passes the 200-chat cap in about six weeks. Nobody is warned. To find "the offer letter from last
month", a person has to remember which chat made it.

## Decision in one paragraph

Add one personal page, **Files** (German **Dateien**, label to be tested), that lists every file
iHub made for you across all your chats and runs, newest first, with search by name and chat,
filters by kind and app, and a link back to the answer that made it. The list is an **index**:
those files still live and die with their chat, as today, and the page says when one will go.
One new verb, **Keep** (German **Behalten**), copies a file into your own **library**, where it
survives chat retention and chat deletion, under its own quota and its own retention setting. A
click opens the file in the **workspace pane we already ship**, docked next to the list. The
composer gets **From your files…** next to upload, so reuse is one step. Workflow deliverables
must be stored on the server before the page claims to show "all your results".

In short: **index by default, library by choice.**

## How the panel worked

Four experts wrote their positions on their own, from the code, the docs and the issues. The
moderator then compared the reports, ran one discussion round on the points where they differed
(section 3), and merged the four premortems into one (section 8). Each report ends with its own
premortem, questions and expected disagreements. Where a panel report and this README differ,
the README wins: it also carries the fixes from the first review of the concept (kept files
outside their chat, deduplication, quota under concurrency, feed repair, model-tool limits).

| File | Expert | Lens |
| --- | --- | --- |
| [panel/01-product-manager.md](panel/01-product-manager.md) | Senior product manager | Jobs, what counts as an artifact, fit with Projects/Activity/history, scope, metrics, release, compliance |
| [panel/02-ux-researcher.md](panel/02-ux-researcher.md) | Senior UX researcher | Re-finding research, comparable products, personas, cues, the label, a research plan, trust risks |
| [panel/03-ui-designer.md](panel/03-ui-designer.md) | Senior UI designer | Navigation, page, row anatomy, actions, states, entry points, accessibility, components |
| [panel/04-software-engineer.md](panel/04-software-engineer.md) | Senior software engineer | Storage model, cheap listing, authorization, lifetime, producers, API, model tools, telemetry, slices |

---

## 1. Where all four agreed without discussion

1. **A pure index fails the main job.** The files people come back for are the old ones, and the
   retention sweep deletes old chats. A page that shows files and then loses them destroys trust
   faster than having no page (UX section 8, engineer premortem 1).
2. **Everything kept forever fails too.** It breaks the promise that deleting a chat deletes what
   it made, it fills storage without bound, and it buries the five useful files under hundreds of
   drafts. Every report independently named "a graveyard of drafts" as a top failure.
3. **So: an automatic index plus one explicit act, Keep.** All four arrived at the same model
   from different directions: the PM from compliance, the researcher from PIM research (Jones,
   "Keeping Found Things Found": people cannot know at creation what they will need), the
   designer from "one verb is all a page can teach", the engineer from the storage model.
4. **Keep is a copy into a new `kept` scope, not a move.** Moving artifacts to an owner scope
   breaks share allow-lists, project-member reads and the chat delete cascade
   (`services/artifacts/artifactAccess.js`). A copy reuses the path "Copy to project" already uses,
   with the same authorization.
5. **It is personal.** No team libraries, no folders, no tags in the first release. Projects stay
   the place for shared, curated team knowledge. The page offers **Copy to project…**.
6. **No new viewer.** The workspace pane is host-agnostic (`features/workspace/components/WorkspacePane.jsx`);
   the page hosts it. "Open in new tab" keeps using `ArtifactPage` at `/artifacts/:chatId/:artifactId`
   for a file of a chat. A kept file opens in a new tab at `/files?item=<itemId>&view=full`, which
   reads the kept copy, so it still opens after its chat is deleted (`ArtifactPage` reads through
   the chat's API only, `client/src/features/chat/pages/ArtifactPage.jsx`).
7. **Workflow deliverables must be stored server-side (#3919).** iHub 6 moves work into tasks and
   workflows. A page that only holds chat files misses the most valuable outputs.
8. **Versions (#3557) belong before or with the page.** Without lineage, "Edit with AI" writes a new
   file each time, and the list shows "Angebot.md" five times.
9. **Not the word "Library" in the UI** (it is the Prompt Library's label, `sidebar.library`), and
   not "Artefakte" for end users (jargon in German office language).

## 2. What an artifact is, for this page

"A file iHub made for you." An output, not an input.

| Candidate | In the first release? | Why |
| --- | --- | --- |
| Generated documents, code, archives, images, HTML pages (`artifactPolicy.js` kinds) | Yes | The core |
| Scheduled-run outputs | Yes | They are chat artifacts of the run chat; the strongest keep case |
| Sub-agent reports | Yes, under a filter "Show intermediate files" | Stored as chat artifacts (`delegation/childRun.js`); mostly working notes |
| Files an MCP App view saved | Yes | Already chat artifacts with an `origin` |
| Workflow deliverables | Yes, once stored (#3919) | Not stored at all today |
| Uploaded files | **Owner decision** (question 3) | See section 3, point B |
| Cited sources | No | They belong to iFinder or a project; the pane shows them |
| A chat answer | Not as such | Later: "Save answer as document" makes it a Markdown artifact, which can be kept |
| Memory entries | No | Facts about the person, not files |

## 3. The discussion round: where they differed, and how it was settled

### A. Name and route

- PM: "My results" / "Meine Ergebnisse", at the existing `/artifacts` route.
- Researcher: "Dateien / Files" as front-runner, "Artefakte" as control in a tree test.
- Designer: "Files / Dateien" at a new `/files` route; the pane already says "Files".
- Engineer: `/artifacts`, because it is already in `KNOWN_ROUTES`.

**Settled:** working label **Files / Dateien**, because people already meet it in the pane
(`chatFiles.title`) and "Ergebnisse" reads as search results. The tree test (section 7) decides; it
runs before the UI slice. Route **`/files`**: the URL should say what the page says, and adding a
route to `KNOWN_ROUTES` and `client/index.html` is one line each, enforced by a test. `/artifacts`
stays the single-file page. The pane's title "Artifacts" / "Artefakte" (`chatArtifacts.title`)
moves to "Files" in the same change, so the pane and the page use one word. The PM's concern that
"Files" collides with uploads is answered by the tabs in point B.

### B. Uploaded files

- PM: out. The person already has them, and mixing inputs and outputs confuses "made for me".
- Researcher and designer: in, as a second tab (Generated / Uploaded), mirroring the pane, and
  matching ChatGPT's Library, where "uploaded vs generated" is the first filter.
- Engineer: uploads live in `ChatFileRepository` with their own per-user scope (`userFileScope`)
  and quota that evicts originals; they must not be "kept" under the same rules.

**Settled:** the first release lists **generated files only**, with the tab bar already in place
and the Uploaded tab behind the same feature flag for a second release. Uploads need no Keep
(their lifetime is the upload quota, not the chat), so they are a pure listing over an existing
owner scope, a small slice. The owner decides whether it is in the first release (question 3).

### C. Recent first, or Kept first

- Engineer: ship Kept first (a cheap prefix walk on every backend) and Recent second (a new feed
  index and a backfill job, size L).
- PM, researcher, designer: the automatic list is the page. Without it, the page is empty until
  people keep something, and nobody keeps what they cannot see.

**Settled:** both in the **first visible release**, built in the engineer's order. The Kept API
can land first behind the flag; the page does not ship until Recent works. The engineer accepted
this in the discussion: an empty page on day one is premortem reason 1.

### D. Retention of kept files

- PM: an admin setting, default 365 days since last open.
- Engineer: default `0` (until the person deletes it); "since last open" means a write on every
  read, which costs a compare-and-set per view.
- Researcher: whatever the rule, the page shows it.

**Settled as a recommendation, owner decides (question 2):** `artifacts.kept.retentionDays`,
measured from **when the file was kept**, default `0` (until deleted), admin-configurable. Erasure
of a user deletes their kept copies. Data-protection docs say which files outlive their chat and why.
This keeps the default simple and lets a data-protection officer set a limit without code.

### E. Deleting from the page

- Designer: only if the chat card can show a tombstone; otherwise no Delete in version 1.
- Engineer: chat artifacts are immutable and named by the transcript; deleting one out of a chat
  is a new write path into the transcript.

**Settled:** version 1 deletes **kept copies only** (`DELETE /api/artifacts/{id}` on the kept copy). A file that
is not kept goes away with its chat, as today. Deleting one generated file out of a chat is
separate work.

### F. Making Keep happen at all

The designer proposed defaulting to kept after a person has kept five files; the PM proposed
auto-keep per scheduled task. The researcher warned that people do not file.

**Settled:** Keep is offered at the moments of value, not hidden in a menu only:

- on every row of the page and in the pane's ⋯ menu, also inside the chat;
- as an expiry hint on rows within 14 days of deletion: "Goes with its chat by 12 March at the latest · Keep". The date is the age limit; the chat-count
  limits (200 chats, 20 run chats per task) can remove a chat sooner, so the hint never promises a
  date, and a file in a task's oldest kept run chat shows "Goes with the next run · Keep";
- in the delete-chat dialog: "This chat made 3 files. Keep them?" with **Keep all**;
- per scheduled task, "Keep every result" (Should, counted against the quota).

No silent auto-keep after five: a person who did not choose it would not understand why some
files stay.

### G. Workflow deliverables as a release gate

- PM and researcher: gate the release on #3919.
- Engineer: #3919 is a large slice of the run-service work, not of this page.

**Settled:** move storing workflow deliverables into the Q1 "Workflows ready for production" work
(#3772 / #3774), where the run service already creates the `run` scope. The page ships when chats,
scheduled runs and sub-agents are covered. Until workflow files are stored, the page says which
sources it lists, and it is not announced as "all your results". Owner decides (question 4).

### H. The composer entry

The designer ranks **From your files…** in the composer high; the researcher ranked the pane link
higher. **Settled:** both are in the first release. The composer item reuses the "Use in app"
server path, so it is client work only. Drag and drop and paste stay one step.

## 4. The screens

Full wireframes, row anatomy, states and the accessibility plan are in
[panel/03-ui-designer.md](panel/03-ui-designer.md). The summary:

```
┌ sidebar ┬───────────────────────────────────────────────────────────────┐
│ Activity│  Your files                                                   │
│ Apps    │  Files the assistant made for you in chats and runs. Kept     │
│ Sched.  │  files stay when you delete their chat.                       │
│ ▤ Files │  [ Generated ][ Uploaded ]                                    │
│ Projects│  🔍 Search by name or chat…   [App: All ▾]  [☐ Kept only]     │
│ Search  │  (All) (Documents) (Pictures) (Code) (Archives)               │
│         │  TODAY                                                        │
│         │  [DOC] Q3-board-summary.docx              14:32  Kept  ⤓ ⋯   │
│         │        Word · 48 KB                                           │
│         │        Chat "Board prep" · Writer · Answer 3                  │
│         │  [img] logo-variants.png                  11:05        ⤓ ⋯   │
│         │        Picture · 1.2 MB · goes with its chat by 2 Jan · Keep  │
│         │        Scheduled task "Weekly brand check" · run of 17 Dec    │
│         │  [ Load more files ]                                          │
└─────────┴───────────────────────────────────────────────────────────────┘
```

- **Navigation:** a sidebar entry between Scheduled and Projects, icon `document-duplicate`, behind
  a feature flag.
- **List, not grid.** Newest first, grouped Today / Yesterday / Earlier this week / … as in chat
  history. A grid only when Pictures is the only kind chip on. This page absorbs the media gallery
  idea of #2805 instead of a second page.
- **Row:** name (the one link), kind, size, badges as text (**Kept**, **Shared**, later **v3**),
  the source (chat, scheduled task or workflow run, with "Chat deleted" when gone), time. Visible
  actions are only Download and ⋯; ⋯ holds Open chat, Keep, Share, Copy to project, Use in app.
  Share of a kept file shares the kept copy: the share route accepts the kept copy's artifact id
  (today it reads the chat's scope, `server/routes/chatShares.js`), so the link keeps working
  after the chat is gone. Until that source exists, Share is hidden on kept files whose chat is
  deleted.
- **Open** docks the workspace pane next to the list (`/files?item=<id>`); on a phone it is the
  full-screen sheet.
- **Entry points:** "All your files ›" under the chat's Files index; an "N files" chip on finished
  rows of Activity and on scheduled runs, linking to `/files?source=run:<runId>` (one run, not
  the whole task; the removable filter chip still shows the task's name); **From your files…** in
  the composer's attach menu.
- **Every file shows that it is AI-made** and links to its source chat while the chat exists. A
  file found outside its chat loses the context that it was a draft (researcher, trust risks).
- **Accessibility:** WCAG 2.2 AA and BITV as in the designer's section 8: headings per group, tabs
  with arrow keys, `aria-pressed` chips, one debounced live region for result counts, "Load more"
  as a button, F6 to the pane, focus return, 32/44 px targets, tokens only for the iHub 6 look and
  dark mode, German at 390 px.

## 5. How it fits next to what exists

The rule for help pages and empty states:

> **Activity** is work in progress. **Chat history** is conversations. **Files** are results.
> **Projects** are shared team knowledge.

| Place | Relation to Files |
| --- | --- |
| Activity (`/activity`, iHub 6 run service) | A finished run with outputs gets an "N files" chip that opens Files filtered to that run. Activity lists no files itself |
| Scheduled (`/scheduled`, #3783) | Same chip per run. "Keep every result" is a task setting |
| Chat history | Each file links to its chat. Chat search (#2315) stays separate |
| Projects | **Copy to project…** hands a file to a team. Files is never shared with groups |
| Workspace pane | Same viewer and actions; the pane's Files index links to the page |
| Versions (epic #3556) | One row per lineage, showing the latest version; Keep pins a version |
| Memory | No relation |
| Model | Later: tools to find and read the person's kept files (section 6, slice 8) |

## 6. Architecture

Details, ADR and data model: [panel/04-software-engineer.md](panel/04-software-engineer.md).

### Storage

```
artifacts/            chat__<chatId>__<id>, run__<runId>__<id>   (as today)
                      kept__<ownerScope>__<id>                   (new scope: kept copies)
kept-artifacts/       <ownerScope>__<invTime><rand>              (new: one per kept copy, mutable)
artifact-feed/        <ownerScope>__<invTime><rand>              (new: one per produced artifact)
```

- `ownerScope` is `u` plus 32 hex of `sha256(userId)`, as `userFileScope` in
  `ChatFileRepository.js` does, because user ids are e-mail addresses or OIDC subjects.
- An inverted time in the key makes a prefix walk return newest first on the filesystem, on S3
  (`ListObjectsV2`) and on PostgreSQL. The store cursor is the API cursor. No in-memory sort, no
  scan of all chats.
- **Kept** (`kept-artifacts` + `kept` scope): the copy is made with the existing
  `readChatArtifact` authorization, so it works from one's own chat, as a project member, and
  through a share. Keeping the same source artifact twice returns the existing item. Identical
  bytes from different sources stay **separate items**, each with its own source and lineage;
  only the payload is shared, by a per-owner `sha256` reference, so dedupe saves bytes without
  losing a source link.
- **Recent** (`artifact-feed`): `ArtifactRepository.put` gains an `ownerId` option and writes a
  small feed entry. The feed is **never the authority**: each listed entry is checked against its
  artifact and its scope's authorization, the same rule the existing owner index follows
  (`server/storage/DocumentStore.js:84-93`).
- **Feed write order and repair.** The artifact document is written first, then its feed entry.
  A listing prunes an entry only when its artifact document is missing **and** the entry is older
  than a grace period (5 minutes), so a save that is still in progress is never pruned. A crash
  between the two writes leaves an artifact without an entry; the backfill job also runs as a
  daily reconciliation over the last days' artifacts and writes the missing entries
  (`ihub.artifacts.feed.repairs` {`reason`: dangling, missing_entry}).
- Only create-only writes, compare-and-set on single documents, prefix listing and the blob facet
  are used. That works for the filesystem today, S3 and PostgreSQL later (#2318, #2906), and
  several instances (#2313).

### Authorization and lifetime

| | Kept items | Recent |
| --- | --- | --- |
| Owner | Read, rename, delete | Read own scopes |
| Project member, share recipient | May keep a copy of what they can read | Not listed |
| Admin | No bypass; totals only | No |
| Anonymous, guest, service principal | No kept copies | No |

Every refusal is `404`. A chat delete removes its artifacts and their feed entries, never kept
copies. User deletion gets a `kept-artifacts` step in `server/services/userDeletion.js` and rows in
`server/tests/namespaceErasure.table.js`. Quota per user: `maxUserBytes` (500 MB) and `maxItems`
(2,000), both guesses to check against the largest customer; over the limit, Keep answers `413`
with `code: "quota-exceeded"` and nothing is deleted silently. The quota is enforced through
one usage document per owner: a keep reserves its bytes and one item with a compare-and-set on
that document before it writes, and releases them if the write fails. Concurrent keeps therefore
cannot overshoot the limit; a reservation left by a crash is corrected by the daily
reconciliation. This holds only as far as the store's conditional write holds. On the filesystem
provider the etag check runs under a lease whose final write is not fenced, so a writer that
stalls past a lease takeover can overwrite a newer reservation. The build either adds a fencing
token to that write (a storage change worth making for every compare-and-set user, not only this
one) or accepts that rare case, which the daily reconciliation then reports and corrects.

### API (follows `docs/api-guidelines.md`)

One resource for every artifact, whatever produced it or keeps it: `/api/artifacts`. A kept copy
is an artifact in the `kept` scope, not a separate kind of thing, so it needs no noun of its own
and no container such as a "library" (there is one personal shelf per person, and it holds only
artifacts).

| Method and path | Purpose |
| --- | --- |
| `GET /api/artifacts?limit&cursor&kept&kind&appId&source&q` | Every artifact the caller's chats and runs produced, plus their kept copies, newest first, `{ items, nextCursor }`. `kept=true` lists kept copies only (newest kept first) |
| `GET /api/artifacts/{artifactId}` / `…/content` | Metadata / bytes of one artifact, in any scope the caller may read |
| `POST /api/artifacts/{artifactId}/_keep` | Keep: creates the kept copy, `201` + `Location: /api/artifacts/{keptId}`; keeping the same artifact again returns the existing copy with `200` |
| `PATCH /api/artifacts/{artifactId}` | Rename (`If-Match`); kept copies only, anything else `400` with `code: "artifact-immutable"` |
| `DELETE /api/artifacts/{artifactId}` | Delete a kept copy, `204`; an artifact of a chat or run answers `404` (it goes with its scope) |
| `POST /api/artifacts/_zip` | Several artifacts as one ZIP, any scopes the caller may read |
| `GET /api/admin/artifacts/kept-usage` | Totals only |

**The id is opaque and names its scope.** Today an artifact is addressable only under its chat
(`/api/chats/:chatId/artifacts/:id`), and its storage id is unique only together with the scope.
The API therefore hands out a server-minted id that encodes scope type, scope id and artifact id
(base64url, versioned prefix). The route decodes it, authorizes **that scope** exactly as today
(the chat, the run, the share, or the owner of a kept copy) and only then reads. A malformed or
foreign id answers `404`, like every other refusal. No lookup index is needed, and later
producers (workflow runs, sub-agents) become addressable the same way. The chat- and
share-scoped routes stay unchanged.

**Every item says whether it is kept.** An item carries `kept: true|false`; an artifact that has
a kept copy carries `keptAs: { id }`. The page, the pane and the chat card read these fields and
never guess.

"Use in app" (`POST /api/chats/{chatId}/files`) and "Copy to project"
(`POST /api/projects/{projectId}/items/_import`) gain one source shape, `{ artifactId }`, next to
the existing `chat-artifact` shapes; no new actions.

### Producers

Chat turns, MCP App saves, sub-agent reports and scheduled runs only pass `ownerId`. Background
chat runs on the run service (#3777) are chat-scope, so they need nothing more. Workflow
deliverables are stored in the `run` scope with the execution's owner as part of #3919. The legacy
`contents/data/agent-artifacts/` tree is retired with #3919, not imported.

### Model access (later slice)

`kept_artifacts_search` and `kept_artifacts_read`, off unless an app enables them, for the owner's `user`
principal only, refused once a run is tainted (`server/services/run/chatTaint.js`), output wrapped as
untrusted content. Reading a file kept from a share taints the run.

The refusal has a limit, and the build must not claim more: text read **before** the run was
tainted stays in the model's context, and today an attended run can carry it out through any
outbound read tool the person approves (such as `read_url`). So before an app can enable these
tools, the run and tool-dispatch layer must treat "has read a kept file" like taint for
outbound calls: every later call that can send data out needs the person's approval, also for the
app's owner, and unattended runs get no kept-file tools at all. That is a precondition of slice 8,
with a security review.

### Observability

Counters and histograms in `server/telemetry/metrics.js`, closed label sets only, no names, ids,
queries or users: `ihub.artifacts.expired` {`reason`: chat_age, chat_cap, run_cap, chat_deleted;
`opened_recently`: yes, no}, where `opened_recently` comes from a last-opened day per artifact
(slice 0: a tiny `artifact-opens` document keyed like the artifact, written by the bytes route at
most once a day and deleted with the artifact; slice 4 moves it onto the feed entry),
`ihub.artifacts.kept.operations` {`operation`, `outcome`, `artifact.kind`},
`ihub.artifacts.kept.duration`, `ihub.artifacts.kept.size` (`By`),
`ihub.artifacts.feed.repairs` {`reason`}, `ihub.artifacts.unowned` {`producer`}, and a reopen
counter bucketed by artifact age (`<1d`, `1–7d`, `8–30d`, `>30d`). Keep and delete write audit
entries. New labels go into `ALLOWED_METRIC_LABELS` and `docs/telemetry.md`.

### Configuration

Migration `V{next}__add_kept_artifact_settings.js` adds `artifacts.kept`
(`enabled`, `maxUserBytes`, `maxItems`, `retentionDays`) and the same block in
`server/defaults/config/platform.json`. Kept starts empty. The Recent backfill over existing
artifacts runs as a background job with a marker, not as a migration, because migrations block
startup.

## 7. Plan

### Before building: measure and test (two weeks, in parallel with slice 1)

- **Slice 0, counts only:** the last-opened day per artifact (`artifact-opens`, above),
  `ihub.artifacts.expired` and the reopen counter by age bucket. This is
  the baseline: how many files expire that were opened in their last 30 days, and how often
  people come back to old files today.
- **Interviews** with 8–10 users (bid, legal, HR, sales) and 2 admins, the guide in
  [panel/02-ux-researcher.md](panel/02-ux-researcher.md) section 7.2.
- **Tree test** of the label (Files, My files, Results, Library, Artefakte as control) and a
  **first-click test** on the page mock. Agreed success criteria: 75% direct success for "find
  last week's file", 15% or less first clicks on Projects for a "my file" task.

### Slices

| # | Slice | Size | Visible |
| --- | --- | --- | --- |
| 0 | Baseline metrics (expired, reopen by age) | S | No |
| 1 | Lineage fields agreed and added to `ArtifactRepository` (#3557) | S | No |
| 2 | `ownerId` on `put`; all producers pass it; `unowned` metric | M | No |
| 3 | `kept` scope, `kept-artifacts`, `/api/artifacts` with opaque ids, `_keep`, quota, erasure step, migration, docs | L | API |
| 4 | `artifact-feed` behind `GET /api/artifacts`, repair on read, backfill job | L | API |
| 5 | `/files` page, Keep everywhere, expiry hint, delete-chat dialog, pane title, walkthrough, en/de, release note | M | **Yes: first release** |
| 6 | `{ artifactId }` source for Use in app and Copy to project; composer **From your files…** | S | Yes |
| 7 | "N files" chips on Activity and Scheduled; "Keep every result" per task | S | Yes |
| 8 | `kept_artifacts_search` / `kept_artifacts_read` with taint rules | M | Yes |
| 9 | Uploaded tab | S | Yes |
| — | Workflow deliverables stored in `run` scope (#3919), in the iHub 6 run-service work | L | Yes |
| later | Content search through the corpus worker, only if zero-result searches stay high | L | Yes |

Slices 0–7 are the first release. Each slice is additive on the API and deployable alone.

### Release framing against roadmap #4092

| When | Item |
| --- | --- |
| Q1 2027 | Slice 0 and the research; workflow deliverables stored, inside "Workflows ready for production" |
| Q2 2027 | **"Find and keep what iHub made for you"**: slices 1–7, with or right after versions (#3556) |
| On request | Model tools, Uploaded tab, image grid actions from #2805, content search |

Customer message: "Everything iHub made for you is in one place, and the files you keep stay."

### Success after three months

| Question | Target |
| --- | --- |
| Is it used? | Weekly visitors at 30% or more of weekly active chat users |
| Do people keep? | 3–10% of new files kept; under 1% means Keep is not understood |
| Do they reuse from it? | 25% or more of reuse actions start on the page |
| Did we stop losing wanted files? | Expired files that were opened in their last 30 days fall by half |
| Does search work? | Zero-result searches under 25% |

## 8. Premortem (merged)

It is March 2028. The Files page shipped in Q2 2027 and is counted a failure. These are the
reasons the four reports gave, merged and ranked by how many experts named them and how hard they
would be to recover from.

| # | Why it failed | Named by | Early warning | Mitigation in this plan |
| --- | --- | --- | --- | --- |
| 1 | **Files vanished and trust collapsed.** People thought a file was "in Files", the sweep deleted its chat, and the file went with it | PM, UX, UI, Eng | "Where is my file" tickets; `expired` with recent opens unchanged after launch | Expiry hint on rows; Keep in the delete-chat dialog; the page header says kept files stay and others follow their chat; baseline metric before launch |
| 2 | **A graveyard of drafts.** Hundreds of near-copies, ZIPs and sub-agent notes buried the five files that mattered | PM, UX, UI | Median list over 200 rows; many page views, few opens; "Kept only" under 10% use | Lineage before the page (slice 1), one row per document; intermediate files hidden by default; "Kept only" filter |
| 3 | **The best outputs were missing.** iHub 6 moved work into workflows, and their files were never stored | PM, UX, UI, Eng | Almost all feed entries are `chat` scope; zero-result searches right after a workflow run | Store workflow deliverables in the run-service work (#3919); the page names its sources until then |
| 4 | **Nobody kept anything.** Keep was a menu item that people did not understand | PM, UI | Keep rate under 1% after two months | Keep at the moments of value (section 3F); a one-line explanation on the page; tree test of the words before building |
| 5 | **It became a fourth place.** Users mixed it up with Projects, Activity, the Prompt Library or the company DMS, and asked for folders and group sharing | PM, UX, UI | Folder requests; first clicks on Projects in the tree test; Copy-to-project use unchanged | One rule of thumb in the UI and help; no folders or tags; Copy to project as the way to share; the label tested |
| 6 | **Data-protection officers switched it off.** Kept files escaped chat retention | PM, Eng | Admins disabling Keep in pilots | Own retention setting, erasure step, audit entries, quota, data-protection doc before release |
| 7 | **Storage grew without bound.** Every keep is a copy | Eng | `kept.size` growing faster than users | Quota with a per-owner reservation from day one, shared payloads for identical bytes, admin usage totals |
| 8 | **The index drifted.** A producer forgot `ownerId`, crashes left dangling feed entries, and lists were wrong or slow | Eng, PM | `unowned` or `feed.repairs` above zero for a week; p95 list latency over 1 s | Repair on read, a rebuild job, a conformance test per producer, prefix walks only |
| 9 | **The model tool leaked a file.** Injected content made the model read and send a private kept file | Eng | A security finding; tool calls in tainted runs | Tools come late, off by default, owner-only, audited; after a kept-file read every outbound call needs approval, and unattended runs get no kept-file tools |
| 10 | **Two places, two truths.** The chat card, the pane and the page disagreed about Kept or the version | UI, Eng | Walkthrough screens with different badges for one file | One server field and one client hook for Kept; lineage fields agreed once (slice 1) |

Two lower risks the panel kept on watch: **search found nothing** because people remember the
customer name inside the document, not the file name (mitigation: search the chat title with the
file name; content search as a later slice), and **AI drafts were taken as approved** once found
outside their chat (mitigation: an "AI-generated" marker and the source link on every row).

## 9. Questions for the owner

1. **Index by default, library by choice.** Do you accept that only files a person keeps outlive
   their chat, and that everything else keeps today's lifetime?
2. **Retention of kept files.** Recommended: kept until the person deletes them by default, with
   an admin setting for a maximum age. Or should a limit be on by default (the PM proposed 365
   days)?
3. **Uploaded files.** Generated files only in the first release (recommended), or the Uploaded tab
   from the start?
4. **Workflow deliverables (#3919).** Do you move storing them into the Q1 workflows work, so the
   page can say "all your results" at launch? And should this page go onto the customer roadmap as
   a Q2 2027 item next to #3556?

## 10. Not in this concept

Team or group libraries, folders and tags, editing files on the page, deleting a single generated
file out of a chat, admins browsing a person's files (belongs to #2317 with audit), importing the
legacy agent-artifacts tree, and chat search (#2315).
