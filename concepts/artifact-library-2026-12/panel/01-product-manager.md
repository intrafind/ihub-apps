# Panel: Product manager — a central home for artifacts

> **Status:** written independently, before the panel's discussion round and the first review. Where this report and the [README](../README.md) differ, the README wins (for example on the feed write order, deduplication, quota reservation, run filters and kept-file sharing).

Lens: who needs it, for which jobs, what counts as an artifact, how it fits next to Projects, chat
history, Activity and memory, scope, metrics, release framing and compliance.

## Summary of my position

Build **one personal page that lists every file iHub made for you**, across all your chats and
runs, and let you **keep** a file so it outlives its chat. Most of the page is an index: an
artifact stays owned by its chat or run and dies with it, as today. A file you keep becomes a
first-class item that you own; it survives chat retention, the chat cap and chat deletion. So my
answer to the big question is "both, on purpose": index by default, library by choice. A pure
index fails the core job, because iHub deletes chats on a schedule: after 90 days, past 200
chats, and after 20 runs of a scheduled task. A pure library (everything outlives its chat) breaks
the data-protection promise that deleting a chat deletes what it made, and it buries users in
drafts. The page is personal. Teams keep sharing through Projects and share links. Workflow
deliverables must be stored first (#3919), or the page misses the most valuable outputs. Target
Q2 2027, next to versioned documents (#3556), because versions are what keep the page tidy.

## 1. The problem, with evidence

Users lose files they made, and they cannot find files they still have.

**They lose them.** An artifact lives and dies with its scope (`docs/artifacts.md` "Lifetime",
`server/services/artifacts/ArtifactRepository.js:10-15`). The chat delete cascade empties it
(`server/services/chat/ChatRepository.js:2179`). Chats are deleted automatically:

| Rule | Default | Source |
|---|---|---|
| Chat age | 90 days after the last message | `docs/chat-persistence.md:87` |
| Chats per user | 200, oldest deleted | `docs/chat-persistence.md:88` |
| Run chats per scheduled task | 20, oldest deleted after each run | `docs/scheduled-tasks.md:113` |
| Message cap / history rewrite | drops the artifacts those messages named | `docs/artifacts.md` "Lifetime" |

A daily scheduled report therefore loses its file after 20 days. A busy user who opens five chats
a day passes the 200-chat cap in about six weeks. Nobody is warned. Today the only escape is a
copy: "Copy to project" or "Use in app" (`docs/artifacts.md` "Keeping a file beyond its chat").
Copy to project is offered only when user projects are on (`docs/projects.md:324`), and it turns a
personal output into team knowledge, which is not what most people want.

**They cannot find them.** The only list is per chat: the Files index in the workspace pane
(`client/src/features/chat/components/ArtifactsPanel.jsx`) and `GET /api/chats/:chatId/artifacts`.
To find "the offer letter from last month" a user must remember which chat made it. Chat search
(#2315) is not on the roadmap. Issue #2805 reports the same pain for images: "where is the picture
I made last week".

**Some are never stored.** Workflow deliverables are rendered in the browser and never persisted.
Legacy agent files sit in `contents/data/agent-artifacts/` with no read route and no retention
(`docs/artifacts.md` "What has not moved yet", #3919).

## 2. Who needs it, for which jobs

| Who | Job | How often (guess) | Fails today because |
|---|---|---|---|
| Knowledge worker | **Find again**: "the offer I drafted for customer X" | Weekly | No cross-chat list; chat title rarely names the file |
| Knowledge worker | **Reuse**: start a new chat from last month's report | Weekly | Must find the chat first, then "Use in app" |
| Team lead with scheduled tasks | **Keep beyond the chat**: the Monday report archive | Weekly | 20-run cap deletes old reports silently |
| Marketing / media user | **Find and vary** an image | Daily for few users | Images buried in threads (#2805) |
| Agent / workflow user | **Get the deliverable** of a long run | Per run | Not persisted (#3919) |
| Anyone | **Hand over**: give a file to a colleague | Monthly | Works per file via share links; fine as is |
| Admin / data-protection officer | **Control** what is kept, for how long, and erase on request | Rare, but blocking | Kept copies would escape chat retention |

The first three jobs carry the feature. "Hand over" already works and needs only an entry point.

## 3. What an artifact is, in user terms

My definition for users: **"a file iHub made for you."** It is an output, not an input.

| Candidate | In? | Why |
|---|---|---|
| Generated documents, code, archives, images (`artifactPolicy.js` kinds) | **Yes** | The core |
| HTML pages | **Yes** | Already a document kind with a preview |
| Sub-agent reports | **Yes, but hidden by default** | Stored as chat artifacts (`docs/artifacts.md` "Scopes"); mostly intermediate work. Show them under a filter |
| Scheduled-run outputs | **Yes** | They are chat artifacts of the run chat; the strongest "keep" case |
| Workflow deliverables | **Yes, once stored** | Needs #3919 / persisting the deliverable as a `run` artifact |
| Uploaded files | **No** | The user already has them. They have their own store and retention (`docs/chat-files.md`). Mixing inputs and outputs doubles the list and confuses "made for me" |
| Cited sources | **No** | They belong to iFinder or a project; the pane already shows them |
| Pinned answers (a chat message) | **Not as such** | Offer "Save answer as document" later: it creates a Markdown artifact, which can then be kept. One concept, not two |
| Memory entries | **No** | Memory is facts about the user, not files |

## 4. The big decision: index or library

| | A. Index only | B. Library only | **C. Index + keep (my choice)** |
|---|---|---|---|
| Find recent files | Yes | Yes | Yes |
| File survives chat deletion | No | Yes, always | Only when kept |
| "Delete chat deletes its files" promise | Kept | Broken | Kept, except for files the user chose to keep |
| Noise (drafts, duplicates, sub-agent notes) | Medium | High, and growing forever | Medium, and the "Kept" view is clean |
| Storage growth | Bounded by chat rules | Unbounded | Bounded by a quota on kept files |
| New ownership model | None | Every artifact | Only kept files |

A fails the main job: the files that matter are the old ones, which retention deletes. B turns
every throwaway image into a record the admin must govern. C matches how people treat mail: most
things expire, the few you flag stay.

Product requirements for "keep" (the engineer decides how):

- A kept file has **one identity**. Its link keeps working after its chat is gone.
- It records where it came from: app, chat or run, date. When the source is gone, the page says
  "Its chat was deleted" instead of a broken link.
- Keeping does not need user projects to be switched on.
- Unkeeping returns the file to its chat's lifetime; if the chat is already gone, unkeeping deletes it
  after a confirmation.
- A user may keep a file from a chat shared with them. It becomes their own kept file, read with
  the same access check "Use in app" uses (`services/artifacts/artifactAccess.js`).

## 5. How it fits with the places we already have

The rule I want on every help page: **Activity is work in progress. Chat history is
conversations. The new page is results. Projects are shared team knowledge.**

| Place | Holds | Relation to the new page |
|---|---|---|
| Activity (`/activity`) | Runs that need you or are running | When a run finishes, its outputs appear on the new page. Activity links to them; it does not list files |
| Chat history | Conversations | Each file on the new page links to its chat. No chat search here (#2315 stays separate) |
| Projects | Shared, searchable knowledge with members | "Copy to project" stays the way to hand a file to a team. The new page is never shared with groups in the MVP |
| Workspace pane | Files of one chat | Same viewer, same actions. The new page opens files in the same viewer |
| Media gallery (#2805) | Images | **Fold it in** as an image filter with a grid view. Do not build a second page |
| Memory | Facts about the user | No relation |
| Prompt library | Prompts | No relation, but it owns the word "Library" in the UI (`shared/i18n/en.json`) |

**Naming.** Avoid "Library" (taken by the Prompt Library) and "Files" (the pane's tab for uploads
and outputs). Working name for this panel: "My results" / "Meine Ergebnisse". UX should test it.
The route fits the existing one: `/artifacts` is already a known route for
`/artifacts/:chatId/:artifactId` (`client/src/App.jsx:491`, `client/src/utils/runtimeBasePath.js:39`),
so the index can live at `/artifacts` with no new top-level segment.

## 6. Scope (MoSCoW)

**Must (MVP)**

1. A personal page that lists all artifacts of the user's own chats and runs, newest first.
2. Filters: kind, app, date range, "Kept". Search over file name and source chat title. No
   full-text search over contents.
3. Open in the existing viewer; download; share (existing share links); "Use in app"; "Copy to
   project". Link to the source chat or run.
4. Keep and unkeep, from the page, from the pane's Files index and from the in-message card.
5. An expiry hint on files that are not kept: "Deleted with its chat in 9 days" when under 14 days.
6. At chat deletion: "2 kept files stay in My results." Unkept files go with the chat, as today.
7. Admin settings: switch the keep function on or off, retention for kept files, quota per user
   (count and bytes). Erasure of a user deletes their kept files.
8. Telemetry (section 7), walkthrough, en and de strings, WCAG 2.2 AA.

**Should**

- Workflow deliverables stored as `run` artifacts so they appear (#3919). I want this in the MVP
  release; see question 3.
- After lineage (#3557): one row per document showing the latest version, not one per draft.
- Image grid view and the #2805 actions (regenerate, variations) on the same page.
- "Save answer as document".
- Sub-agent reports shown only under a "Show intermediate files" filter.

**Could**

- A model tool to find and read the user's kept files from another chat ("use my Q3 report").
- Per scheduled task: "Keep every result" (auto-keep), counted against the quota.
- Tags or collections.

**Won't (this round)**

- Team or group libraries. Projects do that.
- Uploaded files and cited sources on the page.
- Editing files on the page. Revisions happen in a chat (#3556).
- Admins browsing users' files. That belongs to #2317 with audit logging.
- Folders.

## 7. Success metrics

All counters follow `docs/observability-guidelines.md`: closed label sets, no user, file name or
id as a label. Labels such as `artifact.kind` and `entry` are new and go into
`ALLOWED_METRIC_LABELS` (`server/telemetry/metrics.js:47`).

| Question | Signal (proposed) | Target after 3 months |
|---|---|---|
| Is it used? | `ihub.artifacts.list.requests` {`entry`: nav, pane, chat_card} | Weekly page views ≥ 30% of weekly active chat users (from existing usage data, not a label) |
| Do people keep files? | `ihub.artifacts.kept` {`artifact.kind`, `origin`} | 3–10% of new artifacts kept. Under 1% means nobody understands keep |
| Do they reuse from it? | `ihub.artifacts.reused` {`action`: open, download, use_in_app, copy_to_project, share; `entry`: library, chat} | ≥ 25% of reuse actions start on the new page |
| Do kept files come back? | Gauge `ihub.artifacts.kept.reopened` bucketed by age since kept (`<7d`, `7–30d`, `>30d`) | ≥ 20% of kept files reopened after 7 days |
| Does search work? | `ihub.artifacts.search` {`result.bucket`: 0, 1–10, >10} and opens after search | Zero-result searches under 25% |
| Did we stop losing wanted files? | `ihub.artifacts.expired` {`reason`: chat_age, chat_cap, run_cap, chat_deleted; `opened_recently`: yes/no} | Expired files that were opened in their last 30 days fall by half |

The last metric should ship **first**, before the page. It is the baseline for the problem, and
it tells us how big the loss really is. Today I can only infer it from the limits; that is a guess.

## 8. Admins and compliance

- **Default is safe.** Without a keep, nothing changes: files die with their chat.
- **Kept files get their own retention**, `artifacts.kept.retentionDays`. My proposed default is
  365 days since last open, adjustable, and 0 means "until deleted". See question 4.
- **Quota per user**: count and bytes. When full, keeping fails with a clear message; nothing old
  is deleted silently.
- **Switch off**: the page still works as an index; the keep button is gone. Existing kept files
  follow their retention.
- **Erasure**: deleting a user, or the GDPR purge of #2317, deletes their kept files. Audit entry
  for admin purges.
- **Temporary chats**: keeping is allowed, because the user acts explicitly. An admin can forbid it.
- **Shares**: a share of a kept file keeps working after its chat is gone. A chat snapshot share
  does not copy artifacts today (`docs/chat-sharing.md:123`); that stays.
- **Documentation**: data-protection pages and `docs/ai-act.md` say which files outlive their chat
  and why.

## 9. Release framing

The 2027 roadmap (#4092, agreed 2026-12-01) has no item for this. Q1 is full with workflows ready
for production. Q2 already has "Documents the assistant revises with you, with versions" (#3556).

My proposal:

| When | Item |
|---|---|
| Q1 2027 | Baseline metric `ihub.artifacts.expired`. Store workflow deliverables as `run` artifacts as part of "Workflows ready for production" (#3919) |
| Q2 2027 | **"Find and reuse what iHub made for you"**: the page, keep, filters, admin settings. Ship with or right after lineage 2a (#3557) |
| On request | Image grid with media actions (#2805), model tool for kept files, auto-keep for scheduled tasks |

Customer message: "Everything iHub made for you is in one place, and the files you keep stay."

## My premortem

It is March 2028. The page exists and nobody counts it a success. The likely reasons:

| # | Why it failed | Early warning sign | Mitigation |
|---|---|---|---|
| 1 | **Nobody kept anything.** Users did not know they had to; files still vanished after 90 days | Keep rate under 1% after two months; `expired` with `opened_recently=yes` unchanged | Expiry hint on unkept files; offer "Keep" when a user downloads or shares a file; the chat-deletion notice |
| 2 | **The page was noise.** Drafts, ZIPs and sub-agent notes drowned the real files | Many page views, few opens; zero-result searches high | Hide intermediate files by default; one row per lineage after #3557; "Kept" as a prominent filter |
| 3 | **It became a fourth place.** Users mixed it up with Projects, Activity and the Prompt Library | Support questions "where is my file"; Copy-to-project use unchanged | One rule of thumb in the UI and help; fold #2805 in; links between Activity, chat and the page |
| 4 | **Data-protection officers blocked it.** Kept files escaped chat retention, so customers turned keep off | Admins switching keep off in pilots | Own retention for kept files, erasure cascade, audit, a clear data-protection doc before release |
| 5 | **The best outputs were missing.** Workflow reports were never stored, so the page held only chat files | Share of `origin=run` items near zero | Make persisting deliverables (#3919) a release gate |
| 6 | **It was slow.** Listing across all chats scanned every chat on the filesystem backend | p95 list latency over 1 s for users with 200 chats | An owner index from day one; thumbnails for images; paging with `{ items, nextCursor }` |

## Questions for the owner

1. Do you accept "index by default, library by choice": only files a user keeps outlive their chat?
2. Should this enter the customer roadmap as a Q2 2027 item next to #3556, or stay "On request"?
3. Is storing workflow deliverables (#3919) part of the Q1 workflows item, so the page has them at launch?
4. Default retention for kept files: 365 days since last open, or until the user deletes them?

## Where I expect to disagree with the others

- **Engineer**: may prefer a pure index (no new ownership, no copies). I hold that kept files must
  survive their chat; without that, the main job fails.
- **UX researcher**: may want everything kept automatically to avoid the "I forgot to keep" trap.
  I keep it explicit for compliance and noise, and answer the trap with expiry hints.
- **UI designer**: may lead with a visual grid. I want a list first, with the grid only for images.
- **Anyone** who wants uploaded files, folders or team sharing in the MVP: I cut them to keep the
  page about outputs and to stay clear of Projects.
