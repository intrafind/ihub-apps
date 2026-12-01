# iFinder browser for projects

**Date:** 2026-12-01
**Status:** Proposed. The product owner decided D-1, D-2, D-3 and Q1 on 2026-12-01 (section 9); D-4 to D-10 are open.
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
| F4 | **No folder API, but a folder tree exists.** `navigationTree` indexes every path prefix; iFinder's internal search has a "children of this node" facet, the public API does not. A terms-facet workaround works but can miss small folders in large trees. | `NavigationTreeProcessor.java`, `RequestBuilder.java:589-591, 915-940` | Browse works today with an honest "may be incomplete" note; ask iFinder for a public tree facet. |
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
   the searchbar. This is an acceptance test, not an aspiration. If iHub shows other hits, users go back to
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
| 8. Admin: project settings | ![Admin settings](designs/screens/s8.png) |
| 8b. Admin: reading length on the iFinder integration (D-3) | ![Reading length](designs/screens/s8b.png) |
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
| Chat answer source card → "Add to project…" (side panel, project chooser) | v1.1, the most valuable follow-up |
| iFinder searchbar hit menu → "Add to iHub project" | Later, needs the iFinder Apps team |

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
- **Reading length (D-3):** one setting on the **iFinder integration**, "Characters read per document"
  (default 100,000; today projects read 10,000 and the chat tool 50,000). It is the default for linked
  project documents that store no length of their own, and the upper bound for the chat tool, which keeps
  its 50,000 default. **Context comes first:** the length actually read is the smaller of the setting and
  half of the model's context window (characters ÷ 4 as the token estimate), so one document never
  crowds out the question and the rest of the project. A document cut there is marked as cut on its item
  and in the answer. Projects keep their guard: above `loadAllMaxTokens` (50,000 tokens) a project is
  searched, not read whole, so long documents are chunked and searched rather than pasted.
  Saved-search hits keep their own cap of 10,000 characters per hit. The new installation field needs a
  config migration and the same default in `server/defaults/`.

### v1.1

"Add to project" from chat answer sources; autocomplete (`/_autocomplete`, queries never logged); "Recently
used" documents; clicking a metadata value adds it as a filter; viewer-side health of linked documents
("not found in iFinder", "no access for you").

### Later

Saved searches that act as a scope (the stored query and filters narrow, the model's question ranks inside
them; see D-2); "freeze for submission" snapshots (D-6); a public tree facet in iFinder; "Add to iHub
project" in the searchbar; similar documents in the preview; read-cost work (one call per document,
iFinder-backed retrieval for large link sets).

## 5. Architecture in short

Details and evidence: [02 Engineering](2026-12-01%2002%20Engineering%20(Senior%20Engineer).md), section 2.

- **iHub proxies every iFinder call as the user** through `IFinderService._apiRequest` / `httpFetch`, so
  the SSL whitelist, proxy and outbound metrics apply. The browser never talks to iFinder directly.
- **Endpoints** under `/api/projects/pickers/ifinder` (same gate plus `mayUseIntegration`):

  | Method and path | Purpose |
  | --- | --- |
  | `GET …/profiles` | `{ items, defaultProfile, fixed, hint, capabilities }` (today `{ profiles, … }`; our own client is the only caller, changed in the same release) |
  | `GET …/profiles/{profileId}` | The profile's facets with server-decided labels and kinds (`terms`, `tree`, `date`), sort options, `source: ifinder \| fallback` |
  | `POST …/_search` | Query, **structured** filters (compiled and escaped on the server), sort, `limit`, `cursor` → `{ items, nextCursor, total, facets }`; snippets as safe segments, never iFinder HTML; `inProject` marks when `projectId` is sent |
  | `POST …/facets/{facetId}/_search` | More values of one facet, value prefix, or folder children (`node`) → `{ items, nextCursor: null, complete }` |
  | `POST /api/projects/{projectId}/items` with `{ items }` | Batch add, ≤ 200, dedupe, `{ items, added, alreadyMember, skipped }` |

- **Data:** `ifinder-query` refs gain optional `filters` (structured, ≤ 20) and `sort`. Existing items stay
  valid; project items are data, so no config migration for them.
- **Client:** a new `item-dialog/ifinder/` folder (`IFinderBrowser`, `IFinderQueryBar`, `IFinderFacetPanel`,
  `IFinderTree`, `IFinderResultList`, `IFinderSelection`, `IFinderReview`) with hooks `useIFinderSearch`
  (abort per request, sequence guard), `useIFinderProfileConfig`, `useIFinderFacetValues`,
  `useSelection` (sessionStorage per project as a convenience). Reuse `CheckableList`,
  `IFinderProfileSelect`, `DocumentPreviewModal`, `ProjectUsageBar`. `CloudFileBrowserShell` is the wrong
  shape (drive → folder → file with client-side sort) and stays as it is.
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
| 8 | **The folder tree lied.** Small folders were missing in big SharePoint trees. | Engineer, User | H on big sources | M | "May be incomplete, search instead" when `complete: false`; public tree facet requested from iFinder (`FacetSpecTree` exists internally). |
| 9 | **Silent profile substitution.** A removed or missing profile made iFinder search the user's default; projects kept "working" with wrong documents. | Admin, User | M | H | Item marked "search profile no longer available, choose another"; never substitute silently; admin report before removing a profile. |
| 10 | **Scope creep delayed everything,** or the overlay felt too heavy for adding one known document. | PM, UX | M | M–H | Hold the MVP line in section 4; fast path: query → Enter → Space → Ctrl+Enter adds 1–3 documents without the review. |

## 8. Questions nobody asked yet

Merged from all six documents; the owner is who should answer.

| # | Question | Owner |
| --- | --- | --- |
| Q1 | What does "a real browser" mean to you: a folder tree like a file explorer, or a full search with facets and multi-select? **Answered: both, and the folder tree is just one more facet.** | Product owner |
| Q2 | "Like in the app": the iFinder searchbar, or iFinder search inside an iHub chat app? | Product owner |
| Q3 | Can iFinder offer a public profile-configuration endpoint and a public tree facet (`node`), and in which release? Is `getconfiguration` a supported dependency until then? | iFinder Search / Apps team |
| Q4 | Are document ids stable across moves, renames and re-indexing? | iFinder Core team |
| Q5 | May iHub tell an adder that "4 of 6 members cannot open this"? It would need reading as each member. (Admin: no impersonation.) | Security, data protection officer |
| Q6 | Must a tender's document set be frozen at submission? | Bid managers at two customers, legal |
| Q7 | How many documents does a real project hold: 40 or 400? | Customer success |
| Q8 | Do searches from iHub count against iFinder licences or rate limits? Does iFinder log them on its side? | Sales, iFinder product management |
| Q9 | Which words do users understand: "These N documents" / "This search, kept up to date" / "Keep this search", and in German? | UX research (first-click test, en and de) |
| Q10 | Should projects offer other profiles or another default than chat? | Product owner with two admins |
| Q11 | Should a saved search be an iFinder personal profile, visible in both products? | Product owner, iFinder team |
| Q12 | Do we need "send to iHub project" in the iFinder searchbar, and who owns it? | Both product owners |

## 9. Decisions

### Decided by the product owner (2026-12-01)

| # | Decision | Consequence |
| --- | --- | --- |
| D-1 | **Replace** the two iFinder tabs outright; no flag that brings back the old picker. | No compatibility shim. A pilot is gated with the existing iFinder grant (`permissions.integrations`), which slice 1 makes the picker respect (F6). The admin's "off = today's behaviour" is dropped. |
| D-2 | A saved search reads **the best N of its query and filters**, with the count and "uses the best N" visible. | Ships in release 1. "Scope for the model's question" stays a later, separate decision. |
| D-3 | Read linked documents **further than 10,000 characters, with the context in mind**, and **configure it on the iFinder integration**. | One installation setting, default 100,000 characters, bounded by half of the model's context window; details in section 4. |
| Q1 / D-7 | A real browser is **both** a faceted search and a folder tree, and **the folder tree is just one more facet**. | No separate Browse mode or Search/Browse switch: the profile's hierarchical facet appears as a "Folder" tree in the filter column, next to type, author and date, with or without a query. The "may be incomplete for very large sources" note stays until iFinder offers a public tree facet. |

### Still open

The roles made these decisions on their own. The recommendation is given first.

| # | Decision | Recommendation | Why it matters |
| --- | --- | --- | --- |
| D-4 | Does a saved search count as 1 item or as its hits against "items per project"? | As its hit limit (the admin's view): the limit must mean what users think it means. Announce it. | Changes numbers users see. |
| D-5 | Offer "add to an iFinder smart collection" from iHub-tier projects? | No in the MVP; smart-collection projects keep their own mode. | Avoids a hidden second project. |
| D-6 | "Freeze for submission" (snapshot of linked documents)? | Not in the MVP; ask Q6. Snapshots copy access-controlled content and need a security review. | The user ranked it "should"; legal may need it. |
| D-8 | Smart-collection projects: default profile only, or any profile? | Default only until Q4 is answered. | A collection is read in one profile. |
| D-9 | New project settings block (`projects.ifinder`: offered profiles, default profile, saved-search hit cap)? | Yes, this minimal set, with a migration and defaults in `server/defaults/`. The reading length lives on the iFinder integration (D-3). The admin's full list (timeouts, per-group rights for saved searches, diagnostics screen) follows after the pilot. | The engineer wanted no new config in v1; the admin needs caps. |
| D-10 | `GET …/profiles` changes from `{ profiles }` to `{ items }` in the same release. | Yes; no external caller found. | A breaking change to an internal route. |

## 10. Conflicts between the roles and how they were resolved

| Topic | Positions | Resolution |
| --- | --- | --- |
| Folder browsing | PM: v2. UX: a separate Browse mode. User: MVP. Engineer: possible today with gaps. | Decided by the product owner: release 1, and the folder tree is one more facet, not a mode (Q1 / D-7). |
| Smart collection as an add mode | Brief strawman: yes. PM: only in collection projects. UX and user: confusing. | Only in collection projects (D-5). |
| Saved-search meaning | PM: scope semantics now. UX and admin: best N, visible and capped. | Best N now, scope later (D-2). |
| New configuration | Engineer: none in v1. Admin: a full settings block and a flag. | No flag (D-1). Reading length on the iFinder integration (D-3); a minimal project block for the rest (D-9). |
| Autocomplete | UX: designed in. PM: not MVP. Admin: only without logging. | v1.1, after the logging fix. |
| Container | UX: full-screen overlay. UI: the add dialog widened to 1152 px. | Widened dialog, collapsing header, tested on 1366 × 768 (section 3.3). |
| Paging | UX: numbered pages (stable position, screen-reader orientation). UI: "Load 20 more" (matches the cursor API, footer stays reachable). | Decided: "Load 20 more", because the API is cursor-based. Focus moves to the first new row, the live region announces "Showing 21–40 of 143", `PageDown` on the last row loads more. The UX document is updated. |
| Terminology | Brief: "linked document", "live search", "basket", "profile". User: "live" sounds like type-ahead; "scope" means nothing; "profile" only with iFinder's names. | UI says "Search in", "These N documents", "This search, kept up to date", "Keep this search", "In project", "selected"; to be tested (Q9). |
