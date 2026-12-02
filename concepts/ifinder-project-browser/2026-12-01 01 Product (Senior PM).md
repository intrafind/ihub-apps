# iFinder documents in iHub Projects: product view (Senior PM)

> This is one role's view, written before the merge. The product owner's decisions and the merged
> concept are in [README.md](README.md); where they differ from this document, the README wins.

Paths are relative to `/home/user/ihub-apps` unless they start with `ifinder/`.

## 1. Problem statement

People keep their real work documents in iFinder. To use them in a project today, they have to
fetch them through a small picker that does not resemble the iFinder search they use every day.

What the code does today:

- **One document per round trip.** `IFinderDocumentPicker` (`client/src/features/projects/components/item-dialog/ItemPickers.jsx:466-601`)
  stores one `documentId` in the draft. To add 20 documents, a user opens the dialog, picks the
  tab, types a query, picks a hit and submits, 20 times. The cloud browsers can pick many files
  (`CloudItemTab.jsx:32`), but iFinder cannot.
- **A result list that says almost nothing.** The list shows title, MIME type and URL
  (`ItemPickers.jsx:571-576`), in a 14-rem box, at most 10 hits (`server/validators/projectSchema.js:579`).
  There are no snippets, author, date, source, size, hit count, paging, sort, facets or preview.
  Users cannot tell two "Vertrag_final_v3.pdf" files apart.
- **Profiles are only a filter on the data, not on the experience.** The "Search in" select is
  hidden with fewer than two profiles or a fixed one (`ItemPickers.jsx:431`). The facets, sort
  options and display fields a profile defines in iFinder are never read. The picker search
  passes `app: null` (`server/routes/projectItemRoutes.js:531`), so a profile pinned for the app the
  project is later used in plays no role.
- **No browsing at all.** The search route requires a query (`projectSchema.js:577`, `min(1)`).
  You cannot open a profile and look around it, by source, type or date.
- **"iFinder search" items do not do what users think.** `IFinderQueryPicker` (`ItemPickers.jsx:610`)
  is a free-text field with no preview and no count. At use time it reads the top 10 hits only,
  each cut at 10,000 characters (`server/sources/IFinderHandler.js:51-52`). The ref has no filters
  (`server/services/projects/kinds/linkKinds.js:135-143`). A user who saves "Ausschreibung Stadtwerke"
  expecting 300 documents gets 10, silently.
- **Linked documents are read only in part.** An `ifinder-document` item added from the project
  page is cut at 10,000 characters, about four pages (`docs/projects.md:809-831`). The limit
  cannot be changed after the item is added. A 60-page contract becomes its first four pages.
- **Smart-collection projects are worse off.** Their picker searches the default profile only
  (`docs/projects.md:942`).
- **Nothing flows from where documents are found.** A chat answer cites iFinder documents
  (`client/src/features/chat/components/AnswerSources.jsx`), but there is no "Add to project".
  The iFinder searchbar can add a hit to a smart collection (`ifinder/webapp/searchbar/app/js/components/HitMenu/hitMenuActions.ts:41`),
  but not to an iHub project.

In user words: *"I know exactly which documents I need. iFinder shows them to me in seconds.
Getting them into my iHub project takes a quarter of an hour, and then the assistant reads only the
first pages."*

## 2. Who and jobs-to-be-done

**J1. Bid manager (tender).** "Build a project for the Stadtwerke tender from about 40 documents:
the tender pack, our last three bids, two reference contracts and the price sheet. They sit in
SharePoint, a file share and the CRM, all indexed by iFinder. I need the assistant to read the
whole tender pack, not its first pages." Needs: multi-select across queries and sources, facets
by source and date, full-length reading, a fixed set (the tender pack must not change under her).

**J2. Team lead (living knowledge).** "Give my support team a project that always holds the
current product manuals and release notes for product X." Needs: a saved search with filters
(source = Handbücher, product = X, type = PDF) that follows the index, and a clear view of what it
reads now.

**J3. Content admin (admin project).** "Curate the HR policy project for everyone, from the HR
share, in the HR profile only." Needs: the profile as the explicit scope, browsing without a
query (all documents in the HR folder, newest first), and the guarantee that everyone reading it
sees only what they may open.

**J4. Knowledge worker in chat.** "The assistant just cited three documents that are exactly
right. I want them in my project without searching for them again." Needs: an "Add to project"
action on the source card (v2, see section 4).

## 3. Goals, non-goals, success metrics

### Goals

1. Adding many iFinder documents to a project is one flow, not one dialog per document.
2. The browser looks and behaves like the iFinder search the user knows: same profile, same
   results in the same order, same facets, snippets and metadata.
3. The user chooses, knowingly, how documents enter the project: as fixed linked documents, or as
   a live saved search with filters. Each choice says what the assistant will read.
4. What the assistant reads matches what the user picked: no silent cut to four pages, no silent
   cut to 10 hits.

### Non-goals (MVP)

- A folder tree. iFinder has no tree endpoint; browsing goes through facets.
- Replacing the iFinder searchbar inside iHub. We build the subset needed to choose documents.
- Copies or snapshots of iFinder documents. Linked means linked.
- Checking another member's iFinder rights when sharing. No API exists for that.
- Autocomplete and while-you-type.
- Changing iFinder (except asking the iFinder team to confirm what we read, section 7).

### Success metrics

| # | Metric | Baseline | Target (90 days after GA) | How measured |
|---|---|---|---|---|
| M1 | Median time to add 20 known documents from one profile | Measure in study; estimate 8-12 min | under 2 min | Moderated usability test, 8 participants, before and after. Not telemetry. |
| M2 | Documents per iFinder add action (median) | 1 by construction | 3 or more | Server counter, label `count_bucket` (`1`, `2-5`, `6-20`, `21+`) |
| M3 | Share of active user and admin projects with at least one iFinder item, on installations with iFinder configured | Read from the store at release | x2 | Server observable gauge over stored projects (counts only) |
| M4 | Browser abandon rate: sessions with at least one search and no add or save | unknown | under 40% | Server counter `outcome` = `added`, `saved_search`, `abandoned` (see below) |
| M5 | Share of browser searches with zero hits | unknown | under 15% | Counter `outcome` = `hits`, `empty`, `error` |
| M6 | Share of iFinder document reads that are truncated | Read from `metadata.truncated` at release | halve it | Counter on reads, `truncated` = `true`/`false` |
| M7 | p95 browser search latency | today's picker search | under 1.5 s | The browser's own duration histogram (`ihub.projects.picker.duration`, `operation=search`, README section 5); the shared iFinder outbound histogram also counts project reads and chat calls, so it cannot measure this |
| M8 | Saved searches created vs single documents | 0 saved searches with filters | at least 15% of iFinder adds | Same counter as M2, label `entry_mode` |

Privacy rules for all of the above (from `docs/observability-guidelines.md` and CLAUDE.md):

- Every new counter is a `recordX()` in `server/telemetry/metrics.js`. Every label is a closed set
  added to `ALLOWED_METRIC_LABELS`: `entry_mode` (`linked`, `saved_search`, `collection`),
  `entry_point` (`add_dialog`, `empty_state`, `answer_source`, `other`), `outcome`,
  `count_bucket`, `truncated`.
- Never a label or span attribute for: the query, filter values, facet values, profile id (they
  are customer-defined, so not a closed set), document id, title, project id or user.
- Abandonment needs no session state on the server, because a clustered iHub sends a search and
  the later add of one browser session to different workers. Two counters do the job: browser
  sessions opened (counted when the first search of a dialog runs) and browser sessions that ended
  in an add or a saved search (counted on that request, which carries a flag set by the client).
  Both count toward the day of the session's first search: the client sends that day with the flag,
  so a session that runs past midnight is not counted as abandoned. M4 is one minus their ratio, per
  day; a day with no opened sessions has no value. Neither counter has a session or user label.
- M1 is a study, not telemetry. No client-side analytics are added.

## 4. Scope and phasing

### MVP: the line that fixes the three complaints

The MVP replaces the two iFinder tabs ("iFinder document", "iFinder search") of the add dialog
with one **iFinder** tab that holds the browser. Same component in user projects, admin projects
and smart-collection projects.

**Complaint 1, "we are not leveraging the Profiles". MVP must have:**

- The profile is the first control of the browser and always visible. A fixed profile shows as a
  read-only label ("Searching in: Vertrieb"), not hidden.
- The profile decides facets, sort options and the fields shown in a hit, as it does in the
  searchbar. iHub does not keep its own facet configuration.
- Switching profile clears filters and results, keeps the basket, and says so.
- Linked documents and saved searches store the profile they were found in (as today).

**Complaint 2, "not using our iFinder search integration like in the app". MVP must have:**

- Same query, same profile: same hits, same order, same hit count as the iFinder searchbar.
  This is an acceptance test, not an aspiration.
- IntraFind query syntax works as in the searchbar.
- Each hit shows the title, a snippet with the query terms highlighted, source, type, author,
  modification date and size, as far as the profile returns them.
- Facets with counts, the profile's own. Several values per facet. Active filters as removable
  chips.
- "Open in iFinder" on each hit.

**Complaint 3, "we don't have a real browser". MVP must have:**

- Browse without a query: open a profile and see its documents, newest first, narrowed by facets.
- Paging (20 hits a page) and sort (relevance, date).
- Multi-select across pages, queries and facet changes into a **basket** ("12 selected"), with
  remove from basket.
- Hits already in the project are marked and cannot be selected again.
- A preview pane: metadata and the beginning of the text, without leaving the dialog.
- The basket cannot grow past the room left in the project (`limits.maxFiles`, default 100,
  `server/validators/platformConfigSchema.js:971`) or in the smart collection (200). The room is
  shown before the limit is hit.

**How documents enter a project (MVP):**

| Choice in the browser | Becomes | What the user is told |
|---|---|---|
| **Add N documents** | N `ifinder-document` items, added in one request, partial failures listed | "Linked. Read from iFinder with each reader's rights. Up to about N pages each." |
| **Save this search** | One `ifinder-query` item that stores profile, query and filters | "Live. When the project is used, the best matching documents for each question are read from this selection. Right now it matches 312 documents." |
| **Add N to the collection** (smart-collection projects only) | Membership in the iFinder collection | "Added to your smart collection in iFinder. Also visible in iFinder." |

**Entry points (MVP):** the **Add documents** button on the project page (iFinder tab), the
empty state of a project ("Find documents in iFinder" next to "Upload"), and the add flow of
smart-collection projects. All open the same browser.

**Two changes under the browser that the MVP needs, or it ships a broken promise:**

- Documents added through the browser are read at a much higher length limit than 10,000
  characters (proposal: an admin setting, default 200,000; needs a config migration). Without
  this, J1 fails no matter how good the browser is.
- A saved search stores filters and acts as a scope: its query and filters narrow, the model's
  search terms rank within it. Existing `ifinder-query` items keep today's behaviour.

### v2 (next quarter)

- **Add to project** from chat: on an iFinder card in Answer Sources and on an attached iFinder
  document. Opens a small project picker, not the browser.
- Autocomplete in the query field (`/_autocomplete`).
- Browse by path: source, then folder, through a path facet, once the iFinder team confirms one
  exists per profile.
- Full rendered preview (PDF pages) through `client/src/features/documentPreview/`.
- "Similar documents" in the preview (`/recommendations/_search`).
- Bulk clean-up: list and remove items that are no longer found in iFinder.
- From a local project, add the basket to one of the user's smart collections.

### Later

- iFinder searchbar hit menu: "Add to iHub project" (needs the iFinder Apps team; the searchbar
  already hands documents to iHub through `/apps?documentId=…&integration=ifinder`, see
  `client/src/features/apps/utils/pendingDocument.js`).
- A snapshot mode (frozen text) if customers ask for audit-proof tender sets (section 7, Q6).
- Suggestions on the project page: "Documents you might add", from the project's own items.
- Search box on the project page itself (listed as missing in `docs/projects.md:1381`).

## 5. MVP user stories with acceptance criteria

**S1. Open the browser in my profile.**
Given iFinder is configured and I may edit the project,
When I choose Add documents and then the iFinder tab,
Then the browser opens in my default search profile, the profile name is visible, and the
profile's documents are listed newest first without a query.

**S2. A fixed profile is visible, not hidden.**
Given the admin disallows profile changes (`allowUserSearchProfileChange: false`),
When I open the browser,
Then I see "Searching in: <profile>" as text and no profile menu.

**S3. Switch profile.**
Given I have three profiles, filters set and five documents in the basket,
When I switch to another profile,
Then filters and results are cleared, the basket keeps its five documents with their original
profile, and a status message says filters were cleared.

**S4. Same results as iFinder.**
Given the query `Rahmenvertrag AND 2025` in profile "Vertrieb",
When I search,
Then the hit count and the first 20 hits, in order, equal what the iFinder searchbar returns for
the same user, profile and query.

**S5. Narrow with the profile's facets.**
Given a result list,
When I pick "PDF" under Type and "SharePoint" under Source,
Then the list and all facet counts update, both filters appear as removable chips, and removing a
chip restores the earlier result.

**S6. Read a hit before choosing it.**
Given a result list,
When I select a hit's title,
Then a preview pane shows its metadata and the start of its text, and an "Open in iFinder" link,
without closing the browser or losing my place in the list.

**S7. Collect across searches.**
Given I tick 8 hits on page 1, change the query and tick 5 more,
When I open the basket,
Then it lists 13 documents with titles and sources, and I can remove any of them.

**S8. Already in the project.**
Given the project already holds document D,
When D appears in a result list,
Then it is marked "In project" and its checkbox is disabled.

**S9. Respect the limits before I hit them.**
Given the project has room for 6 more documents,
When the basket reaches 6,
Then further checkboxes are disabled, and the browser offers "Save this search instead".

**S10. Add the basket in one step.**
Given 13 documents in the basket,
When I choose Add 13 documents,
Then all 13 appear in the project in one action, each with its iFinder title, and any that fail
are listed with the reason while the rest are added.

**S11. Save a search with filters.**
Given a query, two filters and a hit count of 312,
When I choose Save this search and give it a name,
Then one item is added that shows the profile, query, filters and the current match count, and
the dialog states how many documents the assistant reads per question.

**S12. A full document is read, not its first pages.**
Given I added a 60-page contract through the browser,
When the project is used in a chat and the contract is needed,
Then, when the contract fits within the admin-set reading length, the assistant can search and cite
text from its last pages; when it does not, the item card states how much of it is readable
("first 180 of 240 pages"), and the chat says so when that document is used.

**S13. Rights are stated where they matter.**
Given I add iFinder documents to a project I share,
When I add them, and again when I share the project,
Then I am told that each member sees only the iFinder documents they may open.

**S14. Smart-collection projects use the same browser.**
Given a project that is a smart collection,
When I add documents,
Then the same browser opens, its add button reads "Add N to the collection", and the basket is
capped at the room left in the collection (200 in total).

Cross-cutting for every story: keyboard-only use and screen-reader announcements of result
counts and basket changes (WCAG 2.2 AA), all text in en and de, errors as RFC 9457 `detail`
shown to the user.

## 6. Pre-mortem

*It is June 2027. The iFinder browser shipped in March. Usage is flat, the PO says "it is still
not strong", and two key customers escalated.*

| # | What went wrong | L | I | Early warning signal | Mitigation |
|---|---|---|---|---|---|
| P1 | **The browser is great, the answers are not.** Users added 40 contracts. The assistant still read four pages of each, because the length limit was "a separate ticket" and slipped. Users concluded the feature does not work. | H | H | M6 truncation rate unchanged; thumbs-down on project turns; "it didn't read the whole document" tickets | Make the higher limit part of the MVP definition of done (S12). Show readable length on the item card. |
| P2 | **Saved searches were misunderstood.** Users saved "Ausschreibung 2026" expecting 300 documents. The assistant read 10. Wrong answers, lost trust, nobody knew why. | H | H | Saved searches with high match counts; support tickets quoting missing documents | Scope semantics (S11): filters narrow, the model's terms rank inside. Show the match count and "reads the N best per question" in the dialog and on the item. |
| P3 | **Profiles in iHub did not look like profiles in iFinder.** The public API returned no facets, or other facets than the searchbar shows, for half the profiles. The browser looked empty and "not like the app". | M | H | Share of browser sessions where the profile returns no facets; S4 parity test failing at pilot customers | Confirm with the iFinder Search team before build where searchbar facets come from (Q4). Fall back to type, source and date facets from field descriptors. Pilot with two customers' real profiles. |
| P4 | **Sharing broke trust.** A bid manager shared a 40-document project. Three colleagues saw "unavailable" on confidential documents and got different answers to the same question. | M | H | "unavailable" rate on shared projects; complaints of inconsistent answers | Rights notice on add and on share (S13). v2: on the project page, "N documents are not visible to some members" when the reader hits them. Ask whether iFinder can answer "who can read this" (Q8). |
| P5 | **Feature shipped where nobody has it on.** User projects are a preview, off by default; the iFinder tier needs 6.8+ and a role. Most installations saw nothing new. | H | M | Count of installations with `userProjects` on; M3 flat | Ship to admin projects at the same time (J3). Enable user projects at pilot customers with CS. Put it in the admin What's New. |
| P6 | **Slow on big indexes.** Facet counts plus snippets on 20 million documents took 3-5 s per page. Users gave up; iFinder ops saw load spikes from browsing. | M | M | M7 p95 over 1.5 s; M4 abandon rate over 50% | Search on submit, not on keystroke. Facets in the same request, no extra calls per facet. Load test against a pilot-sized index before GA. |
| P7 | **Scope creep delayed everything.** Folder tree, autocomplete, rendered preview and destination switching crept into MVP. Shipped two quarters late. | M | H | MVP stories growing past 14; design reviews adding "small" items | Hold the MVP line in section 4. Every addition names what it replaces. |
| P8 | **Basket hit the wall.** Users built 150-document baskets; adds failed after 100, or partly, with unclear messages. | M | M | Add requests with failures; `QUOTA_*` errors from the browser | Cap the basket at the room left (S9). Offer Save this search instead. One batch request with a per-document result. |
| P9 | **A second, third and fourth browser.** We built the iFinder browser apart from the cloud browser shell and from the searchbar. Each drifted; a year later it is again "not like the app". | M | M | Duplicate components in review; facet types from iFinder we cannot render | Reuse `CloudFileBrowserShell` patterns where they fit. Render facets generically from the facet type, not per facet id. |
| P10 | **Stale and dead links piled up.** Documents moved or deleted in iFinder stayed as "unavailable" items; projects looked broken. | M | L | Share of items not found in iFinder | v2 bulk clean-up; item status that says "not found in iFinder" rather than a generic error. |

## 7. Questions I did not ask

| # | Question | Who should answer |
|---|---|---|
| Q1 | What does "a real browser" mean to you: a folder tree like a file explorer, or a full search with facets and multi-select? | Product owner, then 3 customers |
| Q2 | "Like in the app": the iFinder searchbar, or the iFinder search inside an iHub chat app? | Product owner |
| Q3 | How many documents does a typical project hold, from how many sources? Is J1's 40 realistic, or is it 400? | Customer Success, 3-5 customers |
| Q4 | Where do the searchbar's facets per profile come from, and does the public retrieval API return the same facets, sort options and display fields? Is there a path facet for folder browsing? | iFinder Search team |
| Q5 | Does `/_search` with an empty query and a date sort work on every profile, and at what cost on large indexes? | iFinder Search team, iFinder ops at a large customer |
| Q6 | For tenders: must the document set be frozen (audit, "what did we base the bid on")? Is a linked, changing document acceptable? | Bid managers at 2 customers, legal |
| Q7 | Should a project's iFinder items follow the profile an app pins, or always the profile they were found in? | Product owner, an iHub admin |
| Q8 | Can iFinder tell us whether another user may read a document, so we can warn before sharing? | iFinder Core team |
| Q9 | Does raising the read length raise cost or latency enough that admins will object? What is a sane default? | Engineering, an iHub admin, Sales (token cost talk) |
| Q10 | How many installations run user projects, iFinder 6.8+, and more than one profile per user? | Customer Success, release telemetry |
| Q11 | Do searches from iHub count against iFinder licences or rate limits? | Sales, iFinder product management |
| Q12 | Should admins be able to switch off the browser's preview (some customers block content display outside iFinder)? | Security/DPO at a regulated customer |
| Q13 | Is "Add to project" in chat (J4) more valuable than a better browser? Should it come first? | Product owner, usage data from Answer Sources |

## 8. Decisions I made on my own

| # | Decision | Rationale | Reversibility |
|---|---|---|---|
| D1 | One **iFinder** tab replaces the "iFinder document" and "iFinder search" tabs. | One place to look; the choice "single documents or live search" belongs after browsing, not before. | High: UI only. |
| D2 | **Search-first browser; no folder tree in MVP.** Browsing is "empty query + facets + date sort". | No tree endpoint exists. Facets cover source and type browsing. A path tree waits for Q4. | High, unless Q1 says "tree" is the whole ask: then MVP misses the point. |
| D3 | **The profile drives facets and fields; iHub has no facet config of its own.** | "Leverage profiles" literally. One place for admins to configure. Avoids a config migration. | Medium: adding iHub-side config later is additive but needs a migration. |
| D4 | **Higher read length for browser-added documents is in MVP**, as an admin setting (proposed default 200,000 characters). | Without it J1 fails (P1). | Medium: a lower default can be set later; items already added keep their stored length (refs cannot change after add). |
| D5 | **New saved searches are scopes:** stored query and filters narrow, the model's terms rank inside; existing items unchanged. | Today's "top 10 of a fixed query" is rarely what users mean (P2). | Low: once users have such items, changing semantics again breaks their projects. |
| D6 | **Linked only, no snapshot mode in MVP.** | Fits iFinder's model (rights at read time, no copies). Waits for Q6. | High: snapshot can be added as another entry mode. |
| D7 | **Smart-collection projects use the same browser but stay on the default profile.** | A collection holds ids only and is read in one profile; a hit from another profile may not be readable there (`docs/projects.md:942`). | High: lift once read-time profile handling is clear. |
| D8 | **"Add to project" from chat answers is v2, not MVP.** | MVP fixes the three named complaints; chat is a new entry point. | High. Contestable via Q13. |
| D9 | **The basket is capped at the room left;** no partial adds by surprise. | Clear limits beat error lists (P8). | High. |
| D10 | **Admin projects get the browser in the same release.** | Adoption (P5); content admins are the heaviest curators. | High. |
| D11 | **No autocomplete in MVP.** | Not one of the three complaints; adds latency and scope. | High. |
| D12 | **Abandonment measured server-side with an ephemeral session token; no client analytics.** | Privacy rules; no new client telemetry channel. | Medium: the token must be added to the browser's requests from the start. |
| D13 | **Parity with the searchbar (S4) is an acceptance test.** | "Like in the app" needs a test, or it is opinion. | High, but dropping it reopens the complaint. |
