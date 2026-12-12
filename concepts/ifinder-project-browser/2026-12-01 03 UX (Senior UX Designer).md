# UX: adding iFinder documents to iHub projects

> This is one role's view, written before the merge. The product owner's decisions and the merged
> concept are in [README.md](README.md); where they differ from this document, the README wins.

Role: Senior UX Designer. I own flows, information architecture, the interaction model, states and
accessibility. The visual designer owns the visual mockups; the wireframes here are low-fidelity and only
fix structure and behaviour.

Severity scale used in section 1 (Nielsen):
**4** stops the task or causes data or trust problems · **3** major: slows most users down or leads to
wrong results · **2** minor, but users notice · **1** cosmetic.

---

## 1. Heuristic review of today's flow

The task: "Put the 8 contracts with supplier X from 2025 into my project", or "Keep everything in the
HR policy folder available to this project".

### Step 0: finding the entry point

| # | Problem | Heuristic | Sev | Where |
|---|---|---|---|---|
| 0.1 | When a project has no documents, the empty table lists the kinds of documents ("Add files, text, web pages, … or iFinder documents") but has no button. The only way in is the "Add documents" button in the section header. | Recognition over recall | 2 | `client/src/features/projects/components/ProjectItemsTable.jsx:331-340` |
| 0.2 | A chat answer cites iFinder documents, but a source card has no "Add to project" action. Users have to find the document a second time, inside the project. | Flexibility, efficiency | 3 | `client/src/features/chat/sources/sourceActions.js:49-57, 80-92` |
| 0.3 | In a smart-collection project the "Add" button is disabled once the collection is full. The reason is only in a `title` tooltip, which keyboard and touch users never see. | Visibility of system status | 2 | `ProjectItemsSection.jsx:280-291` |

### Step 1: choosing what to add (before searching)

| # | Problem | Heuristic | Sev | Where |
|---|---|---|---|---|
| 1.1 | iFinder appears as two tabs, "iFinder document" and "iFinder search". Users have to decide **how** documents enter the project (one fixed document or a live query) **before** they have seen a single result. That decision only makes sense after searching. | Match with the real world; error prevention | 3 | `server/services/projects/kinds/linkKinds.js:108-146`, `AddProjectItemDialog.jsx:151-168` |
| 1.2 | Both tabs use the same icon (`magnifying-glass`), so they cannot be told apart at a glance. | Consistency | 1 | `linkKinds.js:111, 130` |
| 1.3 | The tab list uses `role="tab"` but has no `tabpanel`/`aria-controls` and no arrow-key handling. Screen-reader users hear "tab" and expect arrow keys, which do nothing. | Accessibility (4.1.2) | 2 | `AddProjectItemDialog.jsx:146-169` |
| 1.4 | The dialog is a `max-w-3xl` modal. There is no room for filters, a result list and a preview side by side. | Aesthetic, minimalist (wrong container) | 3 | `AddProjectItemDialog.jsx:133` |

### Step 2: choosing where to search (search profile)

| # | Problem | Heuristic | Sev | Where |
|---|---|---|---|---|
| 2.1 | The profile selector is hidden when the user has one profile or a fixed one. Nothing says where the search runs, so a missing document looks like "iFinder doesn't have it". | Visibility of system status | 2 | `ItemPickers.jsx:431` |
| 2.2 | When loading the profiles fails, the picker silently falls back to an empty list. The server sends a `hint` (`forbidden` for a user without `fi_ifinder_allow`, `unavailable`, `no-profiles`), but the client ignores it. A user without the iFinder feature sees a working search box that fails only when they search. | Error prevention; help users recover | 3 | `ItemPickers.jsx:375-377`; hint sent at `server/routes/projectItemRoutes.js:531-536` |
| 2.3 | Switching profile silently drops the results and the picked document, with no message and no undo. | User control | 2 | `ItemPickers.jsx:507-511` |
| 2.4 | In a smart-collection project the profile list is removed on purpose, and the search runs in the default profile only. A document the user finds in the iFinder searchbar under another profile cannot be found here, and nothing explains why. | Visibility; match with the real world | 3 | `ProjectItemsSection.jsx:212-217` |

### Step 3: searching and judging results

| # | Problem | Heuristic | Sev | Where |
|---|---|---|---|---|
| 3.1 | A search returns at most 10 results by default (server maximum 50). There is no total count, no paging, no sort and no filters. Anything beyond a lookup of a known title fails. | Flexibility; efficiency | **4** | `ItemPickers.jsx:546-589`; `server/validators/projectSchema.js:575-581` |
| 3.2 | Each result shows only the title, MIME type and URL. The server already returns author, last modified date, teasers (snippets), file name and size, but none of it is shown. Enterprise titles repeat often ("Vertrag.docx", "Protokoll"), so users cannot tell the hits apart. | Recognition over recall | 3 | `ItemPickers.jsx:579-584` vs `server/sources/IFinderHandler.js:311-324` |
| 3.3 | There is no autocomplete, even though users get one in the iFinder searchbar and iFinder offers `_autocomplete`. | Consistency with known patterns | 2 | `ItemPickers.jsx:517-529` |
| 3.4 | There is no preview. The URL tab of the same dialog has one, and `documentPreview/` exists, but the iFinder tab offers neither. | Consistency; error prevention | 3 | `ItemPickers.jsx:256-265` (URL) vs. none for iFinder |
| 3.5 | Documents already in the project are not marked. The dialog builds `existingUrls` but passes it only to the URL crawl, so adding a duplicate is easy. | Error prevention | 3 | `ItemFormBody.jsx:265-270`, `AddProjectItemDialog.jsx:108` |
| 3.6 | Results are `aria-pressed` buttons used as single selection. Clicking a picked result again does not unpick it, screen readers announce "pressed" instead of "selected", and the list has no list semantics for selection. | Accessibility (4.1.2); user control | 2 | `ItemPickers.jsx:561-577` |
| 3.7 | The only confirmation of the pick is the text "Selected: …" **below** a scrolling list (`max-h-56`), often out of view. | Visibility of system status | 2 | `ItemPickers.jsx:591-597` |

### Step 4: adding

| # | Problem | Heuristic | Sev | Where |
|---|---|---|---|---|
| 4.1 | **One document per dialog.** "Add" closes the dialog after one document. Adding 8 documents means opening the dialog 8 times, searching 8 times and re-picking the profile 8 times. This is the core of the product owner's complaint. | Efficiency; flexibility | **4** | `ItemFormBody.jsx:216-232` (closes at :225) |
| 4.2 | "Add" is enabled before anything is picked, and the error appears only after submitting. | Error prevention | 2 | `ItemFormBody.jsx:344`, `:70-71` |
| 4.3 | "Name" and "Pinned (always in the prompt)" are shown for every kind. "Pinned" is system jargon, and its cost (tokens) is not shown. | Match with the real world | 1 | `ItemFormBody.jsx:284-316` |
| 4.4 | Nothing says that a linked iFinder document is read with **each viewer's own rights** (`credentials: 'reading-user'`). In a shared project, other members may get "No access", and the person adding the document is never told. | Help users recognize errors before they happen | 3 | `linkKinds.js:113` |
| 4.5 | After adding, the dialog closes and the list refreshes. There is no message, no highlighted new row and no undo. | Visibility; user control | 2 | `ItemFormBody.jsx:222-225` |

### Step 4b: the saved search ("iFinder search" tab)

| # | Problem | Heuristic | Sev | Where |
|---|---|---|---|---|
| 4b.1 | The saved search is set up blind: one text field, no test run, no match count and no sample of what the model will read. Filters cannot be set (`refSchema` has `query`, `searchProfile` and `maxResults` only), and `maxResults` is not exposed. | Visibility; error prevention | **4** | `ItemPickers.jsx:610-642`; `linkKinds.js:135-143` |
| 4b.2 | One hint sentence is the only explanation of what "live" means ("read whenever the project is used"). Nothing says how many documents the project will use, that results change over time, or that rights apply per reader. | Help and documentation | 3 | `ItemPickers.jsx:633-638` |
| 4b.3 | An existing saved search can only be edited as a text field again. The user cannot get back to "the search I saw". | Recognition over recall | 3 | `EditItemDialog.jsx` uses the same `LinkKindPicker` (`ItemPickers.jsx:658-694`) |

### Consistency inside the same dialog

The cloud tabs (`CloudFileBrowserShell.jsx`: drives, breadcrumbs, search, sort, multi-select, a count of
selected files with their size) and the site crawl (`SiteCrawlPanel.jsx:108-168`: select all or none,
"already added" marks, "N more fit into the project", a live status) are **stronger browsers than the
iFinder tab**, even though iFinder is IntraFind's own product. Severity 3 for consistency and brand.

---

## 2. Entry points

| # | Entry point | Behaviour | Release |
|---|---|---|---|
| E1 | **Project page: "Add documents" → tab "iFinder"** | The add dialog grows into the full-screen iFinder browser (section 3). The two iFinder tabs become one tab, "iFinder"; how the documents enter the project is decided at the end. | **MVP** |
| E2 | **Empty project** | The empty state gets action tiles: "Search iFinder", "Upload files", "Add a web page". "Search iFinder" opens E1 directly in the iFinder tab. Shown only to people who can edit the project. | **MVP** (cheap) |
| E3 | **Edit a saved search** (item row → Edit) | Opens the browser with its query, profile and filters restored and the review sheet in "Saved search" mode. Without this, a saved search stays blind after it is created. | **MVP** |
| E4 | **Smart-collection project: "Add documents"** | Same browser. The only mode is "Add to this collection", the room is counted against 200 documents, and there is no add-mode choice. | **MVP** |
| E5 | **Chat answer → source card → "Add to project…"** | For iFinder sources: pick a project (re-use the project list and "who will see it" labels from `CopyToProjectDialog`), add the document as a linked document, show the result inline. Bulk variant: "Add the N cited iFinder sources to a project…". | **Fast follow (v1.1)**; highest-value non-MVP item |
| E6 | **Chat answer → "Keep this search in a project"** | Turns the iFinder search the answer made into a saved search, opening E3's review with the query and profile filled in. | Later; needs the answer's query and profile exposed by the server |
| E7 | **Create project → "Start from an iFinder search"** | Creates the project, then opens E1. | Later |
| E8 | **iFinder searchbar → bulk action "Send to iHub project"** | The reverse direction, from `BulkHeader`. It needs iFinder work and a cross-product handshake. | Later; question for PM and the iFinder team |
| E9 | **Admin project editor** | Shares `AddProjectItemDialog`, so it gets the browser for free. Admin search runs with the admin's own rights, which matters for shared admin projects (pre-mortem F2). | MVP (inherited) |

Not an entry point: the chat input's project picker (`ChatProjectPicker.jsx`). It chooses projects, not
documents, and adding "add documents" there would mix two tasks into one control.

---

## 3. Information architecture and the main flow

### 3.1 Container decision: a full-screen overlay that grows out of the add dialog

| Option | For | Against | Verdict |
|---|---|---|---|
| Modal (today, `max-w-3xl`) | Familiar; cheap | No room for facets, a result list, a preview and a basket at once. Bulk work feels cramped. | Rejected |
| Side panel over the project page | The project list stays visible, so "already in project" can be seen | 400–560 px is too narrow for facets and a list with snippets. Two scroll areas compete. | Rejected for projects. **Re-used** for E5 (chat → add to project), where the task is small. |
| Dedicated page (`/projects/:id/add/ifinder`) | Deep-linkable; the back button works; most space | Needs a new top-level route in both `KNOWN_ROUTES` lists (the CLAUDE.md rule). Leaving the project page breaks the mental model "I am adding to this project". Losing the basket on navigation is easy. | Rejected for MVP |
| **Full-screen overlay (`role="dialog"`, `aria-modal`)** | Most space; keeps the project context underneath; one clear exit ("Done" or "Cancel"); the focus trap and Escape stack already exist in `Modal.jsx`; becomes a full-screen sheet on phones unchanged | Not deep-linkable; a reload loses the state | **Chosen** |

How it opens: the user opens "Add documents" (the normal dialog) and picks the **iFinder** tab. The same
dialog expands to full screen. The kind tabs stay at the top, so "Upload" or "Web page" is one click
away, and no second modal is stacked on the first. Reloading loses the basket, so the basket is kept in
`sessionStorage` per project and offered back ("Restore your 12 selected documents?"). That is a
convenience: the overlay works without it.

### 3.2 IA of the overlay

```
iFinder browser (overlay)
├── Header: [kind tabs]  "Add to: <project name>"  room: 12 of 100 items left   [Cancel]
├── Scope bar: Search in [profile ▾]   mode: (Search | Browse folders)
├── Query bar: [combobox with autocomplete]  [Search]
├── Left column: Filters (facets of the profile) / Folder tree (Browse)
├── Centre: Results header (count · sort · page size · "Select page" · "Keep this search")
│           Active filter chips
│           Result list (listbox, multi-select)
│           Pagination
├── Right column (optional): Preview pane of the focused result
└── Footer (sticky): Basket summary "12 selected (3 profiles)" [View] … [Review and add →]
    └── Review sheet (drawer from the right, inside the overlay)
        ├── What to add: (●) The 12 selected documents  (○) This search, kept up to date
        ├── Consequences: room, size estimate, rights, live vs. fixed
        ├── List of the selection (remove ×) / saved-search definition and sample
        └── [Back]  [Add 12 documents]
```

### 3.3 Main flow (search)

```mermaid
flowchart TD
  A[Project page: Add documents] --> B[Add dialog: tab iFinder]
  E2[Empty project: Search iFinder] --> B
  B --> C[Overlay opens\nfocus in query field\nprofile = last used or default]
  C --> D[Type query\nautocomplete suggestions]
  D --> E[Results: count, snippets, metadata\nfacets of the profile with counts]
  E --> F{Refine?}
  F -- facet / sort / profile switch --> E
  F -- next page --> E
  E --> G[Tick results\nSpace / checkbox / Select page]
  G --> H[Basket grows\nsticky footer: N selected]
  H -->|more searching| D
  E -->|"Keep this search"| R2
  H -->|Review and add| R1[Review sheet\nmode = Documents]
  R1 <-->|switch mode| R2[Review sheet\nmode = Saved search\nlive count + sample + max docs]
  R1 --> V{Checks}
  R2 --> V
  V -- over the room / duplicates / no access --> R1
  V -- ok --> X[Confirm]
  X --> Y{Result}
  Y -- all added --> Z[Overlay closes\nproject page, new rows highlighted\nbanner: 12 added · Undo]
  Y -- partial --> P[Review sheet stays open\nfailed items marked with reason\nRetry failed / Drop failed]
  P --> X
```

One-line version: **search → filter → tick across pages → review → choose "these documents" or "this search,
kept up to date" → add → back on the project page with the new rows highlighted and Undo.**

The choice of how to add comes **last**, in the review sheet, and has two entries: "Review and add" from
the basket (Documents preselected), and "Keep this search" in the results header (Saved search
preselected). There is one confirm surface for both, and the choice can be switched there without losing
anything.

What a smart collection means in this flow:
- In a smart-collection project (iFinder tier) the review sheet has one mode, "Add to this collection".
  The mode choice is hidden.
- In an iHub-tier project, "Put them into an iFinder smart collection" is **not** offered in the MVP.
  A smart collection is a different project (private, at most 200 documents, no sharing; see the tier
  concept, D5). Offering it as a third way to add would quietly create a second project from inside the
  first. See section 10, D6.

### 3.4 Browse flow (profile → folder drill-down)

iFinder has no folder endpoint. The searchbar already shows folders as **hierarchical facets**
(`Filters/Filter/TreeFilter/Hierarchical.ts`, with lazy `getfacetentries`, and a "folder" filter type with
an expand modal). Browse is therefore a different view of the same search:

```mermaid
flowchart LR
  S[Scope bar: Browse folders] --> T[Folder tree = hierarchical facet\nof the profile, top level = sources]
  T --> N[Expand node\nlazy load children with counts]
  N --> L[Select node\nresults = all documents in that folder\nquery '*', sort by name]
  L --> BC[Breadcrumb: Source › Folder › Subfolder]
  L --> SEL[Tick documents / Select all in folder]
  L --> KEEP[Keep this folder\n= saved search with path filter\nnew files appear automatically]
  SEL --> H[Basket] --> R[Review and add]
  KEEP --> R
```

Rules:
- "Browse folders" is shown only when the profile has a hierarchical facet. Otherwise the toggle is
  hidden, and a help tip says "This search profile has no folder view".
- A query typed while browsing searches **inside the selected folder**. A chip "In: /HR/Policies ×" makes
  the scope visible and removable.
- "Select all in this folder (37)" ticks every document of the folder up to the room left (see 4.10).
  Above the nudge threshold (4.10) the sheet suggests "Keep this folder" instead.

---

## 4. Interaction details

### 4.1 Switching the search profile
- The control is labelled **"Search in"** and shows the profile name. The term "search profile" is used
  in help and tooltips, because the searchbar's own label is "Current search profile is …".
- On open, the profile is the one last used in this browser, then the user's default
  (`defaultProfile`).
- When the user switches:
  - **The query is kept** and the search runs again in the new profile.
  - **Filters are cleared**, because facets differ per profile. A note under the chips says "2 filters
    were removed: they do not exist in *Legal*", with "Switch back".
  - **The basket is kept.** Each basket entry remembers its profile, and the linked item stores
    `searchProfile` already. The basket summary shows "12 selected · from 2 profiles".
  - The result page goes back to 1, and focus stays on the profile control.
- One profile: the control turns into a static text "Search in: *Contracts*", so the scope stays visible
  (fixes 2.1). A fixed profile (pinned by an admin): static text plus a lock icon and a tooltip saying an
  administrator set it.
- Smart-collection project: see the question in section 9 (Q3). Until it is answered, show a static
  "Search in: *Default*", and the help says why.

### 4.2 Autocomplete
- The query field is an ARIA 1.2 combobox (`aria-autocomplete="list"`). Suggestions come from iFinder
  `_autocomplete` for the **current profile**, after 2 characters, debounced by 200 ms, at most 8.
- The suggestions are completions of the query only, never documents. A document in the list would make
  Enter ambiguous between searching and picking that document.
- Enter always runs the text as typed and never picks the first suggestion on its own. Arrow keys move
  through the suggestions; Escape closes them first, then clears the field, then closes the overlay
  (layered Escape).
- Later: "Recent searches" when the field gets focus while empty (stored per user and per browser).

### 4.3 Facets
- The facets and their order come from the profile's configuration, the same blocks the searchbar uses.
  The client never chooses them (in line with "the server decides labels"). The server sends the facet
  labels in the user's language.
- Each facet is a `fieldset` with a `legend`. The top 5 values show with counts, followed by "Show N
  more" (`aria-expanded`), which opens an inline list with a search field over the facet's values
  (iFinder `facets/{id}/_search`).
- Several values in one facet combine with **OR**; different facets combine with **AND**. Users already
  know this from the searchbar.
- Every change runs the search again immediately, debounced by 300 ms. There is no "Apply" button on
  desktop. On phones, filters open in a sheet that has an "Apply" button showing a live count ("Show 34
  results"), like the searchbar's mobile `apply-all-filters`.
- A facet value with 0 hits is hidden, unless it is selected: it then stays visible with "0", so the user
  can untick it.
- Date facets offer presets (last 7 days, last 30 days, this year, custom range). The timeline from the
  searchbar is not needed in the MVP.
- Active filters appear as chips above the results, each removable with ×, plus "Clear all".
- Clicking a metadata value in a result (author, type) adds it as a filter, as the searchbar's
  `filter-search` action does. This is v1.1.
- Excluding a value (the searchbar's "negate") comes later. The chip model must leave room for a
  "not" state.

### 4.4 Result list
- 20 results at a time (10 today), with a **"Load 20 more"** button below the list. No infinite
  scroll. *Changed after the merge:* the first draft had numbered pages; the API is cursor-based, so
  "Load more" was chosen. Its accessibility conditions: focus moves to the first new row, the live
  region announces "Showing 21–40 of 143", the position is kept across preview and back, and the
  list stops at 1,000 results with "Narrow your search to see more".
- Each row has:
  - a checkbox;
  - a file-type icon (with a text equivalent);
  - the **title**, with the query terms in bold from the teaser;
  - a **metadata line**: source or location · author · last modified · size;
  - a **1–2 line snippet**;
  - **state badges**: "In project", "In basket" and "Other profile".
- Sort options: relevance, newest, oldest, title. The server decides which sorts a profile supports.
- The header shows the count "143 results for "Vertrag" in *Contracts*", the sort, "Select page", and
  "Keep this search".

### 4.5 Selection basket
- The selection is keyed by document id and profile, and it **survives** paging, new queries, filter
  changes and profile switches. Only "Clear" or a successful add empties it.
- The sticky footer shows "12 selected · ~3.4 MB · from 2 profiles [View] [Clear]" and the primary
  button "Review and add (12) →".
- "View" opens the review sheet (4.9) in Documents mode. Each entry can be removed there.
- "Clear" with more than 5 items does not ask for confirmation. Instead the footer shows
  "Selection cleared · Undo" until the next selection change. There is no timeout, see 6.
- Drag and drop is **not** used. The 2025 prior art proposed a drag-and-drop basket; it fails
  WCAG 2.5.7 unless there is a second path, and adds nothing over checkboxes.

### 4.6 "Already in project" marks
- A result that is already a linked document of the project (same document id) shows a checked,
  disabled checkbox and an **"In project"** badge. It counts as "already added" in the status line,
  as `SiteCrawlPanel` does.
- The mark is text, not just greyed out: today's `CheckableList` uses `opacity-60`
  (`CheckableList.jsx:31`), which risks failing contrast (1.4.3).
- If a saved search of the project also matches the document: a quieter badge "Also covered by
  saved search *Verträge 2025*". This is v1.1, because it needs a server-side check.

### 4.7 Preview
- **Enter** on a focused row, or a click on its title, opens the **preview pane** on the right. The
  pane is not modal. Space stays reserved for ticking.
- The pane shows:
  - the title, metadata as a description list, and the teaser passages with hits;
  - the document rendering (the PDF rendition through the existing `documentPreview` viewer), loaded
    only on request ("Show document") to protect iFinder and the bandwidth;
  - actions: "Select" / "Selected ✓" (the same state as the row), and "Open in iFinder ↗".
- While the pane is open, ↑ and ↓ in the list update it, debounced by 250 ms, as in a mail client.
  Escape closes the pane and returns focus to the row.
- Below 1024 px the preview is a full-screen sheet with "← Back to results".

### 4.8 Keyboard model

| Context | Keys |
|---|---|
| Whole overlay | `Tab` / `Shift+Tab` move between regions: kind tabs → scope bar → query → filters → result header → list (**one tab stop**) → pagination → preview → footer. `Esc` closes the topmost layer: suggestions → preview → review sheet → overlay, asking "Discard 12 selected documents?" when the basket is not empty (`Modal` `isDirty`). |
| Result list (`role="listbox"`, `aria-multiselectable="true"`, roving `tabindex`) | `↑` / `↓` move · `Home` / `End` jump to the first or last row · `Space` ticks or unticks · `Shift+↑/↓` extend the selection · `Ctrl/Cmd+A` selects the page (and announces it) · `Enter` opens the preview · `PageDown` / `PageUp` move focus by one visible screen of rows; on the last row, `PageDown` loads 20 more and moves focus to the first new row. |
| Fast path | `Ctrl/Cmd+Enter` anywhere in the overlay with 1–3 documents selected and no warnings (room, duplicates, access) adds them right away, without the review sheet. With warnings it opens the review sheet. A visible "Add now" link in the footer does the same, so the shortcut is not the only way. |
| Facets | Native checkboxes in `fieldset`s, Tab between them, Space ticks. |
| Folder tree | ARIA tree pattern: `→` expands, `←` collapses or goes to the parent, `Enter` selects the folder. |
| Shortcuts | `/` focuses the query field. It is active only when the focus is not in a text field, and can be turned off in a "Keyboard shortcuts" help (`?`), as WCAG 2.1.4 requires for character-key shortcuts. |

The row actions ("Open in iFinder") are **not** focusable children of the option. They are in the
preview pane, and on hover as mouse shortcuts with `tabindex="-1"`. A listbox option must not contain
interactive elements. This is the reason for choosing listbox over a grid: a much simpler screen-reader
experience ("Vertrag Lieferant X, selected, 3 of 20").

### 4.9 Review sheet and the choice of how to add

A drawer from the right, inside the overlay. Focus moves to its heading.

**Mode "These documents"** (the default from the basket)
- The list of the selection, grouped by profile, each entry removable.
- Checks, shown before the user confirms:
  - *Room*: "12 of 88 items left". When over the room: "Only 88 fit; remove 4 or remove items from the
    project". The add button is disabled with the reason as visible text, not only a tooltip.
  - *Duplicates*: they are removed automatically, with a note "2 were already in the project and were
    left out".
  - *Size estimate*: "About 45,000 tokens. That is close to the 50,000 the project reads in full; beyond
    that, chats search these documents instead of reading them all." The number comes from the server,
    and the text says it is an estimate.
  - *Rights* (shared projects only): "Everyone reads these documents with their own iFinder rights.
    Members who may not open a document will not see it in answers." This is a fixed message, not a
    per-member check; whether to check per member is question Q1.
- Primary button: **"Add 12 documents"**.

**Mode "This search, kept up to date"** (the default from "Keep this search")
- The definition: profile, query and filter chips, editable through "Change search", which takes the user
  back to the results with everything restored.
- A **live match count**: "143 documents match now". It is fetched when the sheet opens, with
  "Updated just now" and a refresh button.
- "The project uses the best **[20 ▾]** of them each time it is asked" (`maxResults`, 1–100). This is
  the most misunderstood part, so it sits next to the count, not hidden.
- A sample: "Top 5 right now" (titles only, which can be previewed).
- The name, prefilled from the query and the filters ("Vertrag · 2025 · PDF") and editable.
- The note "Counts as 1 item. New matching documents are included automatically; rights are checked for
  each reader."
- Primary button: **"Save search"**.

**Switching modes** keeps both the basket and the search definition. With documents ticked, the
saved-search mode adds a secondary checkbox, "Also add the 3 selected documents". It is off by default.

**Nudge toward a saved search:** when the basket goes above 20 documents, or when "Select all N results"
is used, an inline hint in the footer reads "Adding many documents? *Keep this search* instead: it stays
up to date and counts as 1 item." It never blocks.

### 4.10 Limits and estimates feedback
- The room is always visible in the header ("Room: 12 of 100 items"; for a collection, "of 200
  documents"). It turns amber at 80 % and red at 100 %, re-using the levels of `ProjectUsageBar`.
- Ticking more than fits is prevented at the checkbox: rows that no longer fit are disabled, with the
  status "The project takes no more documents", as `SiteCrawlPanel` already does. "Select page" and
  "Select all" tick only as many as fit and announce "Selected 8 of 20; the project is full".
- Tokens are estimated in the review sheet only, not per row: per-row numbers would be noise.

### 4.11 Partial failures in a bulk add
- The add is one request with a result per item. The UX needs to know for each document "added",
  "duplicate", "no access", "not found", "quota" or "iFinder error", not a single success or failure.
- When everything succeeds: close the overlay, focus the "Documents" heading of the project page, show a
  status banner "12 documents added from iFinder · **Undo** · Show", and highlight the new rows until the
  next interaction. Undo removes exactly those items, and stays available until the banner is dismissed
  or the page changes.
- When some fail: the overlay **stays open** on the review sheet. The added documents leave the basket
  (the same rule as `ItemFormBody.jsx:186-189`). Each failed entry keeps a reason in plain words ("You
  can no longer open this document", "iFinder did not answer"). The actions are **"Retry failed (3)"**,
  "Remove failed from selection" and "Done". The summary is announced in an alert region.
- When everything fails because iFinder is down: show an inline error with Retry, and keep the basket.

### 4.12 Undo and remove after the fact
- Each added item can be removed from the project's items table as today, including bulk removal.
- A saved search can be edited (entry E3) or removed. The item row shows the last known match count
  ("143 matches · uses top 20") and "Edit search".

---

## 5. States

| State | What the user sees | What they can do |
|---|---|---|
| **First use** (no query yet) | The scope bar, the query field with focus, a one-line hint "Search like in iFinder: words, "phrases", author:name", and, when the profile has folders, a "Browse folders" card. If an earlier session left a basket: "Restore 12 selected documents?" | Type, browse, restore |
| **Empty project** (entry E2) | Action tiles in the table's empty state: Search iFinder · Upload · Web page | Start any of them |
| **Loading** (first search) | The list region is `aria-busy`, with 5 skeleton rows; facets keep the previous values greyed out. The status says "Searching…" only after 400 ms (no flicker). | Keep typing, cancel by changing the query |
| **Slow search** (> 5 s) | Inline: "iFinder is taking longer than usual…" with **Cancel**; Cancel keeps the results shown and puts the query, profile, filters and sort back to theirs, and says so (2026-12-04). At 30 s: stop with "iFinder did not answer in time" and Retry. The basket is never affected. | Wait, cancel, retry |
| **No results** | "No documents for "X" in *Contracts*". Suggestions, each one action: remove the last filter (by name) · search in another profile (list the user's profiles with their counts when cheap) · check spelling (did-you-mean, when iFinder returns one) | One-click recovery |
| **iFinder unavailable** (5xx or network) | A banner in the overlay: "iFinder cannot be reached right now. Your selection is kept." Retry. The other tabs (Upload, Web page) stay usable. | Retry, switch tab |
| **Feature missing** (403, no `fi_ifinder_allow`) | The iFinder tab is shown **disabled** with the reason, "Your account may not search iFinder. Ask your administrator for access", taken from the profiles `hint=forbidden`. The search box is never offered. | Contact admin (link to the configured help or contact, if any) |
| **No profile** (`hint=no-profiles`) | The same pattern: "No search profile is available to you in iHub." For admins only: "Allowed profiles: check `allowedSearchProfiles`". | — |
| **Single or fixed profile** | Static text "Search in: *Contracts*", with a lock icon when fixed | — |
| **Room almost used up** (≥ 80 %) | The room indicator turns amber, with "8 more fit" | Continue |
| **Limit reached** | The checkboxes of rows not yet selected are disabled; status "The project takes no more documents"; footer link "Keep this search instead (1 item)" | Untick, save a search, remove items first |
| **Collection full** (200) | The same, worded for collections. On the project page the add button stays **enabled** and opens a short explanation instead of a disabled button with a tooltip (fixes 0.3) | Remove documents in the collection |
| **Document no longer accessible** (at add time) | That row in the review sheet is marked "You can no longer open this document" and excluded from the add | Remove it, add the rest |
| **Document no longer accessible** (later, in the project) | The existing item status, worded for iFinder documents: "No access for you" (amber), or "Removed in iFinder" (red), with "Remove from project" | Remove, or ask the owner |
| **Profile removed later** | A linked document or saved search whose profile is gone is marked "Search profile no longer available", with "Choose another" (re-validated as `checkSearchProfile` does) | Re-point |
| **Saved search returns 0 now** | The item row shows "0 matches right now" (amber), and Edit | Edit the search |
| **Offline / session expired** | The standard auth handling; the basket is kept in `sessionStorage` and restored after login | Log in again |

---

## 6. Accessibility (WCAG 2.2 AA, BITV 2.0, EN 301 549)

**Focus management**
- On open, focus goes to the query field. On a re-open with a restored state, it goes to the result
  list's focused row. On close, focus returns to the button that opened the overlay. After a
  successful add, focus goes to the project's "Documents" heading, with the banner announced.
- Opening the review sheet moves focus to its heading. Closing it returns focus to "Review and add".
  The preview pane works the same way: focus goes to its heading, and Escape returns it to the row.
- The overlay sets `aria-modal="true"` and uses the existing focus trap and overlay stack (`Modal.jsx`).
  The sheet and the pane are regions inside it, not nested modals, so there is only one trap.
- **2.4.11 Focus not obscured.** The sticky footer and sticky headers must not cover the focused row. Set
  `scroll-padding` on the list equal to the footer height.

**Live regions**
- One polite status region for search results, debounced to the last settled state: "143 results for
  Vertrag in Contracts, filtered by PDF and 2025. Page 1 of 8."
- A separate polite region for the basket: "Selected. 12 documents selected."
- The bulk outcome goes in an `alert` when some items fail, and in `status` otherwise.
- `aria-busy="true"` on the list while loading. Skeleton rows are `aria-hidden`.

**Controls**
- Facets: `fieldset`/`legend`. A value's label reads "PDF, 34 documents", because a bare "(34)" is read
  as "34" without context. "Show more" has `aria-expanded` and `aria-controls`.
- Filter chips: buttons labelled "Remove filter PDF". After a chip is removed, focus moves to the next
  chip, or to "Clear all".
- The listbox options are labelled by the title (`aria-labelledby`) and described by the metadata
  (`aria-describedby`); the snippet is not part of the accessible name, which keeps it short.
- Kind tabs: fix the tab pattern (`aria-controls`, a `tabpanel`, arrow keys), or make them a segmented
  radio group. Either way they must match their role (finding 1.3).

**Target size (2.5.8)**: checkboxes in rows and facets get a hit area of at least 24 × 24 CSS px through
the label padding. The 16 px boxes are fine visually; the clickable area is the label.

**Dragging (2.5.7)**: no function depends on dragging.

**Timing (2.2.1)**: Undo never times out. It disappears only on dismiss or on the next action.

**Redundant entry (3.3.7)**: the query, profile and filters carry over into the saved-search mode. The
name is prefilled.

**Reduced motion**: the dialog's expansion to full screen, the sheet slide-in and the row highlight are
cross-fades or instant under `prefers-reduced-motion: reduce`. The highlight of new rows uses a
persistent badge "New", not a pulsing animation.

**Contrast**: the "In project" mark and the disabled rows use text and an icon, not opacity alone.
Snippet highlights use bold weight, not only colour.

**Language**: facet labels and profile names come from iFinder and may be in another language than the
UI. Wrap them in `lang` when the server tells which language they are in (question Q8).

**Responsive behaviour**

| Width | Layout |
|---|---|
| ≥ 1280 px | Three columns: filters (260 px) · results · preview (420 px, opens on demand). The review sheet overlays the preview column. |
| 1024–1279 px | Filters and results. The preview replaces the filters column while it is open ("← Filters"). |
| 640–1023 px | Results only. "Filters (3)" opens a left drawer, and the preview is a full-screen sheet. |
| < 640 px (phone; Outlook pane or extension side panel if ever offered) | A full-screen sheet. The profile control is a full-width select at the top. "Filters (3)" opens a bottom sheet with "Show 34 results". The results are single-column cards with checkboxes. The basket is a sticky bottom bar: "12 selected · Review". The review sheet is a full screen with Back. The phone layout puts no keyboard shortcuts on screen. |
| 400 % zoom (1.4.10 reflow) | Must collapse to the phone layout without horizontal scrolling. Tested with the 1280 px viewport at 400 %. |

Tests to add: axe checks of the overlay in each state (`tests/e2e/accessibility.spec.js`) and a keyboard-only
e2e walk through the main flow. The `a11y-audit` skill applies.

---

## 7. Wireframes (low fidelity)

### W1: Search with filters (desktop, ≥ 1280 px)

```
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Add documents to "Supplier audit 2025"      [Upload][Text][Web page][Page][Cloud][▣ iFinder] │
│                                                       Room: 12 of 100 items        [Cancel ✕]│
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Search in [ Contracts ▾ ]      ( ● Search   ○ Browse folders )                               │
│ [🔍 vertrag lieferant x                                    ▾ suggestions ]  [ Search ]       │
├────────────────────┬─────────────────────────────────────────────────────────────────────────┤
│ FILTERS  Clear all │ 143 results for "vertrag lieferant x" in Contracts                      │
│                    │ Sort [Relevance ▾]  Per page [20 ▾]   [☐ Select page]  [⟲ Keep this search]│
│ Document type      │ Filters: [PDF ×] [2025 ×]                                               │
│ ☑ PDF        34    │ ─────────────────────────────────────────────────────────────────────── │
│ ☐ Word       21    │ ☑ 📄 Rahmenvertrag Lieferant X 2025                          In basket  │
│ ☐ Excel       6    │      SharePoint › Einkauf › Verträge · M. Huber · 12 Mar 2025 · 1.2 MB  │
│ Show 4 more        │      "…der **Lieferant X** verpflichtet sich zur Lieferung von…"        │
│                    │ ☑ 📄 Nachtrag 2 zum Vertrag                                   In project │
│ Modified           │      (disabled)  SharePoint › Einkauf › Verträge · …                   │
│ ○ Last 30 days     │ ☐ 📄 Vertrag Lieferant X – Entwurf                                       │
│ ● 2025             │      File share › Legal › Drafts · A. Klein · 02 Feb 2025 · 340 KB      │
│ ○ Custom…          │      "…Entwurf, nicht unterschrieben…"                                  │
│                    │ …                                                                       │
│ Author             │ ─────────────────────────────────────────────────────────────────────── │
│ ☐ M. Huber   18    │                  ‹ Prev   1 [2] 3 … 8   Next ›                          │
│ Show more / search │                                                                         │
├────────────────────┴─────────────────────────────────────────────────────────────────────────┤
│ 12 selected · ~3.4 MB · from 2 profiles   [View] [Clear]               [ Review and add (12) → ]│
│ ⓘ Adding many documents? Keep this search instead: it stays current and counts as 1 item.     │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

### W2: Browse folders with the preview open

```
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ … header and tabs as in W1 …                                                                 │
│ Search in [ Intranet ▾ ]      ( ○ Search   ● Browse folders )                                │
│ [🔍 search in this folder…                         ] [In: /HR/Policies ×]                     │
├──────────────────────┬───────────────────────────────────────┬───────────────────────────────┤
│ FOLDERS              │ SharePoint › HR › Policies   (37)     │ PREVIEW                  [✕]  │
│ ▾ SharePoint   4.2k  │ [☐ Select all 37]  [⟲ Keep this folder]│ Travel policy 2025            │
│   ▾ HR          310  │ ───────────────────────────────────── │ Type     PDF · 8 pages        │
│     ▸ Onboarding 44  │ ☐ Travel policy 2025          ◀ focus │ Author   HR Team              │
│     ● Policies   37  │   PDF · HR Team · 01 Jan 2025         │ Modified 01 Jan 2025          │
│     ▸ Templates  58  │ ☐ Home office policy                  │ Location SharePoint › HR › …  │
│   ▸ Einkauf     912  │   DOCX · HR Team · 14 Feb 2025        │ ───────────────────────────── │
│ ▸ File share   9.8k  │ ☐ Code of conduct                     │ "…reimbursement of **travel** │
│ ▸ Confluence   1.1k  │   PDF · Legal · 03 Mar 2024           │  costs requires…"             │
│                      │ …                                     │ [ Show document ]             │
│                      │                                       │ [ ☐ Select ]  [Open in iFinder ↗]│
├──────────────────────┴───────────────────────────────────────┴───────────────────────────────┤
│ 0 selected                                                         [ Review and add ] (disabled)│
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

### W3: Review sheet, mode "These documents" (with checks)

```
                                         ┌─────────────────────────────────────────────────┐
                                         │ Review and add                             [✕]  │
                                         │ What to add                                     │
                                         │ (●) These 12 documents                          │
                                         │     Fixed list. Each counts as 1 item.          │
                                         │ (○) This search, kept up to date                │
                                         │     Counts as 1 item. New matches included.     │
                                         │ ─────────────────────────────────────────────── │
                                         │ ✓ Fits: 12 of 88 items left                     │
                                         │ ⓘ 2 were already in the project – left out      │
                                         │ ⓘ ~45,000 tokens: close to the 50,000 the       │
                                         │   project reads in full; above that, chats      │
                                         │   search the documents instead.                 │
                                         │ ⚠ Shared with 6 members: each member reads with │
                                         │   their own iFinder rights.                     │
                                         │ ─────────────────────────────────────────────── │
                                         │ Contracts (9)                                   │
                                         │  Rahmenvertrag Lieferant X 2025            [✕]  │
                                         │  …                                              │
                                         │ Intranet (3)                                    │
                                         │  Travel policy 2025                        [✕]  │
                                         │  ⚠ You can no longer open this document    [✕]  │
                                         │ ─────────────────────────────────────────────── │
                                         │ [ ← Back ]                [ Add 11 documents ]  │
                                         └─────────────────────────────────────────────────┘
```

### W4: Review sheet, mode "This search, kept up to date"

```
                                         ┌─────────────────────────────────────────────────┐
                                         │ Review and add                             [✕]  │
                                         │ (○) These 12 documents                          │
                                         │ (●) This search, kept up to date                │
                                         │ ─────────────────────────────────────────────── │
                                         │ Search in  Contracts                            │
                                         │ Query      vertrag lieferant x                  │
                                         │ Filters    [PDF] [2025]          [Change search]│
                                         │                                                 │
                                         │ 143 documents match now   Updated just now [⟳]  │
                                         │ The project uses the best [ 20 ▾ ] of them      │
                                         │ each time it is asked.                          │
                                         │                                                 │
                                         │ Top 5 right now                                 │
                                         │  1 Rahmenvertrag Lieferant X 2025    [preview]  │
                                         │  2 Nachtrag 2 zum Vertrag            [preview]  │
                                         │  …                                              │
                                         │ Name [ Vertrag lieferant x · PDF · 2025       ] │
                                         │ ☐ Also add the 12 selected documents            │
                                         │ ⓘ Counts as 1 item. Rights are checked for each │
                                         │   reader.                                       │
                                         │ [ ← Back ]                     [ Save search ]  │
                                         └─────────────────────────────────────────────────┘
```

### W5: Back on the project page, partial failure, and the phone layout

```
Project page after a successful add             Partial failure (overlay stays open)
┌──────────────────────────────────────────┐    ┌────────────────────────────────────────┐
│ Documents                    [+ Add docs]│    │ 9 of 12 added. 3 could not be added.   │ role=alert
│ ┌──────────────────────────────────────┐ │    │  ✕ Travel policy – You can no longer   │
│ │✓ 12 documents added from iFinder     │ │    │    open this document                  │
│ │  [Undo]  [Show]                  [✕] │ │    │  ✕ Spec v3 – iFinder did not answer    │
│ └──────────────────────────────────────┘ │    │  ✕ Memo – iFinder did not answer       │
│ NEW Rahmenvertrag Lieferant X  iFinder ✓ │    │ [Retry failed (3)] [Remove failed] [Done]│
│ NEW Nachtrag 2 …               iFinder ✓ │    └────────────────────────────────────────┘
└──────────────────────────────────────────┘

Phone (< 640 px)
┌──────────────────────────┐  ┌──────────────────────────┐  ┌──────────────────────────┐
│ ✕  Add from iFinder      │  │ ✕  Filters               │  │ ←  Review and add        │
│ Search in [Contracts  ▾] │  │ Document type            │  │ (●) These 12 documents   │
│ [🔍 vertrag          ] → │  │ ☑ PDF, 34                │  │ (○) This search…         │
│ [Filters (2)] [Sort ▾]   │  │ ☐ Word, 21               │  │ ✓ Fits: 12 of 88         │
│ 143 results              │  │ Modified                 │  │ …                        │
│ ┌──────────────────────┐ │  │ ● 2025                   │  │                          │
│ │☑ Rahmenvertrag …     │ │  │                          │  │                          │
│ │  SharePoint · 2025   │ │  │                          │  │                          │
│ │  "…Lieferant X…"     │ │  │                          │  │                          │
│ └──────────────────────┘ │  │ [Clear] [Show 34 results]│  │ [   Add 12 documents   ] │
│ [ 12 selected · Review ] │  └──────────────────────────┘  └──────────────────────────┘
└──────────────────────────┘
```

---

## 8. Pre-mortem: "Six months after launch it failed"

| # | Failure story | Likelihood | Impact | Early warning signal | Mitigation |
|---|---|---|---|---|---|
| F1 | **Bulk linking diluted the answers.** Users ticked "Select all" and put 80–100 linked documents into a project. Projects hit the item quota, chats switched to search mode without the users knowing, and the answers became vague. Users concluded that "projects got worse". | High | High | The median number of iFinder items per project rises sharply; the share of projects at > 80 % of the quota; `answerBasis` turns to search for these projects; more 👎 on project chats | The nudge toward a saved search above 20 documents; the token estimate in the review sheet; "Select all" ticks only what fits; the knowledge mode explained in the sheet |
| F2 | **Shared projects showed "No access" everywhere.** The owner added documents that only they can read. Members saw empty answers or "No access" badges and stopped trusting shared projects. | Medium–high | High (trust, support tickets) | The share of linked iFinder items with `forbidden` for viewers other than the owner; support tickets about "missing documents" | The rights note in the review sheet for shared projects; a per-item "readable by N of M members" check if security allows it (Q1); a project-level indicator "3 documents are not visible to some members" |
| F3 | **Saved searches were a black box.** Answers changed from week to week, and users did not connect that to "kept up to date". "143 match, top 20 used" was misread as "all 143 are used". | Medium | Medium–high | Saved searches edited or deleted soon after creation; feedback such as "it ignored document X" | The count next to "uses the best 20" (W4); the item row shows the current count and "last used: these 20" (v1.1); a chat citation names the saved search it came from |
| F4 | **Profile confusion.** Users searched in the wrong profile, or in profiles with internal names ("SP_Legal_v2_prod"), could not find documents they see in the searchbar, and went back to downloading and uploading. | Medium | Medium | Searches with no results followed by a profile switch; uploads of file names that exist in iFinder (duplicates) | "Search in" always visible; on no results, offer the other profiles with their counts; ask admins for display names (an admin persona topic) |
| F5 | **Too heavy for "add the one document I know".** The full-screen browser felt like overkill for one document. Users kept uploading copies instead. | Medium | Medium | Time from open to first add > 60 s for 1-document adds; drop-off between open and first search | Focus straight in the query; Enter → results → Space → Ctrl+Enter ("Add now", skipping the review for 1–3 documents with no warnings); the chat entry E5 for documents already found |
| F6 | **The facet wall.** Some profiles show 25+ facets with technical field names; others show none. The filter column was either overwhelming or empty. | Medium | Medium | Low use of facets; admin complaints | Show what the profile configures, but collapse all facets after the first 5; hide the filter column when a profile has none, with a clear "No filters in this profile"; a checklist for admins |
| F7 | **Slow.** Each facet click ran a search with facets in iFinder (2–5 s). Users clicked several times and the results jumped. | Medium | High | p95 latency of picker searches; spikes of cancelled requests | Debounce; cancel stale requests; keep the old results visible (greyed) while loading; telemetry: a duration histogram per operation with closed labels (no queries in labels) |
| F8 | **Failed an accessibility audit in a public-sector tender.** The custom multi-select listbox and tree had gaps (focus loss on paging, missing announcements), so a BITV test failed. | Low–medium | High (deals) | axe or manual keyboard findings in QA; customer audit questions | Use proven patterns (listbox, tree); e2e keyboard tests; early review with the a11y skill; test with a screen reader before release |
| F9 | **The add-mode words were misunderstood.** "Linked document", "saved search" and "smart collection" meant nothing to end users. People picked at random or always took the default. | Medium | Medium | Mode switched back and forth in the sheet; saved searches with very low counts (users meant documents) | Plain labels with consequences ("These 12 documents" / "This search, kept up to date"); no "smart collection" mode in iHub projects (D6); a terminology test (Q9) |
| F10 | **The basket got lost.** Users selected 30 documents across many pages, then closed the overlay by accident (Escape, browser back) or the session expired, and the work was gone. | Low–medium | Medium | Re-open within 1 minute after a cancel with a non-empty basket | The discard confirmation; the `sessionStorage` restore offer; browser back closes only the topmost layer |

---

## 9. Questions I did not ask (and who should answer)

| # | Question | Who | Research I would want |
|---|---|---|---|
| Q1 | May iHub check, at add time, whether the other members of a shared project can read a document ("readable by 4 of 6 members")? Or does that leak information about ACLs? | Security, engineer, PM | — |
| Q2 | How many documents do users really add per project, and how often is the dialog opened again within a session? This sets the nudge threshold and the default page size. | PM (analytics) | A baseline of the current item kinds per project and of repeated dialog opens |
| Q3 | Can a smart-collection project search in any of the user's profiles, given that document ids are global? Or must it stay on the default profile? | Engineer, iFinder team | — |
| Q4 | Can the server return the profile's facet configuration, labels in en and de, and hierarchical facets through the APIs iHub may call? Or only through the internal `getconfiguration`? | Engineer | A spike against a real installation |
| Q5 | Is an iFinder **personal profile** ("My profiles" in the searchbar, a saved set of filters) the same idea as our "saved search"? Should the saved search *be* a personal profile, so it is visible in both products? | PM, iFinder team | Interviews with searchbar users who use personal profiles |
| Q6 | Should the iFinder searchbar get "Send to iHub project" (E8)? Which product owns that flow? | PM (both products) | — |
| Q7 | Do users need the iFinder query syntax (fields, boolean) here, or plain words only? | PM, end-user persona | Query log analysis (aggregated) |
| Q8 | Which language are profile and facet names in? Can the server mark it for `lang`? | Engineer, admin persona | — |
| Q9 | Which words do users understand for the two ways to add: "linked documents" vs "these documents", "saved search" vs "live search" vs "kept up to date"? And in German: "Suche speichern", "Gespeicherte Suche (bleibt aktuell)"? | UX research | A 5-second test, or a first-click test with 10 users in both languages |
| Q10 | Should a saved search have its own knowledge mode (always search vs. read the top N), or inherit the project's? | PM, engineer | — |
| Q11 | Is a token estimate before adding affordable on the server for 50 documents? Or do we estimate from size only? | Engineer | — |
| Q12 | Will this surface ever run in the Outlook task pane or the browser-extension side panel? | PM | — |
| Q13 | Do admins want profiles allowed for projects to differ from those allowed in chat? | Admin persona | — |

Research I would run before building:
1. Moderated usability test of a clickable prototype with 6 users: 3 knowledge workers and 3 power
   searchbar users. Tasks: add 8 contracts from 2025; keep the HR policies folder up to date; add one known
   document; recover from "no results".
2. A tree test of the folder browse against a real hierarchical facet. Do users recognize their sources?
3. A terminology test (Q9).
4. An analytics baseline (Q2), and after launch the signals from section 8.

---

## 10. Decisions I made on my own

| # | Decision | Rationale | Reversibility |
|---|---|---|---|
| D1 | **A full-screen overlay that grows out of the add dialog**, not a page, modal or side panel | The most room without a new route and without leaving the project; it re-uses the focus trap; it works on phones unchanged | Medium: the browser body is one component, so mounting it on a page later is cheap. The entry wiring changes. |
| D2 | **One "iFinder" tab replaces "iFinder document" and "iFinder search"**; the way to add is chosen at the end | Users search first and decide later; this removes a premature, misunderstood choice | High: a UI choice only. The two item kinds stay unchanged on the server. |
| D3 | **One review sheet for both modes**, with two entries ("Review and add", "Keep this search") | One place for checks (room, duplicates, rights, estimate) and for confirming | High |
| D4 | **The basket survives profile switches; filters do not** | Items store their profile, so a cross-profile selection is valid; facets are per profile | High |
| D5 | **A listbox with roving focus, not a grid**; row actions live in the preview | Simpler for screen readers; avoids interactive children inside options | Medium: changing it later costs test and a11y rework |
| D6 | **No "smart collection" mode in iHub-tier projects (MVP).** In smart-collection projects, "Add to this collection" is the only mode. | It would quietly create a private second project with other sharing rules; the tier concept rules out sharing | High: it can be added as a third radio later |
| D7 | **Browse = a hierarchical facet**, hidden when the profile has none | No folder API exists; the searchbar already models folders this way | High |
| D8 | **Autocomplete completes queries only**; Enter never picks a suggestion | Predictable Enter, and matches the combobox pattern | High |
| D9 | **Close on success with a persistent Undo banner; stay open on partial failure** | The common case returns to the project fast; failures stay where they can be fixed; no timeout (2.2.1) | High |
| D10 | **A nudge toward a saved search above 20 selected documents**, never blocking | Counters F1 without paternalism; 20 is a guess until Q2 is answered | High (a config value) |
| D11 | **No drag and drop** | WCAG 2.5.7; checkboxes do the job | High |
| D12 | **20 results at a time with "Load 20 more", no infinite scroll** (changed after the merge from numbered pages, to match the cursor API) | Focus on the first new row and a count announcement keep orientation; the footer stays reachable | High |
| D13 | **Labels:** "Search in", "These N documents", "This search, kept up to date", "Keep this search", "In project" (de: "Suchen in", "Diese N Dokumente", "Diese Suche, immer aktuell", "Suche behalten", "Im Projekt") | Plain words with consequences over system nouns; to be validated (Q9) | High (i18n strings) |
| D14 | **The basket is restored from `sessionStorage`** as a convenience | Protects 30-document selections from a stray close; the page works without it | High |
| D15 | **Chat "Add to project" (E5) is a fast follow, not MVP** | The highest-value extra, but it needs a project picker surface; the MVP fixes the core complaint first | High: a sequencing choice |
| D16 | **The add-dialog button "Add documents" is enabled in a full collection**, opening an explanation | A disabled button with a tooltip is inaccessible (finding 0.3) | High |

What I need from engineering for this UX to work (not decided by me, listed so it is not lost):
- a search endpoint with facets, a total count, a cursor or offset, sort, and teasers, following the REST
  rules (`{ items, nextCursor }` and `limit`);
- facet value search, and autocomplete per profile;
- a bulk add that answers per item;
- `filters` in the `ifinder-query` ref;
- a live count for a saved search;
- a duplicate check by document id;
- telemetry for search and bulk add, with closed labels.
