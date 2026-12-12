# S7 "Saved search with filters": test traceability

**Date:** 2026-12-10
**Slice:** S7 of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md) (section 5.2
S7; K8, K16, E7, 4.6–4.8, D-4; security C37–C41 in
[implementation/security.md](implementation/security.md)).
**Branch:** `feat/ifinder-browser-s7`, based on `feat/ifinder-browser-s6c`.

This page says which test proves which acceptance line, which decisions the slice took and why,
what is left open, and how to continue. Read it before you change a file listed here.

## What the slice does, in four sentences

A saved iFinder search (`ifinder-query` item) now stores filters and an order, and every read
compiles them again with the reader's profile, the same way the browser's search (E3) does. In the
browser, **Keep this search** opens a search review with the definition, the count and top 5 now
(E7), "uses the best N" and "Counts as N items" (D-4), and a name made from the filters, never the
query. **Edit search** on a saved search's row opens the same browser with the search restored and
saves through the existing `PATCH` of the item; an unchanged edit sends nothing. The old "iFinder
search" picker (`IFinderQueryPicker` and its profile helpers) is gone.

## How to run

```bash
# from the repository root
# Node 26 (see .nvmrc); the server test runner refuses older versions

# server (the runner takes a substring of the file name)
node scripts/run-server-tests.js projects-saved-search-filters
node scripts/run-server-tests.js ifinder-document-id-routes

# client
npx jest --config tests/config/jest.config.js --maxWorkers=3 \
  tests/unit/client/ifinder-saved-search.test.jsx \
  tests/unit/client/project-item-edit.test.jsx \
  tests/unit/client/project-edit-item-dialog.test.jsx \
  tests/unit/client/project-item-pickers.test.jsx \
  tests/unit/client/ifinder-old-picker-routes.test.jsx \
  tests/unit/client/ifinder-browser-i18n.test.jsx

# e2e (starts the dev server itself), one worker
npx playwright test --config tests/config/playwright.config.js --project chromium --workers=1 \
  tests/e2e/ifinder-browser.spec.js
npx playwright test --config tests/config/playwright.config.js --project chromium --workers=1 \
  tests/e2e/accessibility.spec.js -g "iFinder browser"
```

In a container where the browser that `@playwright/test` expects is not installed, set
`PW_CHROMIUM_PATH` to the one that is, for example
`/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell`.
Do not run `playwright install`.

## Where the code is

| What | File |
| --- | --- |
| Read path: filters and sort compiled for the reader, profile and grant checked | `server/sources/IFinderHandler.js` (`resolveQueryScope` :139, `loadDocumentsByQuery` :310) |
| Cache key with filters, sort, length and user id (K8, C39) | `server/sources/IFinderHandler.js` `getCacheKey` :463 |
| The item → handler call; `INVALID_REF` as a broken item | `server/services/knowledge/ItemTextService.js` (`handlerCallOf` :192, message :53) |
| Add and change: soft facet check, default name | `server/services/projects/kinds/linkKinds.js` (:123–:214) |
| The ref of a kept search, the start of an edit, the name, the E7 request | `client/src/features/ifinder-browser/review/savedSearch.js` |
| The search review | `client/src/features/ifinder-browser/components/review/SearchReview.jsx` |
| Keep, back, change, announce | `client/src/features/ifinder-browser/components/IFinderBrowser.jsx` |
| The search mode of the destination, `saveSearchInto` | `client/src/features/ifinder-browser/destinations/projectDestination.js` (:207–:249) |
| Stored filter shapes in the browser (`values` + `exclude`, `range`, `node`) | `client/src/features/ifinder-browser/filters.js` (`browserFiltersOf`, `toWireFilters`) |
| Structural compare, weight, editable kinds | `client/src/features/projects/utils/projectItems.js` (`EDITABLE_ITEM_KINDS` :380, `sameRefValue` :419, `buildItemChanges` :480, `itemWeightOf` :568) |
| "Edit search": table action, dialog in edit mode | `ProjectItemsTable.jsx`, `ProjectItemsSection.jsx`, `AddProjectItemDialog.jsx`, `item-dialog/IFinderItemTab.jsx`; admin: `AdminProjectEditPage.jsx` |

## Acceptance line → test

| Acceptance line (plan 5.2 S7) | Test file → test (shortened) |
| --- | --- |
| A saved search with two filters, when read → the iFinder request carries the same compiled filters as E3 (request golden) | `server/tests/projects-saved-search-filters.test.js` → "Given a saved search with two filters, when read, then iFinder gets the same compiled filters and sort as E3 for that state" |
| Two items with equal query and different filters → two cache entries | same file → "Given two items with equal query and different filters … two cache entries and two searches"; "Given the same filters in two sorts, then two entries" |
| An old ref without filters → reads unchanged | same file → "Given an old saved search without filters or sort … the request is the one it always was" |
| Edit opens the browser with its state; Save updates the same item; an unchanged edit sends no request | `tests/unit/client/ifinder-saved-search.test.jsx` → describe '"Edit search" opens the browser with the saved search (S7)' (restored and searched at once; unchanged → no PATCH; another filter and 30 → the same item with the whole ref); e2e `tests/e2e/ifinder-browser.spec.js` → "keep a search with two filters, then edit it: unchanged sends nothing, a change updates the same item" |

### The scope items without their own acceptance line

| Scope item | Test |
| --- | --- |
| `prepare` checks the facets against the profile (soft when iFinder cannot tell) | server → describe "Adding or changing a saved search (prepare)" (accepted; `INVALID_REF` with a pointer and no value; soft check) |
| A stored filter that no longer fits → `INVALID_REF`, nothing searched | server → "Given a stored filter on a facet the profile no longer offers …" |
| A sort the browser does not offer is refused before it is stored | server → "Given a stored sort the browser does not offer …" |
| Default name holds the filter count, not the query (K4) | server → "Given a saved search without a name …"; client → "the offered name is made of the filter labels and the profile, never of the query" |
| Search review: chips, "143 documents match now", top 5, best 20, "Counts as 20 items" (D-4, K16), 20 → 50 updates the meter | client → 'Given "Keep this search" with two filters …'; e2e S7 flow |
| Refresh count; Escape and "Back to search" return focus | client → 'Given "Refresh count" …' |
| Count unreadable → said, keeping still works | client → "Given the count cannot be read …" |
| Over the room → how many fit, button waits; an edit frees its own weight | client → "Given a search heavier than the room left …"; destination "Given an edit, then the search frees its own weight …" |
| Failed add → reason shown and announced, review stays | client → "Given a failed add …" |
| "Keep this search instead" from the documents review (O2 `link`) | client → 'Given 2 documents in the review, when "Keep this search instead" …' |
| No saved searches (kind off, smart collection) → no keep, no link | client → "Given a destination without saved searches …"; destination "Given no saved searches, or a smart collection …" |
| Ref of a kept search: `*` + newest first for a browse, relevance for a query, wire filters, no preset or labels | client → describe "review/savedSearch …" (first two tests) |
| Count clamped 1–100; the select offers a stored odd count | client → "Given a count outside 1–100 …" |
| Every stored filter shape round-trips; unchanged edit gives back the stored ref | client → "Given a stored ref with every filter shape …"; describe "filters: stored filters in the browser" |
| An older ref without profile, count or order stays unchanged on an unchanged edit | client → "Given an older ref without a profile, a count or an order …" |
| `buildItemChanges` compares structurally | `project-item-edit` → describe "a saved iFinder search (S7)"; "reference values are equal member by member …" |
| The Edit dialog edits name and For the AI only; table offers "Edit search" | `project-edit-item-dialog` → "edits a saved iFinder search for its name and For the AI only …", 'offers "Edit search" …'; `project-item-edit` → "only a web page and an iHub page have a reference the edit dialog changes" |
| `IFinderQueryPicker`, `IFinderProfileSelect`, `initialProfile`, `useInitialProfile`, the `ifinder-query` case of `LinkKindPicker` removed | `project-item-pickers` → "LinkKindPicker: no iFinder pickers (S6c, S7)"; `ifinder-old-picker-routes` → "none keeps the saved-search picker or its profile helpers (S7)" |
| Accessibility of the search review | `tests/e2e/accessibility.spec.js` → "the search review (S7)" (axe, nothing in `KNOWN_VIOLATIONS`) |
| Texts in en and de | `ifinder-browser-i18n` (S7 keys asserted in the 1.15 table) |
| Facet name in the document-id route test | `server/tests/ifinder-document-id-routes.test.js` (facet `application.keyword`, since filters are now compiled) |

### Security controls

| Control | Test |
| --- | --- |
| C37 stored filters recompiled on every read, a tampered filter refused | server → describe "Reading a saved search with filters (C37, request golden)" (golden; facet the profile no longer offers → `INVALID_REF`, no search) |
| C38 profile and grant re-checked for the reader | server → describe "The reader is checked on every read (C38)" (profile not allowed → `INTEGRATION_SCOPE_NOT_ALLOWED`, never sent; no grant → `SOURCE_FORBIDDEN`, no search) |
| C39 cache key with filters, sort, length and user id | server → describe "The cache key (K8, C39)" (two users with one e-mail → two keys) |
| C40 empty saved query and the chat question | client → "Given a migrated search whose query is the chat question …" and the edit test "Given a migrated search that uses the chat question …". The browser never stores an empty query (it stores `*`); a migrated one stays as it was. Q-S6 is still open (see below). |
| C41 count and sample run as the adder, never stored | client → "the count and sample request is E3 with limit 5, no facets …" and the keep test (the stored ref holds no count or sample) |

## Decisions taken in this slice

- An empty query is stored as `*` with `-modificationDate`, so the item reads the documents the
  review showed; it never falls back to the chat question.
- Date presets are stored as fixed ranges: the server compiles stored ranges only.
- A filter that no longer fits is `INVALID_REF` and is counted as `failed` in
  `ihub.projects.items.unreadable`; no new metric, reason or label.
- `prepare` checks the facets softly: when iFinder cannot tell the profile's facets, the add is
  not refused, and every read checks again.
- "Edit search" opens `AddProjectItemDialog` in edit mode (only the iFinder tab), so the browser
  is not built twice; documents can still be added from that dialog.
- An unchanged edit sends nothing. Defaults the browser shows (profile, count 10, no picked order)
  are not written into an older ref, and a migrated open query stays open while the query field
  is empty.
- The over-room warning exempts an edit that does not grow, as the server's `PATCH` does.
- The browser always announces the kept search itself; the page banner is for documents only.
- `fetchIFinderProfiles` left the item APIs, and the i18n keys `projects.addItem.query`,
  `queryHint` and `ifinderProfile` were removed with the picker. `errors.queryRequired` stays
  (`ItemFormBody` uses it).

## Left open

- **Q-S6** (C40): should a shared project's saved search with an empty query use the chat
  question? The slice keeps what exists; a product decision is needed.
- Relative date ranges ("Last 30 days" that moves along) need a server shape; not in S7.
- The cards variant of the review (`question` and `alsoAdd` in the 1.15 table) and the limits
  panel stay listed as later in `ifinder-browser-i18n`.
- The item row "143 matches · uses top 20" from the UX document is not built; the row is unchanged.
- Redaction of titles for members without the right (O6, answered 2026-12-10) belongs to S9b. S7
  adds no new exposure: the name is made from filter labels and the profile, never the query.
- `client/src/features/admin/pages/AdminProjectEditPage.jsx` has an eslint warning
  (`@eslint-react/set-state-in-effect`, `setAddOpen` in an effect) that predates this slice.

## How to continue

Start with `review/savedSearch.js`: everything the stored ref looks like is decided there, and its
tests in `ifinder-saved-search.test.jsx` say why. A change to the stored filter shape needs the
server compiler (`filterCompiler.js`), `filters.js` `toWireFilters` / `browserFiltersOf`, and the
round-trip test to change together.
