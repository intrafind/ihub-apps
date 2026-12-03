# S6b PR 2: browser core (handover)

**Date:** 2026-12-03 · **Plan:** section 5.2 S6b "PR 2, core"; [frontend.md](frontend.md) F2, 1.2–1.13,
1.15; [security.md](security.md) C16, C33–C36; K15.

This PR builds the select step of the iFinder browser under `client/src/features/ifinder-browser/`:
search in a profile, filter, page through results, preview, and collect a selection across pages and
profiles. It is **merged unwired**: nothing in the app imports it yet, so the add dialog still shows the
old pickers. S6c renders `IFinderBrowser` inside the dialog's `ifinder` tab, adds the review step and the
add itself; S8 adds the folder tree. Read this note before you continue either of them.

## What is in place

### Modules without React

| File | What it does |
| --- | --- |
| `config.js` | Every number of the browser in one place: page size 20, 1000 results at most, 300 ms search debounce, 200 ms facet-filter debounce, "Searching…" after 400 ms, "slow" after 5 s, 200 selected at most, 8 h storage age, 64 KB storage size, one storage write per 500 ms, storage key prefix, default PageUp/PageDown step 10, 5 facet values shown, 3 folder levels shown. |
| `contract.js` (S6a, extended) | `browserErrorOf(error)` now also returns `requestId`: the `X-Request-Id` header or the problem's `requestId`, only when it is a plain token (`[A-Za-z0-9._-]{1,64}`). **The server sends none yet; S1b adds the header**, and the notice shows it from then on without a client change. |
| `errorStates.js` | Which notice a failed call shows. `NOTICES` holds each notice's i18n keys, tone, and whether it offers "Try again", "Upload files instead" and the support line. `noticeKindOf(error)` picks the notice by `code` (status only when no code came back); `INVALID_CURSOR` shows nothing. `listingNoticeKindOf(listing)` does the same for the profile listing's `hint`. `supportLineOf` builds "Error code X · 09:41 · request id". The server's `detail` and the error's `message` are never read. |
| `filters.js` | The browser's filter state: term filters with their labels, date filters with their preset. `toWireFilters(filters, exceptFacet)` strips labels and presets before sending (E3 knows neither) and leaves out one facet for E4. `chipsOf` turns filters into chips. |
| `format.js` | Size, date, `displayTitleOf` (title, else file name, else "Untitled document", **never the document id**), short folder path, passage text. |
| `selectionStorage.js` | The selection in `sessionStorage` (decision 10, C35/C36). Key `ihub.ifinderBrowser.selection.v1.<user>.<destination>`; the user id is URI-encoded with dots escaped, so two users never share a key. Value `{ v, userId, savedAt, entries: [{ documentId, profile }] }`: **ids and profiles only, never a title**. Reads check version, user and age (8 h), drop duplicates, cap at 200. Writes refuse above 64 KB and remove the key when the selection is empty. Every access is in `try`/`catch`: blocked or full storage means "memory only", never an error. |

### Hooks (`hooks/`)

| Hook | Contract |
| --- | --- |
| `useIFinderProfiles({ lang })` | `{ listing, status, error, reload }` from E1; `initialProfileOf(listing)` picks the default, else the first. |
| `useIFinderProfileConfig(profileId, { lang })` | `{ config, status, error }` from E2, cached per profile and language for the life of the browser. |
| `useIFinderSearch({ initialProfileId, projectId, lang, initial, onSettled })` | State: profile, query, filters, sort, hits, total, facet blocks, `status` (`idle`/`loading`/`loadingMore`/`ready`/`error`), `error`, `slow`, `ran` (the query and profile that produced the list), `generation` (changes with each new first page), `hasMore`. Actions: `setQuery`, `submit`, `toggleFilter`, `setDatePreset`, `removeFilter`, `clearFilters`, `setSort`, `setProfile` (returns the removed filters), `restoreProfile`, `initProfile`, `loadMore`, `retry`, `cancel`. **Every new request aborts the previous one and a sequence number drops late answers.** Filter and sort changes are debounced 300 ms. Page 1 asks `facets: true`, "more" sends the cursor with `facets: false` and keeps page 1's facets. An expired cursor (`INVALID_CURSOR`) restarts page 1 silently. Nothing is searched until the user submits. `onSettled` tells the browser what to announce. |
| `useIFinderFacetValues({ profileId, facetId, q, filters, lang })` | E4 behind "Show more": `load()` once, `setPrefix` debounced 200 ms, a cache per request, counts without the facet's own filter. |
| `useSelection({ userId, destinationKey, room, storage })` | The selection in memory (with titles, for the screen) and in storage (ids only). `toggle` → `'added'`/`'removed'`/`'refused'`; `addMany` → `{ added, refusedForRoom }`; `remove`, `clear` (returns an undo token), `undoClear`, `reset`. `remaining` is the room left (destination room and the cap of 200). **Restore:** `restoreOffer` is `{ count }` only; `acceptRestore({ listing, projectId, lang })` asks E3 with `documentIds` as the current user (one call per profile, chunks of 200) and returns `{ restored, unavailable, droppedProfiles, error }`. A document E3 does not return is counted as unavailable and never named. Another user's keys are removed when the hook mounts and when the user changes. While an offer is open nothing is written, so the stored selection survives until the user answers. |
| `useRovingListbox({ count, generation, onToggle, onExtend, onSelectAll, onActivate, onLoadMore })` | The keys of frontend.md 1.8 on the result list: ↑/↓, Shift+↑/↓ extends, Home/End, PageUp/PageDown (one view, 10 rows when nothing can be measured), Space toggles, Enter previews, Ctrl/Cmd+A selects the page. PageDown on the last row loads the next page and focuses its first row when it arrives. Returns `activeIndex`, `listRef`, `onKeyDown`, stable `registerOption`/`onOptionFocus`, `focusIndex`, `focusAfterLoad`. |

### Components (`components/`)

`IFinderBrowser` composes everything; the others are its parts. Props of the root:

| Prop | Meaning |
| --- | --- |
| `destination` | `{ key, projectId, room }`. `key` names the storage namespace (`project:<id>`, `adminProject:<id>`); `projectId` is sent so hits already in the project come back with `inProject`; `room.remaining` limits ticks. |
| `userId` | The signed-in user's id (storage key). |
| `start` | `{ profile, query, filters, sort }` to open with (S7 edits a saved search through it). |
| `onReview(entries)` | Shows "Review and add (n)" in the footer. S6c passes it. |
| `onRequestTab(tabId)` | "Upload files instead" asks for `upload`. |
| `onDirtyChange(bool)`, `onCompactChange(bool)` | The dialog's layout callbacks from S6b PR 1. Dirty is "something is selected"; compact is "low screen, or a search has run". |
| `renderUsage(pending)` | A slot for `<ProjectUsageBar pending={n} />`, so the feature imports nothing from `features/projects`. |
| `onKeepSearch()` | Shows "Keep this search" in the results header (S7). |

The parts: `IFinderQueryBar` (search form with `IFinderScopeSelect`), `IFinderScopeSelect` (text for one
profile; lock and "Set by your administrator" when `fixed`; otherwise a button that opens a filter field and
a listbox, "Your default" first), `IFinderResultsHeader` (count heading that names the list, sort, Select
page), `IFinderFilterChips` (chips, Clear all, the note after a profile switch with "Switch back"),
`IFinderFacetPanel` (terms and date groups; tree groups are skipped for S8), `IFinderFacetValues` (the full
list behind "Show more"), `IFinderResultList` / `IFinderResultRow` (the listbox), `SnippetText` (segments as
text, matches in `<mark>`), `FileTypeTile`, `IFinderSelectionBar` / `IFinderSelectionPopover` (footer, View,
Clear and Undo, restore offer), `IFinderStateNotice` (every state of 1.11), `IFinderPreviewPane` (metadata,
passage chips with `aria-pressed`, "Show document" opening the lazy `DocumentPreviewModal` in a portal on
`document.body`).

### i18n

The `ifinderBrowser` tree of frontend.md 1.15 in `shared/i18n/en.json` and `de.json`, without the review,
outcome and project-banner keys (S6c adds those), plus `projects.addItem.tabs.ifinder`, `titleDocuments` and
`toProject`. Keys added beyond the table, because the screens need them: `results.untitled`,
`fileTypes.*`, `facets.more`, `facets.date.any/7d/30d/12m`, `selection.restoreUnavailable_one/_other`,
`selection.restoreFailed`, `selection.removeEntry`, `preview.meta.profile`, `states.integrationAuthTitle/Body`,
`states.signedOutTitle/Body`, `states.invalidRequest`.

## How S6c wires it

1. In `AddProjectItemDialog`'s `ifinder` tab, lazy-load `IFinderBrowser` and pass the tab's layout props
   (`onDirtyChange`, `onCompactChange`), `destination` from `destinations/projectDestination.js`, the user id
   from `AuthContext`, `renderUsage={pending => <ProjectUsageBar … pending={pending} />}` and `onReview`.
2. Add the review step behind `onReview`. The entries carry `documentId`, `profile`, `title`, `fileName`,
   `fileType`, `sizeBytes`, `path`.
3. Add "Open in iFinder" (C33) to `IFinderPreviewPane` through `openExternalUrl`, `http(s)` only. The
   security test (`ifinder-browser-security.test.jsx`) forbids links in the folder today: change that test in
   the same PR.
4. Check the screen reader inside `aria-modal` (frontend.md 1.10 risk P2) once it is in the dialog.

## Decisions taken here

- **No search on open.** The browser reads profiles and the profile config, then waits for the user; an
  empty submit browses (`q: ''`). Reason: frontend.md 1.3 sends a request per user action only.
- **A profile switch clears all filters**, not only the ones the new profile lacks, and says "N filters were
  removed when you switched to X." Reason: a facet id can mean something else in another profile, and the
  client cannot check that without the other profile's config. The 1.15 wording "it does not exist in X" was
  changed to match.
- **Filter and sort changes search the submitted query**, not what is typed but not yet submitted. Reason:
  ticking a facet must not run a half-typed query.
- **"Show more" uses a new key `facets.more`** instead of "Show N more". Reason: the count is unknown before E4
  answers.
- **Restore skips hits that are already `inProject` without a message.** Reason: they are already where the
  user wants them; counting them as "no longer available" would be wrong.
- **No storage write while a restore offer is open.** Reason: a tick before answering would overwrite the
  stored selection the offer is about.
- **The usage meter is a slot (`renderUsage`).** Reason: the feature must not import `features/projects`.
- **`requestId` is part of `browserErrorOf`**, validated as a plain token. Reason: the 5xx support line needs
  it, and a header is not trusted text.
- **Error mapping where the plan was open:** `FORBIDDEN` → the "may not search" notice; `NOT_FOUND` and any
  other `VALIDATION_FAILED` → "iFinder could not run this search"; `QUOTA_FILES` → "The project takes no more
  documents"; `IFINDER_FACET_UNAVAILABLE` → unavailable.
- **File-type tiles have i18n keys** (`fileTypes.*`). Reason: "Mail" and "File" are words, not codes.
- **The `/` and `?` shortcuts and the phone bottom sheet are not built.** The filters fold into a disclosure
  ("Filters (n)") below `lg`. Reason: scope; frontend.md lists them as later.
- **Error text is never `detail` or `message`.** Reason: `message` can hold the request and so the query.
- **The listbox has `tabIndex={-1}`** (focusable by script only); the roving option is the one Tab stop.

## Criterion → test

All suites are in `tests/unit/client/`. Plan = section 5.2 S6b acceptance (core); F2 = frontend.md F2.

| Criterion | Test |
| --- | --- |
| Plan 1 / F2: a filter ticked within 300 ms aborts the first request, one request is sent, a late answer is ignored | `ifinder-browser-search-hook.test.jsx:95` |
| F2: Enter sends exactly one `_search` with `limit: 20, facets: true` and announces "143 results for … in …" | `ifinder-browser-search-hook.test.jsx:55`, `ifinder-browser-browser.test.jsx:118` |
| Plan 2 / F2: PageDown on row 20 of 143 → page 2 with cursor and `facets: false`, focus on row 21, "Showing 21–40 of 143" | `ifinder-browser-browser.test.jsx:139`, `ifinder-browser-listbox.test.jsx:210`, `ifinder-browser-search-hook.test.jsx:163` |
| Plan 3 / F2: an `inProject` hit is `aria-disabled`, checked, "In project" as text (green, icon) | `ifinder-browser-browser.test.jsx:197`, `ifinder-browser-listbox.test.jsx:249` |
| F2: room 2 and 3 ticks → the third is not selectable, "The project takes no more documents" | `ifinder-browser-browser.test.jsx:209`, `ifinder-browser-selection.test.jsx:298`, `ifinder-browser-listbox.test.jsx:264` |
| Plan 4 / F2: a profile change with 2 filters keeps query and selection, clears the filters, tells the user, "Switch back" | `ifinder-browser-browser.test.jsx:245`, `ifinder-browser-search-hook.test.jsx:233` |
| Plan 5 / F2: every error code renders its notice, request id for 5xx (table-driven) | `ifinder-browser-states.test.jsx:140` (all 18 problem fixtures, `:130` checks the table is complete), `:230`, `:238` |
| Plan 6: a selection restored after the access-check window never shows a revoked title; storage never holds a title | `ifinder-browser-selection.test.jsx:381`, `:76`, `:105`; `ifinder-browser-browser.test.jsx:323` |
| Plan 7: user B signing in removes A's keys | `ifinder-browser-selection.test.jsx:167` |
| Plan 8 / F2: `<img onerror>` in a snippet renders as text; no raw-HTML API in the folder | `ifinder-browser-browser.test.jsx:459`, `ifinder-browser-security.test.jsx:69` |
| F2: one profile as text; `fixed` with lock and "Set by your administrator"; ≥ 2 a listbox with "Your default" first | `ifinder-browser-browser.test.jsx:280`, `:289`, `:297` |
| F2: restore offer is a count, nothing selected until Restore, Restore refetches through E3 `documentIds` as the current user | `ifinder-browser-selection.test.jsx:338`, `:350`; `ifinder-browser-browser.test.jsx:323` |
| C35/C36: 8 h expiry, sign-out clears, blocked and full storage fall back to memory | `ifinder-browser-selection.test.jsx:201`, `:186`, `:229`, `:256`, `:277` |
| Hooks keep only `browserErrorOf(...)`; text chosen by code, never `detail` or `message` | `ifinder-browser-search-hook.test.jsx:204`, `ifinder-browser-security.test.jsx:94`, `:100`, `ifinder-browser-states.test.jsx:140` |
| A denied or untitled entry never shows its document id | `ifinder-browser-security.test.jsx:127`, `:155`; `ifinder-browser-listbox.test.jsx:133`; `ifinder-browser-browser.test.jsx:477` |
| No "Open in iFinder" link (S6c, C33) | `ifinder-browser-security.test.jsx:87`, `ifinder-browser-browser.test.jsx:448` |
| The eye in a row stops propagation; a click in the portalled preview does not reach the row | `ifinder-browser-listbox.test.jsx:221`, `ifinder-browser-browser.test.jsx:405` |
| Preview modal portalled to `document.body`; passage chips `aria-pressed`; heading focused; focus back to the row | `ifinder-browser-browser.test.jsx:405`, `:437` |
| Listbox: `role=listbox`, `aria-multiselectable`, roving tabindex, Space, Shift+↑/↓, Home/End, PageUp/PageDown, Enter, Ctrl/Cmd+A | `ifinder-browser-listbox.test.jsx:108`–`:231` |
| One announcer (K15): no live region in the folder | `ifinder-browser-security.test.jsx:79`; `live-region-ratchet.test.jsx` unchanged |
| Touch targets `pointer-coarse:min-h-11`, dark mode classes | `ifinder-browser-listbox.test.jsx:145`, `ifinder-browser-states.test.jsx:291` |
| Facet panel (terms, date, Show more with E4, Reset, no tree) | `ifinder-browser-browser.test.jsx:179`, `:490`, `:521`, `:533` |
| i18n: every key in en and de, key maps, the 1.15 table, same placeholders, "Sie" | `ifinder-browser-i18n.test.jsx` |

## Not done, and why

- **Review step, add, outcome, project banner, "Open in iFinder", wiring into the dialog:** S6c.
- **Folder tree facet:** S8. `IFinderFacetPanel` skips `kind: 'tree'`.
- **Manual VoiceOver/NVDA check inside `aria-modal`:** needs the browser in the dialog (S6c).
- **`/` and `?` keyboard shortcuts, the phone filter sheet:** not part of the core; the keys `shortcuts.*`
  exist for when they come.
- **Request id from the server:** S1b sends `X-Request-Id`; the client is ready.

## How to run the tests

```bash
npx jest --config tests/config/jest.config.js tests/unit/client/ifinder-browser-
npx jest --config tests/config/jest.config.js tests/unit/client/add-item-dialog-tabs.test.jsx \
  tests/unit/client/document-preview-escape.test.jsx
npm run test:unit
```

The suites mock `useAnnounce` (its real timing spaces messages 1.5 s apart) and `Icon` (it loads
`runtimeBasePath`, which uses `import.meta`). The API is the shared S6a mock
(`helpers/ifinderBrowserApiMock.js`): `__control.rejectNext`, `resolveNext`, `hangNext`, `deferNext`.

**Chunk size:** the browser is not imported anywhere yet, so its lazy chunk was measured with a scratch Vite
build (not committed) whose entry imports React, i18next, `Icon`, the overlay stack, the announcer and the API
client statically and `IFinderBrowser` dynamically. Result: `IFinderBrowser` chunk 75.25 kB, **22.14 kB
gzip** (limit 45 kB). `DocumentPreviewModal` stays its own chunk.
