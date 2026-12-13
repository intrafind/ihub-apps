# Search screen polish: test traceability

**Date:** 2026-12-12
**Spec:** [16 Search screen polish](2026-12-12%2016%20Search%20screen%20polish.md) (UI/UX brief
after the product owner's walkthrough review).
**Branch:** `feat/ifinder-browser-polish`, based on `feat/ifinder-browser-s8` (53db98b265).

This page says which test proves which line of the brief, which decisions the work took where the
brief left a choice, and how to continue. Read it before you change a file listed here.

## What changed, in four sentences

`ProjectUsageBar` draws **one** meter, "Project limits", everywhere it is used (project page,
add dialog, iFinder footer, review): the items and the storage in one line, a bar that fills to the
*binding* quota (`bindingQuota()` in `projects/utils/projectView.js`), and, from 80 %, a status line
with an icon and words. The meter is `role="meter"` and always has an `aria-valuetext` (amounts
and status); the iFinder browser appends "No room left in the project." to its debounced selection
message when a change uses the last free place. The result list is a sunken list of cards with a
clear title / folder / passage / metadata order; a chosen card is tinted with a primary edge, a
document already in the project is not tinted and has a neutral ticked box. No server change.

## Files

| File | What |
|---|---|
| `client/src/features/projects/utils/projectView.js` | `bindingQuota(usage, pending)` → `{ key, state, pending, level, percent, remaining, excess }` |
| `client/src/features/projects/components/ProjectUsageBar.jsx` | the one meter, status line, value text |
| `client/src/features/ifinder-browser/components/IFinderResultRow.jsx` | the card, `FolderPath`, `RESULT_CARD_CLASS` |
| `client/src/features/ifinder-browser/components/IFinderResultList.jsx` | sunken list, card skeleton, `compact` (small tile on a phone) |
| `client/src/features/ifinder-browser/components/IFinderBrowser.jsx` | `projectRoomUsedUp()`, the "No room left" note, `compact={phone}` |
| `shared/i18n/en.json`, `de.json` | the keys of brief §3; removed `items`, `storage`, `itemsPendingOfOver`, `pendingValueTextOver` |
| `docs/projects.md`, `docs/releases/next/features.md` | the meter on the project page (it shipped before as two bars) |

## Brief line → test

| Brief | Test |
|---|---|
| §1 binding quota: larger projected ratio, pending only adds to items, tie → items, no limit ignored | `project-usage-bar.test.jsx` › `bindingQuota` (6 cases + a table of levels) |
| §1 states ok / near / full / over, items and storage, en and de, with icon and value text | `project-usage-bar.test.jsx` › "the meter" › `describe.each` (9 states × 2 languages) |
| §1 "; linked iFinder documents still fit" only with pending context and bytes full | same file, three tests named "full storage" / "full item limit" |
| §1 binding part `font-medium text-fg-secondary`, other part tertiary | same file, "binding amount is set stronger" |
| §1 bytes bind: no pending segment, items text still updates | same file and `project-usage-bar-regression.test.jsx` |
| §1 one `role="meter"`, named "Project limits", no live region, `data-binding`, `data-state` | `project-usage-bar.test.jsx` › first two tests of "the meter" |
| §1 smart collection: one "Documents" quota, status line and role | same file, last test; `project-ifinder-tier.test.jsx` unchanged and green |
| §1 announcement "No room left in the project." once, debounced, not twice | `ifinder-browser-result-cards.test.jsx` › "the selection message when the last place is used" (7 tests) and `projectRoomUsedUp` |
| §2 sunken list, options direct children, card shell, no `border-b`, skeleton shell | `ifinder-browser-result-cards.test.jsx` › "cards on a sunken list" |
| §2 hierarchy, path with " › " and the last level stronger, folder icon hidden | same, "title, folder, passage and metadata" and "folder path" |
| §2 selected vs in project, checkbox `h-5 w-5` | same › "selected and in-project cards" |
| §2 tile `sm` on a phone, eye keeps 44 px | same, two tests |
| Must stay green untouched (listbox, unselectable, add-item dialog, tier, review, saved search) | unchanged files, all green |
| axe (`aria-meter-name` etc.) | `tests/e2e/accessibility.spec.js` project and iFinder groups, green |

## Follow-up after the walkthrough (2026-12-13)

The real-server walkthrough showed four problems. What changed and where it is tested:

| Problem | Change | Test |
| --- | --- | --- |
| Phone footer took most of the screen (paging, meter, status, selection row and "Review and add" each a row; about one card visible) | The paging block ("Showing…", "Load 20 more", "Selection is kept…", the truncation note) moved to the **end of the scrolling list**, at every width (`IFinderResultList`: a scroll box `data-testid="ifinder-result-scroll"` holds the listbox and the block `ifinder-result-paging`; the listbox still holds options only). PageUp/PageDown measure the scroll box (`useRovingListbox({ viewportRef })`). On a phone the footer is two rows: the meter, then "3 selected" + "Review and add (3)"; "from 2 profiles" is hidden and View / Clear / Add now sit behind a **⋮ disclosure** (`aria-expanded`, `aria-controls`, `sm:hidden`), shown inline from 640 px (`sm:contents`) | `ifinder-browser-result-cards.test.jsx` › "the paging block at the end of the list" (3) and "the footer on a phone" (3) |
| "Edit search" showed a red "Item limit reached" although saving replaces the search's own N | `projectUsage(project, config, { replaces })` takes that weight out of "used"; `ProjectUsageBar` gets `replaces`; `destination.editing.weight` (= `itemWeightOf(edited)`); `usageOptionsOf(editing)` in `review/savedSearch.js`; the browser footer passes `count + weight, { replaces: weight }`, the search review `maxResults, { replaces: weight }`; `IFinderItemTab.renderUsage(pending, { replaces })` | `project-usage-bar.test.jsx` › "an edited search replaces its own weight" (5); `ifinder-saved-search.test.jsx` › two new "project at its item limit" tests (footer fits, review fits at 20 and is over at 30) |
| Cards too tall on desktop (about 3 at 1440×900) | card `p-3` at every width (no `sm:p-4`), list `gap-1.5 p-2`, path and meta `leading-tight`, passage and meta `mt-1.5`, passage text `leading-snug` | `ifinder-browser-result-cards.test.jsx` › "cards on a sunken list" (classes) |
| SonarCloud S3358 / S4624 | `cardStateOf()` + `BOX_CLASS_BY_STATE` in the row; `storageTextOf()` and `meterValueTextOf()` in the meter | behaviour unchanged, covered by the tests above |

Measured with the mocked e2e (filter chip shown, 3 selected): 4 cards fully visible at 1440×900,
2 at 390×844, the first card's top not hidden. Screens: `polish-shots/v2-*.png` in the session
scratchpad (not in the repository).

## Decisions where the brief left a choice

1. **Value text without pending** uses the visible items text with its unit ("14 of 50 items,
   100 B of 1000 B") rather than the bare `itemsOf` ("14 of 50"), because the meter's label is now
   "Project limits" and a bare "14 of 50" would not say what is counted. The smart collection keeps
   `itemsOf`, its label says "Documents".
2. **`pendingValueTextOver` removed** with `itemsPendingOfOver`: the status line ("2 items over the
   limit") now says the excess, so "limit 50 exceeded" would repeat it in the value text.
3. **Full without pending** (items or storage) uses the `exclamation-circle` icon; the brief named
   no icon for that row.
4. **"Context with pending"** is "a `pending` prop that is a number" (0 included): the iFinder tab and
   its review always pass one, the project page and the dialog header never do. Only then does a
   full storage add "; linked iFinder documents still fit".
5. **`aria-valuenow`** rounds down below the limit, so a meter that is not full never says 100.
6. **The note is said once per pause:** it is added when the burst of changes since the last
   message took the last place (`projectRoomUsedUp` false before, true after), never to the
   refusal "The project takes no more documents" or to "Selected n of m; the project is full.".
   A selection cap reached while the project still has room is not "no room in the project".
7. **Previewed edge** became `inset-shadow-[3px_0_0_0] inset-shadow-primary-fg`: the old
   `shadow-[inset…]` would have fought with the card's `shadow-xs` / `hover:shadow-md` (Tailwind 4
   keeps inset and outer shadows in separate variables).
8. **Smart collection status texts** use the item keys ("Item limit reached") as the brief lists
   no document variants.
9. **Edit search, footer:** the browser footer counts the edited search as pending (its current
   N) plus whatever is ticked, with that N replaced. Ticked documents do not replace the search,
   so in a full project they show as over the limit, as they would be.
10. **Phone "More" is a disclosure, not a menu:** the same View / Clear / Add now buttons are
    shown or hidden, so their focus rules (Clear → Undo, View → back to View) stay as they are.

## Follow-up 2: phone scroll and browse-only "Edit search" (2026-12-13)

Two more findings of the walkthrough, accepted by the product owner. Branch
`feat/ifinder-browser-phone-edit`, based on `feat/ifinder-browser-polish` (36322c7955).

| Problem | Change | Test |
| --- | --- | --- |
| At 390 × 844 the search box, the results header (count, Filters, Sort, Select all shown, Keep this search) and the chips stayed fixed; only the list scrolled, about 1.5 cards showed | Below 640 px (`PHONE_QUERY`, the breakpoint of the phone footer) the select step is **one scroll box**: `IFinderBrowser` wraps the query bar and the results row in `data-testid="ifinder-select-scroll"` (`flex min-h-48 flex-1 flex-col overflow-y-auto scroll-pb-24`); the footer stays outside it, pinned. From 640 px up the wrapper is `display: contents`, so the desktop layout is the one before. `IFinderResultList` gets `scrollContainerRef`: on a phone its own box (`ifinder-result-scroll`) no longer scrolls, and `useRovingListbox` measures the outer box for PageUp/PageDown | `ifinder-browser-phone-edit.test.jsx` › "on a phone the select step scrolls as one box" (4: contents of the box and footer outside, PageDown measures the outer box, no shrink, desktop unchanged); e2e `ifinder-browser.spec.js` › "layout at 390 × 844: the search scrolls away with the cards, the footer stays pinned"; axe › "the results on a phone, three selected" |
| "Edit search" showed "0 selected · View · Clear · Review and add (0)", and every row said "The project takes no more documents" | Edit mode (`destination.editing`) is **browse only** (`selectable = false` in the browser): no checkbox, no "Select all shown", no restore offer, no Ctrl/Cmd+Enter, no Select in the preview, no reason lines; `disabledReasonOf` returns only `inProject` (the badge stays as information). The footer is the meter alone (`data-testid="ifinder-footer"`), still counting the search as replaced. The way on is unchanged: "Keep this search" → "Save search" | `ifinder-browser-phone-edit.test.jsx` › '"Edit search" is browse only' (6); e2e S7 flow (browse-only checks after "Edit search" opens); axe › '"Edit search": browse only (S7)' |

Measured with the mocked e2e at 390 × 844 (query, a PDF chip, 3 selected): at the top the first card
is whole below the header (2 whole cards), 4 whole cards once the header is scrolled past (the v2
layout had 2), PageDown from card 1 lands on card 5 and that card is above the footer. Footer height
89 px. Screens: `polish-shots/v3-*.png` in the session scratchpad (not in the repository).

### Decisions

11. **No sticky mini-header on a phone.** Scrolled past the header, four cards show and the footer
    still says "3 selected"; the count and "Showing 1–20 of 143" return at the top and at the end of
    the list. A sticky row would take a card's height back. Add one only if testers lose their place.
12. **One scroll box, chosen in JavaScript, not only with `max-sm:` classes**, because PageUp/PageDown
    must measure the box that really scrolls: the browser passes `scrollContainerRef` only while
    `PHONE_QUERY` matches. The classes follow the same flag, so CSS and measuring never disagree.
13. **No `scroll-margin` on the cards**: the footer is outside the scroll box, so a focused card can
    never sit under it. The box keeps the list's `scroll-pb-24` (room after a focused card at the end).
14. **Edit mode keeps a `listbox`, single-select, options without `aria-selected` or
    `aria-disabled`.** A plain `list` would lose the arrow keys with a screen reader in browse mode
    (it only passes keys to a widget role), and options marked `aria-selected="false"` would be read
    as "not selected" everywhere. Without `aria-multiselectable` the list is single-select; Chromium
    may expose the focused option as selected (selection follows focus), which matches what Enter
    does: it previews the focused document. axe reports nothing for this state.
15. **In edit mode a click only focuses the card** (no toggle, `cursor-default`); the eye and Enter open
    the preview, as before. Space does nothing but is still taken, so the box does not jump.
16. **"Keep this search" stays in the results header** (S7's place), not moved into the footer. On a
    phone it scrolls away with the header; the query and filters it saves are there too.
17. **The hint** in edit mode is `ifinderBrowser.results.keyboardHintBrowse` ("Arrow keys move,
    Enter opens the preview."); "Selection is kept across pages and profiles" is left out.
18. **No release note**: the browser and "Edit search" have not shipped (`docs/releases/next/`), and
    the existing entries do not describe what changed. `docs/projects.md` is updated.

### Files

`IFinderBrowser.jsx` (`selectable`, `SELECT_SCROLL_CLASS`, `selectScrollRef`, meter-only footer),
`IFinderResultList.jsx` (`selectable`, `scrollContainerRef`), `IFinderResultRow.jsx` (`selectable`),
`IFinderResultsHeader.jsx` (Select all shown only with `onSelectPage`), `IFinderPreviewPane.jsx`
(`selectable`), `IFinderSelectionBar.jsx` (`data-testid="ifinder-footer"`), `useRovingListbox.js`
(`selectable`), `shared/i18n/{en,de}.json` (`keyboardHintBrowse`).

### Not changed, but check when merging

The walkthrough branch `claude/ifinder-walkthrough-saved-search` (steps 14–15, screen
`20-edit-search-restored`) clicks nothing that is hidden now, but its screen description says "the
other rows say 'The project takes no more documents'"; that sentence is no longer true. The
real-server suite in this branch (`tests/e2e-ifinder/`) does not open "Edit search" and needed no
change.

## Follow-up 3: CodeRabbit findings on PR #4256 (2026-12-13)

Seven review findings, fixed on the same branch in one commit. Each code change has a test.

| Finding | Change | Test |
| --- | --- | --- |
| Closing "View" focused the View button, which is hidden behind "More" below 640 px, so focus was lost | `IFinderSelectionBar` checks at close time whether View is rendered (`getClientRects().length > 0`). If it is not and "More" is, focus goes to "More"; otherwise to View | `ifinder-browser-phone-edit.test.jsx` › "closing View on a phone" (3) |
| Choosing a best N in the search review that moves the project into another limit state was not announced | `searchLimitStateOf(maxResults, room)` in `review/savedSearch.js` returns `fits`, `full` or `over`. `SearchReview` announces a new state once through `useAnnounce`; staying in the same state says nothing. The meter's visible status is unchanged. Keys `ifinderBrowser.review.limitFits`, `limitFull`, `limitOver_one/_other` | `ifinder-saved-search.test.jsx` › `searchLimitStateOf` and "announces the limit state once when the best N crosses it" |
| The edit-search meter used the search's weight captured when the browser opened; another editor's change was ignored | `projectDestination` reads the edited search's weight from the current project snapshot (`currentItemOf`: same id in `project.items`), falling back to the captured item | `ifinder-saved-search.test.jsx` › "projectDestination: the edited search weighs what the project snapshot says" (2) and the footer/review test 22/22 → 12/22 |
| Release note too long | `docs/releases/next/features.md` "Projects: one meter shows the item and storage limits": about 100 words, short sentences, no saved-search detail, moved to the end of the users entries, with `docs/assets/screenshots/releases/projects-limits-meter.png` | docs link test, `server/tests/mdbook-release-notes.test.js` |
| `docs/projects.md` saved-search meter paragraph hard to read | Split into short sentences, one idea each | prettier |

Note on the third finding: the review suggested "selecting 2 must show 14 of 22". Since follow-up 2,
"Edit search" is browse only, so nothing can be selected there. The test checks the same thing
where it can happen: the footer and the search review show **2 + 10 of 22 items** after the other
editor's change, not **2 + 20**.

The screenshot was taken with `scripts/docs-screenshot.mjs` (light theme, cropped with `--clip`)
from a mocked e2e server whose `projects.limits.maxFiles` was set to 6, on a project with 5 small
text files.

## How to run

```bash
export PATH=/opt/node24/bin:$PATH ALLOW_UNSUPPORTED_NODE=1
npx jest --config tests/config/jest.config.js tests/unit/client/project-usage-bar \
  tests/unit/client/ifinder-browser-result-cards tests/unit/client/ifinder-browser-listbox
npx playwright test --config tests/config/playwright.config.js --project chromium --workers=1 \
  tests/e2e/ifinder-browser.spec.js tests/e2e/accessibility.spec.js \
  -g "S6c|S7|S8|a user project page|the iFinder browser"
npx jest --config tests/config/jest.config.js tests/unit/client/ifinder-browser-phone-edit
```

The walkthrough (`npm run test:e2e:ifinder:walkthrough`) regenerates the screens 05, 06 and 16
with the new meter; its texts now read "3 + 3 of 6 items".

## Open

- The walkthrough screenshots in the review deck are from before this change; regenerate them.
- The real-server suite (`tests/e2e-ifinder/`) was not run for this change; only the walkthrough
  had text that needed an update.
