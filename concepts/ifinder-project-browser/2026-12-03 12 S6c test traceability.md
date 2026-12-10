# S6c "Review, add, tab swap, removal": test traceability

**Date:** 2026-12-03 (written 2026-12-10)
**Slice:** S6c of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md) (section 5.2
S6c; 7.6 release notes) and [implementation/frontend.md](implementation/frontend.md) (1.1 steps,
1.7 destinations, 1.8 keyboard, 1.9 focus, 1.10 phone, 1.11 states, 1.14 review, 1.15 texts).
**Branch:** `feat/ifinder-browser-s6c`, based on `feat/ifinder-browser-s6b-core`. Client only: the
server routes this slice removes are left to the owner of the server (see "Left open").

This page says which test proves which acceptance line, which decisions the slice took and why,
and how to continue. Read it before you change a file listed here.

## How to run

```bash
export PATH=/opt/node24/bin:$PATH
npx jest --config tests/config/jest.config.js tests/unit/client/ifinder-browser-review.test.jsx
npx jest --config tests/config/jest.config.js tests/unit/client/project-ifinder-add.test.jsx
npx jest --config tests/config/jest.config.js tests/unit/client/ifinder-old-picker-routes.test.jsx
npx jest --config tests/config/jest.config.js tests/unit/client/ifinder-browser   # the whole feature
npm run test:unit                                                                 # everything

# e2e: starts the dev server itself (tests/config/e2e-server.mjs)
npx playwright test --config tests/config/playwright.config.js --project chromium \
  tests/e2e/ifinder-browser.spec.js --trace off
npx playwright test --config tests/config/playwright.config.js --project chromium \
  tests/e2e/accessibility.spec.js -g "the iFinder browser" --trace off
# under /ihub: build first, then the subpath config runs the same spec
(cd client && npx vite build) && npm run test:e2e:subpath -- -g "iFinder browser"
```

In a container where the browser that `@playwright/test` expects is not installed, point the
config at the one that is (`launchOptions.executablePath`, for example
`/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell`).
Do not run `playwright install`.

## Where the code is

| What | File |
| --- | --- |
| The review step: shell, focus, Escape, whole-batch error | `client/src/features/ifinder-browser/components/review/IFinderReview.jsx` |
| Documents mode, smart-collection mode | `review/DocumentsReview.jsx`, `review/CollectionReview.jsx` |
| The list grouped by profile, the checks, the add button | `review/ReviewEntryList.jsx`, `review/ReviewChecks.jsx` (`ReviewChecks`, `ReviewSubmit`) |
| The outcome ("9 of 12 added"), reasons, Retry failed | `review/AddOutcome.jsx`; mapping in `client/src/features/ifinder-browser/review/outcome.js` (`REASON_KEYS`, `outcomeOf`, `mergeOutcomes`, `batchItemsOf`) |
| Room, duplicates, sharing, the fast path | `client/src/features/ifinder-browser/review/checks.js` (`reviewChecksOf`, `canAddWithoutReview`, `groupByProfile`) |
| The project and smart collection as a destination (user and admin) | `client/src/features/ifinder-browser/destinations/projectDestination.js` |
| Sending the batch, retry, busy, abort | `client/src/features/ifinder-browser/hooks/useDestinationAdd.js` |
| Steps, Ctrl+Enter, "Add now", dirty message, phone sheet | `client/src/features/ifinder-browser/components/IFinderBrowser.jsx`, `IFinderSelectionBar.jsx`, `IFinderFilterSheet.jsx` |
| "Open in iFinder" (http(s) only, `openExternalUrl`) | `components/IFinderPreviewPane.jsx` (`openableLinkOf`) |
| The one `ifinder` tab, lazy | `client/src/features/projects/utils/projectItems.js` (`ITEM_DIALOG_TABS`), `components/AddProjectItemDialog.jsx`, `components/item-dialog/IFinderItemTab.jsx` |
| Banner with Undo, "New", focus on "Documents", "Search iFinder" tile | `client/src/features/projects/components/ProjectItemsSection.jsx`, `IFinderAddedBanner.jsx`, `ProjectItemsTable.jsx` |
| The item APIs the browser adds through | `ProjectItemsSection.jsx` `userItemApi` (E5 `addProjectItems`); `client/src/features/admin/utils/adminProjectItemApi.js` (E6 `addAdminProjectItems`) |
| `IFinderQueryPicker` on E1 until S7 | `client/src/features/projects/components/item-dialog/ItemPickers.jsx` |
| e2e helpers: a real project, mocked iFinder and batch | `tests/e2e/helpers/ifinderBrowserProject.js` (on top of `ifinderBrowserRoutes.js`) |

## Acceptance line → test

| Acceptance line (plan 5.2 S6c) | Test file → test (shortened) |
| --- | --- |
| 12 selected from two profiles → review heading has focus | `ifinder-browser-review` → IFinderReview "Given 12 documents from two profiles …"; browser "Given 12 selected, when Review and add (12) …"; e2e `ifinder-browser.spec.js` keyboard flow (`toBeFocused` on "3 documents selected") |
| … the list is grouped by profile | `ifinder-browser-review` → IFinderReview "… two profiles …" (two group headings, "From 2 profiles: …"); checks "grouped by profile in the order first seen" |
| … room reads "14 + 12 of 50", the button "Add 12 documents" | `ifinder-browser-review` → IFinderReview "… two profiles …" and browser "Given 12 selected …" (real `ProjectUsageBar`) |
| Server adds 9, skips 3 → review stays, the 9 leave the selection, "9 of 12 added. 3 could not be added.", reason per row, "Retry failed (3)" resends only those | `ifinder-browser-review` → browser "Given a partial add, then 9 of 12 added …" (second batch is exactly the three ids); IFinderReview "Given a partial outcome …" (reason per row); outcome "batch-partial fixture"; e2e "a partial add: 2 of 3 added …"; axe "a partial failure" |
| All added → dialog closes, focus on Documents heading, banner announced, "New" rows, Undo removes exactly those | `project-ifinder-add` → "Given a full add, then the dialog closes, the heading has focus …" (deleteProjectItem called for exactly the two new ids, the earlier item stays); "Undo that could not remove one item"; "when it is dismissed"; e2e keyboard flow (Undo deletes `itm_e2e0001–0003` only) |
| Smart collection → only "Add to this collection" against 200; the profile select offers the user's profiles | `ifinder-browser-review` → IFinderReview "Given a smart collection …"; destination "Given a smart collection … without a profile"; `project-ifinder-tier` → "adds documents through the iFinder browser only, with the normal profile choice …" ("2 + 1 of 200", scope label, no profile sent) |
| `/api/projects/pickers/ifinder/*` answer 404 | Not tested here: the server routes are not removed in this client-only slice (see "Left open") |
| … and no client code references them | `ifinder-old-picker-routes` (scans `client/src`, office, extension, nextcloud, `index.html`; also the old function and component names) |
| 1366 × 768 (and 125 %): header collapses, ≥ 3 rows fully visible, footer with "Review and add" visible without scrolling | e2e "layout at 1366x768 …" and "layout at 1366x768 at 125% …" (1093 × 614 CSS px at device scale 1.25) |
| 390 px: a full-screen sheet without horizontal scrolling | e2e "layout at 390 px …" (dialog box = viewport; no element of the browser scrolls sideways; the results heading does not overflow); keyboard flow at 390 × 844 |

### The scope items without their own acceptance line

| Scope item | Test |
| --- | --- |
| Dirty guard "Discard N selected documents?" | `project-ifinder-add` → "Given 2 selected documents, when the dialog is closed …"; `ifinder-browser-browser` → the `onDirtyChange` test |
| Fast path: Ctrl+Enter for ≤ 3 without warnings | `ifinder-browser-review` → "Given 3 selected … Ctrl+Enter …", "Given 4 selected …", "Given 2 selected in a shared project …", "a fast add that only partly succeeds" |
| Empty-project tile "Search iFinder" | `project-ifinder-add` → "Given an empty project …"; e2e `openBrowser()` uses the tile |
| D-8 strip removed (smart collection with the normal profile picker) | `project-ifinder-tier` (see above) |
| Sharing notice in the review | `ifinder-browser-review` → IFinderReview "Given a shared project …"; checks "sharing notice is a warning" |
| `IFinderDocumentPicker` and the `ifinder-document` case of `LinkKindPicker` / `EditItemDialog` removed | `project-item-pickers` → "LinkKindPicker … an ifinder-document renders nothing"; `project-item-edit` (not editable); `admin-project-utils` (`buildItemRequest` → `unsupported`); `ifinder-old-picker-routes` (no `IFinderDocumentPicker`) |
| `IFinderQueryPicker` on E1 `{ items, defaultProfile, fixed }`, a saved search edited | `project-item-pickers` → describe "IFinderQueryPicker: editing a saved search with the E1 profile listing (S6c)" (5 tests) |
| One lazy `ifinder` tab replaces the two | `add-item-dialog-tabs`, `add-item-dialog-regression`, `project-ifinder-add` ("one iFinder tab") |
| Destination adapters (user and admin) | `ifinder-browser-review` → describe "destinations/projectDestination" |
| Outcome mapping, review checks, Undo | `ifinder-browser-review` → describes "review/outcome", "review/checks"; `project-ifinder-add` (Undo) |
| Phone filter sheet | `ifinder-browser-review` → "the filters on a phone"; axe "the filter sheet on a phone" |
| Keyboard-only flow at `/` and `/ihub`, 1366 × 768 and 390 × 844 | e2e keyboard flow, run by `playwright.config.js` and `playwright.subpath.config.js` |
| Axe: results with filters, preview, review, partial failure, "iFinder unavailable", phone filter sheet | `tests/e2e/accessibility.spec.js` → describe "Accessibility — the iFinder browser" (6 tests, nothing in `KNOWN_VIOLATIONS`) |
| Texts in en and de | `ifinder-browser-i18n` (now includes `REASON_KEYS` and the S6c rows of the 1.15 table) |
| C33 "Open in iFinder" only for http(s), through `openExternalUrl` | `ifinder-browser-security` → describe '"Open in iFinder" (C33)' and the link rule; `ifinder-browser-browser` → the preview test |
| C34 no iframe of the content URL | `ifinder-browser-security` (S6b rule, unchanged) |
| C35/C36 selection storage keyed by user, cleared on logout | S6b tests (`ifinder-browser-selection*`), unchanged; S6c adds the `adminProject:` key, tested in "destinations/projectDestination" |

## Results of the last run (2026-12-10)

- `npm run test:unit`: 726 suites, 11,666 tests; 11,665 passed. The one failure was the timing
  check "a very large sheet is cut quickly" (`odf-sheets-slides-extraction`, 15.4 s against a
  15 s limit on a loaded machine). That suite does not touch this slice and passes on its own
  (28 of 28). The run before the last test was added had all 11,665 passing.
- `tests/e2e/ifinder-browser.spec.js`: 6 of 6 passed at `/` (dev server) and 6 of 6 under `/ihub`
  (production build, subpath proxy).
- Axe, "Accessibility — the iFinder browser": 6 of 6 passed; the three existing "a user project
  page" scans still pass.
- `cd client && npx vite build`: passes; the lazy chunk `IFinderItemTab-*.js` is 97 KB, 26.5 KB
  gzip (limit 45 KB), plus 0.6 KB for the endpoint module. No new dependency.

## Decisions taken

1. **No `role=alert` for the partial outcome.** The plan says "an alert says …"; the S6b
   live-region rule (one announcer, K15, enforced by `ifinder-browser-security` and the
   live-region ratchet) forbids a second live region. The outcome heading takes focus instead, so a
   screen reader reads it at once.
2. **"Already a member" counts as success.** A document that is in the project after the add is
   not a failure. An id the answer names nowhere fails with the reason "other".
3. **A smart collection sends no `searchProfile`.** It stores document ids only (backend E5).
4. **"Done" keeps the failed documents selected** (and stored) for later; "Remove failed from
   selection" drops them. Both end the add with an Undo banner for what was added.
5. **The destination gets its batch call from the caller's item API** (`addIFinderDocuments`), so
   user code never imports `adminApi.js`. The admin editor's API loads `fetchIFinderProfiles` with
   a dynamic `import()`: a static import pulls `api/client.js` (`import.meta`) into jest suites that
   load the admin API unmocked.
6. **The admin editor shows no Undo banner**; it reloads its items. The selection is stored under
   `adminProject:<id>`, apart from the project page's `project:<id>`.
7. **The one `ifinder` tab replaces both old tabs**, so a new saved search cannot be added until S7
   (`REVIEW_SEARCH_CHOICE` stays `'link'`, "Keep this search instead" stays hidden). Editing an
   existing saved search still works (`IFinderQueryPicker`).
8. **A linked iFinder document's reference is no longer editable** (`EDITABLE_ITEM_KINDS` lost
   `ifinder-document`); rename and remove stay.
9. **`QUOTA_COLLECTION_DOCUMENTS` (413) is "no room"**, like `QUOTA_FILES`. One S6b expectation
   (`ifinder-browser-error-edges`, "codes without a fixture") said `invalidRequest` for it, because
   nothing added to collections then; it now says `noRoom`.
10. **The dialog title reads "Add documents to {name}"** on the iFinder tab only.
11. **Ctrl/Cmd+Enter is taken in the capture phase** of the browser's root, so the list's Enter
    (open the preview) does not run as well.
12. **The phone filter sheet shows one "Filters" heading.** The facet panel takes the sheet's
    heading as its title (`titleRef`) instead of rendering its own, so the sheet does not say
    "Filters" twice, and "Reset" focuses the sheet's heading.
13. **On a phone the results count takes a row of its own** (`IFinderResultsHeader.jsx`): before,
    a long query ran under "Filters" and "Sort" at 390 px. The e2e layout test catches it.
14. **The old picker functions are gone from the client** (`fetchPickerIFinderProfiles`,
    `searchPickerIFinder`, `fetchProjectPickerIFinderProfiles`, `searchProjectPickerIFinder`); the
    retry policy's no-timeout-retry list now names `/integrations/ifinder/`.
15. **The e2e spec runs on every PR** (plan K13): a step "iFinder browser spec" in the gate job
    of `.github/workflows/e2e.yml`. The axe scans join `accessibility.spec.js`, which
    `accessibility.yml` already runs.

## Round 2: review findings (2026-12-10)

The branch was moved onto the S5 server (merge `8e7027e19`); the round-1 commit is `507501a9b`.
Each finding, what changed, and the test that fails when the fix is reverted (each was checked by
reverting the fix):

| Finding | Fix | Test |
| --- | --- | --- |
| 1. Undo deleted documents the user did not add: S5 answers `items` for `added` and `alreadyMember` | `outcomeOfAdd` (`review/outcome.js`) keeps only the items whose `ref.documentId` is in `added`; JSDoc of `addIFinderDocuments` (user and admin API) says what `items` holds | `ifinder-browser-review` → "an alreadyMember outcome …"; `project-ifinder-add` → "a document that was already in the project: the banner counts 1 …"; e2e "a document someone else added meanwhile …" (`addedMeanwhile` option of `ifinderBrowserProject.js`); fixture `batch-partial.json` now has the member's item |
| 2. A partial add left without "Done" lost its outcome | `useDestinationAdd.leave()` reports an unreported outcome with `{ leaving: true }`, so does the hook's unmount; "Back to search" calls `leave()`; the item tab keeps the dialog open on a leaving report; `ProjectItemsSection` merges a leaving report and a later add of the same dialog into one banner | `ifinder-browser-review` → "back to search reports the partial add", "Escape …", "unmount …", "a whole failure is not reported"; `project-ifinder-add` → "a partial add, Back to search, Discard: the banner …" |
| 3. A failed "Retry failed" showed no error | `IFinderReview` shows the error notice above `AddOutcome` too | `ifinder-browser-review` → "retry error above the outcome", "retryFailed fails, then Try again ends" |
| 4. A tab switch while busy aborted the add | **Blocked**: `AddProjectItemDialog` ignores tab clicks and arrow keys while `busy`; other tabs are `aria-disabled` | `project-ifinder-add` → "tabs are blocked while an add runs" |
| 5. Smart-collection whole-batch errors | 403 `DOCUMENT_NOT_READABLE` with `details.documentIds`: `addSkippingUnreadable` (`projectDestination.js`) resends the rest and reports the named ones as skipped (at most 3 rounds); 409 `COLLECTION_BUSY`: notice `collectionBusy` with "Try again"; `IFINDER_FORBIDDEN` and `IFINDER_WRITES_DISABLED` get notices of their own; 502 `IFINDER_WRITE_FAILED` stays "unavailable" with "Try again" | `ifinder-browser-review` → describe of `addSkippingUnreadable` (resend, only unreadable, names none, rounds cap, project not split), the browser tests "collection 403 partial" and "collection 409 busy + Try again"; `ifinder-browser-states` rows for the three new fixtures |
| (a) Duplicates stayed selected | The review's submit calls `onRemoveMany` with the duplicates first | `ifinder-browser-review` → "duplicates leave the selection on submit" |
| (b) Two announcements per add | `IFinderBrowser` prop `announceAdded`; the item tab passes `false` when the page announces the banner | `ifinder-browser-review` → "`announceAdded` false is silent"; `project-ifinder-add` asserts no "2 documents added." |
| (c) A failing Undo threw | `ProjectItemsSection.undoIFinderAdd` catches and shows the error in the page's alert | `project-ifinder-add` → "Undo fails outright" |
| (d) Admin editor banner (E6) | Not wired, on purpose: frontend.md C18 asks only that the admin editor adds through E6; it reloads its items (decision 6) | – |

Why the 502 has no partial reading: the server's `details.outcome` (`none`, `partial`, `unknown`)
is not read (`problemDetailsOf` drops it). "Try again" sends the batch again, and documents that
got into the collection meanwhile come back as `alreadyMember`, which the outcome counts as
success. The new error fixtures: `collection-busy.json`, `document-not-readable.json`,
`ifinder-write-failed.json`.

## Left open

- **Server route removal** (`/api/projects/pickers/ifinder/*`: `server/routes/projectItemRoutes.js`,
  `server/validators/projectSchema.js`, the contract entries, and the three API rows in
  `docs/projects.md` → API) and the acceptance line "the routes answer 404". This slice does not
  touch `server/`.
- **A real end-to-end run against the S5 server.** The e2e spec answers E5 by request
  interception (`ifinderBrowserProject.js`); the project, the sign-in and the page are real.
- **The review's limits panel**: the "Project documents" meter as its own row, the token estimate
  (`review.estimate*`, OQ-1) and the count of restricted documents (`review.restricted`). The
  review shows the project's usage bar ("14 + 12 of 50") instead. The keys are excluded in
  `ifinder-browser-i18n` (`LATER`) and listed there.
- **S7**: `SearchReview`, "Keep this search", adding a new saved search, and the removal of
  `IFinderQueryPicker`, `IFinderProfileSelect`, `initialProfile` and `useInitialProfile`.
- **Unused texts** `projects.addItem.ifinderSearch` and the other keys of the two old tabs are
  still in `en.json` / `de.json`; the plan keeps `.query`, `.queryHint`, `errors.documentRequired`
  and `errors.queryRequired` until F5.
- **Screenshot** for the release note (`docs/assets/screenshots/releases/projects-ifinder-browser.png`).
- **Plan "Done when"**: the usability round on 1366 × 768, the `a11y-audit` skill run and the
  manual VoiceOver/NVDA check are for a person.

## How to continue

- A new destination (a chat, a workflow) implements `{ kind, key, room, modes, name, sharing,
  existingDocumentIds, add(entries, { signal }) }` like `projectDestination.js` and passes it to
  `IFinderBrowser` with `onAdded`; the review and the outcome need no change.
- A new skip code goes into `REASON_BY_CODE` in `review/outcome.js` and gets a text under
  `ifinderBrowser.outcome.reason.*` (en and de); `ifinder-browser-i18n` checks the map.
- Keep the browser free of live regions: announce through `useAnnounce`, move focus to a heading.
