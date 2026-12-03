# Senior UI Designer: iFinder documents in projects

> This is one role's view, written before the merge. The product owner's decisions and the merged
> concept are in [README.md](README.md); where they differ from this document, the README wins.

Mockups: [designs/mockups.html](designs/mockups.html) (open it in a browser; it has a light/dark toggle).
Screenshots of each screen in light mode: [designs/screens/](designs/screens/) (`s1.png` … `s13.png` and `system.png`).

## 1. Design rationale

### Where the browser lives

The browser stays inside the existing "Add documents" dialog (same `Modal`, same tab row), but the
iFinder tab widens the dialog from `max-w-3xl` (768px) to `max-w-6xl` (1152px) and up to 88vh tall.
The two tabs "iFinder document" and "iFinder search" merge into one "iFinder" tab; *how* documents
enter the project moves to a second step ("Review and add"). The project page gets "Add from iFinder" as
its primary action, and the empty Documents section starts a search directly.

Why a dialog and not a page: the user's context is the project; every other source (upload, web, cloud)
already lives in this dialog, and the cloud browsers (`CloudFileBrowserShell`) set the precedent of a
browser inside it. A standalone page (the 2025 blueprint) loses the project limit and "in project" context.

### Layout grid (desktop, ≥ 1024px)

| Zone | Size | Notes |
|---|---|---|
| Dialog | 1152 × min(88vh, 880px) | `max-w-6xl`; header 16/24px padding as today |
| Toolbar | 62px | "Search in" + query + Search, 700px max; no mode switch (folders are a facet) |
| Filter row | 46px | "143 results for “rahmenvertrag” in Verträge (SharePoint)", active-filter chips, Sort, "Keep this search" |
| Facet rail | 248px (280px when the Folder tree is open) | `surface-muted` background, scrolls on its own; Folder facet first when the profile defines a hierarchical facet |
| Results | fluid, ≥ 560px | rows 12/16/20px padding; snippet clamped to 2 lines |
| Preview pane | 384px | replaces the facet rail (facets fold into "Filters (n)"); same width as the chat sources drawer (`md:w-96`) |
| Footer | 74px | usage meter + "Ctrl+Enter adds 1–3 documents right away" left; "12 selected · from 2 profiles [View] [Clear]", Cancel, "Review and add (12) →" right; always visible |

Review step: list `1fr` | options column 520px. Breakpoints: below 1024px the facet rail becomes the
"Filters" button + popover; below 640px the dialog becomes a full-screen sheet (screen 9).

### Typography (Inter, as in `tailwind.css`)

24/600 page title · 18/500 dialog title (as today) · 16/600 section heading · 14/400 body and
controls, 14/600 result title · 13/400 snippet and secondary controls · 12/400 meta, path, counts ·
11/600 uppercase, 0.06em tracking for facet and group headings (same as AnswerSources section headings).
Counts use `tabular-nums`. No size below 11px, except the 7–9px labels inside file-type tiles,
which are decorative (the tile carries an `aria-label`, and the file name ends with the extension).

### Colour and state tokens

All existing Tailwind values (v3 indigo ramp kept in `tailwind.css`, gray neutrals). Mapping:

| Token | Light | Dark | Use |
|---|---|---|---|
| accent | indigo-600 | indigo-600 (button), indigo-300 (text) | primary, active tab, checked |
| accent-soft | indigo-50 | indigo-900 mix | chips, selected tree node |
| sel-row | #f5f7ff | #232853 | checked result row |
| control | gray-500 | gray-400 | input and search-group borders (3:1, as `admin-control-border`) |
| mark | yellow-200 bg / gray-900 | dark-yellow bg / yellow-100 | search-term highlight, weight 600 |
| ok / warn / err / info | green-700 / amber-800 / red-700 / blue-800 on 50 tints | 300-level text on dark tints | "In project", "Restricted", "Not available", sharing notice |
| teal | teal-100 / teal-800 | teal-900 / teal-200 | profile badge (same family as `ProjectTierBadge` "iFinder") |
| file tiles | red, blue, green, orange, sky, violet, amber 100/700 | 900-tint / 300 | PDF, DOCX, XLSX, PPTX, MSG, wiki page, folder |

New in the system: the highlight token, the file-type tiles, `sel-row`. Everything else exists.

### Iconography

The repository's `Icon` component (Heroicons outline, 1.5 stroke). Used names: `magnifying-glass`,
`folder`, `folder-open`, `document-text`, `external-link`, `eye`, `eye-slash`, `funnel`, `x`,
`chevron-*`, `check`, `check-circle`, `x-circle`, `exclamation-triangle`, `information-circle`, `lock`,
`link`, `arrow-path`, `clock`, `users`, `server`, `globe`, `light-bulb`, `adjustments-vertical`, `list`.
`signal` (kept search) and `layers` (search profile, smart collection) exist already; `layers` *is*
Heroicons' rectangle-stack in `Icon.jsx`, so no new icon is needed. Sources get generic glyphs (folder, server, globe, chat), never
vendor logos (SharePoint and Confluence trademarks).

### Density

Comfortable by default (result row about 130px with snippet), compact (56px) when there is no query
(folder listing) and in the review list, where there is no snippet. Hit targets: 32px icon buttons on
desktop, 44px on touch; the result checkbox sits in a `<label class="res-cb">` with a 32px target (44px
under `pointer:coarse` or ≤ 640px).

## 2. Component inventory

| Component | New / reused | Notes |
|---|---|---|
| `Modal` (`maxWidthClassName`) | reused | `max-w-6xl` for the iFinder tab |
| Tab pills in the add dialog | reused | one "iFinder" tab instead of two |
| `ProjectUsageBar` | reused, extended | second segment for "selected, not yet added" (hatched indigo-300), red only over the limit |
| `INPUT_CLASS`, `LABEL_CLASS`, buttons from `dialogStyles.js` | reused | input border moves to gray-500 for 3:1 (see decisions) |
| `DataTable` (project items) | reused | gets a group header row and the new item cells |
| `ProjectTierBadge` colour family | reused | teal for the profile badge |
| AnswerSources drawer width and headings | reused | preview pane |
| `ProfileScopeSelect` (dropdown joined to search) | new | listbox with filter, default first, descriptions, "browsable" |
| `SearchAutocomplete` | new (v1.1) | query completions and recent searches, never documents (UX D8: Enter always searches); combobox pattern |
| `FacetRail` / `FacetGroup` | new | checkbox and radio groups, counts, "show n more", value filter |
| `ActiveFilterChips` | new | removable chips + "Clear all" |
| `ResultRow` | new | type tile, title, badges, path, snippet with `<mark>`, meta, checkbox |
| `FileTypeTile` | new | shared with the project item list |
| `SelectionSummary` (footer "n selected · from k profiles" + View popover + Clear) | new | persists across pages and profiles |
| `FolderFacet` (tree facet) + "In: … › folder" chip | new | a facet group from the profile's hierarchical facet: expand/collapse, counts incl. subfolders, "may be incomplete" note; the chosen node is a removable chip |
| `DocumentPreviewPane` | new (reuses `documentPreview` loaders) | metadata, matches with page numbers, excerpt |
| `AddMethodCards` (radio cards) | new | "These 12 documents" / "This search, kept up to date" (live count, best-N select, Top 5); a smart-collection project shows only "Add to this collection" |
| `SharingNotice` | new | info banner, wording below |
| Grouped item list + live-search row + stale and unavailable rows | new cells in `ProjectItemsTable` | status from server |
| ~~Admin "iFinder browser" page~~ | dropped | no project-specific profile settings; projects use the same profiles as chat |
| Admin Integrations › iFinder › Reading tab | new tab, existing field styles | "Characters read per document" (one default, 50,000) + read-only "Today" line |

## 3. Dark mode and contrast (WCAG 2.2 AA)

Measured on the token pairs in the mockups:

- Body and meta text: gray-500 on white 4.83:1, on the selected row 4.52:1; gray-400 on gray-800 5.78:1,
  on the dark selected row 5.51:1. All pass 4.5:1 for 12px text.
- Links and accent text: indigo-700 on indigo-50 7.07:1; indigo-300 on gray-800 7.36:1.
- White on indigo-600 (primary buttons, active tab, count badge) 6.29:1 in both themes.
- Highlight: 15.2:1 light, 7.7:1 dark; the highlight also uses weight 600, so it does not rely on colour alone.
- Status: ok 4.79, warn 6.84, err 5.91, teal 6.73 (light); all ≥ 7.9 in dark. Every status has an
  icon and a word ("Ready", "Changed in iFinder", "Not available"), never colour alone.
- Control boundaries (1.4.11): gray-500 on white 4.83:1; gray-400 on the gray-700 field 4.06:1. The
  current `INPUT_CLASS` uses gray-300 (1.5:1), which fails; the browser uses the admin control token.
- Switch "off" track: gray-500, 4.83:1 on white and 3.04:1 on gray-800 (passes 3:1, with no margin).
- The previewed row is shown by a 3px inset edge **and** a background, separate from the checked state.
- Focus: 2px indigo-500/400 ring on every control (the search group shows its focus state in screen 2).
- Dark surfaces follow the app: page gray-900, dialog gray-800, fields gray-700, sunken gray-900.

## 4. Pre-mortem (it is six months later and the UI failed: why?)

| # | Failure story | Likelihood | Impact | Early signal | Mitigation |
|---|---|---|---|---|---|
| 1 | **The dialog is too cramped on 1366×768 laptops** (the most common office screen): 88vh is about 600px, header + toolbar + filters + footer take 285px, leaving about 2 results visible. | High | High | Usability test on a 1366 screen; scroll depth in the result list | Collapse the dialog header (tabs) once the iFinder tab is active; move the filter row into the toolbar below 800px height; compact rows as an option |
| 2 | **Users don't notice that the selection persists** across pages and profiles, and add the same set twice or lose picks when switching the profile. | Medium | Medium | Duplicate-add attempts; support tickets "where did my documents go" | The "n selected" count animates on change; a toast on profile switch ("12 selected kept"); "In project" lock |
| 3 | **Two ways to add confuse people**: they choose "This search, kept up to date" thinking it adds their 12 picks. | Medium | High | Kept searches whose match count is far above the selection; "wrong documents" feedback | The card shows the live count and the Top 5 right now; the button label changes to "Keep this search" |
| 4 | **Profile facets look different from the searchbar** (other order, names, missing hierarchy), so users think iHub shows other documents. | Medium | Medium | Comparison screenshots from customers | Take facet labels, order and value labels from the profile's configuration, never from iHub's own list by default |
| 5 | **Highlights render raw HTML** or show `<em>` tags, or break the 2-line clamp in odd places (long German compounds). | Medium | Medium | Visual QA with real data; XSS review | Server sends highlight ranges or sanitised `<mark>` only; `overflow-wrap:anywhere` for compounds |
| 6 | **Long names break layouts**: SharePoint paths with 8 levels, profile names like "Vertragsmanagement Konzern (SharePoint Online, nur Rahmenverträge)". | High | Low | QA with customer data | Middle-truncate paths (source › … › folder) with full path in a tooltip; profile button max 240px with ellipsis |
| 7 | **The Folder facet feels broken**: counts include subfolders, the tree is cut for very large sources, and users miss it because it looks like one filter among many. | Medium | Medium | Low use of the Folder facet; searches for folder names | Caption "Counts include subfolders"; the "may be incomplete" note; Folder first in the rail and expanded when a profile chip opens the browser |
| 8 | **The sharing notice is ignored or misread** as "the others will see these documents". | Medium | High | Support tickets "my colleague's answer missed the contract" | Keep the rule sentence first; show the notice again on the project's Members card; mark restricted items in the list |
| 9 | **Dark mode tiles and highlights look muddy** on low-quality office monitors. | Low | Low | Feedback, screenshots | Tokens validated at ≥ 7:1 in dark; test on a TN panel |
| 10 | **Mobile is never built** and the wide dialog is squeezed into a phone, so checkboxes become unusable. | Medium | Medium | Mobile analytics; a11y audit (target size 2.5.8) | Ship the full-screen sheet layout with the first release, not later |

## 5. Questions I did not ask (and who should answer)

- How many profiles does a typical user have (2, 10, 40)? That decides dropdown vs. chips and whether we need categories. Admin / PM with customer data.
- Does the iFinder API return per-document ACL information (groups) that we may show, and may we show who *cannot* see a document? iFinder team / security.
- Which profiles actually define a hierarchical facet, and is the facet value a full path or one level? iFinder team (searchbar `facetConfig.hierarchical`).
- Is the preview text (matches with page numbers) available from the search response, or does it need a second call per document? Engineer.
- What is the real per-add limit (50?) and does the project item limit count a kept search as one item? PM / engineer.
- Should profile names and facet labels be localised (de/en) by iFinder or by iHub? Admin / iFinder team.
- Are there brand rules for showing source systems (SharePoint, Confluence) by name or icon? Marketing / legal.
- Which screen size do customer office users have most (1366, 1920, 4K with 150% scaling)? PM / customer success.
- Do end users prefer one-click "Add" on a row over the two-step select-then-review flow for a single document? End user / UX research.

## 6. Decisions I made on my own

| Decision | Rationale | Reversibility |
|---|---|---|
| Profile switcher is a **dropdown joined to the search field**, not chips or a segmented control | Profile counts and names vary widely; it mirrors the iFinder searchbar; chips appear only as shortcuts in the empty state | Easy (component swap) |
| Browser stays **inside the add dialog**, widened to `max-w-6xl` | Keeps project context and limit; all other sources live there | Medium (routing and focus handling change) |
| **Merge the two iFinder tabs** into one; "how to add" is chosen in a Review step | One mental model: find first, decide how afterwards | Medium (draft model, tests) |
| **"Load 20 more" button**, no infinite scroll, no numbered pages | Keyboard and screen-reader friendly, footer stays reachable, matches cursor pagination (`nextCursor`) | Easy |
| **Preview replaces the facet rail** instead of a third column | Keeps results ≥ 560px at 1152px; active filters stay visible as chips | Easy |
| Input borders use **gray-500 (admin control token)**, not gray-300 as in `INPUT_CLASS` | WCAG 1.4.11; the admin UI already made this move | Easy; may prompt a follow-up for the whole dialog |
| **"In project" rows are checked and disabled**, not hidden | The user sees what is already there; avoids duplicates | Easy |
| **Sharing notice wording**: states the rule (access is checked per person at read time) and names documents marked restricted; never claims to know which member lacks access | iHub cannot test other people's rights; a false promise is worse than none | Easy (copy) |
| New **file-type tile** colours (red PDF, blue Word, green Excel, …) | Common convention, fast scanning; always with a text label | Easy |
| **Teal** for the profile badge | Same family as the existing "iFinder" tier badge: teal means "from iFinder" | Easy |
| Folders are **facet values with counts "incl. subfolders"** | No folder-tree endpoint exists; honest labelling | Depends on the API |
| `layers` for profile and smart collection, `signal` for a kept search | Both exist in `Icon.jsx` | Easy |
| Group the project item list **by origin** (From iFinder / Uploaded / Web pages) | 22+ mixed items become scannable; problem summary visible while collapsed | Easy (view option) |
| Mobile: **full-screen sheet with a filter bottom sheet**; the Folder facet sits in the sheet, the chosen folder is a chip on the results | Fits 390px | Easy |

## 7. What the mockups do not show

Interaction states (hover, loading skeletons, the review card's match-count loading), the
smart-collection project tier (a project that *is* a collection), the edit dialog of a kept search, and
German UI labels (the mockups use English labels with German content).

## 8. Aligned after the merge

Aligned after the merge: the review step offers exactly two choices in an ordinary project ("These 12
documents" and "This search, kept up to date" with live count, best-N select and Top 5); adding to a
smart collection is no longer a choice there, a smart-collection project shows only "Add to this
collection" (room counted against 200). UI copy drops "basket", "live search" and "linked documents" as
nouns: the footer reads "12 selected · from 2 profiles [View] [Clear]" and "Review and add (12) →", the
results header has "Keep this search" next to Sort, the folder list carries a note that it may be
incomplete, the profile control is labelled "Search in", and the footer carries the
fast-path hint "Ctrl+Enter adds 1–3 documents right away". Icons use `layers`. Paging is unchanged.

## 9. Aligned after the product owner's decisions

Aligned after the merge (product owner): there is no Search/Browse switch any more. The folder tree is a
facet like the others: a "Folder" group in the filter rail (tree, expand/collapse, counts incl.
subfolders, the "may be incomplete" note), shown when the profile defines a hierarchical facet. With an
empty query and a folder picked, the header reads "37 documents in Hosting", results are sorted newest
first, the folder is a removable chip "In: SharePoint Verträge › IT-Dienstleister › Hosting", and "Keep
this search" keeps the folder filter (screen 3). On the phone the Folder facet sits in the filter sheet.
Reading length moves to the iFinder integration (now screen 8: "Characters read per document",
default 50,000, capped at half the model's context window; read-only "Today: projects 10,000 · chat
tool 50,000"). Superseded in part by section 11.

## 10. Beyond projects (screens 10–13)

Screens 10–12 reuse the same browser (Search in, query, facets with the Folder tree, snippets, preview,
selection) outside projects; only the entry point, the header and the footer's destination actions
change. Screen 13 is deliberately not the browser.

- **10 Enterprise search app, answer first.** An iHub app ("Unternehmenssuche") whose start screen is a
  large query field with "Search in [Alle Quellen ▾]". After a question, a two-tab switch
  "Answer | Results (143)" sits at the top. Answer shows the answer card with inline citations, a
  sources row (iFinder documents with profile badges), "Ask a follow-up" (continues as chat) and "Show
  all results", then five one-line "Top results" leading into Results. **10b:** when no iFinder
  document was used (only the model's own knowledge) or the admin turned answering off, Results opens
  directly with the slim notice "No answer from your documents. Here are the results."; Answer stays as
  a secondary tab marked "none". **10c:** Results is the browser; the footer offers "Ask about these 12"
  (primary), "Add to project…" and "Add to smart collection…". **10d:** the app editor's "How the app
  works": "Answer first, results one click away" (selected), "Results first, answer one click away",
  "Results only (no answer)", plus "Open results first for keyword searches (no question)" (checked).
  The search app is configurable per app; a keyword-only query opens the results first.
- **11 Chat attach.** "iFinder documents…" joins the attach menu next to Upload and the cloud providers.
  The browser opened from the chat ends in "5 selected · Attach 5 to this chat". No context budget yet
  (product owner): no meter and no "too much for one chat" hint.
- **12 Explore this search.** An iFinder step in a chat's activity ("Searched Verträge (SharePoint) for
  „SLA Verfügbarkeit“ · 12 hits") carries "Explore this search", which opens the browser prefilled with
  query and profile: Explore mainly means seeing the result list. The assistant's filters are not
  turned into facet chips; they show as one chip "Filters from the assistant: application.keyword:PDF
  ×" (expression in monospace, removable as a whole), and the profile's facets work as usual. **12b:** shared chats
  ("Shared chat · read only") never offer Explore: a shared chat is a read-only view of someone else's
  work. (Its activity row shows the search terms today; hiding them is a separate decision.)
- **13 From a project or smart collection (not the search browser).** Collections and projects are
  short and mostly flat, so this is the existing "From another project" tab
  (`ProjectLinkTab.jsx`), renamed "From a project or collection" and extended. **13a:** a searchable
  source list with two groups, "Projects" and "iFinder smart collections" (teal iFinder badge,
  document counts; the current project is listed but cannot be picked). **13b:** the picked source's
  documents as a flat list (checkbox, file-type tile, name, modified date; no snippets, no facets),
  sortable by name or date, with a local filter "Filter these 38 documents" over the names. With
  "vertrag" it shows "7 of 38 match · 1 already in the project" and "Select all 6"; the footer reads
  "Add 6 documents". (The brief said "6 of 38 match"; the mockup counts the "In project" match too,
  so the match count and the addable count differ by one.) Documents already in the project are
  checked, disabled and marked "In project". Documents from a smart collection are added as linked
  iFinder documents; from a project, as links to the original. **13c:** the same picker from the
  chat's attach menu ("From a project or collection…"), footer "Attach 3 to this chat". Smart
  collections are no longer a group in the search browser's "Search in" dropdown.

New visual parts: the app header and large search field, the Answer/Results switch (the existing
segmented style at 34px), the answer card with citation badges (same style as AnswerSources numbers),
the source chips with profile badges, the slim info notice, the attach-menu entry, the activity step row
and the shared-chat banner (amber, as other read-only notices), and for 13 the two-group source list and the
local name filter over a flat checkbox list. Every footer reuses the selection
summary; only the action buttons change.

Open questions this adds: a chat context budget, if one comes later (PM).

## 11. Product owner answers (round 2)

The project-specific admin page (old screen 8) is dropped: projects use the same search profiles as
chat. The reading-length page under Integrations › iFinder is now screen 8, with one default of 50,000
characters for projects, saved-search hits and the chat tool; the assistant can ask for less. Chat
attach has no context budget (screen 11). The search app's mode is set per app (10d). Explore shows the
assistant's filters as one chip instead of converting them (screen 12).
