# S13 rework "Exclude from the group header": test traceability

**Date:** 2026-12-13
**Slice:** rework of S13 of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md)
(section 5.2 "S13 Exclude a filter group", decision 2.4-16), on top of S14.
**Branch:** `feat/ifinder-browser-added-filters` (PR #4270), commits after ba4c5d8a00.

This page says what changed against the first S13 build, which test proves which line, the
decisions taken and why, and what is left open. Read it before you change a file listed here.

## What changed, in five sentences

The row "Include · Exclude" under a ticked group is gone. Every terms group and the Folder group
now have one icon toggle (funnel with a slash) at the right of their header row, next to the fold
chevron; it works with or without ticks. A pressed group shows it in more than colour: danger
tokens on the toggle, a badge "not" after the heading, the ticked values (or the chosen folder)
struck through and read as "not PDF", and the chip "File type: not PDF" or "Folder: Not in: …".
The Folder group can be excluded: the server accepts `exclude: true` on a `node` filter and the
public API compiler negates the folder phrase. Added groups (S14) have their remove button ✕ in
the same header row, after the toggle.

## How to run

```bash
# from the repository root
export PATH=/opt/node24/bin:$PATH ALLOW_UNSUPPORTED_NODE=1

# server: both compilers, the schema, E4's sFilters, the route
node scripts/run-server-tests.js ifinderFilterCompiler
node scripts/run-server-tests.js iFinderFacetEntries
node scripts/run-server-tests.js ifinderBrowserRoutes.search

# client unit tests (all of the browser)
npx jest --config tests/config/jest.config.js ifinder

# e2e with mocked answers, one worker; axe
npx playwright test --config tests/config/playwright.config.js --project=chromium --workers=1 \
  tests/e2e/ifinder-browser.spec.js
npx playwright test --config tests/config/playwright.config.js --project=chromium --workers=1 \
  tests/e2e/accessibility.spec.js -g "iFinder browser|Add filter"

# walkthrough screens 28, 30 and 32 against the real server (build the client first)
(cd client && NODE_ENV=production npm run build)
npx playwright test --config tests/config/playwright.ifinder-walkthrough.config.js
```

The screens land in `tests/e2e-ifinder/walkthrough-output/screens/` (gitignored); the screen
table is in [13 S6c real-server e2e](2026-12-10%2013%20S6c%20real-server%20e2e.md).

## Where the code is

| What | File |
| --- | --- |
| The toggle, the badge, the header row (`FacetGroup` props `excludeToggle`, `removeButton`), the custom date radio | `client/src/features/ifinder-browser/components/IFinderFacetPanel.jsx` |
| Struck-through ticked values, unlisted chosen values on top | `components/IFinderFacetValues.jsx` |
| Struck-through chosen folder | `components/IFinderTree.jsx` |
| "Not in: …" chip | `components/IFinderFilterChips.jsx` (`folderTextOf`) |
| "134 documents outside Verträge" | `components/IFinderResultsHeader.jsx` (`countTextOf`), fed by `IFinderBrowser.jsx` |
| Header button classes (28 px, 44 px on touch) | `components/buttonClasses.js` (`HEADER_ICON_BUTTON_*`) |
| The icon | `client/src/shared/components/Icon.jsx` (`funnel-slash`) |
| Group modes (`groupExcludesOf`, `toggleGroupValue`, `setGroupExclude`, `setTreeFilter`, `folderExcludedOf`, `reconcileAddedIds`) | `client/src/features/ifinder-browser/filters.js` |
| Pending modes per group (`excludeModes`, `setFilterExclude`, `removeGroup`) | `hooks/useIFinderSearch.js` |
| Schema: `exclude` on a `node` filter | `server/validators/ifinderBrowserSchema.js` |
| Compilers | `server/services/integrations/ifinder/filterCompiler.js` |
| Texts (en, de) | `shared/i18n/en.json`, `de.json`: `ifinderBrowser.facets.mode.*`, `facets.excludedValue`, `chips.notInFolder`, `results.outsideFolder_*`, `facets.date.custom` |

## Lines and the tests that prove them

| Line | Test |
| --- | --- |
| Every terms group and the Folder group have the toggle after the chevron; date groups have none | `ifinder-browser-browser.test.jsx` "every terms group has an exclude toggle in its header row"; e2e S13 desktop test (also the 24–32 px size and the row alignment) |
| Pressed with ticks: E3 once with `exclude: true`, chip "not PDF", badge "not", PDF struck through | browser unit "File type with PDF ticked, when its exclude toggle is pressed"; e2e S13 desktop test (computed `line-through`) |
| Pressed without ticks: no search, announced, the next tick excludes | browser unit "a group with nothing ticked"; search hook "group modes"; e2e S13 desktop test (Quelle) |
| Last value unticked: no filter sent, the toggle stays pressed | browser unit "an excluding group, when its last value is unticked" |
| Reset, Clear all, profile switch, Switch back forget the modes | browser unit "Reset (or Clear all)"; search hook "Clear all, a profile switch and Switch back forget them" |
| Keyboard: Tab from the heading to the toggle, Enter and Space press it | browser unit "Given the keyboard"; e2e S13 desktop test |
| More than 50 merged values: the toggle refuses, the guard text shows | `ifinder-browser-group-focus-merge.test.jsx` |
| Folder: `{ facet, node, exclude: true }`, chip "Not in", folder struck through and read "not Verträge" | `ifinder-browser-tree.test.jsx` "the Folder group: exclude"; e2e Folder test; axe test |
| Count line "outside" for an excluded folder (screen and announcement) | `ifinder-browser-announcements.test.jsx` "a browse with an excluded folder"; tree test `countTextOf`; texts test (de) |
| Saved search: name "without …", Edit search shows the toggle pressed, unchanged save sends no PATCH | `ifinder-saved-search.test.jsx` |
| Added group: toggle, then "Remove filter Media type" in the header row | `ifinder-browser-added-filters.test.jsx`; e2e S14 test (header order) |
| Phone sheet: the same header row | e2e "on a phone the header toggle is in the filter sheet"; walkthrough screen 10 |
| Public API: `(-navigationTree:"SharePoint\u001FEinkauf")`, escaping as for an included folder | `ifinderFilterCompiler.test.js` (golden rows, property test with random `exclude`); `ifinderFilterCompilerEdges.test.js` |
| Internal API: an excluded folder is left out (`filtered: false`) | `iFinderFacetEntries.test.js` |
| Route: no hit in the excluded folder, fewer than all | `ifinderBrowserRoutes.search.test.js` |

## Decisions taken

1. **The internal API (`sFilter`) never carries a folder, excluded or not.** The task asked for the
   negation in both compilers. The internal compiler already leaves every folder filter out (threat
   P4: a path may hold `[` or `]`, which split an `sFilter` value), so a `--` form would reopen that
   hole. E4's counts are then marked `filtered: false`, as for an included folder.
2. **The Folder toggle is named "Exclude chosen folder"** ("Ausgewählten Ordner ausschließen"), not
   "Exclude ticked values": folders are chosen, not ticked. Every toggle is described by its
   group's label (`aria-describedby`), since several toggles share a name.
3. **The badge says "not" on screen and "(excluded)" to screen readers**, so the heading reads
   "File type (excluded)". Struck values are also named "not PDF": a strike-through is not read.
4. **No tooltip component exists**, so the tooltip is the `title` attribute. The shared `Button`
   icon size is 36 px, too large for the header row, hence `HEADER_ICON_BUTTON_CLASS` (28 px; 44 px
   on a coarse pointer).
5. **Pending modes:** a group keeps its mode when its last value, folder or chip goes. Removing an
   added group forgets its mode. Cancel (restore) leaves the modes; a mode from a filter wins over
   a pending one.
6. **The count line says "outside"** for an excluded folder; "in" would be false.
7. **Review findings of PR #4270 (CodeRabbit), all four real and fixed with a test:** the added
   groups are reconciled so the active one is never hidden (empty groups go first, most recently
   added first); a saved range without a matching preset shows a checked "Custom: …" radio; a
   ticked value outside E4's list is shown on top, ticked, without a count; an empty E8 answer is
   not cached.
8. **SonarCloud S7718 (catch parameter `caught`) is not changed:**
   `tests/unit/client/ifinder-browser-security.test.jsx` enforces that every rejection handler of
   the browser's hooks names its parameter `caught`. S3403 (JSDoc return type) and S3358 (nested
   ternary in `addedFields.js`) are fixed.

## Open

- SonarCloud S7718 should be marked "accepted" in SonarCloud, with the reason above.

## How to continue

Change a text in `en.json` and `de.json` together. A new kind of group decides in
`IFinderFacetPanel.jsx` whether it gets an `excludeToggle`; the filter shape and the mode logic
stay in `filters.js` and the search hook, never in the component. A new filter shape on the server
needs a golden row in `ifinderFilterCompiler.test.js` for both compilers.
