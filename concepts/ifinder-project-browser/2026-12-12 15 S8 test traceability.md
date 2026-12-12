# S8 "Folder facet as a tree": test traceability

**Date:** 2026-12-12
**Slice:** S8 of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md) (section 5.2
S8; the keyboard model in [implementation/frontend.md](implementation/frontend.md) 1.8; the folder
call E4 with `node`, shipped on the server in S4b).
**Branch:** `feat/ifinder-browser-s8`, based on `main` (fe4f8008de).

This page says which test proves which acceptance line, which decisions the slice took and why,
what is left open, and how to continue. Read it before you change a file listed here.

## What the slice does, in four sentences

When the profile has a folder (tree) facet, the browser shows it as the first filter group,
**Folder**, with the note "Counts include subfolders". The group is an ARIA tree: → opens a folder
and moves focus to its first subfolder, Enter or a click makes the folder the filter, with or
without a query; each folder's children are asked once per search (E4 with `node`), only while
the group is open on screen, and kept for the browser's session. iFinder does not say which folders
have subfolders, so every folder offers → until its children come back empty. The chosen folder is a chip "In: A › … › C" (cut in the middle, the whole path in its
accessible name), and without a query the header reads "N documents in C", newest first. The group
is not shown while E1 says `capabilities.tree: false`, when the profile has no tree facet, or when
the folder call fails; the other facets work as before.

The server is unchanged: E4 with `node` and its telemetry came with S4b.

## How to run

```bash
# from the repository root

# client unit tests
npx jest --config tests/config/jest.config.js \
  tests/unit/client/ifinder-browser-tree.test.jsx \
  tests/unit/client/ifinder-browser-browser.test.jsx \
  tests/unit/client/ifinder-browser-i18n.test.jsx

# e2e (starts the dev server itself), one worker
npx playwright test --config tests/config/playwright.config.js --project chromium --workers=1 \
  tests/e2e/ifinder-browser.spec.js -g "folder facet"
npx playwright test --config tests/config/playwright.config.js --project chromium --workers=1 \
  tests/e2e/accessibility.spec.js -g "iFinder browser"
```

In a container where the browser that `@playwright/test` expects is not installed, set
`PW_CHROMIUM_PATH` to the one that is, for example
`/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell`.
Do not run `playwright install`.

The unit tests and the mocked e2e answer E4 from the S6a fixtures: `tree-root.json` for
`node: []`, `tree-child.json` for any other node. Those fixtures carry `hasChildren: true`, which
the real server never sends (see "Folders without `hasChildren`" below), so the tests for that case
answer inline folder lists without it.

## Where the code is

All paths are under `client/src/features/ifinder-browser/`.

| What | File |
| --- | --- |
| Folder loading: one request per folder and search while on screen (`activate` / `deactivate`, per profile and facet), the session cache and its cap, stale counts while a new search loads, abort, failure rules, the top level asked again when a search starts again | `hooks/useIFinderFolderTree.js` (`useIFinderFolderTree` :220, `storeReducer` :99, `withCappedEntry` :39, `TREE_CACHE_LIMIT` :20) |
| The E4 body, shared by the value list and the tree | `hooks/useIFinderFacetValues.js` (`facetValuesBodyOf` :33) |
| The tree: rows, which folder can open, keyboard (`keyActions`), typeahead, focus after →, focus when the focused row goes, busy and dimmed stale levels, the failure announcement | `components/IFinderTree.jsx` (`isExpandable` :26, `FolderNode` :153, `IFinderTree` :310, `keyActions` :413) |
| The Folder group first, its caption, when it shows, activation while open, focus and announcement when the group goes with focus in it | `components/IFinderFacetPanel.jsx` (`TreeFacet` :137, `folderOpen` / `folderShown` :280, the focus fallback :289) |
| Which facet is the tree; the wiring to the search (`searchRunning`) | `components/IFinderBrowser.jsx` (`treeFacet` :326) |
| The folder filter `{ facet, node: string[] }` | `filters.js` (`setTreeFilter` :135, `folderNodeOf` :147); `hooks/useIFinderSearch.js` (`setTreeNode` :372) |
| The chip text cut in the middle | `format.js` (`PATH_SEPARATOR` :91, `middleTruncatedPath`); `components/IFinderFilterChips.jsx` (`chipShortTextOf` :101); `config.js` (`FOLDER_LEVELS_SHOWN`) |
| "N documents in C" | `components/IFinderResultsHeader.jsx` (`countTextOf` :20) |

## Acceptance line → test

All unit tests are in `tests/unit/client/ifinder-browser-tree.test.jsx` unless another file is
named.

| Acceptance line (plan 5.2 S8) | Test (shortened) |
| --- | --- |
| Given a tree facet, when a node is expanded with →, then its children load once with counts and focus moves to the first child | "Given a closed folder, when → is pressed, then its children load once with counts and focus moves to the first child"; describe "loaded once per folder" (all five tests); e2e "browse a folder by keyboard: expand, choose, …" |
| When Enter, then the node becomes the filter and the results reload, with or without a query | "Given a query, when Enter is pressed on a folder, …"; "Given no query, when Enter chooses a folder, then the results reload newest first, …"; e2e "browse a folder by keyboard …" (empty query) |
| Given the folder call fails or the profile has no tree facet, then no Folder group renders and the other facets work | describe "the folder tree: hidden" (the `test.each` over unavailable and upstream error, sticky unavailable, retry on the next search, `expanded: true` with a failure, a subfolder answering unavailable, no tree facet, `capabilities.tree` false); describe "a new search loading" (the same search run again asks a failed top level once more; unavailable stays) |

### The scope and test items without their own acceptance line

| Item | Test |
| --- | --- |
| The full keyboard script (↓ ↑ Home End → ← Enter Space, typeahead, click, Escape) | describe "the folder tree: keyboard" (10 tests) |
| `aria-level`, `aria-setsize`, `aria-posinset`, one Tab stop | "Given the Folder group is opened, …"; "Given a closed folder, when → …" |
| The Folder group first, closed when the profile says so; every group a disclosure | "Given the Folder group is opened, …"; `ifinder-browser-browser.test.jsx` → "Given the facet groups, then the folder facet (S8) comes first, closed as the profile says, and every group is a disclosure" |
| "Counts include subfolders" | "Given the Folder group is opened, …" (the caption and the tree's accessible description); e2e checks the description |
| Newest first without a query | "Given no query, when Enter chooses a folder, …" (no sort sent, header sort `-modificationDate`); e2e the same |
| The tree in the filter sheet on a phone | "Given a narrow phone screen, …"; e2e "on a phone the tree sits in the filter sheet …" |
| A subfolder that fails: an inline note, → retries | "Given a subfolder fails to load, …" |
| The depth limit (32 levels, `MAX_TREE_DEPTH`) | describe "the folder tree: depth limit" |
| The chip "In: A › … › C", full path in the accessible name and tooltip | describe "the folder chip"; "a folder chip: short text cut in the middle, …"; e2e (chip text and remove button) |
| Paths stay arrays | "Given a query, when Enter …" (the request body holds a list of levels); "setTreeFilter copies the path …"; the depth test (a 32-level `node`) |
| The tree's own filter is never sent to the tree | "Given another facet filtered, then the tree is asked with that filter, never with its own" |
| Accessibility with the tree open and a folder chosen | `tests/e2e/accessibility.spec.js` → "the folder tree expanded, a folder chosen (S8)" (axe, nothing added to `KNOWN_VIOLATIONS`) |
| Texts in en and de | `ifinder-browser-i18n.test.jsx` (the S8 keys existed already: `ifinderBrowser.tree.*`, `chips.inFolder`, `results.inFolder_*`; no JSON changed) |

### Added after the first review (PR #4254)

| Item | Test |
| --- | --- |
| Folders as the real server sends them (no `hasChildren`): each offers →, → loads once, an empty answer makes a leaf, `hasChildren: false` never opens | describe "iFinder does not say which folders have subfolders" (2 tests); e2e "folders as the real server sends them (no hasChildren): …" |
| A profile switch A → B → A with the group open, and "Switch back" after a folder was chosen: the tree of A asks again | describe "profile switches" (2 tests) |
| Nothing is asked while the group is folded or the phone sheet is closed; on reopening, the last folders show and the current search is asked once | describe "asks only while it is on screen" (2 tests) |
| Focus never falls to the page: the group goes (unavailable) → the Filters heading, with "The folders could not be loaded." announced; the focused subfolder is gone after a new search → its parent | describe "focus and announcements" (3 tests, the third also checks the subfolder failure is announced) |
| A stale level (the last search's folders while the current ones load) is `aria-busy` and dimmed (`opacity-70`), the tree for the top level, the `group` for a folder | "Given open folders, while a new search's folders load, …" (answers held with `deferNext`) |
| A chosen folder inside a closed one: the top-level folder that holds it is the Tab stop | "Given a kept search chose a folder inside a top-level folder other than the first, …" |
| The chevron is at least 24 × 24 px (WCAG 2.2 2.5.8) | "Given a folder with subfolders, then its chevron is a target of at least 24 × 24 px" |
| The cache keeps the newest 200 lists, never the current search's | describe "memory" (a hook test over 201 searches; `withCappedEntry`) |

## Decisions taken in this slice

- **→ opens and moves focus in one step**, as the plan's acceptance says. The APG tree takes two
  presses (open, then move); here a second → on an open folder also moves to its first child, so
  both habits work.
- **The group follows the profile's `expanded`.** The contract fixture closes the folder facet, so
  the top level is asked only when the group is opened. This keeps the E4 call counts of the
  existing tests. `frontend.md` says "first group, expanded"; the plan does not, and the profile
  decides for every other group too. The group opens by itself when a folder is chosen (a restored
  or edited search).
- **Enter on the chosen folder does nothing.** Removing the folder is the chip's job; toggling on
  Enter would make a second Enter undo the first.
- **The visible chip leaves out the facet name** ("In: SharePoint › … › 2025"), because the chip
  row is narrow. The screen-reader text and the tooltip hold "Ordner: In: SharePoint › Einkauf ›
  Verträge › 2025". `chipLabelOf` is unchanged, so the S7 tests and the saved search's name stay as
  they were.
- **"N documents in C" only for a browse.** With a query the header keeps "N results for …"; the
  chip says the folder.
- **Three kinds of failure.** `IFINDER_FACET_UNAVAILABLE` (iFinder cannot list folders) hides the
  group for the profile for the rest of the session. Any other failure of the top level hides it
  for that search only; the next search, or the same search run again (the hook's `searchRunning`
  turns `true`), tries again. A failed subfolder closes again with an inline note, said through the
  live region too, and → tries once more.
- **Only the first tree facet** of a profile is used. No known profile has two.
- **Stale counts while a new search loads.** The tree keeps the last counts on screen, so it does
  not jump, and marks that level `aria-busy="true"` and dimmed (`opacity-70`, as the panel during a
  search): the `tree` for the top level, the folder's `group` for its subfolders. A group inside a
  dimmed level is not dimmed a second time.
- **Folders without `hasChildren`.** iFinder does not say whether a folder has subfolders; the
  server leaves `hasChildren` out and sends `false` only at `MAX_TREE_DEPTH`. So a folder is
  expandable unless `hasChildren === false` (`isExpandable` in `IFinderTree.jsx`). When its children
  come back empty, the hook closes it again and the row is a leaf for that search: no chevron, no
  `aria-expanded`, focus stays, → asks nothing. A new search may offer → on it again (its children
  can differ by query).
- **The tree asks only while it is on screen.** `TreeFacet` calls `tree.activate()` while its group
  is open and `tree.deactivate()` when the group folds or the panel unmounts (the phone sheet
  closes). Activation is stored per profile and facet (`activeScope`), so a switch A → B → A cannot
  leave A's tree switched off while its group is open; `FacetGroup` is keyed by the facet id, which
  two profiles can share, so `TreeFacet` does not remount on a switch.
- **Focus is never left on the page body.** A row that unmounts while it has focus tells the tree
  (a layout cleanup runs while the row is still on the page); the tree then focuses the nearest
  folder on screen that held it, else the Tab stop. When the whole group goes with focus in it,
  `TreeFacet` tells the panel the same way, and the panel focuses its heading (the sheet's heading
  on a phone) and, when the folder call failed, announces "The folders could not be loaded.".
- **The cache is capped** at `TREE_CACHE_LIMIT` (200) lists for `cache` and `lastShown` each,
  oldest first by insertion. The current search's entries are never dropped: dropping a folder that
  is open would ask for it again, and again.
- **A chosen folder inside a closed one** makes the nearest folder on screen that holds it the Tab
  stop. The parents are not opened by themselves; see "Left open".
- **The DOM structure** is the APG navigation tree: `li role="none"` holds the row
  (`role="treeitem"`) and a sibling `ul role="group"`, linked by `aria-owns`. With the group inside
  the treeitem, axe reported `label-content-name-mismatch`, because a treeitem's visible text
  includes its whole subtree.
- **Typeahead is first letter only**; `*` (open all siblings) is not built.
- **One existing test changed:** in `ifinder-browser-browser.test.jsx` the assertion "the tree
  facet (S8) is not rendered" became "the folder facet comes first". That test was written to fail
  once S8 landed; it is the spec changing, not a weaker test.
- `results.inFolder` is an existing key with `{{count}}`, so the count there is not formatted with
  thousands separators, unlike "N results for …".

## Left open

- **The real-server suite** (`npm run test:e2e:ifinder`) does not show folders yet. Its index
  (`contractCorpus()` in `server/tests/helpers/ifinderSearchCorpus.js`, used through
  `tests/config/ifinder-e2e-corpus.mjs`) lists `navigationTree` as a hierarchical facet of
  `contracts`, so E2 returns a tree facet and the Folder group shows, closed. But the result set
  has no `facetEntries`, so the stand-in answers `getfacetentries` with 400 "Invalid action": E4 is
  `502 IFINDER_FACET_UNAVAILABLE`, the group goes when it is opened, and E1 reports
  `capabilities.tree: false` for ten minutes. To show folders there, set `facetEntries: {}` on the
  suite's corpus (`suiteCorpus()`), then add a real-server step and a walkthrough screen. This
  slice did not touch `tests/e2e-ifinder/`.
- A test on recorded iFinder responses (plan: "added when S4b lands") is not part of S8.
- `*` typeahead, and a "load more" for a folder with more children than one answer holds (E4
  answers `complete`; the client does not read it yet).
- **Opening the parents of a chosen folder by themselves** (a restored or edited kept search), so
  the `aria-selected` row is on screen at once, was asked for in the review but not built: the
  existing test "Given a chosen folder, then the Folder group opens at once, though the profile
  closes it" asserts that only the top level is asked (`[[]]`) right after the search. Opening the
  parents means asking for them, which breaks that assertion. Decide which behaviour is wanted,
  then change that test and the hook (expand `selectedNode`'s parents once per scope after
  activation). Until then, the top-level folder that holds the chosen one is the Tab stop.
- The real-server suite (`tests/e2e-ifinder/`) needs a step for folders without `hasChildren`;
  that is done on another branch.

## How to continue

Start with `hooks/useIFinderFolderTree.js`: what is asked, when, and what is kept is decided in
its store, and the tests in describe "loaded once per folder", "asks only while it is on screen"
and "hidden" say why. The tree
component only renders levels and moves focus. A change to the filter shape needs `filters.js`
`setTreeFilter` / `toWireFilters` and the S7 saved-search round trip
(`ifinder-saved-search.test.jsx`) to change together.
