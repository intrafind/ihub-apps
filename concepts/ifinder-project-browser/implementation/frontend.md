# iFinder browser: frontend implementation plan

> **Superseded where it differs:** this note was merged into the [implementation plan](../2026-12-02%2007%20Implementation%20plan.md). Where they disagree, the plan wins (section 2.3, contracts in section 4); the points the review of PR #4099 found are corrected here too.

> **Decided after this note was written (2026-12-02, product owner; details in the plan):**
>
> - **No fixed share per document (plan O1, S10).** The "half of the context window" bound is dropped. Each turn
>   computes the room left (context window minus the answer reserve minus what the request already holds); a
>   document that does not fit is answered from iFinder passages (a search for the question filtered to its id).
>   Where this note mentions OQ-1, P1, `PER_DOCUMENT_CONTEXT_SHARE`, `DOC_CONTEXT_SHARE` or `cut: 'context'`, read
>   the plan instead.
> - **"Keep this search" is a secondary link in release 1 (plan O2).** The Q9 wording test runs with the pilots and
>   only decides whether it later becomes an equal choice; it does not gate GA.
> - **Revocation window is an admin setting (plan O8).** `accessCheckMaxAgeSeconds`, default 60, 0–600, stated in
>   the admin field and the data-protection doc.
> - **`getfacetentries` contract read from the iFinder source (plan 4.7).** Filters need `++`/`--`; iFinder escapes
>   values except U+001F; the free-text `sFilter` is never sent; GET only; S4b no longer waits for a recording.

**Date:** 2026-12-02 · **Role:** senior frontend engineer · **Input:** [README](../README.md) (§3.3–3.6, §5, §10, §11),
[03 UX](../2026-12-01%2003%20UX%20(Senior%20UX%20Designer).md), [04 UI](../2026-12-01%2004%20UI%20(Senior%20UI%20Designer).md),
`designs/mockups.html`, screens s2, s3, s5, s7, s9. Every code claim below was checked on `main` (file:line).

Two points are **not confirmed by the product owner** and are built behind one constant each, so either
answer is a one-line change (see §1.14 and §4):

- **OQ-1** "A single document never takes more than half of the model's context window" (README §4, D-3).
  The review step renders a per-document cut notice **only if the server sends one** (`estimate.cut`); the
  client never computes the bound.
- **OQ-2** "Keep this search" in the review step as a **secondary link** (README Q9) instead of two equal radio
  cards (mockup s5). `REVIEW_SEARCH_CHOICE = 'link' | 'cards'` in `ifinder-browser/config.js`.

---

## 0. What the code says (verified), and where the concept is wrong

| # | Concept claim | Code on `main` | Verdict / consequence |
|---|---|---|---|
| C1 | Old picker is `ItemPickers.jsx:466-601` | `IFinderDocumentPicker` 466–600, `IFinderQueryPicker` 610–642, `useIFinderProfiles` 370–383, `IFinderProfileSelect` 429–451 | Correct. |
| C2 | "Reuse `IFinderProfileSelect`" (README §5) | Not exported; a native `<select>` that returns `null` for `fixed` or `< 2` profiles (`ItemPickers.jsx:431`) | **Wrong as stated.** Cannot show "Search in: X" with a lock, descriptions or a filter. Replace with a new `IFinderScopeSelect`; delete the old one. |
| C3 | "Reuse `CheckableList`" for results | `<ul>` of `<label><input type=checkbox>`, fixed `max-h-64`, muted rows use `opacity-60` (`CheckableList.jsx:20-31`) | **Wrong for the result list** (needs `role=listbox`, roving focus, no interactive children). Reuse only for the review list; the result list is new. Fix `opacity-60` there too (UX 4.6). |
| C4 | "Reuse `DocumentPreviewModal`" | Full-window layer with its own `document` Escape listener (`DocumentPreviewModal.jsx:94-118`), not in `useOverlayStack`, no focus trap / `aria-modal` | Opened from inside the add `Modal`, **one Escape closes both** (Modal's stack listener also fires, `useOverlayStack.js:133-160`). Must move to `useOverlayStack` first (slice F1). The *pane* is new; the modal stays for "Show document". |
| C5 | "Reuse `ProjectUsageBar`" with a "selected, not added" segment | Takes `project, config` only; one segment per bar (`ProjectUsageBar.jsx:20-46, 58`) | Needs a `pending` prop (hatched second segment). Small extension. |
| C6 | "One polite live region for results, one for the selection" (README §5, UX §6) | The app has **one** polite region by design; parts must speak through `useAnnounce` (`shared/announce/AnnouncerProvider.jsx:22-30, 144`) | **Conflicts with the repo convention.** Use `useAnnounce` for both; only the partial-failure summary is a local `role="alert"`. |
| C7 | Dialog widens from `max-w-3xl` to 88 vh | `AddProjectItemDialog.jsx:133` `max-w-3xl`; `Modal` default `max-h-[90vh]`, `p-4` overlay padding (`Modal.jsx:65-66`) | Correct; full-screen sheet < 640 px needs `overlayPaddingClassName` / `maxHeightClassName` / `panelClassName` per tab (all exist). |
| C8 | Kind tabs are tabs | `role="tab"` buttons, no `aria-controls`, no `tabpanel`, no arrow keys, every tab is a Tab stop (`AddProjectItemDialog.jsx:146-169`) | UX finding 1.3 confirmed. Fix with the `AdminTabs` pattern (`tests/unit/client/admin-tabs-keyboard.test.jsx`) in F1. |
| C9 | Smart-collection projects get the normal profile picker (D-8) | `ProjectItemsSection.jsx:212-217` deliberately strips `fetchIFinderProfiles` for `isIFinder` | Must be removed in F3, else D-8 is silently not delivered. |
| C10 | D-1: remove the two tabs; nothing else mentioned | The same pickers serve **EditItemDialog** via `LinkKindPicker` (`EditItemDialog.jsx:106`, `ItemPickers.jsx:673-690`; `EDITABLE_ITEM_KINDS` `projectItems.js:370-375`) | **Gap.** Deleting `IFinderDocumentPicker` breaks "edit an iFinder document". Decision FD-6 below. |
| C11 | `ifinder-query` refs gain `filters` (array) | `buildItemChanges` compares ref values with `===` "values of a reference are scalars" (`projectItems.js` in `buildItemChanges`) | **Breaks** with arrays: every save looks changed. Needs a structural compare (F5). |
| C12 | D-4: a saved search counts as its hits | UX §4.9 W4 "Counts as 1 item", UX §4.10 / mockup s7c "Keep this search instead (counts as 1 item)" | **Mockup and UX text contradict D-4.** Copy below uses "counts as N items". |
| C13 | Folder tree "no 'may be incomplete' note" (README §3.8) | UI doc §2 inventory / §8 / §9 still list the note | UI doc outdated; no note (README wins). Keep "Counts include subfolders". |
| C14 | Batch answer `{ items, added, alreadyMember, skipped }` | iFinder tier answers `added`/`alreadyMember` as **arrays of document ids**, no `skipped` (`projectIFinderHandlers.js:316-366`) | Client contract must be arrays with per-entry `code` (§1.4). Backend 5 must add `skipped` for both tiers. |
| C15 | Profiles have descriptions and a "folders" hint (s2b) | `listScopes` returns `{ id, name, isDefault }` only (`iFinderScopes.js:162`) | Backend 2 must add `description?` and `capabilities.tree`; client renders them when present. |
| C16 | Errors carry `code` | `enhanceApiError` copies `response.data.code` (`api/utils/apiErrors.js:105`) but turns an **aborted** request into a status-500 error (`:96-105`) | Hooks must detect aborts on `err.originalError` (`ERR_CANCELED`) or the abort shows as "server error". |
| C17 | Undo removes exactly the added items | Bulk removal is per-item `deleteProjectItem` in turn (`useProjectItemActions.js:146-170`, `removeItemsInTurn`) | Reuse; Undo of 40 items = 40 requests. Acceptable for MVP; noted in pre-mortem. |
| C18 | Admin projects too | Admin editor hosts the same dialog (`AdminProjectEditPage.jsx:598`) with `ADMIN_ITEM_API` (`adminProjectItemApi.js:22-33`, `adminApi.js:955-976`) | The destination adapter needs an admin variant (batch add via the admin item route). |

Also verified: one document per dialog (`ItemFormBody.jsx:216-232` closes after one add), "added files leave
the selection" (`ItemFormBody.jsx:187-189`), lazy tab precedent (`AddProjectItemDialog.jsx:21-23`), project
"Documents" heading `#project-items-title` (`ProjectItemsSection.jsx:268-273`), i18n in `shared/i18n/{en,de}.json`
with `translation-keys-exist.test.jsx` enforcing literal keys in both and formal German, client tests on Jest +
jsdom (`tests/config/jest.config.js:3`), axe baseline helper `expectNoBlockingViolations`
(`tests/e2e/accessibility.spec.js:79`) and the project-page scan pattern (`:451-485`). No new route: no
`KNOWN_ROUTES` change.

---

## 1. Gap analysis: what the concept does not say

### 1.1 Folder layout and ownership

```
client/src/features/ifinder-browser/
  config.js                       tunables: PAGE_SIZE=20, MAX_RESULTS=1000, FAST_PATH_MAX=3, NUDGE_AT=20,
                                  SEARCH_DEBOUNCE_MS=300, BUSY_TEXT_AFTER_MS=400, SLOW_AFTER_MS=5000,
                                  PREVIEW_DEBOUNCE_MS=250, SELECTION_CAP=200, REVIEW_SEARCH_CHOICE='link'
  contract.js                     JSDoc typedefs of the server shapes (§1.4); normalisers (null-safe)
  api.js                          thin wrappers over api/endpoints/ifinderBrowser.js, signal-aware
  components/
    IFinderBrowser.jsx            root; owns step ('select'|'review'), layout breakpoints, error state
    IFinderQueryBar.jsx           scope select + query input + Search
    IFinderScopeSelect.jsx        "Search in" button-listbox with filter; static text (+lock) when 1/fixed
    IFinderResultsHeader.jsx      count text, sort select, "Select page", "Keep this search"
    IFinderFilterChips.jsx        active chips, "Clear all", removed-on-switch note
    IFinderFacetPanel.jsx         fieldsets by facet kind; "Show n more" → IFinderFacetValues
    IFinderFacetValues.jsx        value filter + full list for one facet (useIFinderFacetValues)
    IFinderTree.jsx               ARIA tree for kind 'tree' (slice F4)
    IFinderResultList.jsx         role=listbox, roving focus, load more, PageDown
    IFinderResultRow.jsx          memo; option content; snippet via SnippetText
    SnippetText.jsx               renders [{text, match}] segments as text + <mark>
    FileTypeTile.jsx              tile from server enum `fileType`
    IFinderPreviewPane.jsx        metadata, passages, "Show document" (lazy DocumentPreviewModal), Select
    IFinderSelectionBar.jsx       footer: count, profiles, View/Clear/Undo, Add now, Review and add
    IFinderSelectionPopover.jsx   "View": list with remove
    IFinderReview.jsx             step 2 shell; renders the destination's review body
    review/DocumentsReview.jsx    list grouped by profile, checks (room, duplicates, rights, estimate)
    review/SearchReview.jsx       definition, live count, best-N, top 5, name (slice F5)
    review/CollectionReview.jsx   "Add to this collection" (smart-collection projects)
    review/AddOutcome.jsx         partial failure: reasons, Retry failed, Remove failed, Done
    IFinderStateNotice.jsx        unavailable / forbidden / no-profiles / no-results / slow / rate-limited
  hooks/
    useIFinderProfiles.js         listing (moved from ItemPickers, `{items,…}` shape)
    useIFinderProfileConfig.js    facets/sorts of one profile, cached per dialog
    useIFinderSearch.js           search state machine (§1.3)
    useIFinderFacetValues.js      more values / prefix / tree children
    useSelection.js               selection Map + sessionStorage (§1.5)
    useRovingListbox.js           keyboard model of the listbox (§1.8)
  destinations/
    projectDestination.js         buildProjectDestination({project, config, api, admin})
client/src/api/endpoints/ifinderBrowser.js   GET profiles, GET profiles/{id}, POST documents/_search,
                                             POST facets/{facetId}/_search (re-exported from api/index.js)
```

State ownership: **`IFinderBrowser`** owns `step`, `previewDocId`, `filtersOpen` (phone), and composes the hooks.
`useIFinderSearch` owns query/filters/sort/pages/status; `useSelection` owns the selection; the **destination**
owns room, existing ids, add, and the review body. Child components are controlled (props + callbacks); no
context except an `IFinderBrowserContext` for `t`-free formatting helpers (`formatBytes`, date format) to avoid
prop-drilling into rows.

### 1.2 Component props (contracts)

| Component | Props (all required unless `?`) |
|---|---|
| `IFinderBrowser` | `destination: Destination`, `start?: { profile?, query?, filters?, sort? }`, `onClose(): void`, `onDone(outcome): void`, `onRequestTab?(tabId)` (state 7a "Upload files instead"), `onDirtyChange(dirty: boolean)`, `onCompactChange(compact: boolean)` |
| `IFinderQueryBar` | `listing`, `profile`, `onProfileChange(id)`, `query`, `onQueryChange(s)`, `onSubmit()`, `busy` |
| `IFinderScopeSelect` | `listing: {items, defaultProfile, fixed}`, `value`, `onChange(id)`, `selectionCount` |
| `IFinderFacetPanel` | `facets: FacetConfig[]`, `blocks: FacetBlock[]` (counts), `filters: Filter[]`, `onToggle(facetId, value)`, `onTreeSelect(node)`, `source: 'ifinder'\|'fallback'` |
| `IFinderResultList` | `hits: Hit[]`, `total`, `hasMore`, `loadingMore`, `onLoadMore()`, `isSelected(id)`, `isDisabled(hit)`, `onToggle(hit, {shift})`, `onSelectPage()`, `onPreview(hit)`, `focusIndexAfterLoad: number\|null` |
| `IFinderResultRow` | `hit`, `index`, `setSize` (total), `selected`, `disabled`, `disabledReason`, `focused`, `previewed` |
| `IFinderSelectionBar` | `count`, `profileCount`, `room`, `pendingCleared`, `onView`, `onClear`, `onUndoClear`, `onAddNow?`, `onReview`, `nudge` |
| `IFinderReview` | `destination`, `selection`, `searchDefinition`, `initialMode: 'documents'\|'search'\|'collection'`, `onBack()`, `onAdded(outcome)` |

### 1.3 `useIFinderSearch` contract

```js
const s = useIFinderSearch({ profile, projectId, initial: { query, filters, sort } });
// state
s.query, s.filters /* Filter[] */, s.sort, s.hits /* Hit[] across pages */, s.total, s.nextCursor,
s.facetBlocks /* from page 1 only */, s.status /* 'idle'|'loading'|'loadingMore'|'ready'|'error' */,
s.error /* {code, status, retryAfter?, pointer?} | null */, s.truncated, s.slow /* > SLOW_AFTER_MS */
// actions
s.setQuery(q), s.submit(), s.toggleFilter(facetId, value), s.setTreeNode(facetId, node|null),
s.removeFilter(i), s.clearFilters(), s.setSort(id), s.loadMore(), s.retry(), s.cancel()
```

Rules:
- **One `AbortController` per request**; a new search aborts the running one (search and load-more share the
  slot; a new search also aborts a running load-more). Unmount aborts.
- **Sequence guard**: each request gets `seq = ++seqRef.current`; a response with `seq !== seqRef.current`
  is dropped even if not aborted (axios may resolve after abort in tests/jsdom).
- **Abort detection**: `isAbort(err) = err?.originalError?.code === 'ERR_CANCELED' || err?.name === 'CanceledError'`
  (see C16). Aborts never set `error`.
- Filter/sort changes **debounced 300 ms**; Enter/Search is immediate. Facets requested only on page 1
  (`facets: true`), `facets: false` on load-more (Engineering §2.2).
- While loading, `hits` of the previous result stay (rendered `aria-busy`, dimmed with text "Searching…"
  after 400 ms); status `slow` after 5 s exposes Cancel. `cancel({ isUsableProfile })` aborts and puts `query`,
  `filters`, `sort` and the profile back to those of the list on screen (before any list: the opening state);
  the hits stay. A cancelled load-more resets nothing, and a profile that is no longer usable is not restored
  (decision of 2026-12-04, `implementation/2026-12-04 Cancel resets the controls.md`).
- `INVALID_CURSOR` on load-more → restart page 1 silently, announce. Load-more stops at `MAX_RESULTS`
  or when the server sends `truncated: true`.
- Empty query + no filters = "browse" (`q: ''`, server sorts newest first, README §4). The hook never sends `*`.
- Profile change: `setProfile` keeps `query`, **drops filters**, returns `{ removed: Filter[] }` so the browser
  shows "2 filters were removed … Switch back" (Switch back restores profile + filters).

### 1.4 Server shapes the client relies on (build against these; backend slices 2–5 must match)

```ts
Profiles  { items:[{id,name,isDefault,description?}], defaultProfile, fixed, hint?: 'forbidden'|'unavailable'|'no-profiles',
            capabilities?: { tree: boolean } }
ProfileConfig { id, name, facets:[{id,label,kind:'terms'|'tree'|'date',multi:boolean,expanded:boolean}],
            sortOptions:[{id,label}], defaultSort, browseSort, source:'ifinder'|'fallback', lang? }
SearchReq { profileId?, q, filters:Filter[], sort, limit, cursor?, facets?: boolean, projectId?, lang?,
            documentIds?: string[] }   // plan 4.2; documentIds: 1–200, never with cursor (backend.md E3)
Filter    { facet, values?: string[], node?: string[], range?: {from,to} }   // never a raw string
SearchRes { items: Hit[], nextCursor: string|null, total: number, totalIsExact?: boolean, truncated?: boolean,
            facets?: [{id, items:[{value,label,count}], complete}], didYouMean?: string }
Hit       { documentId, title, fileName?, fileType:'pdf'|'word'|'excel'|'powerpoint'|'email'|'web'|'image'|'other',
            fileTypeLabel, sizeBytes?, modifiedAt?, creators?:string[], source?:{label}, path?:string[],
            deepLink?, snippets?: [[{text, match:boolean}]], inProject?:{itemId}, restricted?: boolean,
            addable?: boolean, notAddableCode?: string }
FacetValuesRes { items:[{value,label,count,hasChildren?}], nextCursor:null, complete:boolean }
BatchAddRes { items: Item[], added:[documentId], alreadyMember:[documentId], skipped:[{documentId,code}] }   // item ids for Undo come from `items`
```

`fileType`, `restricted`, `addable`, labels and `didYouMean` are **server-decided** (README principle 6); the
client maps the closed `fileType` enum to a tile colour only. Shared fixtures in
`tests/fixtures/ifinder-browser/*.json` are the contract: client unit tests, Playwright route mocks and the
backend's route tests read the same files (backend adds them to `tests/contract/response-shapes.json`).

### 1.5 `useSelection` (sessionStorage per destination)

- **Model**: `Map<documentId, Entry>`; `Entry = { documentId, profile, profileName, title, fileType, sizeBytes?, path?, restricted? }` in memory; **only `{ documentId, profile }` is written to `sessionStorage`** (plan decision 10).
  Keyed by `documentId` only (server dedupes by id regardless of profile, Engineering §2.2): the first profile
  wins; a hit seen again under another profile shows "Other profile". Order = insertion order.
- **API**: `has, toggle(hit, profile), addMany(hits) → {added, refusedForRoom}`, `remove(id)`, `clear() → token`,
  `undoClear(token)`, `entries`, `count`, `profiles` (distinct), `restoreOffer`, `acceptRestore()`, `dismissRestore()`.
- **Room**: `toggle`/`addMany` refuse beyond `destination.room.remaining` (rows disabled with text, UX 4.10).
- **Storage key**: `ihub.ifinderBrowser.selection.v1.<userId>.<destination.key>` (plan decision 10); `destination.key` = `project:<id>`
  (admin: `adminProject:<id>`). Value `{ v:1, userId, savedAt, entries:[…] }`.
- **Caps**: ≤ `SELECTION_CAP` (200, the batch cap) entries; `path` trimmed to 3 segments; serialized size
  ≤ 64 KB, else write is skipped (the browser still works). Every access in `try/catch` (pattern of
  `conversationState.js:717-763`).
- **Restore**: on open, a stored value of the same `userId` and younger than 8 h becomes `restoreOffer`
  ("Restore your 12 selected documents?", a count, no titles), never auto-applied. Accepting calls E3 with
  `documentIds` as the current user; ids that do not come back are dropped with "2 documents are no longer
  available" and are never shown by title. When a different user signs in, keys of other user ids are removed. Entries whose profile is not in the current
  listing are dropped with a count notice. Cleared on successful add, on "Discard", on logout (already covered:
  logout clears all of `sessionStorage` through `clearSessionStorageKeepingEmbed`, `AuthContext.jsx:622`; a test
  asserts the key is gone after logout), and on `authTokenExpired` of another user (userId mismatch).
- **Profile switch**: selection untouched (D4 of UX). **Destination change**: separate key.

### 1.6 `useIFinderProfileConfig` / `useIFinderFacetValues`

- `useIFinderProfileConfig(profileId)` → `{ config, status, error }`; in-memory `Map` cache for the dialog's
  life (and `If-None-Match` via the server's `ETag`, optional). A failure → `config = null`, the panel shows
  no facets with a notice; search still works.
- `useIFinderFacetValues({ profile, facetId, query, filters, prefix?, node? })` → `{ items, complete, status, load() }`;
  lazy (`load()` on "Show more" or tree expand), abort + sequence guard like search, cache key =
  JSON of the args **excluding the facet's own filter** (OR semantics within a facet). Prefix input debounced 200 ms.
  Folder call failure → `treeUnavailable = true`, the Folder group is hidden (README §3.8).
- **Tree depth** (decided in S6a, 2026-12-03; backend.md E4): a folder path has at most 32 levels
  (`MAX_TREE_DEPTH`). A folder at depth 32 is a leaf in the tree: the server sends `hasChildren: false` for it, and
  `normalizeFacetValuesPage(answer, { node })` forces `false` there too (fail closed), so the tree shows no expand
  control. `childNodeOf(node, value)` throws a `RangeError` rather than build a 33-level path. Folders at depth 31 or
  less come without `hasChildren` (iFinder does not say whether a folder has children): each offers →, and one whose
  children come back empty becomes a leaf for that search (S8 review, `isExpandable` in `IFinderTree.jsx`).

### 1.7 Destination abstraction

```js
/** @typedef {Object} Destination
 * @property {'project'|'collection'|'chat'|'searchApp'} kind   // release 1: project, collection
 * @property {string} key                    // storage namespace
 * @property {string} titleKey               // i18n key of the header subtitle, + titleParams
 * @property {{used:number, limit:number|null, remaining:number}|null} room
 * @property {string|null} projectId         // sent as `projectId` for inProject marks
 * @property {Array<'documents'|'search'|'collection'>} modes   // from config.kinds (ifinder-query enabled?)
 * @property {(maxResults:number) => number} searchCost         // D-4: maxResults for project
 * @property {{members:number}|null} sharing
 * @property {(docs:Entry[]) => Promise<Estimate>} [estimate]    // OQ-1: Estimate.cut only if server sends
 * @property {(req:{mode, documents?, search?}, opts:{signal}) => Promise<AddOutcome>} add
 * @property {{submit(mode, count):string, footerPrimary(count):string}} labels   // i18n keys
 * @property {(outcome) => void} onDone
 */
```

`buildProjectDestination({ project, config, api, admin })` lives in `destinations/projectDestination.js`; the
chat (v1.1) adds `chatDestination.js` with `modes:['documents']`, `room` from chat attachment limits, `add` =
attach refs. The browser never imports from `features/projects` except through the destination.

### 1.8 Keyboard model (complete)

| Where | Key | Effect |
|---|---|---|
| Dialog | `Tab` order | kind tabs (one stop, arrows inside) → scope → query → Search → filter panel → results header → list (one stop) → Load more → preview pane → footer |
| Kind tabs | `←/→/Home/End` | move + activate (AdminTabs pattern); `aria-controls` → `tabpanel` |
| Query | `Enter` | search now (never picks a suggestion; autocomplete is v1.1) |
| Listbox (`aria-multiselectable`, roving `tabindex`, `aria-activedescendant` **not** used) | `↑/↓` move · `Home/End` · `Space` toggle · `Shift+↑/↓` extend selection · `Ctrl/Cmd+A` select page (announce "Selected 8 of 20; the project is full" when capped) · `Enter` open preview · `PageDown/PageUp` move by visible rows; `PageDown` on last row = Load more, focus to first new row | |
| Preview open | `↑/↓` in list updates pane (250 ms debounce) · `Esc` closes pane, focus back to row | |
| Tree (`role=tree`) | `→` expand / first child · `←` collapse / parent · `↑/↓` · `Enter`/`Space` select node (filter) · `Home/End` · type-ahead by first letter | |
| Anywhere in browser | `Ctrl/Cmd+Enter` with 1–3 selected and no warnings → add without review; with warnings → open review. Visible twin: "Add now" link | |
| Not in a text field | `/` focuses query; `?` opens shortcuts help with a switch to turn single-key shortcuts off (WCAG 2.1.4; stored in `localStorage` `ihub.ifinderBrowser.charShortcuts`) | |
| Layered `Esc` | review → step 1; preview pane → closed; filter sheet (phone) → closed; then Modal (dirty guard "Discard 12 selected documents?") | each layer registers `useOverlayStack(open, close)` inside the Modal's `OverlayOwner`, so only the top layer reacts |

Row actions ("Open in iFinder", eye icon) are `tabIndex=-1` mouse shortcuts; their keyboard path is the
preview pane (UX 4.8). Option accessible name = title (`aria-labelledby`), description = metadata line
(`aria-describedby`); `aria-setsize={total}` and `aria-posinset`.

### 1.9 Focus management

| Event | Focus goes to |
|---|---|
| iFinder tab activated | query input (restored state: last focused row) |
| Search finished | stays in query (announce only); `↓` from query enters list at row 1 |
| Load more | first new row (`focusIndexAfterLoad`), list keeps scroll; `scroll-padding-bottom` = footer height (WCAG 2.4.11) |
| Profile switch | stays on the scope control |
| Chip removed | next chip, else "Clear all", else query |
| Preview open / close | pane heading (`tabIndex=-1`) / the row it came from |
| Review open / back | review heading / "Review and add" button |
| Error (search) | stays; error notice is announced; "Try again" is next in Tab order |
| Partial failure | the alert summary heading (`tabIndex=-1`) |
| Success | dialog closes; `#project-items-title` (needs `tabIndex=-1`, `ProjectItemsSection.jsx:268`); banner announced |
| Undo / clear-undo | the banner's status text / the footer count |

### 1.10 Live-region messages (all through `useAnnounce`, C6)

| When | Message (key) |
|---|---|
| Search settled (debounced to the last result) | `ifinderBrowser.announce.results` (+ `…Filtered`) |
| Load more settled | `ifinderBrowser.results.showing` |
| No results | `ifinderBrowser.states.noResults.title` |
| Toggle | `ifinderBrowser.selection.announceSelected` / `…Deselected` |
| Select page capped | `ifinderBrowser.selection.pageCapped` |
| Profile switch removed filters | `ifinderBrowser.facets.removedOnSwitch` |
| Add all ok | `projects.items.addedFromIFinder` (from the project page) |
| Partial failure | local `role="alert"` region in `AddOutcome` (not the announcer) |

Risk: `aria-modal` can hide the page-level region for some screen readers (VoiceOver). F2 verifies with VO +
NVDA; if it is not read, `AnnouncerProvider` gets a portal target inside the topmost modal (one region still).

### 1.11 States mapped to server codes (`shared/apiErrors.js`)

| Code (status) | Where it can come from | UI |
|---|---|---|
| `INTEGRATION_NOT_GRANTED` (403), profiles `hint=forbidden` | profiles, search | Panel 7b variant "Your account may not search iFinder…"; tab stays visible, search not offered |
| profiles `hint=no-profiles` | profiles | Panel 7b "You have no iFinder search profiles yet…" |
| `INTEGRATION_NOT_FOUND` / `INTEGRATION_NOT_CONFIGURED` (404) | any | Same as 7a without Retry ("iFinder is not set up"); normally the tab is hidden by `kinds` |
| `INTEGRATION_SCOPE_NOT_ALLOWED` (403) | search, profile config | refetch profiles, switch to default, notice "…no longer available to you. Showing X." |
| `VALIDATION_FAILED` + `errors[pointer=/q, code=QUERY_SYNTAX]` (400) | search | inline under query, `aria-invalid` on query |
| `VALIDATION_FAILED` + `errors[pointer=/filters/i/values or /filters/i/range, code=FACET_KIND_MISMATCH]` (400; added 2026-12-03 after S3a) | search | notice "A filter does not fit this search profile." with "Remove the filter": the filter at index i of the refused request (and every filter of its facet and shape) goes and the search runs at once; an index that names no filter clears every filter, as a profile switch does. No retry, no code line |
| `VALIDATION_FAILED` + `errors[pointer=/sort, code=INVALID_SORT]` (400; added 2026-12-03 after S3a) | search | notice "This search profile does not offer the chosen sort order." with "Use the default sort": no `sort` is sent, the server's default applies (relevance for a query, newest first for a browse), the search runs at once. No retry, no code line |
| `VALIDATION_FAILED` + `errors[code=UNSUPPORTED_CHARACTERS]` (400) | search, facet values | text by pointer: `…/values/j` "A filter value contains characters…", `…/node/j` (also E4's own `/node/j`) "A folder name contains characters…"; any other pointer the generic `invalidRequest` |
| `INVALID_CURSOR` (400) | load more | silent restart page 1 |
| `RATE_LIMITED` (429, `Retry-After`) | search, facets | inline "Try again in N s", Retry enabled after N |
| `SERVICE_UNAVAILABLE` (503; was `IFINDER_UNAVAILABLE`, corrected in S6a, 2026-12-03), `UPSTREAM_ERROR` (502), network | any | 7a: "iFinder can't be reached…", Retry, "Upload files instead"; code + time in small mono text |
| `TIMEOUT` (504) or client 30 s (`api/client.js:11`) | search | "iFinder did not answer in time." Retry |
| `AUTH_REQUIRED` (401) | any | global handling; selection survives in sessionStorage |
| Batch `skipped[].code` | add | per-row reason, map `REASON_KEYS` in `review/reasons.js`: `QUOTA_FILES`, `QUOTA_COLLECTION_DOCUMENTS`, `NOT_FOUND`, `DOCUMENT_NOT_READABLE`, `IFINDER_FORBIDDEN`, `INTEGRATION_SCOPE_NOT_ALLOWED`, `UPSTREAM_ERROR`, `TIMEOUT`, `COLLECTION_BUSY`, `IFINDER_WRITE_FAILED`, default |
| Whole batch fails (503/502/504) | add | review stays, inline error + Retry, selection kept |
| Profile config `source:'fallback'` | profile config | one-line note above facets |

Loading: list `aria-busy`, 5 `aria-hidden` skeleton rows only when there are no previous hits; facets keep
the previous values dimmed. "Searching…" text after 400 ms; slow notice + Cancel after 5 s.

### 1.12 Snippets without `dangerouslySetInnerHTML`

`SnippetText({ segments })` maps `[{text, match}]` to `{text}` / `<mark className="font-semibold bg-yellow-200 text-gray-900 dark:bg-yellow-500/30 dark:text-yellow-100">{text}</mark>`;
React escapes text. Multiple snippets joined with " … "; 2-line clamp (`line-clamp-2`), `[overflow-wrap:anywhere]`
for German compounds. A lint guard: `IFinderResultRow`/`SnippetText` unit test asserts that a segment
`<script>alert(1)</script>` renders as text, and a grep test asserts no `dangerouslySetInnerHTML` under
`features/ifinder-browser/`. Titles from iFinder are plain text as well.

### 1.13 Layout, collapsing header, responsive, dark mode

- **Widening**: `AddProjectItemDialog` computes `wide = tab.id === 'ifinder'` and passes
  `maxWidthClassName = wide ? 'max-w-6xl' : 'max-w-3xl'`, `maxHeightClassName = wide ? 'max-h-[88vh] h-[88vh]' : 'max-h-[90vh]'`
  (fixed height so the list scrolls inside, not the dialog), and below 640 px
  `overlayPaddingClassName='p-0 sm:p-4'`, `panelClassName='max-sm:h-full max-sm:max-h-none max-sm:rounded-none'`.
- **Collapsing header**: the header (title, usage bar, tabs) becomes one 44 px row — title truncated, tabs as
  a compact segmented row, usage moves to the footer meter — when `onCompactChange(true)` is called. The
  browser calls it when the iFinder tab is active **and** `window.innerHeight < 820` (`useMediaQuery('(max-height: 819px)')`),
  or after the first search on any height. `prefers-reduced-motion`: no height transition.
- **Breakpoints** (UI doc §1): ≥ 1024 px facet rail 248 px | results | preview 384 px replaces the rail;
  640–1023 px "Filters (n)" popover, preview as full-screen layer; < 640 px full-screen sheet, profile and
  query stacked, filter **bottom sheet** with "Show N results" (live count from a `limit:0` search, debounced),
  results as cards, sticky footer "12 selected · View · Review and add". 44 px targets under `pointer:coarse`.
- **Dark mode**: only `dark:` variants of existing tokens (gray-800 dialog, gray-700 fields, indigo-300 accent text).
  New tokens: `sel-row` (`bg-indigo-50/60 dark:bg-indigo-950/40`), highlight (above), file tiles
  (`bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300`, …). Input borders `border-gray-500 dark:border-gray-400`
  (1.4.11, UI decision). Status always icon + word.

### 1.14 Review step specifics (and the two open questions)

- **Mode choice**: `REVIEW_SEARCH_CHOICE` = `'link'` (OQ-2 default, per README Q9): "These N documents" is the only
  card; below it a text button "Keep this search instead" switches the right column to `SearchReview`
  with "← Back to these N documents". `'cards'` renders s5's two radio cards. Entry from the results header
  "Keep this search" opens `SearchReview` directly in both variants. The search mode is offered only if
  `destination.modes` includes `'search'` (the `ifinder-query` kind is enabled in `config.kinds`).
- **Room (D-4)**: documents mode needs `count` items; search mode needs `searchCost(maxResults)` = best N.
  The meter shows `used + pending of limit`; over limit → amber notice with "Remove last N" and (documents
  mode) "Keep this search instead" only if `searchCost` fits.
- **Estimate (OQ-1)**: the "Estimated context" bar renders `estimate.tokens`/`estimate.limit` when the
  destination provides `estimate`; the cut line renders only when `estimate.cut` (`{count, limitChars}`) is
  present. If the product owner drops the bound, the server stops sending `cut`; no client change.
- **Rights**: sharing notice only when `destination.sharing.members > 0`; restricted count from `hit.restricted`.

### 1.15 i18n keys to add (`shared/i18n/en.json` + `de.json`)

Namespace `ifinderBrowser` (top level, shared by future destinations); project-only texts under `projects.*`.
Plurals use i18next `_one`/`_other` (both listed as one row, `_one` first). German uses "Sie".

| Key | en | de |
|---|---|---|
| `projects.addItem.tabs.ifinder` | iFinder | iFinder |
| `projects.addItem.titleDocuments` | Add documents | Dokumente hinzufügen |
| `projects.addItem.toProject` | to {{name}} | zu {{name}} |
| `ifinderBrowser.steps.select` | Select | Auswählen |
| `ifinderBrowser.steps.review` | Review and add | Prüfen und hinzufügen |
| `ifinderBrowser.scope.label` | Search in | Suchen in |
| `ifinderBrowser.scope.fixed` | Set by your administrator | Von Ihrer Administration festgelegt |
| `ifinderBrowser.scope.filter` | Filter profiles | Profile filtern |
| `ifinderBrowser.scope.yourDefault` | Your default | Ihr Standard |
| `ifinderBrowser.scope.profiles` | Profiles | Profile |
| `ifinderBrowser.scope.keepsSelection_one/_other` | Switching keeps your selected document. / …your {{count}} selected documents. | Beim Wechsel bleibt Ihr ausgewähltes Dokument erhalten. / …bleiben Ihre {{count}} ausgewählten Dokumente erhalten. |
| `ifinderBrowser.query.label` | Search documents in iFinder | Dokumente in iFinder suchen |
| `ifinderBrowser.query.placeholder` | Search documents in iFinder… | Dokumente in iFinder suchen… |
| `ifinderBrowser.query.submit` | Search | Suchen |
| `ifinderBrowser.query.clear` | Clear search | Suche leeren |
| `ifinderBrowser.query.hint` | Search like in iFinder: words, "phrases", author:name | Suchen wie in iFinder: Wörter, "Phrasen", author:Name |
| `ifinderBrowser.results.forQuery_one/_other` | {{count, number}} result for "{{query}}" / {{count, number}} results for "{{query}}" | {{count, number}} Treffer für „{{query}}“ (both) |
| `ifinderBrowser.results.forQueryInProfile_one/_other` | {{count, number}} result for "{{query}}" in {{profile}} / {{count, number}} results for "{{query}}" in {{profile}} | {{count, number}} Treffer für „{{query}}“ in {{profile}} (both) |
| `ifinderBrowser.results.inFolder_one/_other` | {{count}} document in {{folder}} / {{count}} documents in {{folder}} | {{count}} Dokument in {{folder}} / {{count}} Dokumente in {{folder}} |
| `ifinderBrowser.results.all_one/_other` | {{count, number}} document / {{count, number}} documents | {{count, number}} Dokument / {{count, number}} Dokumente |
| `ifinderBrowser.results.allInProfile_one/_other` | {{count, number}} document in {{profile}} / {{count, number}} documents in {{profile}} | {{count, number}} Dokument in {{profile}} / {{count, number}} Dokumente in {{profile}} |
| `ifinderBrowser.results.sort` | Sort | Sortierung |
| `ifinderBrowser.results.selectPage` | Select all shown | Alle angezeigten auswählen |
| `ifinderBrowser.results.keepSearch` | Keep this search | Diese Suche behalten |
| `ifinderBrowser.results.loadMore_one/_other` | Load {{count}} more | {{count}} weiteren Treffer laden / {{count}} weitere Treffer laden |
| `ifinderBrowser.results.showing` | Showing {{from, number}}–{{to, number}} of {{total, number}} | {{from, number}}–{{to, number}} von {{total, number}} angezeigt |
| `ifinderBrowser.results.truncated` | Only the first {{max, number}} results are shown. Narrow your search to find the others. | Es werden nur die ersten {{max, number}} Treffer angezeigt. Grenzen Sie die Suche ein, um die übrigen zu finden. |
| `ifinderBrowser.results.selectionKept` | Selection is kept across pages and profiles | Die Auswahl bleibt über Seiten und Profile hinweg erhalten |
| `ifinderBrowser.results.inProject` | In project | Im Projekt |
| `ifinderBrowser.results.inSelection` | In selection | Ausgewählt |
| `ifinderBrowser.results.otherProfile` | Other profile | Anderes Profil |
| `ifinderBrowser.results.restricted` | Restricted | Eingeschränkt |
| `ifinderBrowser.results.noRoom` | The project takes no more documents | Das Projekt nimmt keine weiteren Dokumente auf |
| `ifinderBrowser.results.notSelectable` | This document cannot be added to a project. | Dieses Dokument kann keinem Projekt hinzugefügt werden. |
| `ifinderBrowser.results.preview` | Preview | Vorschau |
| `ifinderBrowser.results.openInIFinder` | Open in iFinder | In iFinder öffnen |
| `ifinderBrowser.facets.title` | Filters | Filter |
| `ifinderBrowser.facets.reset` | Reset | Zurücksetzen |
| `ifinderBrowser.facets.showLess` | Show less | Weniger anzeigen |
| `ifinderBrowser.facets.filterValues` | Filter {{facet}} | {{facet}} filtern |
| `ifinderBrowser.facets.value_one/_other` | {{label}}, {{count, number}} document / {{label}}, {{count, number}} documents | {{label}}, {{count, number}} Dokument / {{label}}, {{count, number}} Dokumente |
| `ifinderBrowser.facets.fallback` | The filters of this search profile could not be read; standard filters are shown. | Die Filter dieses Suchprofils konnten nicht gelesen werden; es werden Standardfilter angezeigt. |
| `ifinderBrowser.facets.none` | This search profile has no filters. | Dieses Suchprofil hat keine Filter. |
| `ifinderBrowser.facets.removedOnSwitch_one/_other` | {{count}} filter was removed: it does not exist in {{profile}}. / {{count}} filters were removed: they do not exist in {{profile}}. | {{count}} Filter wurde entfernt: Er existiert in {{profile}} nicht. / {{count}} Filter wurden entfernt: Sie existieren in {{profile}} nicht. |
| `ifinderBrowser.facets.switchBack` | Switch back | Zurückwechseln |
| `ifinderBrowser.facets.open` | Filters ({{count}}) | Filter ({{count}}) |
| `ifinderBrowser.facets.apply_one/_other` | Show {{count}} result / Show {{count}} results | {{count}} Treffer anzeigen (both) |
| `ifinderBrowser.chips.label` | {{facet}}: {{value}} | {{facet}}: {{value}} |
| `ifinderBrowser.chips.remove` | Remove filter {{label}} | Filter {{label}} entfernen |
| `ifinderBrowser.chips.clearAll` | Clear all | Alle entfernen |
| `ifinderBrowser.chips.inFolder` | In: {{path}} | In: {{path}} |
| `ifinderBrowser.tree.subfolderCounts` | Counts include subfolders | Anzahlen einschließlich Unterordner |
| `ifinderBrowser.tree.loading` | Loading folders… | Ordner werden geladen… |
| `ifinderBrowser.tree.failed` | The folders could not be loaded. | Die Ordner konnten nicht geladen werden. |
| `ifinderBrowser.selection.count_one/_other` | {{count}} selected | {{count}} ausgewählt |
| `ifinderBrowser.selection.fromProfiles_one/_other` | from {{count}} profile / from {{count}} profiles | aus {{count}} Profil / aus {{count}} Profilen |
| `ifinderBrowser.selection.view` | View | Anzeigen |
| `ifinderBrowser.selection.clear` | Clear | Leeren |
| `ifinderBrowser.selection.cleared` | Selection cleared. | Auswahl geleert. |
| `ifinderBrowser.selection.undo` | Undo | Rückgängig |
| `ifinderBrowser.selection.review` | Review and add ({{count}}) | Prüfen und hinzufügen ({{count}}) |
| `ifinderBrowser.selection.addNow` | Add now | Jetzt hinzufügen |
| `ifinderBrowser.selection.fastPathHint` | Ctrl+Enter adds 1–3 documents right away | Strg+Eingabe fügt 1–3 Dokumente sofort hinzu |
| `ifinderBrowser.selection.announceSelected_one/_other` | Selected. {{count}} document selected. / Selected. {{count}} documents selected. | Ausgewählt. {{count}} Dokument ausgewählt. / Ausgewählt. {{count}} Dokumente ausgewählt. |
| `ifinderBrowser.selection.announceDeselected_one/_other` | Removed from selection. {{count}} document selected. / … {{count}} documents selected. | Aus der Auswahl entfernt. {{count}} Dokument ausgewählt. / … {{count}} Dokumente ausgewählt. |
| `ifinderBrowser.selection.pageCapped` | Selected {{selected}} of {{total}}; the project is full. | {{selected}} von {{total}} ausgewählt; das Projekt ist voll. |
| `ifinderBrowser.selection.restore_one/_other` | Restore your selected document? / Restore your {{count}} selected documents? | Ihr ausgewähltes Dokument wiederherstellen? / Ihre {{count}} ausgewählten Dokumente wiederherstellen? |
| `ifinderBrowser.selection.restoreAction` | Restore | Wiederherstellen |
| `ifinderBrowser.selection.restoreDiscard` | Discard | Verwerfen |
| `ifinderBrowser.selection.restoreDropped_one/_other` | {{count}} document from a search profile you can no longer use was left out. / {{count}} documents … were left out. | {{count}} Dokument aus einem Suchprofil, das Sie nicht mehr nutzen können, wurde ausgelassen. / {{count}} Dokumente … wurden ausgelassen. |
| `ifinderBrowser.selection.nudge` | Adding many documents? Keep this search instead: it stays up to date. | Viele Dokumente? Behalten Sie stattdessen diese Suche: Sie bleibt immer aktuell. |
| `ifinderBrowser.selection.discardTitle` | Add documents | Dokumente hinzufügen |
| `ifinderBrowser.preview.title` | Preview | Vorschau |
| `ifinderBrowser.preview.close` | Close preview | Vorschau schließen |
| `ifinderBrowser.preview.showDocument` | Show document | Dokument anzeigen |
| `ifinderBrowser.preview.select` | Select | Auswählen |
| `ifinderBrowser.preview.selected` | Selected | Ausgewählt |
| `ifinderBrowser.preview.back` | Back to results | Zurück zu den Ergebnissen |
| `ifinderBrowser.preview.matches` | Matches | Fundstellen |
| `ifinderBrowser.preview.meta.source` / `.author` / `.modified` / `.size` / `.folder` | Source / Author / Modified / Size / Folder | Quelle / Autor / Geändert / Größe / Ordner |
| `ifinderBrowser.review.heading_one/_other` | {{count}} document selected / {{count}} documents selected | {{count}} Dokument ausgewählt / {{count}} Dokumente ausgewählt |
| `ifinderBrowser.review.fromProfiles` | From {{count}} profiles: {{list}} | Aus {{count}} Profilen: {{list}} |
| `ifinderBrowser.review.backToSearch` | Back to search | Zurück zur Suche |
| `ifinderBrowser.review.question` | What should the project keep? | Was soll das Projekt behalten? |
| `ifinderBrowser.review.documents_one/_other` | This document / These {{count}} documents | Dieses Dokument / Diese {{count}} Dokumente |
| `ifinderBrowser.review.documentsHint` | Linked: read from iFinder with each reader's rights. Each counts as 1 item. | Verknüpft: wird aus iFinder mit den Rechten der jeweils lesenden Person gelesen. Jedes zählt als 1 Element. |
| `ifinderBrowser.review.search` | This search, kept up to date | Diese Suche, immer aktuell |
| `ifinderBrowser.review.searchLink` | Keep this search instead | Stattdessen diese Suche behalten |
| `ifinderBrowser.review.backToDocuments_one/_other` | Back to this document / Back to these {{count}} documents | Zurück zu diesem Dokument / Zurück zu diesen {{count}} Dokumenten |
| `ifinderBrowser.review.matchesNow_one/_other` | {{count}} document matches now. / {{count}} documents match now. | {{count}} Dokument passt jetzt. / {{count}} Dokumente passen jetzt. |
| `ifinderBrowser.review.bestLabel` | Documents the project uses each time | Dokumente, die das Projekt jedes Mal nutzt |
| `ifinderBrowser.review.usesBest_one/_other` | The project uses the best document each time it is asked. / …the best {{count}}… | Das Projekt nutzt bei jeder Frage das beste Dokument. / …die besten {{count}}. |
| `ifinderBrowser.review.searchCounts_one/_other` | Counts as {{count}} item of the project. / Counts as {{count}} items of the project. | Zählt als {{count}} Element des Projekts. / Zählt als {{count}} Elemente des Projekts. |
| `ifinderBrowser.review.updatedNow` | Updated just now | Gerade aktualisiert |
| `ifinderBrowser.review.refreshCount` | Refresh count | Anzahl aktualisieren |
| `ifinderBrowser.review.topNow` | Top {{count}} right now | Top {{count}} im Moment |
| `ifinderBrowser.review.changeSearch` | Change search | Suche ändern |
| `ifinderBrowser.review.alsoAdd_one/_other` | Also add the selected document / Also add the {{count}} selected documents | Auch das ausgewählte Dokument hinzufügen / Auch die {{count}} ausgewählten Dokumente hinzufügen |
| `ifinderBrowser.review.limits` | Limits | Grenzen |
| `ifinderBrowser.review.projectDocuments` | Project documents | Projektdokumente |
| `ifinderBrowser.review.over` | Only {{room}} more fit in this project. You selected {{count}}. | Nur noch {{room}} passen in dieses Projekt. Sie haben {{count}} ausgewählt. |
| `ifinderBrowser.review.removeLast` | Remove last {{count}} | Letzte {{count}} entfernen |
| `ifinderBrowser.review.duplicates_one/_other` | {{count}} was already in the project and is left out. / {{count}} were already… and are left out. | {{count}} war bereits im Projekt und wird ausgelassen. / {{count}} waren bereits im Projekt und werden ausgelassen. |
| `ifinderBrowser.review.estimate` | Estimated context (thousand tokens) | Geschätzter Kontext (Tausend Tokens) |
| `ifinderBrowser.review.estimateNote` | The estimate uses document sizes from iFinder; the real count is made when documents are read. | Die Schätzung nutzt Dokumentgrößen aus iFinder; gezählt wird beim Lesen der Dokumente. |
| `ifinderBrowser.review.estimateCut_one/_other` (OQ-1) | {{count}} document is longer than one document may take and will be cut. / {{count}} documents are longer… and will be cut. | {{count}} Dokument ist länger, als ein Dokument einnehmen darf, und wird gekürzt. / {{count}} Dokumente sind länger … und werden gekürzt. |
| `ifinderBrowser.review.sharing` | Shared with {{count}} members. iFinder checks access every time the project is used, with the rights of the person asking. Members only get the documents they may open themselves. | Mit {{count}} Mitgliedern geteilt. iFinder prüft den Zugriff bei jeder Nutzung des Projekts mit den Rechten der fragenden Person. Mitglieder erhalten nur Dokumente, die sie selbst öffnen dürfen. |
| `ifinderBrowser.review.restricted_one/_other` | {{count}} selected document is restricted and may be missing for some of them. / {{count}} selected documents are restricted… | {{count}} ausgewähltes Dokument ist eingeschränkt und fehlt eventuell für manche. / {{count}} ausgewählte Dokumente sind eingeschränkt … |
| `ifinderBrowser.review.removeEntry` | Remove {{title}} from the selection | {{title}} aus der Auswahl entfernen |
| `ifinderBrowser.review.submitDocuments_one/_other` | Add {{count}} document / Add {{count}} documents | {{count}} Dokument hinzufügen / {{count}} Dokumente hinzufügen |
| `ifinderBrowser.review.submitSearch` | Keep this search | Suche behalten |
| `ifinderBrowser.review.collectionTitle` | Add to this collection | Zu dieser Sammlung hinzufügen |
| `ifinderBrowser.review.collectionHint` | The documents go into the smart collection "{{name}}" in iFinder. There is no other way to add here. | Die Dokumente kommen in die Smart Collection „{{name}}“ in iFinder. Eine andere Art des Hinzufügens gibt es hier nicht. |
| `ifinderBrowser.review.submitCollection` | Add to this collection ({{count}}) | Zu dieser Sammlung hinzufügen ({{count}}) |
| `ifinderBrowser.outcome.partial` | {{added}} of {{total}} added. {{failed}} could not be added. | {{added}} von {{total}} hinzugefügt. {{failed}} konnten nicht hinzugefügt werden. |
| `ifinderBrowser.outcome.retry` | Retry failed ({{count}}) | Fehlgeschlagene erneut versuchen ({{count}}) |
| `ifinderBrowser.outcome.removeFailed` | Remove failed from selection | Fehlgeschlagene aus der Auswahl entfernen |
| `ifinderBrowser.outcome.done` | Done | Fertig |
| `ifinderBrowser.outcome.reason.QUOTA` | The project is full. | Das Projekt ist voll. |
| `ifinderBrowser.outcome.reason.NOT_FOUND` | This document no longer exists in iFinder. | Dieses Dokument gibt es in iFinder nicht mehr. |
| `ifinderBrowser.outcome.reason.FORBIDDEN` | You can no longer open this document. | Sie können dieses Dokument nicht mehr öffnen. |
| `ifinderBrowser.outcome.reason.PROFILE` | This search profile is no longer available to you. | Dieses Suchprofil steht Ihnen nicht mehr zur Verfügung. |
| `ifinderBrowser.outcome.reason.UPSTREAM` | iFinder did not answer. | iFinder hat nicht geantwortet. |
| `ifinderBrowser.outcome.reason.BUSY` | The collection is being changed; try again. | Die Sammlung wird gerade geändert; bitte erneut versuchen. |
| `ifinderBrowser.outcome.reason.other` | This document could not be added. | Dieses Dokument konnte nicht hinzugefügt werden. |
| `ifinderBrowser.states.unavailableTitle` | iFinder can't be reached right now | iFinder ist gerade nicht erreichbar |
| `ifinderBrowser.states.unavailableBody_one/_other` | Your selected document is kept. Try again in a moment, or add files another way. / Your {{count}} selected documents are kept… | Ihr ausgewähltes Dokument bleibt erhalten. Versuchen Sie es gleich noch einmal oder fügen Sie Dateien auf anderem Weg hinzu. / Ihre {{count}} ausgewählten Dokumente bleiben erhalten… |
| `ifinderBrowser.states.notSetUp` | iFinder is not set up on this server. | iFinder ist auf diesem Server nicht eingerichtet. |
| `ifinderBrowser.states.retry` | Try again | Erneut versuchen |
| `ifinderBrowser.states.uploadInstead` | Upload files instead | Stattdessen Dateien hochladen |
| `ifinderBrowser.states.noProfilesTitle` | You have no iFinder search profiles yet. | Sie haben noch keine iFinder-Suchprofile. |
| `ifinderBrowser.states.noProfilesBody` | Ask your administrator for access to a search profile in iFinder. Until then you can upload files, add web pages or use cloud storage. | Bitten Sie Ihre Administration um Zugriff auf ein Suchprofil in iFinder. Bis dahin können Sie Dateien hochladen, Webseiten hinzufügen oder Cloud-Speicher nutzen. |
| `ifinderBrowser.states.forbiddenTitle` | Your account may not search iFinder. | Ihr Konto darf iFinder nicht durchsuchen. |
| `ifinderBrowser.states.forbiddenBody` | Ask your administrator for access. | Bitten Sie Ihre Administration um Zugriff. |
| `ifinderBrowser.states.noResults` | No documents match "{{query}}" in {{profile}} | Keine Dokumente zu „{{query}}“ in {{profile}} |
| `ifinderBrowser.states.didYouMean` | Did you mean {{suggestion}}? | Meinten Sie {{suggestion}}? |
| `ifinderBrowser.states.searchOther` | Search in {{profile}} | In {{profile}} suchen |
| `ifinderBrowser.states.removeFilter` | Remove filter {{label}} | Filter {{label}} entfernen |
| `ifinderBrowser.states.wildcardTip` | Use fewer words, or * for word endings: {{example}} | Verwenden Sie weniger Wörter oder * für Wortenden: {{example}} |
| `ifinderBrowser.states.searching` | Searching… | Suche läuft… |
| `ifinderBrowser.states.slow` | iFinder is taking longer than usual… | iFinder braucht länger als üblich… |
| `ifinderBrowser.states.cancel` | Cancel | Abbrechen |
| `ifinderBrowser.states.timeout` | iFinder did not answer in time. | iFinder hat nicht rechtzeitig geantwortet. |
| `ifinderBrowser.states.rateLimited` | Too many searches in a short time. Try again in {{seconds}} s. | Zu viele Suchen in kurzer Zeit. Versuchen Sie es in {{seconds}} s erneut. |
| `ifinderBrowser.states.querySyntax` | iFinder cannot read this query. Check brackets and quotes. | iFinder kann diese Suche nicht lesen. Prüfen Sie Klammern und Anführungszeichen. |
| `ifinderBrowser.states.filterMismatchTitle` | A filter does not fit this search profile. | Ein Filter passt nicht zu diesem Suchprofil. |
| `ifinderBrowser.states.filterMismatchBody` | The search profile's filters have changed since the filter was set. Remove it to search again. | Die Filter des Suchprofils haben sich geändert, seit der Filter gesetzt wurde. Entfernen Sie ihn, um erneut zu suchen. |
| `ifinderBrowser.states.filterMismatchAction` | Remove the filter | Filter entfernen |
| `ifinderBrowser.states.invalidSortTitle` | This search profile does not offer the chosen sort order. | Dieses Suchprofil bietet die gewählte Sortierung nicht an. |
| `ifinderBrowser.states.invalidSortAction` | Use the default sort | Standardsortierung verwenden |
| `ifinderBrowser.states.unsupportedValue` | A filter value contains characters iFinder cannot search for. Remove the value and search again. | Ein Filterwert enthält Zeichen, nach denen iFinder nicht suchen kann. Entfernen Sie den Wert und suchen Sie erneut. |
| `ifinderBrowser.states.unsupportedFolderLevel` | A folder name contains characters iFinder cannot search in. Choose another folder. | Ein Ordnername enthält Zeichen, mit denen iFinder nicht suchen kann. Wählen Sie einen anderen Ordner. |
| `ifinderBrowser.states.profileGone` | {{profile}} is no longer available to you. Searching in {{fallback}} instead. | {{profile}} steht Ihnen nicht mehr zur Verfügung. Stattdessen wird in {{fallback}} gesucht. |
| `ifinderBrowser.states.code` | Error code {{code}} | Fehlercode {{code}} |
| `ifinderBrowser.announce.results_one/_other` | {{count, number}} result for {{query}} in {{profile}}. / {{count, number}} results … | {{count, number}} Treffer für {{query}} in {{profile}}. (both) |
| `ifinderBrowser.announce.filtered` | Filtered by {{filters}}. | Gefiltert nach {{filters}}. |
| `ifinderBrowser.shortcuts.title` | Keyboard shortcuts | Tastenkürzel |
| `ifinderBrowser.shortcuts.slash` | / focuses the search field | / setzt den Fokus in das Suchfeld |
| `ifinderBrowser.shortcuts.toggle` | Single-key shortcuts | Einzeltasten-Kürzel |
| `projects.items.addedFromIFinder_one/_other` | {{count}} document added from iFinder / {{count}} documents added from iFinder | {{count}} Dokument aus iFinder hinzugefügt / {{count}} Dokumente aus iFinder hinzugefügt |
| `projects.items.undoAdd` | Undo | Rückgängig |
| `projects.items.showAdded` | Show | Anzeigen |
| `projects.items.newBadge` | New | Neu |
| `projects.items.addUndone_one/_other` | {{count}} document removed again. / {{count}} documents removed again. | {{count}} Dokument wieder entfernt. / {{count}} Dokumente wieder entfernt. |
| `projects.items.searchIFinder` | Search iFinder | iFinder durchsuchen |

The `outcome.reason.*` keys are picked from `REASON_KEYS` (not literal `t()` arguments), so
`translation-keys-exist.test.jsx` cannot see them: add `ifinder-browser-i18n.test.jsx` modelled on
`app-builder-i18n.test.jsx` (every value of every exported key map exists in en **and** de). Server-sent labels
(facet labels, sort labels, profile names, `fileTypeLabel`) are **not** client keys.

**Removed** with the old pickers (F3): `projects.addItem.ifinderSearch`, `.ifinderProfile`, `.selectedDocument`,
`.noResults`, `.search`, `.searching` (only used in `ItemPickers.jsx`); `.query`, `.queryHint`,
`.errors.documentRequired`, `.errors.queryRequired` go only when F5 replaces the edit picker (still used by
`ItemFormBody`/`EditItemDialog` until then).

### 1.16 Client code removed (D-1)

| Removed | In | Slice |
|---|---|---|
| `IFinderDocumentPicker` and the `ifinder-document` case of `LinkKindPicker` / `EditItemDialog` (a linked document's reference is no longer edited; rename and remove stay) | `ItemPickers.jsx:385-600, 673-690` | F3 |
| `useIFinderProfiles` (moved to `ifinder-browser/hooks`) | `ItemPickers.jsx:362-383` | F2 (move) |
| tabs `ifinder-document`, `ifinder-query` → one `{ id:'ifinder', kinds:['ifinder-document','ifinder-query'] }` | `projectItems.js:63-64`, `buildItemDialogTabs` | F3 |
| `searchPickerIFinder`, `fetchPickerIFinderProfiles` (old routes) | `api/endpoints/projects.js:466-480`, `adminApi.js:961-976`, `adminProjectItemApi.js:27-28`, `ProjectItemsSection.jsx:67-68` | F3 (with backend D-10 route removal) |
| `IFinderDocumentPicker` tests | `tests/unit/client/project-item-pickers.test.jsx:389-…` | F3 |
| `IFinderQueryPicker`, `IFinderProfileSelect`, `initialProfile`, `useInitialProfile` + the `ifinder-query` case of `LinkKindPicker` (until then `IFinderQueryPicker` keeps these helpers, reads its profiles from E1 through `useIFinderProfiles` adapted to the `{ items, defaultProfile, fixed }` shape, and a test covers editing a saved search between F3 and F5) | `ItemPickers.jsx:602-642, 673-690` | F5 |
| `ProjectItemsSection` smart-collection profile strip | `ProjectItemsSection.jsx:212-217` | F3 |

No compat shim (D-1, CLAUDE.md "Breaking changes"): our client is the only caller of `…/pickers/ifinder/*`.

### 1.17 Performance budgets

| Budget | Target | How checked |
|---|---|---|
| Browser chunk | lazy `import()` like `CloudItemTab` (`AddProjectItemDialog.jsx:23`); ≤ 45 KB gzip; **no new npm dependency**; `DocumentPreviewModal` (pdf.js) stays its own lazy chunk | `npm run prod:build` chunk report in the PR; entry chunk delta ≤ 1 KB |
| First results render | 20 rows + ≤ 10 facet groups × 5 values commit ≤ 50 ms (mid laptop, prod build) | React Profiler note in PR |
| Tick a row | ≤ 16 ms commit; only the toggled row + footer re-render (`memo` rows, `selected` boolean prop, selection in a `useSyncExternalStore`-style store) | unit test counts row renders |
| Requests | one search per settled change (debounce 300 ms, abort stale); facets only on page 1; folder children on expand only | unit test with fake timers |
| Max rows in DOM | ≤ 1000 (load-more cap); no virtualization in MVP (row ~130 px, plain DOM ok) | — |
| sessionStorage write | throttled to 1/500 ms, ≤ 64 KB | unit test |

---

## 2. Frontend slices

Backend slices (README §6): **B1** hardening, **B2** profile config, **B3** `_search`, **B4** facet values +
folder children, **B5** batch add, **B7** saved-search filters, **B9** rights, **B10** reading length.
Every frontend slice builds against the fixtures of §1.4, so F1–F5 can start before their backend merges;
**F3 must not merge to `main` before B1, B2, B3, B5** (it removes the old picker — D-1, no flag).

| Slice | Content | Size | Needs merged | Can run in parallel with |
|---|---|---|---|---|
| F0 | Contract fixtures + API client + test mocks | S | — (agree shapes with B2/B3/B4/B5 owners) | B1–B5 |
| F1 | Dialog groundwork (tabs a11y, sizing, overlay fix, `initialTab`) | S | — | everything |
| F2 | Browser core: search, facets (terms/date), results, selection | L | F0, F1 | B2–B5 (mocks) |
| F3 | Review + add + swap tabs + remove old pickers + undo + preview + collection mode | L | F2; **B1, B2, B3, B5** to merge | F4 |
| F4 | Folder tree facet | S/M | F2; B4 to merge | F3, F5 |
| F5 | Saved search: review mode, edit via browser, item row | M | F3; B7 | F4, F6 |
| F6 | Rights in shared projects (client part of 9) | M | B9 | F4, F5 |
| F7 | Reading length setting + "cut" marks (client part of 10) | S | B10 | anything |

### F0 — Contract, API client, mocks (S)

- **Scope**: `client/src/api/endpoints/ifinderBrowser.js` (`fetchIFinderProfiles`, `fetchIFinderProfileConfig`,
  `searchIFinderDocuments({…, signal})`, `searchIFinderFacetValues({…, signal})`), re-export in `api/index.js`;
  `addProjectItems(projectId, items)` in `api/endpoints/projects.js` and `addAdminProjectItems` in `adminApi.js`
  (client part of B5); `features/ifinder-browser/contract.js` (typedefs, `normalizeHit`, `isAbort`);
  `tests/fixtures/ifinder-browser/{profiles,profile-config,profile-config-fallback,search-page1,search-page2,search-empty,facet-values,tree-root,tree-child,batch-partial}.json`;
  `tests/unit/client/helpers/ifinderBrowserApiMock.js` (jest module mock driven by fixtures);
  `tests/e2e/helpers/ifinderBrowserRoutes.js` (`page.route` handlers for `**/api/integrations/ifinder/**`,
  `**/api/projects/_config` kinds patch, `POST **/api/projects/*/items`).
- **AC**: Given a fixture, when `searchIFinderDocuments` resolves, then the hook-facing value equals
  `normalizeHit` output. Given an aborted call, then `isAbort(err)` is true and the error has no message shown.
- **Tests**: `ifinder-browser-api.test.jsx` (paths, body, `signal` passed, abort detection through `handleApiResponse`).
- **DoD**: SPDX headers; fixtures reviewed by the B2/B3/B4/B5 owners (they import the same files).

### F1 — Dialog groundwork (S)

- **Scope**: `AddProjectItemDialog.jsx`: tab keyboard pattern (roving, `aria-controls`, `role=tabpanel`
  wrapper), `initialTab` prop, per-tab Modal sizing hook (§1.13), compact-header API (`onCompactChange`),
  `isDirty` + `dirtyTitle` pass-through from the active tab. `DocumentPreviewModal.jsx`: Escape through
  `useOverlayStack` instead of the `document` listener (`:94-118`), `role="dialog" aria-modal` + focus trap.
  `ProjectUsageBar.jsx`: optional `pending` (hatched segment, red only above the limit). `CheckableList.jsx`:
  replace `opacity-60` with a text badge slot (contrast). `ProjectItemsSection.jsx`: `tabIndex={-1}` on
  `#project-items-title`.
- **AC**:
  - Given the add dialog, when focus is on a tab and `→` is pressed, then the next enabled tab is selected
    and focused, and only one tab is in the Tab order.
  - Given a `DocumentPreviewModal` opened from inside a `Modal`, when Escape is pressed once, then only the
    preview closes.
  - Given `pending=12`, when used 14 of 50, then the bar shows two segments and its text reads "14 + 12 of 50".
- **Tests**: extend `project-item-pickers.test.jsx`/new `add-item-dialog-tabs.test.jsx`; new
  `document-preview-escape.test.jsx` (uses `getOpenOverlayCount`); `project-usage-bar.test.jsx`.
- **DoD**: no visual change to other tabs except focus behaviour; axe project-page scan unchanged.

### F2 — Browser core (L) — README slice 6, part 1

- **Scope**: everything under `features/ifinder-browser/` except review/, tree, destinations' `add`;
  hooks `useIFinderProfiles` (moved), `useIFinderProfileConfig`, `useIFinderSearch`, `useIFinderFacetValues`,
  `useSelection`, `useRovingListbox`; components QueryBar, ScopeSelect, ResultsHeader, FilterChips,
  FacetPanel (terms + date), FacetValues, ResultList/Row, SnippetText, FileTypeTile, SelectionBar,
  SelectionPopover, StateNotice, PreviewPane (metadata + passages; "Show document" opens the lazy modal);
  i18n keys of §1.15 except review/outcome/project banner. **Not wired** into the dialog yet (rendered by
  tests and a dev-only story route? no — tests only), so `main` keeps the old picker.
- **AC** (selection of the most important):
  - Given profiles with one item, then "Search in: X" renders as text; given `fixed`, with a lock and
    "Set by your administrator"; given ≥ 2, a listbox with "Your default" first.
  - Given a typed query, when Enter is pressed, then exactly one `_search` is sent with `limit:20,
    facets: true`, and the results announce "143 results for … in …".
  - Given a running search, when another filter is ticked within 300 ms, then the first request is aborted,
    one request is sent, and a late answer of the first is ignored.
  - Given 20 of 143 hits and focus on row 20, when `PageDown` is pressed, then page 2 is requested with the
    cursor and `facets: false`, and focus lands on row 21; announcer says "Showing 21–40 of 143".
  - Given a hit with `inProject`, then its option is `aria-disabled`, checked, and shows "In project" as text.
  - Given a hit with `selectable: false`, then its option is `aria-disabled`, unchecked, and shows "This
    document cannot be added to a project." as text; click, Space, Shift ranges and "Select all shown" leave
    it out, and so do the counts.
  - Given room 2 and 3 ticks, then the third row is not selectable and its description says
    "The project takes no more documents".
  - Given 2 active filters, when the profile changes, then the query stays, filters are cleared, the
    selection is unchanged and "2 filters were removed … Switch back" is shown.
  - Given a snippet segment containing `<img onerror>`, then it is rendered as text.
  - Given a stored selection of the same user < 8 h old, when the browser opens, then
    "Restore your 3 selected documents?" is offered (a count, no titles) and nothing is selected until Restore, which re-fetches the entries through E3 `documentIds` as the current user.
  - Given each code of §1.11, then the mapped notice renders (table-driven test).
- **Tests**: Jest + RTL, `tests/unit/client/ifinder-browser-*.test.jsx` (search hook with fake timers and a
  deferred mock; selection storage incl. quota/blocked storage; roving listbox keys; facet panel; states
  table; snippet XSS; no-`dangerouslySetInnerHTML` grep); `ifinder-browser-i18n.test.jsx`.
- **DoD**: all keys en+de; dark-mode classes on every surface; manual VO/NVDA check of listbox and the
  announcer inside `aria-modal` (§1.10 risk); bundle report.

### F3 — Review, add, swap the tabs (L) — README slice 6, part 2 (+ client of 5)

- **Scope**: `IFinderReview` + `DocumentsReview` + `CollectionReview` + `AddOutcome`; `destinations/projectDestination.js`
  (user + admin variants); wiring in `AddProjectItemDialog` (one lazy `ifinder` tab, widening, compact
  header, dirty guard "Discard N selected documents?"); `projectItems.js` tab model; fast path; nudge;
  Undo banner + "New" badge in `ProjectItemsSection.jsx`/`ProjectItemsTable.jsx` (Undo via
  `removeItemsInTurn`, no timeout); empty-state tile "Search iFinder" + `initialTab='ifinder'`;
  remove D-1 code (§1.16) and the D-8 strip (`ProjectItemsSection.jsx:212-217`); i18n review/outcome/banner keys;
  release note `docs/releases/next/features.md` via `/document-feature`; docs in `docs/` projects page.
- **AC**:
  - Given 12 selected, when "Review and add (12)" is activated, then the review heading is focused, the
    list is grouped by profile, room shows "14 + 12 of 50", and the primary button reads "Add 12 documents".
  - Given `REVIEW_SEARCH_CHOICE='link'`, then only "These 12 documents" is a card and "Keep this search
    instead" is a text button (OQ-2); with `'cards'`, two radio cards (s5).
  - Given the server answers `added` 9, `skipped` 3 (`NOT_FOUND`, `UPSTREAM_ERROR`×2), then the review
    stays, the 9 leave the selection, a `role=alert` says "9 of 12 added. 3 could not be added.", each
    failed row has its reason, and "Retry failed (3)" resends only those 3.
  - Given all added, then the dialog closes, focus is on "Documents", the banner "12 documents added from
    iFinder · Undo · Show" is announced, new rows show "New", and Undo removes exactly those 12.
  - Given 2 selected and no warnings, when `Ctrl+Enter` is pressed, then they are added without the review;
    given a restricted one, the review opens instead.
  - Given a smart-collection project, then the review shows only "Add to this collection" against 200,
    and the scope select offers the user's profiles (D-8).
  - Given an admin project in the admin editor, then the same browser opens and adds through the admin route.
  - Given the add dialog on a 390 px viewport, then it is a full-screen sheet with no horizontal scroll and
    the footer "12 selected · Review" stays visible.
- **Tests**: unit (review checks, outcome mapping, destination adapters user/admin, dialog wiring, Undo);
  **Playwright** `tests/e2e/ifinder-browser.spec.js` with `ifinderBrowserRoutes` mocks: sign in as admin
  (`admin`/`password123`), enable `userProjects`, create project (pattern `accessibility.spec.js:451-485`),
  keyboard-only flow: tab → query → Enter → `↓` → Space ×3 → PageDown → Review → Add → Undo; run at `/`
  and in `test:e2e:subpath`; viewports 1366×768 and 390×844. **axe**: add scans to `accessibility.spec.js`
  for (a) results with filters, (b) preview open, (c) review, (d) partial failure, (e) state 7a, (f) phone
  filter sheet — no new `KNOWN_VIOLATIONS` entries allowed.
- **DoD**: B1/B2/B3/B5 merged; old routes' client callers gone; `project-item-pickers.test.jsx` iFinder
  block removed; usability check on 1366×768 recorded (README §3.3 condition); a11y-audit skill run.

### F4 — Folder tree facet (S/M) — README slice 8

- **Scope**: `IFinderTree.jsx` (ARIA tree, lazy children via `useIFinderFacetValues({node})`, at most 32 levels:
  a folder at depth 32 is a leaf, §1.6 "Tree depth"), facet kind
  `tree` in `IFinderFacetPanel` (first group, expanded), chip "In: A › … › C" (middle-truncated, full path in
  `title` and accessible name), header "37 documents in Hosting", browse sort `browseSort` from profile config;
  phone: tree inside the filter sheet.
- **AC**: Given a profile with a `tree` facet, when a node is expanded with `→`, then its children load once,
  show counts, and focus moves to the first child; when Enter, then the node becomes the filter and the
  results reload (query may be empty). Given the folder call fails, then the Folder group is not rendered and
  the other facets work. Given a profile without a tree facet, then no Folder group.
- **Tests**: unit tree keyboard (all keys of §1.8), lazy load once, failure hides; e2e add one step to the
  F3 spec with the tree fixtures; axe scan with the tree expanded.
- **DoD**: B4 merged; "Counts include subfolders" caption; no "may be incomplete" note (C13).

### F5 — Saved search with filters (M) — README slice 7

- **Scope**: `review/SearchReview.jsx` (definition chips, live count via `_search` `limit:5` →
  "143 documents match now" + top 5, best-N select 1–100 default from `kinds` descriptor, name prefilled
  from query + filter labels, "Also add the N selected" checkbox, room by D-4); results-header "Keep this
  search" → review in search mode; **edit** of an `ifinder-query` item opens the add dialog's browser with
  `start = {profile, query, filters, sort}` and destination mode `edit-search` (saves via existing
  `PATCH` item); item row "143 matches · uses top 20" if the server sends it; `buildItemChanges` structural
  compare for `filters` (C11); remove `IFinderQueryPicker` and the `ifinder-*` `LinkKindPicker` cases;
  FD-6 for `ifinder-document` edit.
- **AC**: Given "Keep this search" with 2 filters, then the review shows query, profile and both chips, the
  count "now", the select at 20, and "Counts as 20 items of the project" (D-4); changing to 50 updates the
  room meter. Given an existing saved search, when Edit is chosen, then the browser opens with profile,
  query and filters restored and "Save" updates the same item. Given an unchanged edit, then no PATCH is sent.
- **Tests**: unit (search review, edit round-trip, `buildItemChanges` with arrays); e2e edit flow; axe on
  search review.
- **DoD**: B7 merged; `.query`/`.queryHint`/`errors.*Required` keys removed if unused.

### F6 — Rights in shared projects, client part (M) — README slice 9

- **Scope**: item row for a redacted entry ("1 document you cannot open", no title) in `ProjectItemsTable.jsx`,
  status text "Search profile not available to you" for items the server marks so (server-sent status code →
  `ProjectItemStatus` key map), sharing notice in the review (already in F3) and in the share dialog.
- **AC**: Given the server sends an item with `access: 'denied'` (blanked name, title and ref, plan 2.3), then the
  table groups such items into one row "1 document you cannot open" with no title anywhere in the DOM. Given status `PROFILE_NOT_AVAILABLE`,
  then the row says so and offers "Choose another" only to editors.
- **Tests**: unit table rendering with redacted fixtures (assert title text absent); axe project page with a
  redacted row.
- **DoD**: B9 merged; GA gate per README.

### F7 — Reading length, client part (S) — README slice 10

- **Scope**: `IFinderEditor.jsx` field "Characters read per document" (number, default 50,000, help text
  with read-only "Today: …"), keys under `admin.integrations.editors.ifinder.*`; "cut" marker on items when the
  server sends `truncated` (existing item fields) — wording independent of OQ-1.
- **AC**: Given the editor, when 30000 is saved, then the integration config carries it and the field shows
  the server default when empty.
- **Tests**: extend the iFinder editor unit test; `admin-integrations-page` axe already covers the page.
- **DoD**: B10 merged (migration + defaults on the server).

### Mocking strategy summary

| Level | How |
|---|---|
| Unit | `jest.mock('client/src/api/endpoints/ifinderBrowser')` with `ifinderBrowserApiMock` (fixtures, deferred promises for race tests); i18n via `helpers/i18nMock.js` `enT` so missing keys fail |
| E2E UI | `page.route` with fixtures (no iFinder needed; runs in CI today) |
| E2E integration (after B3) | one smoke spec against the iFinder stand-in (`server/tests/golden/surfaces/ifinderStandIn.js`) in the nightly tier |
| a11y | `expectNoBlockingViolations` per state, empty `known` |

---

## 3. Pre-mortem (frontend)

| # | It failed because… | L | I | Mitigation in this plan |
|---|---|---|---|---|
| P1 | **Double Escape**: preview or review closed the whole dialog and lost a 30-document selection. | H | H | F1 moves `DocumentPreviewModal` to `useOverlayStack` (C4); inner layers register in the stack; dirty guard; sessionStorage restore. |
| P2 | **Screen readers heard nothing** inside the modal: the page-level announcer sits outside `aria-modal`. | M | H | F2 manual VO/NVDA check; fallback portal target inside the topmost modal (§1.10). |
| P3 | **Race: results jumped** to an older query on slow iFinder; facet counts belonged to another filter set. | M | H | Abort + sequence guard per request type; facets only from page-1 responses with the current seq; unit tests with deferred promises. |
| P4 | **F3 merged before B5/B3** and the old picker was gone with nothing working behind it (D-1 has no flag). | M | Very H | Explicit merge gate in F3 DoD; F2 merges unwired. |
| P5 | **1366×768 still cramped**; users scrolled the dialog instead of the list. | H | M | Fixed `h-[88vh]` with inner scroll, compact header < 820 px height, usability check is DoD of F3; full-screen variant is a sizing change only. |
| P6 | **Copy contradicted the rules**: "counts as 1 item" for saved searches (C12) or "may be incomplete" (C13) shipped from the mockups. | M | M | Keys of §1.15 written from the README decisions; reviewers check against D-4/§3.8, not the mockups. |
| P7 | **Edit regressions**: editing an iFinder document or a saved search broke after the pickers were deleted (C10, C11). | M | M | FD-6; structural compare + tests in F5; F3 keeps `IFinderQueryPicker` until F5. |
| P8 | **Undo of 40 items** took 40 sequential requests and failed half-way. | L | M | `removeItemsInTurn` reports failures; banner stays with "N could not be removed"; a bulk delete route is a follow-up. |

## 4. Questions I did not ask

| # | Question | Who |
|---|---|---|
| FQ-1 | OQ-1: is the "half of the context window per document" bound confirmed? The client shows a cut line only if the server sends `estimate.cut`. | Product owner |
| FQ-2 | OQ-2: link (README Q9) or two equal cards (s5) for "Keep this search"? Default built: link. | Product owner / UX research |
| FQ-3 | Should editing an `ifinder-document` item still allow re-picking the document (today it does)? | Product owner |
| FQ-4 | Undo after D-4: if a saved search was added, does Undo remove the search item only (yes, one item)? | PM |
| FQ-5 | Does the dialog title change from "Add item" to "Add documents" for every tab, or only in the iFinder tab? | UX |
| FQ-6 | Is a stored selection with document titles in sessionStorage acceptable to the data-protection officer (shared workstations)? | DPO / admin persona |
| FQ-7 | Should "Restricted" on a hit come from iFinder's ACL metadata (and is it reliable), or be dropped? | Engineer B3, security |
| FQ-8 | Is `total` exact or an estimate for large indexes (wording "about 143")? | Engineer B3 |
| FQ-9 | Date facet custom range in the MVP, or presets only (server buckets)? | PM |
| FQ-10 | Keyboard-shortcut help (`?`) needed in MVP, or ship without single-key shortcuts at all? | UX / a11y |

## 5. Decisions I took on my own

| # | Decision | Why | Reversibility |
|---|---|---|---|
| FD-1 | Shared folder `features/ifinder-browser/`, destination adapter as a plain object; nothing imports from `features/projects` but the adapter | README §11.5 reuse; keeps chat/search app cheap | High |
| FD-2 | One live region via `useAnnounce` (not two as the concept says) | Repo convention (C6) | High |
| FD-3 | Selection keyed by `documentId` only, first profile wins | Server dedupes by id regardless of profile | Medium |
| FD-4 | sessionStorage: 200 entries, 64 KB, 8 h, user-bound, restore offered never applied | Privacy and quota; works without storage | High |
| FD-5 | Server sends `fileType` enum + label, `restricted`, `addable`; client maps enum to colour only | README principle 6 | Medium (needs B3) |
| FD-6 | `ifinder-document` items lose reference editing (name and "For the AI" stay); re-pick by adding | The single-document picker is deleted (D-1); same rule as cloud documents (`projectItems.js` comment at `EDITABLE_ITEM_KINDS`) | High (answer to FQ-3) |
| FD-7 | No virtualization; 1000-row cap | Load-more cap already bounds the DOM | High |
| FD-8 | Browser chunk lazy-loaded with the tab; no new dependency | Bundle budget | High |
| FD-9 | Compact header when height < 820 px or after the first search | UI pre-mortem #1, 1366×768 | High |
| FD-10 | F2 merges unwired; F3 swaps in one PR | D-1 forbids a flag; keeps `main` shippable | High |
| FD-11 | `REVIEW_SEARCH_CHOICE` and the cut line are the only places the two open questions touch | Easy to change after the PO answers | High |
| FD-12 | Batch outcome reasons grouped into 7 reason keys (`QUOTA`, `NOT_FOUND`, `FORBIDDEN`, `PROFILE`, `UPSTREAM`, `BUSY`, `other`) | Fewer strings, same user value | High |
