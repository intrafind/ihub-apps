# S6b PR 2: browser core (handover)

**Date:** 2026-12-03 · **Plan:** section 5.2 S6b "PR 2, core"; [frontend.md](frontend.md) F2, 1.2–1.13,
1.15; [security.md](security.md) C16, C33–C36; K15.

This PR builds the select step of the iFinder browser under `client/src/features/ifinder-browser/`:
search in a profile, filter, page through results, preview, and collect a selection across pages and
profiles. It is **merged unwired**: nothing in the app imports it yet, so the add dialog still shows the
old pickers. S6c renders `IFinderBrowser` inside the dialog's `ifinder` tab, adds the review step and the
add itself; S8 adds the folder tree. Read this note before you continue either of them.

The PR went through four reviews (i18n, security, code, accessibility) and an independent test. Every
accepted finding is fixed in the same PR; the decisions they changed are marked "(review)" below, and
"Review findings → test" at the end lists the test of each fix.

## What is in place

### Modules without React

| File | What it does |
| --- | --- |
| `config.js` | Every number of the browser in one place: page size 20, 1000 results at most, 300 ms search debounce, 200 ms facet-filter debounce, "Searching…" after 400 ms, "slow" after 5 s, 200 selected at most, 8 h storage age, 64 KB storage size, one storage write per 500 ms, storage key prefix, default PageUp/PageDown step 10, 5 facet values shown, 3 folder levels shown. |
| `contract.js` (S6a, extended) | `browserErrorOf(error)` now also returns `requestId`: the `X-Request-Id` header when it is a plain token (`[A-Za-z0-9._-]{1,64}`, `isPlainToken`), else the problem's `requestId` when that is one. **The server sends none yet; S1b adds the header**, and the notice shows it from then on without a client change. |
| `errorStates.js` | Which notice a failed call shows. `NOTICES` holds each notice's i18n keys, tone, and whether it offers "Try again", "Upload files instead" and the support line. `noticeKindOf(error)` picks the notice by `code` (own members only, so `toString` or `__proto__` name no notice; status only when no code matched); `INVALID_CURSOR` shows nothing. `listingNoticeKindOf(listing)` does the same for the profile listing's `hint`. `knownNoticeKind(kind)` turns an unknown kind into `unavailable`. `noticeTitleOf(kind, values, t)` is the title as text, for the notice and its announcement ("Try again now" when a rate limit has no seconds left). `supportLineOf` builds "Error code X · 09:41 · request id"; a code that is not a plain token is replaced by "HTTP 502". The server's `detail` and the error's `message` are never read. |
| `filters.js` | The browser's filter state: term filters with their labels, date filters with their preset. `datePresetRange` counts months and years back to the last day of a shorter month (31 March − 1 month = 28 February). `toWireFilters(filters, exceptFacet)` strips labels and presets before sending (E3 knows neither) and leaves out one facet for E4. `chipsOf` turns filters into chips. |
| `format.js` | Size, date, `displayTitleOf` (title, else file name, else "Untitled document", **never the document id**), short folder path, passage text. |
| `selectionStorage.js` | The selection in `sessionStorage` (decision 10, C35/C36). Key `ihub.ifinderBrowser.selection.v1.<user>.<destination>`; the user id is URI-encoded with dots escaped, so two users never share a key. Value `{ v, userId, savedAt, entries: [{ documentId, profile }] }`: **ids and profiles only, never a title**. Reads check version, user and age (8 h), drop duplicates, cap at 200. Writes refuse above 64 KB **counted in UTF-8 bytes** (`utf8ByteLength`) and remove the key when the selection is empty, too large or does not fit (an older selection must never be offered after the user changed it). Every access is in `try`/`catch`: blocked or full storage means "memory only", never an error. |

### Hooks (`hooks/`)

| Hook | Contract |
| --- | --- |
| `useIFinderProfiles({ lang })` | `{ listing, status, error, reload }` from E1; `initialProfileOf(listing)` picks the default, else the first. |
| `useIFinderProfileConfig(profileId, { lang })` | `{ config, status, error }` from E2, cached per profile and language for the life of the browser. |
| `useIFinderSearch({ initialProfileId, projectId, lang, initial, onSettled })` | State: profile, query (as typed), `submittedQuery` (the last `submit()`), filters, sort, hits, `hitsProfileId` (the profile the shown hits were found in), total, facet blocks, `status` (`idle`/`loading`/`loadingMore`/`ready`/`error`), `error`, `slow`, `ran` (the query and profile that produced the list), `generation` (changes with each new first page), `hasMore`. Actions: `setQuery`, `submit`, `toggleFilter`, `setDatePreset`, `removeFilter`, `clearFilters`, `setSort`, `setProfile` (returns the removed filters), `restoreProfile`, `initProfile`, `loadMore`, `retry`, `cancel`. **Every new request aborts the previous one and a sequence number drops late answers;** unmounting invalidates too, so nothing is announced for a closed browser. Filter and sort changes are debounced 300 ms. Every first page searches the submitted query (decision 3). Page 1 asks `facets: true`, "more" sends the cursor with `facets: false` and keeps page 1's facets. **`loadMore()` returns `false` and does nothing** while a debounce waits, a request runs, or the status is not `ready`. "Try again" repeats the last first page asked for, as it was sent. "Load more" and the restart after an expired cursor (`INVALID_CURSOR`) use the first page of the list on screen, which is set only when a first page arrives: after Cancel they go on with the shown list, not with the cancelled search. `cancel({ isUsableProfile })` puts the query, filters, sort and profile back to those of the list on screen, or to the opening state when no first page arrived yet, never to a profile that is no longer usable, and resets nothing for a cancelled "Load more"; it returns `{ inputs, from }`, or `null` when no control changed (decision 15). Nothing is searched until the user submits. `onSettled` tells the browser what to announce. |
| `useIFinderFacetValues({ profileId, facetId, q, filters, lang })` | E4 behind "Show more": `load()` once, `setPrefix` debounced 200 ms, a cache per request, counts without the facet's own filter. |
| `useSelection({ userId, destinationKey, room, storage })` | The selection in memory (with titles, for the screen) and in storage (ids only). **Storage is used only when `userId` is a non-empty string**; otherwise the selection lives in memory. `toggle` → `'added'`/`'removed'`/`'refused'`/`'unselectable'`; `addMany` → `{ added, refusedForRoom }` (a `selectable: false` hit is skipped and counted nowhere); `canSelectHit(hit)` says whether a hit may be ticked at all; `remove`, `clear` (returns an undo token), `undoClear`, `reset`. `remaining` is the room left (destination room and the cap of 200). **Restore:** `restoreOffer` is `{ count }` only; `acceptRestore({ listing, projectId, lang, signal })` asks E3 with exactly `{ profileId, q: '', documentIds, facets: false, projectId, lang }` as the current user (one call per profile, chunks of 200) and returns `{ restored, unavailable, droppedProfiles, refusedForRoom, error, cancelled }`. A document E3 does not return is counted as unavailable and never named; a document named twice counts once. A restore whose user or destination changed meanwhile, or whose signal aborted, changes nothing and returns `cancelled: true`. Another user's keys are removed when the hook mounts and when the user changes; a throttled write that is still pending belongs to its owner and is dropped on a user change. While an offer is open nothing is written (decision 6). |
| `useRovingListbox({ count, generation, onToggle, onExtend, onSelectAll, onActivate, onLoadMore })` | The keys of frontend.md 1.8 on the result list: ↑/↓, Shift+↑/↓ extends, Home/End, PageUp/PageDown (one view, 10 rows when nothing can be measured), Space toggles, Enter previews, Ctrl/Cmd+A selects all loaded hits. PageDown on the last row loads the next page and focuses its first row when it arrives. `focusIndex` focuses at once when the row exists, so a key that cannot move leaves no request behind. Returns `activeIndex`, `listRef`, `onKeyDown`, stable `registerOption`/`onOptionFocus`, `focusIndex`, `focusAfterLoad`. |

### Components (`components/`)

`IFinderBrowser` composes everything; the others are its parts. **It mounts its content with
`key={userId}` itself** (security L2): a new user gets a new search, profile listing, config cache, facet
values and selection, even when the caller forgets the key. Props of the root:

| Prop | Meaning |
| --- | --- |
| `destination` | `{ key, projectId, room }`. `key` names the storage namespace (`project:<id>`, `adminProject:<id>`); `projectId` is sent so hits already in the project come back with `inProject`; `room.remaining` limits ticks. |
| `userId` | The signed-in user's id (storage key). |
| `start` | `{ profile, query, filters, sort }` to open with (S7 edits a saved search through it). A `profile` the listing does not offer falls back to the default. |
| `onReview(entries)` | Shows "Review and add (n)" in the footer. S6c passes it. |
| `onRequestTab(tabId)` | "Upload files instead" asks for `upload`. |
| `onDirtyChange(bool)`, `onCompactChange(bool)` | The dialog's layout callbacks from S6b PR 1. Dirty is "something is selected"; compact is "low screen, or a search has run". |
| `renderUsage(pending)` | A slot for `<ProjectUsageBar pending={n} />`, so the feature imports nothing from `features/projects`. |
| `onKeepSearch()` | Shows "Keep this search" in the results header (S7). |

The parts: `IFinderQueryBar` (search form with a visually hidden `<label>` and `IFinderScopeSelect`; ↓ enters
the list), `IFinderScopeSelect` (text for one profile; lock and "Set by your administrator" when `fixed`;
otherwise a button that opens a filter field and a listbox, "Your default" first, the active option kept in
view, "No profiles match"), `IFinderResultsHeader` (count heading that names the list, sort showing the
server's default, "Select all shown"), `IFinderFilterChips` (chips, Clear all, the note after a profile switch
with "Switch back"), `IFinderFacetPanel` (terms and date groups; tree groups are skipped for S8; says when the
config failed), `IFinderFacetValues` (the full list behind "Show more"), `IFinderResultList` /
`IFinderResultRow` (the listbox, rendered only when there are hits, with a keyboard hint), `SnippetText`
(segments as text, matches in `<mark>`), `FileTypeTile`, `IFinderSelectionBar` / `IFinderSelectionPopover`
(footer, View, Clear and Undo, restore offer), `IFinderStateNotice` (every state of 1.11),
`IFinderPreviewPane` (metadata with the file type, passage chips with `aria-pressed`, Select with
`aria-pressed`, "Show document" opening the lazy `DocumentPreviewModal` in a portal on `document.body`).
`buttonClasses.js` holds the three button looks (primary, secondary, link) so light and dark mode match
everywhere.

**Layout.** At `lg` and wider the facet rail sits left of the results and the preview right of them. Below
`lg` (`(max-width: 1023px)`) the rail folds into "Filters (n)" with its panel right after the results header,
and the preview covers the browser as a layer (`absolute inset-0`) while everything under it is `inert`. The
facet panel is mounted once in either case. The browser root scrolls as one page and the results row keeps
`min-h-48`, so 400 % zoom stays usable.

**Announcements** go through `useAnnounce` only (K15): results, "Showing 21–40 of 143", a failed search or
"Load more", a query iFinder cannot read, a slow search (once), a profile taken away, failed facet values,
and selection changes (tick, clear, undo, remove, restore, Space on an "In project" row). Selection changes
are said 400 ms after the last one.

### i18n

The `ifinderBrowser` tree of frontend.md 1.15 in `shared/i18n/en.json` and `de.json`, without the review,
outcome and project-banner keys (S6c adds those), plus `projects.addItem.tabs.ifinder`, `titleDocuments` and
`toProject`.

- **Keys added beyond the table**, because the screens need them: `results.untitled`, `fileTypes.*`,
  `facets.more`, `facets.date.any/7d/30d/12m`, `selection.restoreUnavailable_one/_other`,
  `selection.restoreFailed`, `selection.removeEntry`, `preview.meta.profile`, `states.integrationAuthTitle/Body`,
  `states.signedOutTitle`, `states.invalidRequest`.
- **Added in the review round:** `results.forQueryInProfile_one/_other`, `results.allInProfile_one/_other`
  (one key per variant of the count line), `results.keyboardHint`, `chips.label`, `scope.noMatch`,
  `facets.valuesFailed`, `facets.failed`, `preview.meta.type`, `states.noResultsBrowse`,
  `states.rateLimitedNow`, `states.unavailableBody_zero`, `states.signedOutBody_zero/_one/_other` (the plain
  `signedOutBody` is gone), `selection.restoreNoRoom_one/_other`, `selection.restored_one/_other`,
  `selection.announceUndone_one/_other`.
- **Removed:** `results.listLabel`, `results.inProfile`, `facets.showMore_one/_other`.
- **Numbers** use i18next's `number` format (`{{count, number}}`): "1,234" in English, "1.234" in German.
  Facet counts outside `t()` use `Intl.NumberFormat(i18n.language)`.
- **Convention:** keys of 1.15 that later slices use (`shortcuts.*`, `selection.nudge`, `selection.addNow`,
  …) stay in the locales although S6b core does not read them yet. Only keys nobody will read are removed.

## How S6c wires it

1. In `AddProjectItemDialog`'s `ifinder` tab, lazy-load `IFinderBrowser` and pass the tab's layout props
   (`onDirtyChange`, `onCompactChange`), `destination` from `destinations/projectDestination.js`, the user id
   from `AuthContext`, `renderUsage={pending => <ProjectUsageBar … pending={pending} />}` and `onReview`.
2. Add the review step behind `onReview`. The entries carry `documentId`, `profile`, `title`, `fileName`,
   `fileType`, `sizeBytes`, `path`.
3. Add "Open in iFinder" (C33) to `IFinderPreviewPane` through `openExternalUrl`, `http(s)` only. The
   security test (`ifinder-browser-security.test.jsx`) forbids links in the folder today: change that test in
   the same PR.

### S6c wiring must

- **Render `<IFinderBrowser key={userId} … />`.** The browser resets itself on a user change as well, but the
  key keeps everything around it (the dialog's state) per user too.
- **Check what only works once the browser is in the dialog**, by hand and in the Playwright suite:
  - screen readers (VoiceOver, NVDA) inside the dialog's `aria-modal` (frontend.md 1.10 risk P2);
  - Escape layers: the profile list, View, the preview, the full document preview and the dialog close one
    at a time, innermost first;
  - the compact dialog header (`onCompactChange`);
  - 1366×768, 390×844 and 400 % zoom;
  - an axe scan of the tab: the result options must pass without an exception (decision 14).
- **Use a `titleDocumentsTo` key** for the dialog title instead of joining `titleDocuments` and `toProject`;
  a joined sentence cannot be ordered per language.
- **Close the screen-reader touch gap of the preview.** The eye in a row is a mouse shortcut and hidden from
  screen readers; a touch screen reader user opens the preview with a double tap and Enter only. The phone
  card layout (frontend.md 1.13) gives the preview a real button; until then the gap stays.
- **Type-ahead** in the result list (typing a title's first letters moves focus) is not built; add it with
  the phone layout or later.

## Decisions taken here

1. **No search on open.** The browser reads profiles and the profile config, then waits for the user; an
   empty submit browses (`q: ''`). Reason: frontend.md 1.3 sends a request per user action only.
2. **A profile switch clears all filters**, not only the ones the new profile lacks, and says "N filters were
   removed when you switched to X." Reason: a facet id can mean something else in another profile, and the
   client cannot check that without the other profile's config. The 1.15 wording "it does not exist in X" was
   changed to match.
3. **Everything but `submit()` searches the submitted query** (review): filter and sort changes, profile
   switches, "Try again", and the restart after an expired cursor send `submittedQuery`, never what is typed
   but not yet submitted. E4 ("Show more") uses it too, so its counts match the list. Reason: ticking a facet
   must not run a half-typed query, and the list, its counts and its header must describe the same search.
4. **"Show more" uses a new key `facets.more`** instead of "Show N more". Reason: the count is unknown before E4
   answers.
5. **Restore skips hits that are already `inProject` without a message.** Reason: they are already where the
   user wants them; counting them as "no longer available" would be wrong.
6. **No storage write while a restore offer is open.** Reason: a tick before answering would overwrite the
   stored selection the offer is about. **Caveat (review):** ticks made while the offer is open are kept in
   memory only until the user answers it (Restore or Discard); a reload before that loses them. This is
   accepted: the offer sits in the footer and is answered with one click.
7. **The usage meter is a slot (`renderUsage`).** Reason: the feature must not import `features/projects`.
8. **`requestId` is part of `browserErrorOf`**, validated as a plain token. Reason: the 5xx support line needs
   it, and a header is not trusted text. The error code on that line follows the same rule.
9. **Error mapping where the plan was open (review):** `FORBIDDEN` is iFinder's upstream 401 (iHub's stored
   iFinder sign-in was refused), so it maps to `integrationAuth` ("Connect your iFinder account first") with
   "Try again". `INTEGRATION_NOT_GRANTED` stays `forbidden` ("Your account may not search iFinder").
   `NOT_FOUND` and any other `VALIDATION_FAILED` → "iFinder could not run this search"; `QUOTA_FILES` → "The
   project takes no more documents"; `IFINDER_FACET_UNAVAILABLE` → unavailable.
10. **File-type tiles have i18n keys** (`fileTypes.*`). Reason: "Mail" and "File" are words, not codes.
11. **S6c owns the `/` and `?` shortcuts, the phone filter sheet and the "Other profile" mark** (review).
    Below `lg` the filters fold into a disclosure ("Filters (n)") until then. The keys `shortcuts.*` and
    `results.otherProfile` already exist. Reason: scope; frontend.md lists them with the dialog integration.
12. **Error text is never `detail` or `message`.** Reason: `message` can hold the request and so the query.
13. **The listbox has `tabIndex={-1}`** (focusable by script only); the roving option is the one Tab stop.
14. **Each result option is named from its whole visible content** (accessibility review SF3): no
    `aria-labelledby` / `aria-describedby` split into title and details. Reason: with the split, the
    accessible name (the title) did not contain the visible text of the option, which axe reports as
    `label-content-name-mismatch`; named from the content, S6c's axe scan stays clean without an exception.
    The cost is a longer name per option, which screen readers read once per row.
15. **Cancel resets the controls to the results on screen** (product owner, 2026-12-04; replaces "Cancel stops
    the request only"). The query field, the submitted query, the filters, the sort and the profile go back to
    the inputs of the last first page that arrived; before any arrived, to the opening state (`start`, and the
    profile the listing chose). The list and the selection stay. Focus goes to the query field after the reset
    is committed, and a reset is announced once ("Search cancelled. The search settings match the results on
    screen again."). A cancelled "Load more" resets nothing; a profile the listing no longer offers is not
    restored; a cancelled "Switch back" brings its note back. Details:
    `2026-12-04 Cancel resets the controls.md`.

## Criterion → test

All suites are in `tests/unit/client/`. Plan = section 5.2 S6b acceptance (core); F2 = frontend.md F2.

| Criterion | Test |
| --- | --- |
| Plan 1 / F2: a filter ticked within 300 ms aborts the first request, one request is sent, a late answer is ignored | `ifinder-browser-search-hook.test.jsx:95` |
| F2: Enter sends exactly one `_search` with `limit: 20, facets: true` and announces "143 results for … in …" | `ifinder-browser-search-hook.test.jsx:55`, `ifinder-browser-browser.test.jsx:118` |
| Plan 2 / F2: PageDown on row 20 of 143 → page 2 with cursor and `facets: false`, focus on row 21, "Showing 21–40 of 143" | `ifinder-browser-browser.test.jsx:139`, `ifinder-browser-listbox.test.jsx:213`, `ifinder-browser-search-hook.test.jsx:163` |
| Plan 3 / F2: an `inProject` hit is `aria-disabled`, checked, "In project" as text (green, icon) | `ifinder-browser-browser.test.jsx:197`, `ifinder-browser-listbox.test.jsx:252` |
| F2: room 2 and 3 ticks → the third is not selectable, "The project takes no more documents" | `ifinder-browser-browser.test.jsx:209`, `ifinder-browser-selection.test.jsx:298`, `ifinder-browser-listbox.test.jsx:267` |
| Plan 4 / F2: a profile change with 2 filters keeps query and selection, clears the filters, tells the user, "Switch back" | `ifinder-browser-browser.test.jsx:248`, `ifinder-browser-search-hook.test.jsx:233` |
| Plan 5 / F2: every error code renders its notice, request id for 5xx (table-driven) | `ifinder-browser-states.test.jsx:139` (all problem fixtures; `ifinder-browser-states.test.jsx:129` checks the table is complete), `ifinder-browser-states.test.jsx:230`, `ifinder-browser-states.test.jsx:238` |
| Plan 6: a selection restored after the access-check window never shows a revoked title; storage never holds a title | `ifinder-browser-selection.test.jsx:388`, `ifinder-browser-selection.test.jsx:76`, `ifinder-browser-selection.test.jsx:105`; `ifinder-browser-browser.test.jsx:326` |
| Plan 7: user B signing in removes A's keys | `ifinder-browser-selection.test.jsx:167`, `auth-ifinder-selection-cleanup.test.jsx:106` |
| Plan 8 / F2: `<img onerror>` in a snippet renders as text; no raw-HTML API in the folder | `ifinder-browser-browser.test.jsx:465`, `ifinder-browser-security.test.jsx:69` |
| F2: one profile as text; `fixed` with lock and "Set by your administrator"; ≥ 2 a listbox with "Your default" first | `ifinder-browser-browser.test.jsx:283`, `ifinder-browser-browser.test.jsx:292`, `ifinder-browser-browser.test.jsx:300` |
| F2: restore offer is a count, nothing selected until Restore, Restore refetches through E3 `documentIds` as the current user | `ifinder-browser-selection.test.jsx:338`, `ifinder-browser-selection.test.jsx:350`; `ifinder-browser-browser.test.jsx:326` |
| C35/C36: 8 h expiry, sign-out and session end clear, blocked and full storage fall back to memory | `ifinder-browser-selection.test.jsx:201`, `ifinder-browser-selection.test.jsx:186`, `auth-ifinder-selection-cleanup.test.jsx:92`, `ifinder-browser-selection.test.jsx:229`, `ifinder-browser-selection.test.jsx:256`, `ifinder-browser-selection.test.jsx:277` |
| Hooks keep only `browserErrorOf(...)`; text chosen by code, never `detail` or `message` | `ifinder-browser-search-hook.test.jsx:204`, `ifinder-browser-security.test.jsx:94`, `ifinder-browser-security.test.jsx:100`, `ifinder-browser-states.test.jsx:139` |
| A denied or untitled entry never shows its document id | `ifinder-browser-security.test.jsx:127`, `ifinder-browser-security.test.jsx:155`; `ifinder-browser-listbox.test.jsx:136`; `ifinder-browser-browser.test.jsx:483` |
| No "Open in iFinder" link (S6c, C33) | `ifinder-browser-security.test.jsx:87`, `ifinder-browser-browser.test.jsx:454` |
| The eye in a row stops propagation; a click in the portalled preview does not reach the row | `ifinder-browser-listbox.test.jsx:224`, `ifinder-browser-browser.test.jsx:408` |
| Preview modal portalled to `document.body`; passage chips `aria-pressed`; heading focused; focus back to the row | `ifinder-browser-browser.test.jsx:408`, `ifinder-browser-browser.test.jsx:443` |
| Listbox: `role=listbox`, `aria-multiselectable`, roving tabindex, Space, Shift+↑/↓, Home/End, PageUp/PageDown, Enter, Ctrl/Cmd+A | `ifinder-browser-listbox.test.jsx:108`–`ifinder-browser-listbox.test.jsx:234` |
| Decision 15: Cancel restores filters, sort, query and profile of the shown list, or the opening state after a cancelled first search; list and selection stay; focus on the query field holding the restored query; one announcement; Load more, a gone profile and "Switch back" | `ifinder-browser-cancel-reset.test.jsx` |
| One announcer (K15): no live region in the folder | `ifinder-browser-security.test.jsx:79`; `live-region-ratchet.test.jsx` unchanged |
| Touch targets `pointer-coarse:min-h-11`, dark mode classes | `ifinder-browser-listbox.test.jsx:148`, `ifinder-browser-states.test.jsx:291`, `ifinder-browser-layout.test.jsx:263` |
| Facet panel (terms, date, Show more with E4, Reset, no tree) | `ifinder-browser-browser.test.jsx:179`, `ifinder-browser-browser.test.jsx:496`, `ifinder-browser-browser.test.jsx:527`, `ifinder-browser-browser.test.jsx:539` |
| i18n: every key in en and de, key maps, the 1.15 table, same placeholders, "Sie" | `ifinder-browser-i18n.test.jsx`; what the texts say: `ifinder-browser-texts.test.jsx` |

## Review findings → test

Each fix has a Given/When/Then test that failed on the code as handed over (commit `9c5bf0d22`) and passes
now. The ids are the reviewers' (i18n 1–12, security L/I, code S/N/B, accessibility B/SF, tester D).

| Finding | Test |
| --- | --- |
| D1 / S1: "Load more" during a filter debounce | `ifinder-browser-races.test.jsx:346` |
| D2: "Load more" while a new first page loads | `ifinder-browser-races.test.jsx:388` |
| D3: PageDown again while page 2 loads | `ifinder-browser-races.test.jsx:412` |
| D4: an answer after unmount | `ifinder-browser-races.test.jsx:430` |
| D5 / L1: a restore that outlives its user or destination | `ifinder-browser-storage-edges.test.jsx:512`, `ifinder-browser-lifecycle.test.jsx:94` |
| D6: a duplicate in the restore answer | `ifinder-browser-storage-edges.test.jsx:571` |
| D7: a key that cannot move leaves a focus request | `ifinder-browser-listbox-edges.test.jsx:374` |
| L2: the previous user's results after a user change | `ifinder-browser-lifecycle.test.jsx:129` |
| L3 / B1 (code): the submitted query everywhere | `ifinder-browser-search-hook.test.jsx:265` |
| L4 / S2: ticks record the profile of the shown hits | `ifinder-browser-search-hook.test.jsx:339`, `ifinder-browser-lifecycle.test.jsx:148` |
| L5: codes named like Object members | `ifinder-browser-error-edges.test.jsx:338` |
| I1: an expired session leaves selection keys | `auth-ifinder-selection-cleanup.test.jsx` |
| I2: no user id → memory only | `ifinder-browser-storage-edges.test.jsx:631` |
| I3: download name of the full preview | `ifinder-browser-lifecycle.test.jsx:251`, `ifinder-browser-browser.test.jsx:408` |
| I4 / N6: code and request id are plain tokens | `ifinder-browser-error-edges.test.jsx:366`, `ifinder-browser-error-edges.test.jsx:229` |
| S3: the follow timer of the preview | `ifinder-browser-lifecycle.test.jsx:223` |
| S4: a start profile that is not listed | `ifinder-browser-lifecycle.test.jsx:168` |
| S5: a pending write and a user change | `ifinder-browser-storage-edges.test.jsx:657` |
| S6 / SF2: View reopening and taking focus | `ifinder-browser-focus.test.jsx:275` |
| S7 / B1 (a11y): failures and waits announced | `ifinder-browser-announcements.test.jsx:107` |
| S8 / SF12: ↓ from the query, keyboard hint | `ifinder-browser-focus.test.jsx:108` |
| S9: a failed or loading profile config | `ifinder-browser-lifecycle.test.jsx:190` |
| S10: a restore beyond the room | `ifinder-browser-storage-edges.test.jsx:694` |
| S11: the size limit in UTF-8 bytes | `ifinder-browser-storage-edges.test.jsx:595` |
| S12 / SF1: the preview below lg | `ifinder-browser-layout.test.jsx:126` |
| N4 / SF13: one facet panel; "Filters (n)" | `ifinder-browser-layout.test.jsx:159` |
| N5: the sort shows the server default | `ifinder-browser-layout.test.jsx:247` |
| N9: month and year presets | `ifinder-browser-filters.test.jsx` |
| N11: the query field takes focus | `ifinder-browser-focus.test.jsx:109` |
| B2: focus paths (one test per path) | `ifinder-browser-focus.test.jsx:138`, `ifinder-browser-focus.test.jsx:168`, `ifinder-browser-focus.test.jsx:197` |
| B3, SF5, SF6, SF9, SF14 / N10: buttons, touch targets, contrast | `ifinder-browser-layout.test.jsx:262` |
| B4: no unnamed listbox before the first search | `ifinder-browser-listbox-edges.test.jsx:116` |
| B5: 400 % zoom | `ifinder-browser-layout.test.jsx:189` |
| SF3: option named from its content | `ifinder-browser-listbox.test.jsx:120` |
| SF4: the file type as text | `ifinder-browser-layout.test.jsx:198` |
| SF7: active profile option in view, "No profiles match" | `ifinder-browser-focus.test.jsx:295` |
| SF8: Select in the preview | `ifinder-browser-layout.test.jsx:220` |
| SF10 / SF11: selection announcements | `ifinder-browser-announcements.test.jsx:169` |
| Nits: real label, webkit cancel, `aria-haspopup`, `aria-setsize`, restore notes cleared | `ifinder-browser-layout.test.jsx:307` |
| i18n 1–3, 5–7, 9 | `ifinder-browser-texts.test.jsx`; 2 and 6 in the browser: `ifinder-browser-announcements.test.jsx:242` |
| i18n 8, 10, 11, 12 (wording, layout, removed keys) | no own test: wording only; the keys are checked by `ifinder-browser-i18n.test.jsx`, the tile width by `ifinder-browser-layout.test.jsx:292` |

Found while writing these tests: Undo announced "0 documents selected", because it read the count before
the restored selection had rendered. The clear token now carries the count (`IFinderBrowser.jsx`,
`handleUndoClear`).

## After the S6a merge: notices of the validation item codes (2026-12-03)

S6a's contract gained two validation item codes (plan 4.4, filter item codes amended after S3a), each with a
fixture: `FACET_KIND_MISMATCH` (`/filters/i/values` or `/filters/i/range`) and `INVALID_SORT` (`/sort`).
Both mean the client is out of step with the profile's config, typically a restored or saved search (S7).
The plan names no UI for them, so these are decisions of this change:

| Item code | Notice (`errorStates.js` `NOTICES`) | Remedy |
| --- | --- | --- |
| `FACET_KIND_MISMATCH` | `filterMismatch`: "A filter does not fit this search profile." and a body | "Remove the filter": `useIFinderSearch.removeSentFilter(mismatchedFilterIndexOf(error))` takes the filter at index i of the refused request out, with every filter of the same facet and shape (`filters.js` `removeFilterLike`), and searches at once. An index that names no filter clears all filters, as a profile switch does. |
| `INVALID_SORT` | `invalidSort`: "This search profile does not offer the chosen sort order." | "Use the default sort": `useIFinderSearch.resetSort()` sends no `sort`, so the server's default applies (relevance for a query, newest first for a browse), and searches at once. |
| `UNSUPPORTED_CHARACTERS` | by pointer: `…/values/j` → `unsupportedValue` ("A filter value contains characters…"); `…/node/j`, E4's own `/node/j` included → `unsupportedFolderLevel` ("A folder name contains characters…"); any other pointer → the generic `invalidRequest` | none: the user removes the chip or picks another folder. |

- **Why a button, not an automatic fix.** The browser recovers on its own only where the user caused the
  change (a profile switch drops the filters and offers "Switch back"). A refused saved search is not such a
  change, so the user sees what was wrong and decides.
- **The facet is not named in the text.** `FACET_NOT_TREE` and `UNKNOWN_FACET` still show the generic
  notice, which names no filter either; the chip that disappears after "Remove the filter" shows which one
  went.
- **No "Try again" and no code line** on these notices: the same request fails the same way, and
  `VALIDATION_FAILED` tells support nothing the text does not.
- **Several items:** the first item with a notice of its own decides (`validationKindOf`); its remedy runs the
  search again, which names the next one.
- **Focus** moves to the query field after a remedy: the notice and its button go with the new search.
- `IFinderStateNotice` takes `onAction(action)`; `NOTICES[kind].action` / `actionKey` name the remedy.
  frontend.md 1.11 and 1.15 list the states and the seven new keys (`states.filterMismatch*`,
  `states.invalidSort*`, `states.unsupportedValue`, `states.unsupportedFolderLevel`), in English and German.

Tests: `ifinder-browser-states.test.jsx` (both fixtures in the table, the notices and their buttons, the
pointer variants of `UNSUPPORTED_CHARACTERS`, `mismatchedFilterIndexOf`), `ifinder-browser-browser.test.jsx`
("a filter or sort the profile does not offer": both remedies end to end over the S6a mock, which answers
both codes on its own), `ifinder-browser-search-hook.test.jsx` (the hook's remedies and the fallback),
`ifinder-browser-filters.test.jsx` (`removeFilterLike`).

## Review of PR 4122 (2026-12-03)

Each fix has a Given/When/Then test that failed on the code before it (commit `928a69fc5`) and passes now.

| Finding | Cause and fix | Test |
| --- | --- | --- |
| "Load more" after a cancelled search sends the cancelled search's inputs with the shown list's cursor; the server answers `INVALID_CURSOR`, and the silent restart replaces the list with the cancelled search | `run('page')` stored its body when the request started, and "Load more" read that body. The hook now keeps two bodies: `ranBodyRef` (the last first page asked for: "Try again", the filter a refused search names) and `shownBodyRef` (set only when a first page arrives: "Load more", and the restart after an expired cursor via `repeat: 'shown'`) | `ifinder-browser-races.test.jsx:312`, `:329`; `:345` guards that "Try again" still repeats the failed search |
| A switch to a revoked profile announces "Your account may not search iFinder." although a usable profile exists, and a later refusal shows the forbidden notice | The config (E2) and the search (E3) refuse the switch as two errors; each starts a profile reload, the second aborts the first, and the aborted reload resolves with `null`, which read as "no usable profile" and set `scopeLost`. Only a profile switch by the user cleared it. `IFinderBrowser` now numbers its reloads (`scopeReloadRef`) and acts only on the latest, and a reload that finds a usable profile clears `scopeLost` | `ifinder-browser-lifecycle.test.jsx:237` (the superseded reload), `:262` (`scopeLost` cleared) |

**What the screen shows after Cancel.** Superseded on 2026-12-04 (decision 15). This review left Cancel
stopping the request and nothing else, so after a cancelled facet tick the chip and the ticked facet showed a
filter the list did not have. The product owner decided that Cancel resets: the controls go back to the
results on screen. See `2026-12-04 Cancel resets the controls.md`.

## After the S6a merge with S3b: unselectable hits and the restore body (2026-12-03)

S6a now carries S3b's contract. Three things reach the browser:

| What S3b changed | What the browser does now | Test (`tests/unit/client/`) |
| --- | --- | --- |
| `normalizeHit` sets `selectable` on every hit. `false` means the document id breaks the one document id rule (iFinder's Indexing API, Confluence Data Center), so the server refuses it in a restore and in a project add. | The row stays visible and `aria-disabled`, unchecked, with a dimmed dashed checkbox and "This document cannot be added to a project." (`results.notSelectable`, en and de) as text inside the option, so the reason is part of the option's name, as for "In project" and "no room". Click and Space announce the reason and change nothing; Shift+↑/↓, Shift+click ranges, "Select all shown" and Ctrl/Cmd+A skip it; "Select all shown" is offered only while one shown hit can be selected; the counts and the "Selected n of m" note leave it out. In the preview pane Select is disabled and described by the reason. `useSelection` refuses it too (`toggle` → `'unselectable'`, `addMany` skips it), and a restore answer that marks a hit `selectable: false` does not select it (it counts as no longer available). | `ifinder-browser-unselectable.test.jsx` (click, Space, Shift+↑, Shift+click range around and onto it, "Select all shown", Ctrl+A with room 5, preview, axe on the list, the restore answer) |
| `NOT_WITH_DOCUMENT_IDS` (new item code): a restore with a `q` with text, `filters`, a `sort` or a `cursor` is refused. | No text of its own: the client never sends such a restore, so the generic `invalidRequest` notice stands in (`validationKindOf` falls back to it for every item code without a notice). | `ifinder-browser-states.test.jsx` (the fixture `validation-not-with-document-ids` in the table) |
| Restores are refused, not ignored, when they carry more than ids. | `acceptRestore` sends exactly `{ profileId, q: '', documentIds, facets: false, projectId, lang }` (`facets: false` is new; the server ignores `facets` on a restore, so this only says what the client wants). | `ifinder-browser-unselectable.test.jsx` ("a restore sends what the server takes for a restore") |

**Where the rule lives.** `canSelectHit` in `hooks/useSelection.js` is the one place that says whether a hit
may be ticked (not `inProject`, not `selectable: false`); `IFinderBrowser` filters with it and
`disabledReasonOf` returns `'notSelectable'` for the row and the preview. The client never checks the id
itself: the server decides `selectable`.

**Shift+click that ends on an unselectable hit** does nothing but announce the reason, as one that ends on an
"In project" hit already did. A range whose ends can be selected skips the unselectable hits inside it.

## Not done, and why

- **Review step, add, outcome, project banner, "Open in iFinder", wiring into the dialog:** S6c (see "S6c
  wiring must").
- **Folder tree facet:** S8. `IFinderFacetPanel` skips `kind: 'tree'`.
- **`/` and `?` keyboard shortcuts, the phone filter sheet, the "Other profile" mark, type-ahead:** S6c
  (decision 11); the keys `shortcuts.*` and `results.otherProfile` exist for when they come.
- **A restored hit that E3 returns without access (`access !== 'granted'`) is not counted as unavailable.**
  The tester asked for it as a defensive check. S6a's `normalizeHit` blanks such a hit without keeping a
  mark, so the browser cannot tell it apart; detecting it needs a change to S6a's contract, which this PR may
  not make. E3 does not return such hits for `documentIds` today (plan 4.5), so nothing is shown wrongly.
- **Request id from the server:** S1b sends `X-Request-Id`; the client is ready.

## How to run the tests

```bash
npx jest --config tests/config/jest.config.js tests/unit/client/ifinder-browser- \
  tests/unit/client/auth-ifinder-selection-cleanup.test.jsx
npx jest --config tests/config/jest.config.js tests/unit/client/add-item-dialog-tabs.test.jsx \
  tests/unit/client/document-preview-escape.test.jsx
npm run test:unit
```

The suites mock `useAnnounce` (its real timing spaces messages 1.5 s apart) and `Icon` (it loads
`runtimeBasePath`, which uses `import.meta`). The API is the shared S6a mock
(`helpers/ifinderBrowserApiMock.js`): `__control.rejectNext`, `resolveNext`, `hangNext`, `deferNext`.
`useMediaQuery` is false in jsdom, so the suites see the wide layout; `ifinder-browser-layout.test.jsx` mocks
`window.matchMedia` for the narrow one. `ifinder-browser-texts.test.jsx` uses a real i18next instance; the
others use `helpers/i18nMock.js`, which knows `_zero`, `_one`, `_other` and the `number` format.

**Chunk size:** the browser is not imported anywhere yet, so its lazy chunk was measured with a scratch Vite
build (not committed) whose entry imports React, i18next, `Icon`, the overlay stack, the announcer and the API
client statically and `IFinderBrowser` dynamically. Result after the review fixes: `IFinderBrowser` chunk
82.41 kB, **24.14 kB gzip** (limit 45 kB). `DocumentPreviewModal` stays its own chunk.
