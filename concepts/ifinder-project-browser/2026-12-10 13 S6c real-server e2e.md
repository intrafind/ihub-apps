# S6c real-server e2e: the iFinder browser against the real server

**Date:** 2026-12-10
**Slice:** the real-server tier of S6c ([implementation plan](2026-12-02%2007%20Implementation%20plan.md)
5.2 S6c; controls C29 "names from iFinder", the CSRF row of 8.1) and S5 (E5, E6). Test-only.
**Branch:** `feat/ifinder-browser-e2e`, based on `feat/ifinder-browser-s6c`.

Until this branch, every browser test of the iFinder browser faked the batch add (E5) with
`page.route` (`tests/e2e/ifinder-browser.spec.js`, the axe scans). This suite runs the browser
against the real iHub server, which talks over HTTP to an iFinder stand-in. Nothing in the browser
is mocked. This page says what the suite proves, how it is built, which decisions it took, and how
to continue. Read it before you change a file listed here.

## How to run

```bash
# Node 26 (see .nvmrc)
(cd client && NODE_ENV=production npm run build)   # the stack serves the production build
npm run test:e2e:ifinder                            # both deployments, about 45 s
npm run test:e2e:ifinder -- --project=root          # only at /
npm run test:e2e:ifinder -- -g "admin"              # one test

# The guards of the suite and of the CI gating (no browser, no server):
node --test server/tests/e2e-ifinder-suite.test.js server/tests/ci-changed-areas.test.js
```

In a container where the browser that `@playwright/test` expects is not installed, name the one
that is: `PW_CHROMIUM_PATH=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome`. Do not run
`playwright install`.

Outside CI, Playwright reuses a stack that is already running. While you work on the specs only,
start it once by hand (`node tests/config/ifinder-e2e-server.mjs`, Ctrl+C to stop) and run the
specs again and again; every test resets the stand-in first. Restart it after a change to the
harness or a new client build.

## Where the code is

| What | File |
| --- | --- |
| Ports, users, the documents the specs use | `tests/config/ifinder-e2e-scenario.mjs` |
| The stand-in's index: the contract corpus, one document restricted to Ada and the admin, `facetEntries` for the folder call, `mediaType` in the field catalog for "+ Add filter" | `tests/config/ifinder-e2e-corpus.mjs` (on `server/tests/helpers/ifinderSearchCorpus.js`) |
| The stack: contents, stand-in, server, proxy, control port | `tests/config/ifinder-e2e-server.mjs` |
| Playwright config, projects `root` and `subpath` | `tests/config/playwright.ifinder.config.js` |
| The specs | `tests/e2e-ifinder/ifinder-browser-real.spec.js` |
| Sign-in, projects through the API, the stand-in's control, the UI steps | `tests/e2e-ifinder/helpers/ifinderHarness.js` |
| The iFinder stand-in (reused, not changed) | `server/tests/golden/surfaces/ifinderStandIn.js` |
| The walkthrough: screens and the how-to video | `tests/e2e-ifinder/walkthrough.spec.js` |
| Its config (project `walkthrough`) and tools (overlay, directors, manifest, chapters) | `tests/config/playwright.ifinder-walkthrough.config.js`, `tests/e2e-ifinder/helpers/walkthroughKit.js` |
| Guard: no interception, the index, the folder counts, unique titles, the walkthrough on its own | `server/tests/e2e-ifinder-suite.test.js` |
| CI: the area `ifinder` and its paths | `scripts/ci-changed-areas.js` (`IFINDER_BROWSER_PATHS`), `.github/workflows/changed-areas.yml` |
| CI: the job "iFinder browser (real server)" | `.github/workflows/e2e.yml` (`ifinder-browser`) |
| Developer docs | `docs/developer-onboarding.md`, "iFinder Browser End-to-End Suite (Real Server)" |

## How the stack is built

1. A fresh `contents-e2e-ifinder/`, seeded like every e2e run (`e2e-contents.mjs`). On top: the
   features `projects` and `userProjects`; `platform.projects.limits.maxFiles: 6`; local sign-in
   without a lockout; the users `ifinder-ada` and `ifinder-bob` (group `users`, which grants
   iFinder); the iFinder installation in `integrations.json` (id `ifinder`, default profile
   `contracts`, `jwtSubjectField: email`).
2. A key pair. The server gets the private half as `IFINDER_PRIVATE_KEY` and signs every iFinder
   call with it, as in production. The stand-in checks each token with the public half and records
   the claims.
3. The stand-in of the golden tests, unchanged, on a free loopback port. It answers each caller by
   the token's `sub` (the e-mail address): a document with `readers` is found only by those
   readers. The index is the contract corpus of the server tests (143 hits for `rahmenvertrag`,
   page 1 is `tests/fixtures/ifinder-browser/search-page1.json`), with one change: `ADA_ONLY`
   (page 1, row 9, "Wiki: Ablauf Vertragsprüfung") may be read by Ada and the admin only.
4. The server in production mode, serving `client/dist` from a temporary app root (as
   `subpath-server.mjs` does). `IFINDER_API_URL` is set to the stand-in, so a developer's `.env`
   cannot point the suite elsewhere; every other `IFINDER_*` variable is removed.
5. Two public ports serve two deployments of that server. Port 5601 (`E2E_IFINDER_PUBLIC_PORT`)
   passes `/…` on as it is: the project `root`. Port 5602 (`E2E_IFINDER_SUBPATH_PORT`) serves
   `/ihub/…` with the prefix stripped and `X-Forwarded-Prefix: /ihub` set, as a reverse proxy does,
   and answers every other path with 404: the project `subpath`, whose `baseURL` it is. A port of
   its own matters because the session cookie has path `/`: on a shared port, a request from the
   `/ihub` page that drops the prefix would reach the root deployment and still succeed.
6. A control port (8997): `GET /__ifinder/requests`, `POST /__ifinder/documents`
   (`{ documentId, title?, readers? }`), `POST /__ifinder/reset`.

## Scenario → test

All tests are in `tests/e2e-ifinder/ifinder-browser-real.spec.js` and run in both projects.

| # | Scenario | Test (shortened) | What it asserts |
| --- | --- | --- | --- |
| 1 | Three documents through the full UI flow; names from iFinder; Undo | "adds three documents under the names iFinder gives them …" | The page sends ids and profiles only (C29). One document is renamed in iFinder after the user saw it; the server stores the new name. Answer 201, `added` = the three. Banner "3 documents added from iFinder", three "New" rows, each row shows the stored name. The existence check reached iFinder as Ada (`sub`), signed with the installation's key, in profile `contracts`. Undo leaves the project empty. |
| 2 | Partial add for lack of room; "Retry failed" | "a project that fills up meanwhile …" | The project holds 3 of 6 when the dialog opens, so the review lets all three through; another add takes one place meanwhile. Answer: 2 added, 1 skipped `QUOTA_FILES`. Heading "2 of 3 added. 1 could not be added." has focus; the row names the document with "The project is full.". "Retry failed (1)" sends exactly that one; the server refuses it with 413 `QUOTA_FILES`, and the review shows "The project takes no more documents" above the outcome. The project holds 6, the failed one not among them. "Done" closes with the banner for 2. |
| 3a | A document the adder may no longer read | "a document the adder may no longer read …" | Ada selects three; iFinder then gives the third to Bob only. Answer: 2 added, `skipped: [{ documentId, code: NOT_FOUND }]`; the answer contains neither its title nor its file name, and nor does the stored project. The outcome says "This document no longer exists in iFinder."; "Remove failed from selection" closes with the banner for 2. |
| 3b | A document only another user may read | "a document only another user may read …" | Bob's browser shows 142 results, not 143, and not `ADA_ONLY`. A forged batch that names it adds only the readable one and skips it `NOT_FOUND`, without its title or file name. Every search reached iFinder as Bob; Ada's search still finds 143. |
| 4 | A document already in the project | "a document already in the project …" | A document added before the search is marked "In project" and is `aria-disabled`. Of three selected, one is added meanwhile: answer `alreadyMember` = that one, `added` = the other two. Banner counts 2, two "New" rows, the member's row is not "New". Undo removes the two; the earlier member and the one added meanwhile stay. |
| 5 | Admin adds through the admin project editor (E6) | "the admin adds through the admin project editor (E6) …" | Admin project created through the admin API; "Add item" → iFinder tab → two documents → E6 at `/api/admin/projects/{id}/items` answers 201. Stored names are iFinder's titles; the existence check reached iFinder as the admin. |
| 6 | Cross-origin POST to E5 | "a batch add from another origin or a plain form is refused …" | `Origin: https://evil.example` → 403 `FORBIDDEN` (`application/problem+json`); no `Origin` but `Sec-Fetch-Site: cross-site` → 403; a form post with nested keys → 415 `JSON_REQUIRED`; E3 from another origin → 403. Nothing was added and iFinder was never asked. |
| 7 | Browse by folder (S8) | "browses folders: the Folder group lists the folders iFinder answers, → opens two levels, Enter chooses a subfolder …" | A browse without a query shows 143 documents. The Folder group is first and closed; opened, it lists SharePoint (99), Fileshare (33), Exchange (11) at level 1, each with `aria-expanded="false"`, described "Counts include subfolders". → on SharePoint opens it (Einkauf 61, Vertrieb 38) and focus moves to Einkauf; → again opens Einkauf (Archiv 45, Verträge 9, Lieferantenbewertung 3, Planung 3, Organisation 1, level 3). iFinder got one `getfacetentries` call per level, in order: `sPath` empty, `SharePoint`, `SharePoint␟Einkauf` (U+001F), each as Ada and signed with the installation's key. → on Organisation gets an empty answer: it loses `aria-expanded` and its chevron, focus stays. ↓ from Archiv to Verträge, Enter: selected, chip "In: SharePoint › Einkauf › Verträge", "9 documents in Verträge", sort "Newest first", the search to iFinder carries `(navigationTree:"SharePoint␟Einkauf␟Verträge")`. "hosting" inside it: 3 results, the chip stays. |

## Screens and the how-to video (walkthrough)

The walkthrough plays one user journey on the same stack and writes what testers, stakeholders and
end users look at: clean screenshots, and a captioned video that shows how to add iFinder documents
to a project. It is a spec like the others: every step also checks what it shows, and nothing in the
browser is mocked or intercepted.

```bash
# Node 26 (see .nvmrc)
(cd client && NODE_ENV=production npm run build)
npm run test:e2e:ifinder:walkthrough          # about 5 minutes; screens, then the four clips
npm run test:e2e:ifinder:walkthrough -- -g screens   # only the screens (about 40 s)
```

The output lands in `tests/e2e-ifinder/walkthrough-output/` (gitignored; a run starts by removing
the screens and video of the run before):

| Output | What it is |
| --- | --- |
| `screens/NN-slug.png` | Clean screens: no caption or ring, `deviceScaleFactor: 2`, the viewport as the user sees it. |
| `manifest.json` | One entry per screen: `file`, `step`, `title`, `description` (one sentence), `viewport` (with the scale), `theme`, `language`. |
| `video/ifinder-browser-walkthrough.webm` / `.mp4` | Steps 1–8 at 1440×900, about 65 s, with a caption bar ("3 · Search iFinder from the project"), a ring around the element about to be clicked, typing key by key, and a pause per step. |
| `video/ifinder-browser-undo.webm` / `.mp4` | A short clip (about 15 s): two documents added quickly, then Undo (steps 9a–9c). |
| `video/ifinder-browser-saved-search.webm` / `.mp4` | A clip of its own (about 65 s): keep a search with a filter, find its row, "Edit search", narrow it, rename it and save (steps 12–15). Separate from the main video, which stays about a minute. |
| `video/ifinder-browser-folders.webm` / `.mp4` | A short clip (about 45 s): browse without a query, open the Folder group, open SharePoint and Einkauf inside it, choose Verträge, search inside it (steps 16–19). |
| `video/chapters.json` | Per clip: its files, its length, and the start second and caption of each step. |
| `test-results/` | Playwright's own output; a trace when a step fails. |

The `.mp4` (H.264, `yuv420p`, `+faststart`) is written only when `ffmpeg` is on the PATH; the
`.webm` always. In CI the job "iFinder browser (real server)" runs the walkthrough after the suite
and uploads the whole folder as the artifact `ifinder-browser-walkthrough` (14 days), also when a
step failed.

How it is built:

- **One journey, two directors.** `addFromIFinder()` holds steps 1–8 once. `ScreensDirector` plays
  them for screenshots; `VideoDirector` plays them for the recording, with the overlay, the pacing and
  the chapter times. A step that a director does not need (a screenshot in the video, a ring in a
  screen) does nothing there.
- **The overlay exists only in the recorded context.** It is injected with `addInitScript` into the
  video's browser context, is `aria-hidden` and ignores the pointer. A screenshot first checks that
  the page has no overlay and fails otherwise.
- **Each tester state is a test of its own**, so the stand-in is reset before it: the "no longer
  readable" state takes a document away from Ada, which the next state needs again.
- **The recording starts with the page**, so the bid is seeded and Ada signed in through the
  context's API client before the page exists; the video opens on the project, and the chapter times
  count from the page's creation.

- **The kept search is one journey, played twice.** `keepAndEditSearch()` holds steps 12–15 for
  the screens and the clip. It seeds the bid (3 of 6 items), so the search is kept with "uses the
  best 3": a kept search counts as its best N (D-4), and the default 20 would not fit (the clip
  shows the warning before Ada picks 3).

The screens, by step (11 holds the states testers ask for):

| Screen | Step | Shows |
| --- | --- | --- |
| `01-project-page` | 1 | The bid "Bid: City of Freiburg, IT services 2027" with two uploaded files and one iFinder document; the meter "Project limits" at "3 of 6 items · 212 B of 500 MB". |
| `02-choose-search-profile` | 2 | "Add documents" → iFinder, the profile menu open (default "Verträge (SharePoint)" and two more). |
| `03-search-results` | 3 | 143 results for "rahmenvertrag" as cards (title, folder icon and path under it, snippet with a bar on its left, author, date, size), the filters with counts, the meter below; the paging ("Showing 1–20 of 143", "Load 20 more") sits at the end of the list. |
| `04-filter-applied` | 4 | File type "PDF": 64 results, the filter as a chip. |
| `05-selection` | 5 | Three PDFs selected; the bid's document says "In project"; the meter "3 + 3 of 6 items · 212 B of 500 MB", the three hatched, "No room left after these"; rows that no longer fit say "The project takes no more documents". |
| `06-review` | 6 | The review: the three under their profile, the meter "3 + 3 of 6 items" and "No room left after these". |
| `07-added-banner` | 7 | "3 documents added from iFinder · Undo · Show"; the meter red at "6 of 6 items", "Item limit reached"; "Add documents" disabled. |
| `08-show-new-documents` | 8 | After "Show": the first new row, marked "New"; the meter red, "Item limit reached". |
| `09-undo` | 9 | After "Undo": the three documents from before. |
| `10-phone-filter-sheet` | 10 | 390 px: the filters as a bottom sheet, "PDF" ticked; since S13 every terms group and the Folder group carry the exclude toggle (funnel with a slash) at the right of their header row, next to the chevron. |
| `11-phone-selection` | 10 | 390 px: three selected; the footer has two rows: the meter "3 + 3 of 6 items" with "No room left after these", then "3 selected", the ⋮ disclosure "More actions for the selection" (View, Clear, Add now) and "Review and add (3)". |
| `12-partial-add-project-full` | 11 | "2 of 3 added": a colleague took the last place during the review; the row says "The project is full.". The outcome view has no meter. |
| `13-document-no-longer-readable` | 11 | "2 of 3 added": iFinder took Ada's right to read one document during the review. |
| `14-admin-editor-review` | 11 | The admin project editor (Admin > Projects): the same review for two documents; the meter "0 + 2 of 6 items · 0 B of 500 MB", no status line. |
| `15-admin-editor-added` | 11 | The managed project's items after the add, under their iFinder titles. |
| `16-review-dark-mode` | 11 | The review step in dark mode; the meter's hatching and "No room left after these" stay readable. |
| `17-review-german` | 11 | The review step in German: "Projektlimits", "3 + 3 von 6 Elementen", "Danach ist kein Platz mehr frei". |
| `18-keep-search-review` | 12 | "Keep this search" for "rahmenvertrag" with "PDF": 64 match now, the top 5, the best 3 (counts as 3 items, meter "3 + 3 of 6 items", "No room left after these"), the name "PDF in Verträge (SharePoint)". |
| `19-kept-search-row` | 13 | The project's documents: the search as one row "iFinder search", "Linked", with the "Edit search" action (magnifier); the meter red at "6 of 6 items", "Item limit reached". |
| `20-edit-search-restored` | 14 | "Edit search in Bid: …": the query, the "PDF" filter ticked and its 64 results, restored; the footer meter counts the edited search as replaced: "3 + 3 of 6 items", "No room left after these"; the rows say "The project takes no more documents". |
| `21-edit-search-review` | 15 | "Edit this search": filters "PDF" and "SharePoint Einkauf", 50 match, still the best 3, the name changed by hand; the meter "3 + 3 of 6 items" and "No room left after these", since saving replaces the search's 3 items. |
| `22-edited-search-row` | 15 | The same row with the new name; still four rows and "6 of 6 items" ("Search saved." is announced to screen readers only). |
| `23-folder-tree` | 16 | A browse of all 143 documents, newest first; the Folder group, first among the filters, open with SharePoint (99), Fileshare (33), Exchange (11) and "Counts include subfolders". |
| `24-subfolders-open` | 17 | SharePoint and Einkauf open: Einkauf (61), Vertrieb (38) under SharePoint; Archiv (45), Verträge (9), Lieferantenbewertung (3), Planung (3), Organisation (1) under Einkauf, each level indented. |
| `25-subfolder-chosen` | 18 | "Verträge" chosen: "9 documents in Verträge", newest first, the chip "In: SharePoint › Einkauf › Verträge". |
| `26-search-in-folder` | 19 | "hosting" inside Verträge: 3 results by relevance, the chip still on, the folder counts following the query. |
| `27-phone-folder-tree` | 16 | 390 px: the Folder group first in the filter sheet, SharePoint open with Einkauf and Vertrieb indented under it. |
| `28-filter-group-excluded` | 20 | S13: File type with "PDF" ticked, the exclude toggle in its header pressed (red, beside the chevron): 79 of 143 results remain, the heading shows the badge "not", PDF stays ticked on top of its group but struck through and without a count (iFinder no longer counts it), the chip reads "File type: not PDF". |
| `29-add-filter-popup` | 21 | S14: "+ Add filter" open below the profile's groups, "med" typed: one field left, "Media type" (the administrator's iFinder label) over its id `mediaType.keyword`; the popup is as wide as the filter column. |
| `30-added-group-value-ticked` | 21 | S14: the added group "Media type" with "application/pdf" ticked: 63 of 143 results, the chip "Media type: application/pdf"; its header row holds the chevron, the exclude toggle of any group and, last, the remove button ✕. |
| `31-added-group-removed` | 21 | S14: "Remove filter Media type" pressed: the group and its chip are gone, all 143 results are back, focus is on "+ Add filter". |
| `32-folder-group-excluded` | 22 | S13: a browse with "Verträge" chosen and the exclude toggle in the Folder group's header pressed: "134 documents outside Verträge", the heading shows "not", Verträge stays chosen but struck through (the tree's counts leave its own filter out, so it still shows 9), the chip "Not in: SharePoint › Einkauf › Verträge". |

What the journey does not show, because the UI does not offer it: selecting the document that is
already in the project (its row is disabled and says "In project"; the review's "already in the
project" note appears only when a document is added elsewhere during the review), and a review
grouped under more than one profile (the journey stays in one profile, so the review has one group).

What the kept-search journey does not show, and why: a second file type in the edit (once "PDF" is
ticked, the stand-in's file type filter lists only the values of the documents found, so it is
narrowed by a source instead); a visible confirmation after "Keep this search" or "Save search"
(the browser announces it to screen readers only, and the page banner is for documents only, S7
decision); and the name following the filters on an edit (the review offers the stored name, so
Ada renames the search by hand).

**Folders (S8).** `suiteCorpus()` sets `facetEntries: {}`, so the stand-in answers iFinder's folder
call (`action=getfacetentries`); without it E4 was `502 IFINDER_FACET_UNAVAILABLE` and the browser
hid the Folder group. The index's folders: SharePoint (99) › Einkauf (61) › Archiv (45), Verträge
(9) › 2025 (4), …; Vertrieb (38); Fileshare (33); Exchange (11). iFinder does not say whether a
folder has subfolders, so every folder offers → until its answer comes back empty (Organisation,
1 document, is such a leaf). The levels and counts the specs use are `FOLDER` in
`tests/config/ifinder-e2e-scenario.mjs`; the guard test checks them against the index. The
walkthrough opens folders by their chevrons (a click on the name chooses the folder), the
real-server test by keyboard.

**Added filters (S14).** `suiteCorpus()` adds `mediaType` to the field catalog and gives it a
label in the configuration's `translations` block ("Media type", "Medientyp"). So "+ Add filter"
offers a field with values: every document has a media type (63 of 143 are `application/pdf`).
The catalog's `languages` is offered too, but no document holds it, so its group stays empty.
Without these two changes the walkthrough of step 21 would have no field worth ticking.

A local container whose Playwright ffmpeg is not the version this Playwright expects cannot record
("Executable doesn't exist at …/ffmpeg-1013/ffmpeg-linux"). Point `PLAYWRIGHT_BROWSERS_PATH` at a
folder that links the installed browsers and holds `ffmpeg-1013/ffmpeg-linux` → a system ffmpeg
with `libvpx-vp9`; CI is not affected (`playwright install chromium` installs the matching one).

## Results of the run with the polish fixes (2026-12-13)

Run after merging `feat/ifinder-browser-polish` at 279ba29a28, which answers the notes of the run
below: the paging ("Showing…", "Load 20 more", "Selection is kept…") moved to the end of the
scrolling list, the cards are tighter, the phone footer has two rows with View, Clear and Add now
behind a ⋮ disclosure ("More actions for the selection") below 640 px, and editing a kept search
counts the search as replaced.

- No assertion had to change. No spec clicks View, Clear or Add now, or "Load 20 more", and none
  checks the meter's colour on screens 20 and 21.
- Descriptions changed for 03 (the paging at the end of the list), 11 (the two-row footer with ⋮),
  20 and 21 (the meter at "3 + 3 of 6 items" with "No room left after these", no longer red).
- `npm run test:e2e:ifinder:walkthrough` with `CI=1`: `13 passed (4.6m)`; 27 screens, four clips:
  the main clip 64.3 s, the Undo clip 15.4 s, the kept-search clip 59.9 s, the folders clip 41.8 s
  (5.5 MB `.mp4`, 25 MB `.webm` in all); the chapters move by less than a second.
- `npm run test:e2e:ifinder` with `CI=1`: `16 passed (43.3s)`.
- `server/tests/e2e-ifinder-suite.test.js`: 7 of 7.
- Seen in the screens:
  - On the desktop about 4.5 cards fit above the fold (03); on 05 two of the three selected rows
    are in view.
  - At 390 px (11) the footer is two rows under the meter, and the list shows about one and a half
    cards: the search box, "Filters (1)", "Select all shown", "Keep this search" and the filter
    chip take the upper half of the screen.
  - On "Edit search" (20) the footer still shows the selection bar for single documents ("0
    selected", "Review and add (0)"), and the rows say "The project takes no more documents". The
    text is right, since the edited search fills the room, but an edit of a search may not need the
    selection bar at all.
  - Dark mode (16) and German (17) read well.

## Results of the run with the search-screen polish (2026-12-12)

Run after merging `feat/ifinder-browser-polish` at 892cf9ba1d: one meter "Project limits" in place of
the two bars ("3 + 3 of 6 items · 212 B of 500 MB", with the status line "No room left after these"
or "Item limit reached"), and the results as cards.

- No assertion of the e2e specs had to change. None of them checked the old "Items" and "Storage"
  bars or a `progressbar` role; `resultRow()` and the row texts ("In project", "The project takes
  no more documents", "The project is full.") still match. The polish branch itself changed step
  6 of the walkthrough to "3 + 3 of 6 items" and the German text to "3 + 3 von 6 Elementen".
- Only screen descriptions changed (01, 03, 07, 08, 11, 12, 14, 17, 18, 19, 20, 21, 22): they now
  quote the meter's text and status line and describe the cards. The file names stay 01–27.
- `npm run test:e2e:ifinder:walkthrough` with `CI=1`: `13 passed (4.6m)`; 27 screens, four clips:
  the main clip 64.4 s, the Undo clip 14.8 s, the kept-search clip 60.0 s, the folders clip 41.4 s
  (5.3 MB `.mp4`, 25 MB `.webm` in all). The chapters stay in the same order and move by about a
  second at most (folders: 16 at 1.0 s, 17 at 13.1 s, 18 at 22.2 s, 19 at 30.3 s).
- `npm run test:e2e:ifinder` with `CI=1`: `16 passed (53.5s)`.
- `server/tests/e2e-ifinder-suite.test.js`: 7 of 7.
- Seen in the screens:
  - On the desktop, about 3 to 3.5 cards fit above the fold, fewer rows than before. On screen 05
    only one of the three selected rows is in view.
  - At 390 px (screen 11) the footer takes most of the height: paging, the meter with its status
    line, the selection bar and "Review and add (3)" on a row of its own. About one card is left in
    view, and the top card is cut under the sticky header.
  - On the edit of a kept search (screens 20 and 21) the meter is red with "Item limit reached",
    although saving only replaces the search's own 3 items and fits.
  - Dark mode (16) and German (17) read well.

## Results of the run with the folders (2026-12-12)

Run after the S8 tree fix (every folder offers → unless `hasChildren` is `false`; an empty answer
makes it a leaf), merged from `feat/ifinder-browser-s8` at 53db98b265.

- `npm run test:e2e:ifinder:walkthrough` with `CI=1`: `13 passed (5.0m)`; 27 screens, four clips:
  the main clip 65.2 s, the Undo clip 15.8 s, the kept-search clip 60.7 s, the folders clip 44.9 s
  (1.3 MB `.mp4`, 6.9 MB `.webm`; chapters 16 at 1.8 s, 17 at 14.2 s, 18 at 23.5 s, 19 at 31.7 s).
- `npm run test:e2e:ifinder` with `CI=1`: `16 passed (54.1s)`, 8 tests × 2 projects; the folder
  test passes in `root` and `subpath`.
- `server/tests/e2e-ifinder-suite.test.js`: 7 of 7.
- Screens 01–22 with the Folder group first and closed in the filter panel (desktop and the phone
  sheet): nothing looks wrong; the group takes one row above "Source".
- Seen in the new screens, none of it a failure: a folder offers → until it is opened, so a leaf
  such as Organisation shows a chevron that goes away once its empty answer is in; the header
  "9 documents in Verträge" names the folder, and the profile is "Verträge (SharePoint)" as well, so
  the two read alike; the rows' paths show the last three levels ("Einkauf › Verträge › 2025"),
  the chip the whole path; with a folder chosen the tree keeps the counts of the other folders (as
  the other groups do for their own filter).

## Results of the run with the kept search (2026-12-12)

- `npm run test:e2e:ifinder:walkthrough` with `CI=1`: `10 passed (4.1m)`; 22 screens, the main
  clip 65.8 s, the Undo clip 16.0 s, the kept-search clip 63.9 s (1.9 MB `.mp4`, 8.8 MB `.webm`).
- `npm run test:e2e:ifinder` with `CI=1`: `14 passed (55.2s)`.
- The kept search runs against the real server and the stand-in unchanged: keeping, listing,
  restoring and saving the `ifinder-query` item need no change to the stand-in.

## Results of the last run (2026-12-10)

- `npm run test:e2e:ifinder` with `CI=1` (a fresh stack): `14 passed (43.0s)`, 7 tests × 2 projects
  (`root` on port 5601, `subpath` on its own port 5602); 44 s in all, client build not included, on
  4 cores. The walkthrough is not among them.
- `npm run test:e2e:ifinder:walkthrough` with `CI=1`: `8 passed (2.5m)`; 17 screens, the main clip
  67.5 s (2.0 MB `.mp4`, 9.7 MB `.webm`), the Undo clip 17.4 s (0.8 MB `.mp4`, 2.7 MB `.webm`).
- `server/tests/e2e-ifinder-suite.test.js`: 6 of 6; `server/tests/ci-changed-areas.test.js`: 14 of
  14.
- No product bug was found: every scenario behaved as S5 and S6c specify, also with the `/ihub`
  deployment on a port that answers nothing outside the prefix.

## Decisions taken

1. **One production server for both deployments, one port per deployment.** The proxies serve `/`
   and `/ihub` from one server, and the Playwright projects `root` and `subpath` share it. The
   subpath deployment has a port of its own that 404s everything outside `/ihub`, so a request that
   drops the prefix fails there (a shared port let it through to the root deployment, review of
   #4199). This is cheaper than two
   stacks and needs the client build that the subpath suite needs anyway. The price: the root is
   tested on the production build, not the dev server. The mocked spec still runs on the dev server.
2. **The golden stand-in is reused unchanged.** It already serves real HTTP, checks the signature
   and filters by `sub`. The suite changes the index it answers from (a fresh copy per reset), not
   the stand-in.
3. **The specs pick result rows by title, not by position.** Bob sees one result less, so positions
   shift between users. The guard test checks that each title the specs use names one row on
   page 1. Row 0's title is part of row 1's; the specs take the first match for it.
4. **Scenario 2 fills the project during the review.** The review step checks the room on the
   client ("Only N more fit"), so a server-side `QUOTA_FILES` can only happen when the project fills
   up after the dialog opened. The specs add the extra document through E5 meanwhile, as a second
   tab or member would.
5. **Scenario 3 is tested twice.** The UI flow can only reach a document the adder cannot read if
   the rights change after the search (3a). The request that names a document the adder never
   could read is a forged one, so it is sent through the API (3b), after the UI shows that Bob's
   search does not list it.
6. **"Nothing names it" is checked on the server's side.** The outcome row in the dialog shows the
   title the user saw in the search; that is the user's own selection, not a leak. The suite checks
   the E5 answer and the stored project.
7. **The CI job is gated by a new area `ifinder`** in `scripts/ci-changed-areas.js`, with an explicit
   path list. `tests/` counts for every area, so the harness itself starts the job. The job does not
   run in the nightly's call of `e2e.yml` (`suite: full`): the nightly reports a red job there as the
   agents suite, which would mislead.
8. **Playwright stops the stack with SIGTERM** (`gracefulShutdown`), not its default SIGKILL, so
   the stack stops the server and removes its temporary app root.

## How to continue

- **A new scenario:** add a test to the spec; use the helpers; reset is automatic. To change
  iFinder in the middle of a flow, use `changeDocument`. Pick documents of page 1 by title
  (`PAGE1[i]` of the scenario module) that no other test of the same flow depends on. Keep the
  project at most `MAX_FILES` (6) items.
- **A new user or setting:** seed it in `ifinder-e2e-server.mjs`; platform settings are read at
  startup, so the stack must be restarted.
- **A moved file of the browser, projects or the iFinder integration:** update
  `IFINDER_BROWSER_PATHS`; `ci-changed-areas.test.js` fails when a path names nothing.
- **Never intercept a request in this suite.** Layout, keyboard and error states that need a faked
  answer belong to `tests/e2e/ifinder-browser.spec.js`.
