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
