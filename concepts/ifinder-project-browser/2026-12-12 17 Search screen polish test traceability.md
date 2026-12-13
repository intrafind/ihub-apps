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

## How to run

```bash
export PATH=/opt/node24/bin:$PATH ALLOW_UNSUPPORTED_NODE=1
npx jest --config tests/config/jest.config.js tests/unit/client/project-usage-bar \
  tests/unit/client/ifinder-browser-result-cards tests/unit/client/ifinder-browser-listbox
npx playwright test --config tests/config/playwright.config.js --project chromium --workers=1 \
  tests/e2e/ifinder-browser.spec.js tests/e2e/accessibility.spec.js \
  -g "S6c|S7|S8|a user project page|the iFinder browser"
```

The walkthrough (`npm run test:e2e:ifinder:walkthrough`) regenerates the screens 05, 06 and 16
with the new meter; its texts now read "3 + 3 of 6 items".

## Open

- The walkthrough screenshots in the review deck are from before this change; regenerate them.
- The real-server suite (`tests/e2e-ifinder/`) was not run for this change; only the walkthrough
  had text that needed an update.
