# Panel position: UX researcher

> **Status:** written independently, before the panel's discussion round and the first review. Where this report and the [README](../README.md) differ, the README wins (for example on the feed write order, deduplication, quota reservation, run filters and kept-file sharing).

**Lens:** how iHub users think about the things the assistant makes for them, and how they find those things again.

## Summary of my position

People will not go looking for "artifacts". They go looking for "the offer letter I made last Tuesday in the tender app". They find it by recency, by the app, by the chat's topic and by the file's look, rarely by a folder they built. So the central place should be an **automatic, searchable index of every file I made or was given**, sorted by date, filterable by app and type, with one link back to the chat it came from. It should ask for **no filing** to get in. The one deliberate act it should offer is **"Keep"**, because today a file dies with its chat, and chats die after 90 days or past 200 chats. A library that silently loses files is worse than no library. Before we build, we should measure how often people already reopen old chats to get a file, interview about 10 people in four roles, and run a tree test on the label. My working label is **"Dateien" / "Files"**, not "Artefakte", but that is a hypothesis to test.

## 1. What the product does today (from the code)

| Fact | Where | What it means for re-finding |
|---|---|---|
| A file lives in one chat's scope and is deleted with the chat | `docs/artifacts.md` "Lifetime" | No file outlives its chat unless someone copies it |
| Chats are swept after 90 days without a message, and beyond 200 chats per user | `docs/chat-persistence.md` "Enabling" (`retentionDays: 90`, `maxChatsPerUser: 200`); `server/defaults/config/platform.json:481-482` | A heavy user loses old files without any action. Most users will not know this |
| The listing API is per chat only | `docs/artifacts.md` "API" (`GET /api/chats/:chatId/artifacts`) | There is no "all my files" view anywhere |
| Chat history search matches only the chat title and the app name | `client/src/features/chat/pages/ChatHistoryPage.jsx:399-405` | Content words and file names are not searchable today |
| History groups by date (Today, Yesterday, Last 7 days, Older) or by app | `ChatHistoryPage.jsx:483-516` | The product already bets on recency and app, which matches the research |
| "Shared with me" lists single shared files with a *File* badge and the sharer's name | `ChatHistoryPage.jsx:288-306`; `docs/chat-sharing.md` "Sharing a single file" | "Who sent it" is already a cue we show |
| Keeping a file means copying it: "Copy to project" or "Use in app" | `docs/artifacts.md` "Keeping a file beyond its chat" | Keeping has a cost and a destination choice, which most people skip |
| The workspace pane's index is called **Files** / **Dateien**, tabs Generated / Uploaded / Sources | `client/src/features/chat/components/ArtifactsPanel.jsx:137-141, 477`; `shared/i18n/de.json` `chatFiles.title` | Users already meet "Dateien" in the pane |
| Other user-facing strings still say "Artefakt" | `chatArtifacts.viewerLabel` "Artefakt: {{name}}", `toolActivity.outputWebArtifact` "Web-Artefakt", Admin → Artifacts | The vocabulary is mixed today |
| "Edit with AI" makes a **new file**; the original stays | `docs/artifacts.md` "Keep chatting" | A library will fill with near-duplicates ("Angebot.md" three times) until versions ship (#3556) |
| Workflow deliverables are rendered in the browser and never stored | `docs/artifacts.md` "What has not moved yet" | Users will look for a workflow report in the library and not find it |
| No metric counts artifact opens, downloads or copies | `server/telemetry/metrics.js` (no artifact counter found by search) | We cannot answer "how often do people come back?" from data yet |

## 2. What research says about re-finding

Established findings in personal information management (PIM), cited from memory of the literature.

- **Recency is the strongest cue.** In "Stuff I've Seen" (Dumais et al., 2003) people sorted by date far more than by relevance, and used date and person as cues.
- **People re-find by context, step by step.** Teevan et al. (2004) called it "orienteering": people walk to a known place (the app, the chat) and look, instead of typing a precise query.
- **Filing costs more than it returns for most people.** Whittaker et al. (2011) found that people who filed email in folders were not faster at re-finding than people who searched or scrolled, and paid the filing cost every day. Barreau and Nardi (1995) found that people keep "ephemeral", "working" and "archived" information differently, and rarely archive deliberately.
- **But people prefer navigation to search when a place exists.** Bergman et al. (2008) found people choose to navigate folders even when search is available, because they recognise rather than recall. Structure helps if it comes for free (app, date, project).
- **Keeping is a decision under uncertainty.** Jones ("Keeping Found Things Found", 2007): people cannot know at creation time what they will need later. Keeping by default, with a way to mark what matters, avoids the dilemma.

**What this means for iHub:** collect automatically, sort by recency, group by app and source chat, search by name and content words, and make "keep" a one-click act, not a filing act.

## 3. How comparable products do it (checked December 2026)

| Product | Pattern | Lesson for iHub |
|---|---|---|
| ChatGPT **Library** (in some plans now "Space") | Collects uploaded and generated files automatically; filter by source (uploaded / generated) and by type; search; storage meter; Temporary Chat files are not saved. Generated images also stay in an Images tab. Source: OpenAI Help Center, article 20001052, read 2026-12-17 | Automatic collection, with "uploaded vs generated" as a first filter, is the market's default |
| Claude **Artifacts** section | An artifact appears in the sidebar list only after the user **publishes** it; the list also shows artifacts shared with you. Source: Claude Help Center article 9487310, read 2026-12-17 | The opposite bet: deliberate keeping. Lower noise, but users who do not publish cannot find their work |
| Microsoft 365 **Copilot Pages** | A Page is a file in the user's OneDrive/SharePoint storage and shows in the Loop app, Microsoft365.com and the Copilot app; a user recycle bin was announced for H1 2026 (not confirmed as shipped). Sources: Microsoft Support "How Microsoft 365 Copilot Pages works"; Tech Community "Copilot Pages, Notebooks, Loop IT admin update, December 2025" | Enterprise users expect AI output to land in the normal file system, with normal retention and a recycle bin |

My reading: iHub should follow ChatGPT's automatic collection, take Claude's "shared with me" and Microsoft's honesty about lifetime and deletion, and avoid Claude's publish-to-see step for the default view.

## 4. Personas and their re-find and reuse jobs

Hypotheses from the roles in the brief, to be checked in interviews (section 7).

| Persona | Typical files | Top re-find job | Top reuse job | Strongest cues |
|---|---|---|---|---|
| **Bid manager** (Angebotsmanagerin) | Tender summaries, compliance matrices (Excel), offer drafts (Word/Markdown) | "The compliance matrix for the Stadtwerke tender, from two weeks ago" | Start the next tender from the last offer; hand the file to a colleague | Customer or tender name in the title, app, date |
| **Legal counsel** | Clause comparisons, contract summaries, memos | "The NDA comparison I made for the supplier last month" | Quote a passage in a new memo; check what the model based it on | Counterparty name, document type, the source documents cited |
| **HR business partner** | Job ads, interview guides, policy drafts | "The job ad for the working-student role" | Adapt it for a similar role | Role title, app ("Stellenanzeigen"), date |
| **Sales rep** | Follow-up emails, one-pagers, charts, images | "The chart I put in the customer deck" | Paste into PowerPoint or Outlook | The picture itself (thumbnail), customer, date |
| **Team lead / receiver** | Files others shared with them | "What did my colleague send me about project X?" | Open, comment, forward | Person who shared, date, project |
| **iHub admin** | None | Answers "why did my file disappear?" | Sets retention and limits | Retention rules, audit |

Two patterns stand out. First, the **customer, case or tender name** is the key cue for most knowledge workers, and it lives in the chat title and the file name, not in a folder. Second, **reuse is mostly "start from this"**, which "Use in app" already serves.

## 5. Cues people will use, ranked

My predicted ranking, to be tested with the first-click and tree test. "Supported today" refers to the per-chat pane or the history page.

| Rank | Cue | Example | Supported today? | Needed in the central place |
|---|---|---|---|---|
| 1 | **When** (recency) | "last week" | History groups by date | Default sort; date groups as in `ChatHistoryPage.jsx` |
| 2 | **Name / content words** | "Stadtwerke", "NDA" | Title search only | Search file names first; content words later |
| 3 | **App** it was made in | "the tender app" | History groups by app | App filter and app icon on each row |
| 4 | **Type and look** | "the Excel", "the blue chart" | Kind badge in the pane | Type filter; thumbnails for images and HTML |
| 5 | **Chat** it came from | "the chat where I compared bids" | Only inside the chat | Chat title on each row, link back to the answer |
| 6 | **Who shared it** | "what Anna sent me" | *File* badge in Shared with me | "Shared with me" filter with the person's name |
| 7 | **Project** | "everything for project Nordlicht" | Projects have their own items | Project filter, only for files already in a project |

## 6. What "artifact" means to these users, and what to call it

"Artefakt" is a developer and archaeology word in German. In daily office German it means a relic or, in IT, a build output. I expect most users in our segments not to connect it with "my Word file". The admin area may keep it; users should not need it.

| Candidate (de / en) | Pro | Con | Hypothesis |
|---|---|---|---|
| **Dateien / Files** | Already the pane's title (`chatFiles.title`); plain | Collides with uploads and with Projects' files; may suggest a drive | **Front-runner**, with filters "Erstellt / Hochgeladen / Mit mir geteilt" |
| **Meine Dateien / My files** | Clear ownership | Wrong for files shared with me | Strong second |
| **Ergebnisse / Results** | Matches "what the assistant produced" | Read as search results; vague | Test, likely weak |
| **Ablage / Storage** | Familiar office word | Implies filing by hand | Test, likely misread as a DMS |
| **Bibliothek / Library** | ChatGPT uses it | Suggests a curated, shared collection | Test |
| **Artefakte / Artifacts** | Matches docs and Claude | Jargon | Control condition |

Whatever wins, the strings in `chatArtifacts.*` ("Artefakt: {{name}}", "Vorheriges Artefakt") should move to the same word, so the pane and the central place speak one language.

## 7. Research plan before building

### 7.1 Existing usage data (two weeks, counts only)

Privacy rules (CLAUDE.md "Observability") forbid file names, titles and ids as labels. Everything below is a count by a closed set of labels such as `kind`, `surface` and an age bucket.

| Question | Measure | Source |
|---|---|---|
| Do people come back to old files? | Artifact byte fetches by age bucket of the artifact (<1 day, 1–7, 8–30, >30 days) | New counter on `GET /api/chats/:chatId/artifacts/:artifactId`; guess: fewer than 15% after 7 days today, because nothing helps |
| Do they reopen old chats to get one? | Chat opens followed within 2 minutes by a file open, by chat age bucket | Client event, aggregated |
| How much do they already "keep"? | Uses of "Copy to project", "Use in app", single-file share, ZIP download per active user | Route counts |
| How much will a library hold? | Artifacts per user, per kind, at the 50th and 95th percentile | One-off server-side script on the store |
| How often does retention hit files? | Artifacts deleted by the retention sweep vs by the user | Counter in the delete cascade |

### 7.2 Interviews (8–10 people: bid, legal, HR, sales; plus 2 admins)

Ask them to share their screen and show real files where they can.

1. "Show me the last thing iHub made that you used outside iHub. Where is it now?"
2. "Think of a file iHub made for you more than two weeks ago. Find it now." (Observe; do not help.)
3. "What did you remember about it when you looked: the day, the app, the customer, the look?"
4. "When you want to keep something, what do you do today? Where does it end up?"
5. "Have you lost something iHub made? What happened?"
6. "If iHub had one place with all your files, what would you expect to see there? What would surprise you?"
7. "Someone sends you a file made by iHub. How do you know whether it is a draft or checked?"
8. Admins: "What do users ask you when a file is gone? What must never appear in a user's list?"

### 7.3 Tree test and first-click test

- **Tree test** (unmoderated, 40+ participants, German and English). The tree is the sidebar: Apps, Chats (Verlauf), Projects, Activity, the candidate entry, Settings. Tasks: "Find the Excel table you made in the tender app last week"; "Find the image a colleague shared with you"; "Find the report your scheduled task made this morning"; "Keep the offer draft so it is not deleted". Run one variant per label from section 6.
- **First-click test** on a mock of the central page: "Show only files you made in the HR app", "Open the chat this file came from", "Find files that will be deleted soon".

### 7.4 Success criteria (to agree before testing)

| Criterion | Target |
|---|---|
| Tree test, direct success for "find last week's file" | 75% or more, for the winning label |
| First click on the right sidebar entry | 70% or more |
| Confusion with Projects (first click on Projects for a "my file" task) | 15% or less |
| Moderated task "find a 2-week-old file" | 80% succeed within 60 seconds |
| After launch: file opens older than 7 days | Doubles within 3 months |

## 8. Risks to trust

| Risk | Why it happens here | Design response |
|---|---|---|
| **Files vanish from the library** | Lifetime follows the chat; the 90-day and 200-chat sweep deletes chats (`docs/chat-persistence.md`) | Show "Deleted on 12 March unless you keep it" on rows near expiry; a "Keep" action; a notice before the sweep, not after |
| **I see someone else's file**, or think I do | Shared files and project files mix with mine | Always show the owner or sharer; "Shared with me" as its own filter; never list a project file the user cannot open |
| **Deleting a chat deletes files I thought were in the library** | Delete cascade (`docs/artifacts.md` "Lifetime") | The delete dialog says "and 3 files"; offer "Keep the files" there |
| **Stale versions** | "Edit with AI" writes a new file each time | Group files of one chat by name; mark "newer file exists"; full answer comes with versions (#3556) |
| **AI output taken as approved** | A file found outside its chat loses the conversation that framed it as a draft | Keep an "AI-generated" marker and a link to the source chat on every row and in downloads where the format allows; never a status like "final" unless a person set it. EU AI Act transparency duties (Art. 50) make this more than courtesy; I have not checked the legal detail |
| **Workflow reports are missing** | They are never stored (`docs/artifacts.md`, #3919) | Do not promise "all your results" until they are stored; say which sources the page covers |

## My premortem

It is March 2028 and the central place failed. The most likely reasons:

1. **It became a graveyard of drafts.** Every "Edit with AI" and every chart added a row; nobody could tell the final offer from five near-copies. *Early warning:* the median user has more than 300 rows after three months, and search sessions end with no file opened. *Mitigation:* group by source chat and name, collapse superseded files, ship lineage (#3557) first or together.
2. **Files disappeared and trust collapsed.** The retention sweep removed chats, and with them library files people believed were safe. *Early warning:* "where is my file" tickets; retention deletions far above user deletions. *Mitigation:* expiry shown on rows, "Keep" that changes lifetime, notice before deletion.
3. **Nobody found the entry point.** The label "Artefakte" or "Bibliothek" did not mean anything, or it sat next to Projects and people went there. *Early warning:* fewer than 10% of weekly active users open the page in month two; tree-test confusion above 15%. *Mitigation:* test the label first; add "Show all my files" from the pane's Files index, where users already are.
4. **It competed with Projects and the DMS.** Users and admins asked "Is this the place for team files?" and got two answers. *Early warning:* requests for folders, sharing to groups, and approval states in the library. *Mitigation:* a clear line: the library is personal and automatic; Projects are shared and curated; final documents go to the company DMS. Say this on the page.
5. **Search did not find what people remembered.** We indexed file names only, and people remembered the customer name inside the document. *Early warning:* many searches with zero results. *Mitigation:* index the chat title with the file; plan content search as phase two.

## Questions for the owner

1. Is the central place **personal** ("everything I made or was given"), or should it also be a **team** place? My research lens says personal first.
2. May "Keep" change a file's lifetime beyond the chat's retention, or must every file still follow the admin's retention rules?
3. Can we add counts-only usage events for two weeks and recruit about 10 customer users for interviews before we commit to a design?
4. Are workflow and scheduled-task outputs in scope for the first version, given they are not stored today?

## Where I expect to disagree with the others

- **Label.** The product manager or UI designer may want "Artifacts" for brand fit with Claude and ChatGPT. I will argue the label must be tested with German office users and "Artefakte" is the control, not the default.
- **Folders and tags.** Someone will propose collections or tags in v1. The research says filing costs more than it returns; I want recency, filters and "Keep" first, and folders only if interviews show demand.
- **Keep everything vs keep deliberately.** The engineer may prefer Claude's "publish to library" model for cost and storage reasons. I prefer automatic collection with an explicit "Keep" for lifetime, because people cannot predict what they will need.
- **Scope of v1.** I will push to not launch the page as "all your results" while workflow outputs are missing. Others may accept the gap and fix it later.
