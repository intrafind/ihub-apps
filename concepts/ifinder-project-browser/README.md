# iFinder browser for projects

**Date:** 2026-12-01
**Status:** Proposed. All decisions of this concept are taken (sections 8, 9 and 11, product owner answers of 2026-12-01, 2026-12-02 and 2026-12-10); the implementation plan's O5 is still open and is confirmed by the product owner and the data protection officer before S1a ships. Q2 was answered on 2026-12-10: "like in the app" means iFinder inside an iHub chat (plan O3).
**Implementation plan:** [07 Implementation plan](2026-12-02%2007%20Implementation%20plan.md) (2026-12-02): slices, contracts, tests, ship plan and security review, with per-role notes in [implementation/](implementation/).
**Supersedes:** `concepts/ifinder-document-browser/` (2025-08-06, a standalone page that predates projects, scopes and the API guidelines; its ideas are kept, its routes are not).
**Related:** `concepts/projects/2026-10-26 iFinder tier - upload into smart collections (design).md`, `concepts/2026-05-11 Cloud Storage Browser Shell Extraction.md`.

## How this concept was made

Six roles worked on it independently, from the same brief and the same code:

| Document | Role |
| --- | --- |
| [01 Product](2026-12-01%2001%20Product%20(Senior%20PM).md) | Senior product manager: problem, jobs, metrics, MVP line, user stories |
| [02 Engineering](2026-12-01%2002%20Engineering%20(Senior%20Engineer).md) | Senior engineer: what iHub and iFinder can do today, API, data model, delivery slices |
| [03 UX](2026-12-01%2003%20UX%20(Senior%20UX%20Designer).md) | Senior UX designer: heuristic review, flows, interaction model, states, accessibility, wireframes |
| [04 UI](2026-12-01%2004%20UI%20(Senior%20UI%20Designer).md) and [designs/mockups.html](designs/mockups.html) | Senior UI designer: visual design and high-fidelity mockups |
| [05 Administration](2026-12-01%2005%20Administration%20(iHub%20Admin).md) | iHub admin at a 3,000-user customer with a works council: settings, governance, monitoring, rollout |
| [06 End user](2026-12-01%2006%20End%20user%20(Bid%20Manager).md) | Bid manager who builds tender projects from about 40 iFinder documents |
| [07 Implementation plan](2026-12-02%2007%20Implementation%20plan.md) | Added after the merge: backend, frontend, QA, product and security merged into slices, contracts, tests, ship plan and security review |
| [08 S1a test traceability](2026-12-03%2008%20S1a%20test%20traceability.md) | QA for slice S1a: which test proves which criterion and control, the open defects as `test.failing`, how the tests are built |
| [09 S1b test traceability](2026-12-03%2009%20S1b%20test%20traceability.md) | QA for slice S1b: typed iFinder errors, abort, read classification, request id and baseline metrics; which test proves which criterion, the decisions taken, how the tests are built |
| [09 Wide document id rule](2026-12-04%2009%20Wide%20document%20id%20rule.md) | The product owner's decision to accept ids with spaces, quotes and query syntax: the rule, the one escaping function, the iFinder source it copies, call sites, tests and open risks |
| [10 S2 test traceability](2026-12-03%2010%20S2%20test%20traceability.md) | Slice S2: the profile routes E1 and E2, facets from `getconfiguration`, the gate and limiter; which test proves which acceptance line, what the iFinder source says, the decisions taken, how to continue |
| [11 S3b test traceability](2026-12-03%2011%20S3b%20test%20traceability.md) | Slice S3b: the document search E3 (cursor, facets on page 1, hit view, `inProject`, timeout, abort, metrics); which test proves which acceptance line, what the iFinder source says, the decisions taken, open points |
| [11 S5 test traceability](2026-12-03%2011%20S5%20test%20traceability.md) | Slice S5: batch add (E5, E6), the shared `Origin` check, D-4 quota weight at every site; which test proves which acceptance line, what the iFinder source says, the decisions taken, how to continue |
| [12 S6c test traceability](2026-12-03%2012%20S6c%20test%20traceability.md) | Slice S6c (client): the review step, the add with outcome and Retry failed, Undo and "New", the one iFinder tab, the removal of the old pickers; which test proves which acceptance line, the decisions taken, what is left open |
| [13 S6c real-server e2e](2026-12-10%2013%20S6c%20real-server%20e2e.md) | The real-server tier of S6c: the browser against the real server and an iFinder stand-in over HTTP (`npm run test:e2e:ifinder`); the stack, scenario → test, the decisions taken, how to continue |
| [14 S7 test traceability](2026-12-10%2014%20S7%20test%20traceability.md) | Slice S7: a saved search with filters and sort (read path, cache key, soft check), the search review, "Keep this search" and "Edit search" in the browser, the removal of the old saved-search picker; which test proves which acceptance line and control, the decisions taken, what is left open |
| [15 S8 test traceability](2026-12-12%2015%20S8%20test%20traceability.md) | Slice S8 (client): the folder facet as an ARIA tree (→ loads a folder once, Enter filters with or without a query, the "In: A › … › C" chip, hidden when iFinder cannot list folders); which test proves which acceptance line, the decisions taken, what the real-server suite still needs |
| [16 Search screen polish](2026-12-12%2016%20Search%20screen%20polish.md) | UI/UX brief after the walkthrough review: one usage meter "Project limits" that fills to the binding quota and says near / full / over in words, and the result list as cards on a sunken list |
| [17 Search screen polish test traceability](2026-12-12%2017%20Search%20screen%20polish%20test%20traceability.md) | The brief 16 implementation: which test proves which line, the decisions taken where the brief left a choice, how to run |
| [18 Edit search dialog feedback](2026-12-13%2018%20Edit%20search%20dialog%20feedback.md) | Product owner feedback on Edit search: equal control heights, the full-height scope part, ✕ and Cancel, Cancel and Save search in the footer, the estimate budget from the default model |
| [19 S14 test traceability](2026-12-13%2019%20S14%20test%20traceability.md) | Slice S14: "+ Add filter" on any field iFinder knows (E8, the five-field limit, added groups, the counter) and the two S13 review findings; which test proves which acceptance line, the decisions taken, what is left open |
| [20 S13 header toggle test traceability](2026-12-13%2020%20S13%20header%20toggle%20test%20traceability.md) | S13 reworked: one exclude toggle in the header of every terms group and the Folder group (pending mode, "not" badge, struck-through values), the Folder group excludable on the server, the remove button of an added group in the same row; which test proves which line, the decisions taken (the internal API keeps folders out) |

Each document ends with a **pre-mortem**, the **questions the role did not ask** and the **decisions the
role made on its own**. This README merges them: where the roles agree, it states the result; where they
disagree, it says how the conflict was resolved and lists what the product owner still has to decide.

## 1. The problem in one paragraph

People find their documents in iFinder in seconds and then spend an hour getting them into an iHub
project. The iFinder tab of the "Add item" dialog
(`client/src/features/projects/components/item-dialog/ItemPickers.jsx:466-601`) is a text field and a list
of about 10 hits showing title, MIME type and URL. One document per dialog: the dialog closes after each
add. There is no snippet, author, date, folder, paging, sort, filter, preview, "already in project" mark
or browsing. The profile select is hidden when there is only one profile. The "iFinder search" tab saves
a query blind, without a count, a sample or filters, and reads the top 10 hits by default
(`server/sources/IFinderHandler.js:51-52`; a stored `maxResults` up to 100 can raise that, but the
dialog never sets it). The bid manager counted **200–280 clicks and 40 dialog round
trips for 40 documents**; colleagues work around it by downloading and re-uploading, which drops iFinder's
access rights. The same dialog already has a better browser for websites (`SiteCrawlPanel`) and for cloud
drives (`CloudFileBrowserShell`) than for IntraFind's own search.

## 2. What we found under the surface

These findings change the scope. Each was confirmed in the code, most by two roles.

| # | Finding | Evidence | Consequence |
| --- | --- | --- | --- |
| F1 | `IFinderService.search` already supports filters, facets, sort, `from` paging and teasers. The picker route drops all of them. | `server/services/integrations/iFinderService.js:133-461`, `server/routes/projectItemRoutes.js:540-568` | The browser is mostly a server route and a client; no new iFinder capability is needed for search. |
| F2 | **The profile's facets come for free.** The `getconfiguration` response iHub already fetches as the user lists each profile's `facetConfig` (standard, hierarchical, date, …) and label translations. iHub keeps only id and name. | `iFinderSearchProfiles.js:71-97`; `ifinder/webapp/service/.../searchbar/handlers/SourcesHandler.java:62-135` | "Leverage the profiles" literally: the profile decides the facets, as in the searchbar. iHub keeps no facet configuration of its own. |
| F3 | **Latent bug:** iFinder sends `isDefault`, iHub reads `default`. It works only because iFinder lists the default profile first. | `iFinderSearchProfiles.js:88`; `MiddlewareIntegrationTest.java:82` | Fix in the first slice. |
| F4 | **No folder API, but a folder tree exists.** `navigationTree` indexes every path prefix; iFinder's internal search has a "children of this node" facet, the public API does not. **Update 2026-12-02:** the searchbar's own call lists the direct children of a node (`action=getfacetentries`, see 3.8), so iHub uses that. | `NavigationTreeProcessor.java`, `RequestBuilder.java:589-591, 915-940` | The folder facet lists complete children per level; no "may be incomplete" note. |
| F5 | **Preview already works** through `/api/integrations/ifinder/files/:id/content?format=pdf\|text` and `DocumentPreviewModal`. | `connectors/ifinder/files.js:67-107` | Reuse; no new preview backend. |
| F6 | **The picker ignores the admin's iFinder grant.** The picker routes check only "projects on" and "signed in"; the cloud picker next to them checks `permissions.integrations`. A user not granted iFinder in chat can still search it through a project. | `projectItemRoutes.js:509, 527-568` vs `:676-684` | A pilot group cannot be enforced. Fix before rollout. |
| F7 | **Search terms are logged** at info level with the user id. | `iFinderService.js:215-220` | A works council blocker. Fix in the first slice, before autocomplete makes it keystroke-level. |
| F8 | **Titles leak in shared projects.** A member who cannot open a linked document still sees its title in the item list, and the title reaches the model in the "unavailable" list. | `LocalKnowledgeProvider.js:157-181`, `ItemTextService.js:142-170` | Data protection blocker for shared projects. |
| F9 | **Linked documents are cut at 10,000 characters** (about four pages) by default. | `IFinderHandler.js:51` | A better browser alone does not make better answers (PM pre-mortem P1). |
| F10 | Upstream errors lose their status: a bad query (`Vertrag (2024`), a forbidden profile and a timeout all become 500. | `IFinderService._handleError`, `errorResponse.js:246-262` | Map to problem+json codes. |
| F11 | Projects have no server-side batch add for the iHub tier; the iFinder tier already accepts `POST /items {items}`. No de-duplication by document id. | `ProjectService.js:582-720`, `projectIFinderHandlers.js:316-366` | One batch shape for both tiers. |
| F12 | Each linked document costs two iFinder calls per read, behind a 256-entry cache shared by all users of a process. | `IFinderHandler.js:96-133`, `SourceHandler.js:19-22` | 150 linked documents × several users can thrash; watch after launch. |

## 3. The concept

### 3.1 One sentence

Replace the two iFinder tabs with **one iFinder browser** that searches like iFinder (the user's profiles
under their real names, the profile's own facets, snippets, metadata, paging, preview), lets people
**collect documents across searches and profiles**, and only at the end asks **how** they enter the
project: *these N documents* or *this search, kept up to date*.

### 3.2 Principles every role agreed on

1. **Same search as iFinder.** Same profile, same query, same hits in the same order and the same count as
   the searchbar. Since Q2 was answered (2026-12-10: iFinder inside an iHub chat), this is measured at the pilots
   (plan 6.4), not an acceptance test. If iHub shows other hits, users go back to
   downloading (user pre-mortem #1).
2. **The profile is the scope and is always visible.** "Search in: *Verträge (SharePoint)*"; a fixed
   profile shows as text with a lock, never hidden. The profile decides the facets.
3. **Decide how to add after seeing results**, not before.
4. **Nothing is copied.** Linked means linked; every read uses the reader's own iFinder rights.
5. **Limits and rights are shown before, not after:** room left, duplicates, documents that cannot be
   opened, rights in shared projects.
6. **The server decides** labels, facet kinds, what is addable and what a match is; the client renders.
7. **No query text in logs, metrics, spans or audit.**

### 3.3 Where it lives

Inside the existing **"Add documents" dialog**, which widens when the iFinder tab is picked: from
`max-w-3xl` (768 px) to `max-w-6xl` (1152 px) and up to 88 % of the viewport height. Below 640 px it is a
full-screen sheet. The kind tabs stay at the top, so Upload or Web page stay one click away and no second
modal opens. No new top-level route (so no `KNOWN_ROUTES` change).

The UX designer proposed a true full-screen overlay; the UI designer kept the widened dialog. Both keep the
project context and the one focus trap; the difference is the frame. The widened dialog wins for now, with
the UI designer's own pre-mortem as the condition: on a 1366 × 768 laptop only about two results fit, so
the dialog header collapses once the iFinder tab is active, and the usability test runs on that screen
size. If it still feels cramped, the same component goes full screen.

Rejected: today's `max-w-3xl` modal (no room), a side panel (too narrow; kept for "Add to project" from
chat), a page (new route, leaves the project context), an iframe of the searchbar (auth, CSP, theming,
bypasses the allow-list).

### 3.4 Layout

```
┌ Add documents to "Ausschreibung Stadtwerke 2026"   [Upload][Text][Web][Page][Cloud][iFinder]   Room 12 of 100  ✕ ┐
│ Search in [Verträge (SharePoint) ▾]   [🔍 rahmenvertrag hosting                                       ] [Search] │
├ Filters ───────────┬ 143 results · Sort [Relevance ▾] · [Select page] · [Keep this search] ─┬ Preview ────────────┤
│ Source  Type  Date │ [PDF ×] [2025 ×]                                                       │ title, metadata,   │
│ Author  Folder ▸   │ ☑ Rahmenvertrag_Hosting_2024.pdf                         In selection  │ highlighted        │
│ (the profile's     │   SharePoint › Einkauf › Verträge · M. Huber · 12 Mar 2025 · 1.2 MB    │ passages,          │
│  own facets,       │   "…der Auftragnehmer verpflichtet sich zur …"                          │ [Show document]    │
│  with counts)      │ ☑ Nachtrag 2 …                                             In project  │ [Open in iFinder]  │
│ (Folder is a tree) │   [Load 20 more]                                                        │                    │
├────────────────────┴──────────────────────────────────────────────────────────────────────┴────────────────────┤
│ 12 selected · from 2 profiles  [View] [Clear]                                         [ Review and add (12) → ] │
└──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

High-fidelity mockups of every screen, light and dark, desktop and phone:
**[designs/mockups.html](designs/mockups.html)** (open it in a browser). Light-mode screenshots:

| Screen | |
| --- | --- |
| 1. Project page, today and the proposed entry point | ![Project page](designs/screens/s1.png) |
| 2. Search mode: profile, autocomplete, facets, results, selection | ![Search mode](designs/screens/s2.png) |
| 3. The folder facet without a query | ![Folder facet](designs/screens/s3.png) |
| 4. Preview pane | ![Preview](designs/screens/s4.png) |
| 5. Review and add (and the smart-collection variant) | ![Review and add](designs/screens/s5.png) |
| 6. Project item list after adding | ![Item list](designs/screens/s6.png) |
| 7. States: iFinder unavailable, no profiles, limit reached, no results | ![States](designs/screens/s7.png) |
| 8. Admin: reading length on the iFinder integration (D-3) | ![Reading length](designs/screens/s8.png) |
| 9. Phone layout | ![Phone](designs/screens/s9.png) |

### 3.5 Main flow

```mermaid
flowchart TD
  A[Project page: Add documents] --> B[Tab iFinder: overlay opens<br/>profile = last used or default]
  E[Empty project: Search iFinder] --> B
  B --> C[Search, or pick a folder in the Folder facet<br/>without a query]
  C --> D[Results with snippets and metadata<br/>facets of the profile with counts]
  D -->|filter, sort, page, switch profile| D
  D --> F[Tick results<br/>selection survives pages, queries, profiles]
  F -->|more searching| C
  D -->|Keep this search| R2
  F -->|Review and add| R1[Review: These N documents<br/>room, duplicates, rights, size]
  R1 <-->|switch| R2[Review: This search, kept up to date<br/>live count, sample, uses best N]
  R1 --> X[Add]
  R2 --> X
  X -->|all added| Z[Back on project page<br/>new rows marked, Undo]
  X -->|some failed| P[Overlay stays open<br/>reasons per document, Retry failed]
```

### 3.6 How documents enter a project

| Choice in the review | Becomes | What the user is told |
| --- | --- | --- |
| **These N documents** (default from the selection) | N `ifinder-document` items in one request, deduplicated by document id | "Linked: read from iFinder with each reader's rights." |
| **This search, kept up to date** (default from "Keep this search") | One `ifinder-query` item that now stores profile, query, **structured filters** and sort | "143 documents match now. The project uses the best **[20 ▾]** each time it is asked." plus the top 5 |
| **Add to this collection** (smart-collection projects only, the only mode there) | Membership in the iFinder smart collection | "Also visible in iFinder." |

Not offered in iHub-tier projects: "put them into a smart collection". It would quietly create a second,
private project with other sharing rules (UX D6, user "two worlds" pre-mortem). Decision for the product
owner: section 9, D-5.

### 3.7 Entry points

| Entry point | Release |
| --- | --- |
| Project page → Add documents → iFinder (user and admin projects) | MVP |
| Empty project: "Search iFinder" tile next to Upload and Web page | MVP |
| Edit a saved search: opens the browser with query, profile and filters restored | MVP |
| Smart-collection project → Add documents (same browser, collection mode) | MVP |
| Chat answer source card → "Add to project…" (side panel, project chooser) | v1.1, the most valuable follow-up; planned as slice S12 after S7 (plan 5.2, 2026-12-10) |
| iFinder searchbar hit menu → "Add to iHub project" | Later, needs the iFinder Apps team |

### 3.8 Expanding the folder tree

The folder facet expands one level at a time with the call iFinder's searchbar uses (provided by the
product owner, 2026-12-02; the same internal search API as `getconfiguration`, which iHub already relies
on). Each click on a folder asks for that node's direct children, with their counts:

```
GET /internal-api/v2/search
    ?action=getfacetentries
    &sName=navigationTree              the hierarchical facet of the profile
    &hierarchicalFacets=navigationTree
    &sPath=Wiki%1FPSO%1FInstallationen node path, levels joined by U+001F
    &profileId=<Base64 profile id>     as in getconfiguration
    &sSearchTerm=*                     or the current query
    &sFilter0=--application.keyword|[Image]   active filters; "--" excludes, "++" includes (one is required)
    &start=0&termSort=&appLanguage=de&sSearchMode=multiword
```

- **Server side:** `POST …/facets/navigationTree/_search` with `{ node: ["Wiki", "PSO"] }` maps to this call,
  as the user (the same token path as `getconfiguration`), with the current query and the structured filters
  translated to `sFilterN`. It answers `{ items: [{ value, label, count }], complete: true }`.
- **No depth trimming or "may be incomplete" note:** the call returns the direct children, so the terms-facet
  workaround of section 2 (F4) is not needed.
- **Fallback:** if the call fails (older iFinder, 403 without `fi_ifinder_allow`), the folder facet is hidden
  and the other facets still work; the user can still search.
- **Watch:** it is an internal API, so a recorded response per supported iFinder version goes into the tests,
  as for `getconfiguration`.

## 4. Scope and phasing

### MVP: what fixes the three complaints

| Complaint | MVP must contain |
| --- | --- |
| "We are not leveraging the profiles" | Profile first and always visible; facets, labels and sort from the profile (`facetConfig`); switching keeps the query and the selection, clears filters and says so; fallback facets when the profile config cannot be read. |
| "Not using our iFinder search like in the app" | Same hits and count as the searchbar (acceptance test); IntraFind query syntax; snippets with highlighted terms; source, folder path, author, date, size; "Open in iFinder". |
| "No real browser" | Browse without a query (newest first); facets with counts and chips; the **folder tree as one more facet** (the profile's hierarchical facet, in the filter column, with or without a query); "Load 20 more" and sort; selection across pages, queries and profiles; "In project" marks; preview pane; room left shown live. |

Under the browser, the MVP also needs:

- **Hardening (first slice):** `mayUseIntegration` on the picker routes and item kinds (F6); no query text
  in logs (F7); read `isDefault` (F3); upstream errors as problem+json codes (F10); abort upstream calls
  when the client goes away; `documentId` up to 1024 characters as in chat.
- **Batch add** on `POST /api/projects/{projectId}/items` with `{ items }` for the iHub tier, the shape the
  iFinder tier already uses: one write, dedupe, partial quota reported per document.
- **Rights in shared projects (gate for general availability):** a member who cannot open a linked
  document sees "1 document you cannot open", not its title; the model gets a count, not names; the
  review and share dialogs say that each member sees only what iFinder allows them. A stored search profile the reader may not use is
  never sent to iFinder (it would silently search their default); the item says "search profile not
  available to you" instead.
- **Reading length (D-3):** **one** setting on the **iFinder integration**, "Characters read per document",
  with **one default for every read**: 50,000 characters, for linked project documents, saved-search hits and
  the chat tool alike (today projects read 10,000 and the chat tool 50,000, so chats do not change). How much a
  task needs depends on the use case, so there is no per-use default: the assistant can still ask for less
  (the tool's `maxLength`), for example when a summary needs only the first 10,000 characters. Whether a
  document goes to the model whole is decided per turn from the room left: the model's context window, minus
  what the answer needs, minus what the request already holds. A document that does not fit is searched in
  iFinder for the passages that match the question (the search filtered to its id), not cut to a fixed share.
  *(Changed 2026-12-02: the earlier "at most half of the context window per document" is dropped; see the
  implementation plan, O1 and S10.)* Projects keep their
  existing guard: above `loadAllMaxTokens` (50,000 tokens) a project is searched, not read whole. The new
  installation field needs a config migration and the same default in `server/defaults/`. *(Corrected in the
  implementation plan, K5: it is an integration installation value, so it ships as iFinder definition release
  1.3.0 in `server/defaults/integration-definitions/`, not as a numbered config migration.)*

### v1.1

"Attach from iFinder" in the chat input and "Explore this search" on the model's iFinder searches
(section 11); "Add to project" from chat answer sources; autocomplete (`/_autocomplete`, queries never logged); "Recently
used" documents; clicking a metadata value adds it as a filter; viewer-side health of linked documents
("not found in iFinder", "no access for you").

### Later

The answer-first search app and picking from smart collections and other projects (section 11); saved searches that act as a scope (the stored query and filters narrow, the model's question ranks inside
them; see D-2); "freeze for submission" snapshots (D-6); "Add to iHub
project" in the searchbar; similar documents in the preview; read-cost work (one call per document,
iFinder-backed retrieval for large link sets).

## 5. Architecture in short

Details and evidence: [02 Engineering](2026-12-01%2002%20Engineering%20(Senior%20Engineer).md), section 2.

- **iHub proxies every iFinder call as the user** through `IFinderService._apiRequest` / `httpFetch`, so
  the SSL whitelist, proxy and outbound metrics apply. The browser never talks to iFinder directly.
- **Endpoints** (same gate plus `mayUseIntegration`). Shown here under `/api/projects/pickers/ifinder`; section 11.5 moves the search, profile and facet routes under `/api/integrations/ifinder` so the chat and the search app can use them:

  | Method and path | Purpose |
  | --- | --- |
  | `GET …/profiles` | `{ items, defaultProfile, fixed, hint, capabilities }` (today `{ profiles, … }`; our own client is the only caller, changed in the same release) |
  | `GET …/profiles/{profileId}` | The profile's facets with server-decided labels and kinds (`terms`, `tree`, `date`), sort options, `source: ifinder \| fallback` |
  | `POST …/_search` | Query, **structured** filters (compiled and escaped on the server), sort, `limit`, `cursor` → `{ items, nextCursor, total, facets }`; snippets as safe segments, never iFinder HTML; `inProject` marks when `projectId` is sent |
  | `POST …/facets/{facetId}/_search` | More values of one facet, value prefix, or folder children (`node`) → `{ items, nextCursor: null, complete }` |
  | `POST /api/projects/{projectId}/items` with `{ items }` | Batch add, ≤ 200, dedupe, `{ items, added, alreadyMember, skipped }` |

- **Data:** `ifinder-query` refs gain optional `filters` (structured, ≤ 20) and `sort`. Existing items stay
  valid; project items are data, so no config migration for them.
- **Client:** a shared `client/src/features/ifinder-browser/` folder, not under `projects/`, because the same browser serves the chat and the search app (section 11) (`IFinderBrowser`, `IFinderQueryBar`, `IFinderFacetPanel`,
  `IFinderTree`, `IFinderResultList`, `IFinderSelection`, `IFinderReview`) with hooks `useIFinderSearch`
  (abort per request, sequence guard), `useIFinderProfileConfig`, `useIFinderFacetValues`,
  `useSelection` (sessionStorage per project as a convenience). Reuse `CheckableList`,
  `IFinderProfileSelect`, `DocumentPreviewModal`, `ProjectUsageBar`. `CloudFileBrowserShell` is the wrong
  shape (drive → folder → file with client-side sort) and stays as it is. The browser takes a starting state
  (profile, query, filters) and a **destination** (project, chat, smart collection, search app); only the
  destination decides the review step and the footer.
- **Telemetry:** `ihub.projects.picker.requests` and `.duration` by `operation` and `outcome`;
  `ihub.projects.items.linked` by kind, origin and outcome; spans through `withRetrievalSpan('ifinder')`.
  Closed label sets; never a query, filter value, profile id, document id or title.
- **Accessibility:** the result list is a multi-select listbox with roving focus; folders are an ARIA tree;
  facets are fieldsets; one polite live region for results, one for the selection; no drag and drop; Undo
  without timeout.

## 6. Delivery plan

| # | Slice | Size |
| --- | --- | --- |
| 1 | Hardening: integration grant, no query logs, `isDefault`, error mapping, abort, `documentId` 1024 | S |
| 2 | Profile config: parse `facetConfig` and translations, fallback facets, `GET …/profiles/{id}` | M |
| 3 | `POST …/_search` with filters, sort, cursor, facets, snippet segments, `inProject`, rate limit, telemetry | M |
| 4 | Facet values and folder children | M |
| 5 | Batch add for the iHub tier, admin route too | M |
| 6 | The browser UI replacing `IFinderDocumentPicker`, with selection, review, preview, states | L |
| 7 | Saved search with filters: live count, sample, "uses best N" | M |
| 8 | The Folder facet as a tree in the filter column | S/M |
| 9 | Rights in shared projects: title redaction, counts to the model, share notice | M |
| 10 | Reading length on the iFinder integration, bounded by the model's context window (config + migration) | S |
| — | v1.1: Add to project from chat, autocomplete, recently used | S–M each |

Slices 1–10 are the release. 1 ships first and on its own: it fixes problems that exist today.

## 7. Consolidated pre-mortem

*It is June 2027. The browser shipped in March. Usage is flat and the product owner says "it is still not
strong".* The 50 failure stories of the six roles collapse into ten. L = likelihood, I = impact.

| # | What went wrong | Raised by | L | I | Mitigation in this concept |
| --- | --- | --- | --- | --- | --- |
| 1 | **The works council stopped it.** Search terms (and with autocomplete, keystrokes) were in the logs with user ids. | Admin, Engineer | H | Very H | F7 fixed in slice 1; no query text anywhere; data-protection section written before rollout; release note lists every logging change. |
| 2 | **Shared projects leaked or confused.** Members saw titles of HR documents they cannot open, or got different answers to the same question. | Admin, User, UX, PM, Engineer | M | Very H | Slice 9 gates GA: redacted titles, counts to the model, plain notices in review and share. |
| 3 | **Different hits than iFinder.** Facets or profiles did not match the searchbar (403 on `getconfiguration`, legacy `_facet.*` names, iFinder 6.8). Users went back to download and upload. | User, PM, Engineer | M–H | H | Profile facets from `getconfiguration`; fallback set marked as such; parity acceptance test with two pilot customers' real profiles; ask iFinder for a public profile-config endpoint. |
| 4 | **The browser was great, the answers were not.** The assistant still read four pages per document, or the project switched to search mode after 80 linked documents and answers got vague. | PM, UX, User | H | H | Reading length in the MVP (D-3); token estimate in the review; nudge to "keep this search" above 20 selected; tell users when a project is too big to read whole. |
| 5 | **Saved searches were misunderstood.** "143 match" was read as "143 are used"; a broad search pulled in offers for other customers. | PM, UX, User, Admin | H | H | Count, "uses the best N" and the top 5 side by side before saving; filters including date; admin cap on hits. |
| 6 | **The pilot did not gate.** Everyone found it through the project dialog; iFinder saw load nobody had sized. | Admin, Engineer | M | M | F6 fixed in slice 1; gate = the existing iFinder grant. |
| 7 | **Too slow.** Facets plus snippets on 20 million documents took 3–6 s; clicks piled up. | All but User | M | H | Abort stale requests; facets only on page 1; keep old results visible while loading; interactive timeout shorter than the 30 s tool timeout; p95 alert; load test on a pilot-sized index. |
| 8 | **The folder tree lied.** Small folders were missing in big SharePoint trees. | Engineer, User | H on big sources | M | Use the searchbar's `getfacetentries` call, which lists the direct children of a node (3.8), instead of the terms-facet workaround. |
| 9 | **Silent profile substitution.** A removed or missing profile made iFinder search the user's default; projects kept "working" with wrong documents. | Admin, User | M | H | Item marked "search profile no longer available, choose another"; never substitute silently; admin report before removing a profile. |
| 10 | **Scope creep delayed everything,** or the overlay felt too heavy for adding one known document. | PM, UX | M | M–H | Hold the MVP line in section 4; fast path: query → Enter → Space → Ctrl+Enter adds 1–3 documents without the review. |

## 8. Questions nobody asked yet

Merged from all six documents; the owner is who should answer.

| # | Question | Owner |
| --- | --- | --- |
| Q1 | What does "a real browser" mean to you: a folder tree like a file explorer, or a full search with facets and multi-select? **Answered: both, and the folder tree is just one more facet.** | Product owner |
| Q2 | "Like in the app": the iFinder searchbar, or iFinder search inside an iHub chat app? **Answered by the product owner (2026-12-10): iFinder inside an iHub chat (reading b below).** Parity with the searchbar is no longer a GA criterion; the plan keeps the parity run as a measurement (plan O3, 6.4), and the main search stays on the public API (plan O4). | Product owner |
| Q3 | Can iFinder offer a public profile configuration and a public tree facet? **Answered: rely on what exists today: `getconfiguration` and the calls behind the iFinder tools (`search` with `filter`, `returnFacets`, `sort`, `from`; `getFacetValues`; `discover`; `getMetadata`; `getContent`). The product owner will provide the call that expands the folder tree.** | iFinder Search / Apps team |
| Q4 | Are document ids stable across moves, renames and re-indexing? **Answered: yes. When iFinder cannot keep an id, the document is deleted and comes back with a new one, so the old item shows "removed in iFinder".** | iFinder Core team |
| Q5 | May iHub tell an adder that "4 of 6 members cannot open this"? **Answered: no impersonation for now; the fixed notice stays.** | Security, data protection officer |
| Q6 | Must a tender's document set be frozen at submission? **Answered: no (D-6).** | Product owner |
| Q7 | How many documents does a real project hold? **Answered: mostly a few; in extreme cases hundreds.** Design for a few; hundreds must still work (batch add up to 200, the nudge to keep a search). | Customer success |
| Q8 | Do searches from iHub count against iFinder licences, and does iFinder log them? **Answered: iFinder logs them when its query-logging flag is set, which is the default.** The data-protection documentation says so; iHub adds no query logging of its own. | Sales, iFinder product management |
| Q9 | Do users understand "These N documents" / "This search, kept up to date"? **Answered: probably not; admins do.** So the review step defaults to "These N documents" for everyone, and "Keep this search" stays available but secondary (a link, not an equal choice). Confirmed by the product owner on 2026-12-02 for release 1; a wording test with the pilots decides whether it later becomes an equal choice (plan O2). | UX research |
| Q10 | Should projects offer other profiles or another default than chat? **Answered: no. Projects use the same profiles as chat; there is no project-specific profile configuration (D-9 dropped).** | Product owner |
| Q11 | Should a saved search be an iFinder personal profile? **Answered: not yet.** | Product owner, iFinder team |
| Q12 | "Send to iHub project" in the iFinder searchbar? **Answered: not yet.** | Both product owners |

### Q2 and Q6, explained

**Q2.** Your original complaint was "we are not using our iFinder search integration like in the app". That
can mean two things, and they lead to different work:

- **(a) Like iFinder's own search page (the searchbar).** Then "like" means the same hits in the same order,
  the profile's facets, snippets, preview, folder tree. The concept's acceptance test (same query, same
  profile, same hits and count as the searchbar) follows this reading.
- **(b) Like iFinder inside an iHub chat app.** Then "like" means the same plumbing the chat already uses:
  the "Search in" profile picker of the chat input, the same allow-list and grants, the same iFinder tools,
  and the same source cards with preview and attach.

The concept currently does both: it looks and searches like (a) and is built on (b). Answer this if one of
them matters more, for example if parity with the searchbar is not required.

**Q6.** A linked iFinder document is read live: when someone changes it in iFinder, the project changes too.
For a tender, that can be wrong after submission: weeks later, questions about the bid should be answered
from the documents as they were on submission day, not as they are now. The question is whether a project
needs a "freeze" that keeps a copy of each linked document at that moment (D-6). A copy keeps text out of
iFinder's access control, so it needs a security review.

## 9. Decisions

### Decided by the product owner (2026-12-01)

| # | Decision | Consequence |
| --- | --- | --- |
| D-1 | **Replace** the two iFinder tabs outright; no flag that brings back the old picker. | No compatibility shim. A pilot is gated with the existing iFinder grant (`permissions.integrations`), which slice 1 makes the picker respect (F6). The admin's "off = today's behaviour" is dropped. |
| D-2 | A saved search reads **the best N of its query and filters**, with the count and "uses the best N" visible. | Ships in release 1. "Scope for the model's question" stays a later, separate decision. |
| D-3 | Read linked documents **further than 10,000 characters, with the context in mind**, **configured on the iFinder integration**, and **one default, not different ones per use**. | One installation setting, default 50,000 characters for every read; the assistant can ask for less; what reaches the model is decided per turn from the room left, and a document that does not fit is answered from iFinder passages; details in section 4. |
| D-9 / Q10 | **No project-specific iFinder settings.** Projects use the same profiles as chat. | The project settings block and admin screen 8 for projects are dropped; the only new setting is the reading length on the iFinder integration (D-3). |
| Q1 / D-7 | A real browser is **both** a faceted search and a folder tree, and **the folder tree is just one more facet**. | No separate Browse mode or Search/Browse switch: the profile's hierarchical facet appears as a "Folder" tree in the filter column, next to type, author and date, with or without a query. Children are loaded per level with the searchbar's `getfacetentries` call (section 3.8), so the tree is complete. |

### Decided by the product owner (2026-12-02)

| # | Decision | Consequence |
| --- | --- | --- |
| D-4 | A saved search **counts as its hits** against "items per project". | A saved search that uses the best 20 takes 20 of the project's items; the review step and the item row say so. |
| D-5 | **No** "add to an iFinder smart collection" from ordinary projects. | Smart-collection projects keep their own mode (screen 5b); ordinary projects link documents or keep a search. |
| D-6 | **No** "freeze for submission". | Linked documents stay live; no copies of iFinder content. This also settles Q6. |
| D-8 | Smart-collection projects get the normal profile picker (Q4 answered: ids are stable). | Each document is read in the profile it was added with. |
| D-10 | **Yes:** the browser's iFinder routes go under `/api/integrations/ifinder/*` in release 1, answering `{ items }`. | No later breaking move; the chat and the search app use the same routes. |

All decisions of this concept are now taken (the implementation plan's O5 is still open, see its section 2.1). Q2 ("like in the app") was the last one; the product owner answered
it on 2026-12-10 with reading (b), iFinder inside an iHub chat.

## 10. Conflicts between the roles and how they were resolved

| Topic | Positions | Resolution |
| --- | --- | --- |
| Folder browsing | PM: v2. UX: a separate Browse mode. User: MVP. Engineer: possible today with gaps. | Decided by the product owner: release 1, and the folder tree is one more facet, not a mode (Q1 / D-7). |
| Smart collection as an add mode | Brief strawman: yes. PM: only in collection projects. UX and user: confusing. | Only in collection projects (D-5). |
| Saved-search meaning | PM: scope semantics now. UX and admin: best N, visible and capped. | Best N now, scope later (D-2). |
| New configuration | Engineer: none in v1. Admin: a full settings block and a flag. | No flag (D-1). One new setting, the reading length on the iFinder integration (D-3); no project-specific iFinder settings (D-9). |
| Autocomplete | UX: designed in. PM: not MVP. Admin: only without logging. | v1.1, after the logging fix. |
| Container | UX: full-screen overlay. UI: the add dialog widened to 1152 px. | Widened dialog, collapsing header, tested on 1366 × 768 (section 3.3). |
| Paging | UX: numbered pages (stable position, screen-reader orientation). UI: "Load 20 more" (matches the cursor API, footer stays reachable). | Decided: "Load 20 more", because the API is cursor-based. Focus moves to the first new row, the live region announces "Showing 21–40 of 143", `PageDown` on the last row loads more. The UX document is updated. |
| Terminology | Brief: "linked document", "live search", "basket", "profile". User: "live" sounds like type-ahead; "scope" means nothing; "profile" only with iFinder's names. | UI says "Search in", "These N documents", "This search, kept up to date", "Keep this search", "In project", "selected"; to be tested (Q9). |

## 11. Beyond projects: the search app, the chat, and a simple picker

**Added 2026-12-01 after the product owner's review.** The browser is tied to projects only by its last step.
Built as one component with a starting state and a destination, it also serves the search app and the chat.
Smart collections and other projects get a simpler picker instead (11.4). Mockups:
screens 10–13 in [designs/mockups.html](designs/mockups.html).

| Use | Starts from | Destination | Already there |
| --- | --- | --- | --- |
| **Enterprise search app** | A question | Answer, then results; "Ask about these N", "Add to project…", "Add to smart collection…" | Chat, answer basis, iFinder tools, the browser |
| **Add to the chat's context** | The chat input's attach menu | Attach N documents to this chat | Chat attaches one iFinder document by reference (`pendingDocument.js:158-182`, same ref as projects) and opens cloud browsers from the attach menu |
| **Explore this search** | An iFinder search the model ran | Any of the above | The answer's sources keep the query and profile of each search (`server/services/sources/producers/ifinder.js:133-175`) |
| **From a project or smart collection** (a simple picker, not the browser) | "From a project or collection" in the add dialog or the chat's attach menu | A project or this chat | The add dialog's "From another project" tab (`ProjectLinkTab.jsx`) already picks documents from another project; `SmartCollectionsService` lists collections and their documents and adds documents |

| Screen | |
| --- | --- |
| 10. Search app: answer, no answer (results first), results with destinations | ![Search app](designs/screens/s10.png) |
| 11. Attach from iFinder in the chat | ![Chat attach](designs/screens/s11.png) |
| 12. Explore this search, and the shared chat without it | ![Explore this search](designs/screens/s12.png) |
| 13. From a project or smart collection: a flat pick list with a local filter | ![From a project or collection](designs/screens/s13.png) |

### 11.1 The enterprise search app: answer first

**Decided by the product owner:** the search app competes with the iFinder searchbar. It starts with the
question, not with browsing. It answers the question directly and offers a switch to the results; when
there is no answer, it shows the results instead.

- **Configurable per app (product owner):** admins choose how the app works: answer first with the results one
  click away, results first with the answer one click away, or results only. A keyword-only query (no
  question) opens the results first (Q16, answered yes).
- **Who answers (Q15, answered):** iHub's model with the iFinder tools, not iAssistant.
- **What it is:** an ordinary iHub app whose start screen is a search field with "Search in [profile ▾]",
  not an empty chat. Admins configure it like any app (pinned profile, model, prompt, groups). No new
  top-level route, so no `KNOWN_ROUTES` change. Proposed as an app setting (for example a start view
  "search"), which needs a schema field and a config migration for existing apps' defaults.
- **One question, two answers at once:** the question starts a chat turn grounded in iFinder **and** the
  browser's search with the same query and profile, in parallel. The answer streams in; the results are
  ready behind the switch **Answer | Results (143)**, so switching costs nothing.
- **When there is no answer:** the server already names what an answer is based on
  (`run/ended.answerBasis`, kinds `ifinder`, `iassistant`, …, or the model's own knowledge). When the
  basis has no document kind, or the app is set to results only, the Results view opens
  directly with "No answer from your documents. Here are the results." The client never decides this
  from tool ids; it reads the server's basis.
- **From results back to the model:** "Ask about these 12" continues as a chat with the 12 documents
  attached; "Ask a follow-up" under the answer does the same with the cited documents.
- **Parity:** the "same hits as the searchbar" acceptance test (section 3.2) applies to the Results view
  unchanged; it is what lets the app compete.

### 11.2 Add to the chat's context

"iFinder documents…" in the chat input's attach menu opens the browser with the destination "this chat".
The footer reads "Attach 5 to this chat". The admin's iFinder grant is already checked on
this path (`server/services/chatFiles/fileSources.js:167`).

**Not built yet (product owner, Q13):** a context budget or a "create a project instead" hint. The existing
chat limits on attachments apply.

**Built (2026-12-15):** "iFinder documents…" in the chat's "+" menu opens the browser in a dialog
"Attach from iFinder" (`client/src/features/chat/ifinder/`, destination
`destinations/chatDestination.js`). Documents attach by reference, up to 20 at once; the browser's
texts take the chat's words through `destination.wording` (`ifinderBrowser.chat.*`). The footer reads
"Review and attach (N)", not "Attach 5 to this chat".

**Changed (2026-12-15, product owner): in a chat a search is a scope, not the best N.** "Attach this
search" attaches no documents; the chat keeps the search's query, filters and profile as the chat
setting `integrationSearches.ifinder` (`destination.searchUse: 'scope'`). Every iFinder tool call of
the chat (search, facet values, discover) adds the query and the compiled filters as filters and runs
in the search's profile (`server/services/integrations/ifinder/chatSearch.js`); the model's own query
only ranks. Filters are compiled per call with the user's profile (`savedSearchScope.js`, shared with
the project's saved search), so a filter that no longer fits fails the call instead of widening it.
D-2 (best N) still holds for projects.

### 11.3 Explore this search

A search step the model ran ("Searched Verträge (SharePoint) for „SLA Verfügbarkeit" · 12 hits") gets
"Explore this search". **Explore mainly means the user sees the result list** of that search: the browser
opens with that query and profile, and the profile's facets work as usual.

- **Server-sent:** per the CLAUDE.md rule that the server decides run activity, the server marks the step
  `explorable` and sends the starting state; the client does not derive it from the tool id.
- **Filters:** the model writes raw IntraFind filters (`application.keyword:PDF`), and the source record drops
  them today. The server keeps them with the run step; the browser shows them as one removable chip,
  "Filters from the assistant", and no conversion into facet chips. The client never sends raw filter
  strings: `POST …/_search` takes an optional `explore: { chatId, stepId }`, and the server looks up the
  filters it recorded for that step (only for the chat's owner, not in a shared view) and applies them
  until the chip is removed.
- **Decided by the product owner: never in shared chats.** A shared chat is a read-only view of someone
  else's work, and Explore would start new searches from it; the server does not send `explorable` for a
  shared view. (A shared chat's activity row shows the search terms today; hiding them is a separate
  decision.)

### 11.4 From a project or a smart collection: a simple picker

**Decided by the product owner:** adding documents from a smart collection or from another project is a
separate, simpler step, not the search browser. Collections and projects are short and mostly flat: the
user picks, or types a keyword that filters the list locally. Facets and paging would only get in the way.

- **Build on what exists:** the add dialog already has "From another project"
  (`client/src/features/projects/components/item-dialog/ProjectLinkTab.jsx`): pick a project from a searchable
  list, tick its documents, add them as links. Today it leaves smart collections out
  (`ProjectItemsSection.jsx`, `fetchLinkSources`) and has no filter over the documents.
- **Extend it:** rename it "From a project or collection"; list "Projects" and "iFinder smart collections" in
  two groups; over the picked list add a local keyword filter ("7 of 38 match · 1 already in the project"), "Select all" for what the
  filter shows, sort by name or date, and the existing "In project" marks.
- **What gets added:** from a project, links to the original (`project-item`, as today); from a smart
  collection, linked iFinder documents (`ifinder-document`), read in the collection's profile, so D-8 applies.
- **Also in the chat:** the chat's attach menu gets "From a project or collection…" with the same picker and
  the destination "this chat".
- **The local filter** runs in the browser over titles and file names; it sends nothing to the server and
  logs nothing.

### 11.5 What this changes in release 1

- **Build the browser as a shared component** (section 5) with the destination as a parameter. Release 1
  still ships only the project destination.
- **Put the browser's server routes under the integration, not under projects:** for example
  `GET /api/integrations/ifinder/profiles`, `POST /api/integrations/ifinder/documents/_search`,
  `POST /api/integrations/ifinder/facets/{facetId}/_search`. Routes created under
  `/api/projects/pickers/ifinder` in release 1 would have to move later, which is a breaking change. The
  project-only parts (`inProject` marks, the batch add) stay with projects. This replaces the paths in
  section 5 and turns D-10 into "move `…/pickers/ifinder/*` to the integration in release 1".

### 11.6 Order

| Step | Content |
| --- | --- |
| v1.1 | Chat attach (11.2) and Explore this search (11.3); the routes are already shared |
| v1.2 | The answer-first search app (11.1) |
| v1.1 | From a project or smart collection (11.4): a small extension of an existing tab |

### 11.7 Pre-mortem for the extension

*It is late 2027 and the search app lost to the searchbar.*

| # | What went wrong | L | I | Mitigation |
| --- | --- | --- | --- | --- |
| E1 | **Answers were slower than the searchbar's results.** Users typed a keyword, waited eight seconds for an answer they did not want, and went back to iFinder. | H | H | Results load in parallel and are one click away; a keyword-only query opens Results first (Q16); admins can set an app to results first; p95 of time to first results is a release criterion. |
| E2 | **Confident wrong answers.** The answer contradicted the documents it cited, and the app was blamed, not the model. | M | H | The basis check only tells whether documents were used, not whether each claim is supported, so it cannot guarantee document-only answers; citations on every claim make each one checkable, and "Show all results" stays visible. A claim-level grounding check is not in scope. |
| E3 | **Two search experiences drifted apart.** The app's results stopped matching the searchbar after an iFinder upgrade. | M | H | The parity test in CI against recorded responses; profile facets from iFinder, not iHub. |
| E4 | **Explore leaked search terms.** A copied chat link or an export showed the model's queries to the wrong reader. | L | H | Never in shared chats (decided); the server omits `explorable` in every shared or exported view. |
| E5 | **Chats overflowed.** Users attached 40 documents to one chat; answers got vague, costs rose. | M | M | The existing chat attachment limits; a budget is not built yet (Q13). |

### 11.8 Questions and decisions for the extension

| # | Question | Answer |
| --- | --- | --- |
| Q13 | Chat context budget before iHub suggests a project? | Not built yet. |
| Q14 | Positioning against the iFinder searchbar? | Not a concern: build what is necessary. |
| Q15 | Who answers in the search app? | iHub's model with the iFinder tools. |
| Q16 | Should a keyword-only query open Results first? | Yes. |
| UI | Does the search app answer by default? | Configurable per app (answer first, results first, results only). |
| UI | Which of the model's filters become facet chips in Explore? | None; Explore shows the result list, the assistant's filters stay one chip. |

**Decided by the product owner:** the search app competes with the searchbar (11.1); it starts with the
question and answers directly, with a switch to results and the results as fallback (11.1); shared chats
never offer Explore (11.3); smart collections and other projects get their own simple picker, not the search
browser (11.4).

**Decided by me, to confirm:** the search app is an app with a search start view, not a new page; answer and
search run in parallel; the "no answer" fallback reads the server's answer basis; the browser's routes move
under the iFinder integration in release 1 (11.5); chat attach and Explore come before the search app.

