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
export PATH=/opt/node24/bin:$PATH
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
| The stand-in's index: the contract corpus, one document restricted to Ada and the admin | `tests/config/ifinder-e2e-corpus.mjs` (on `server/tests/helpers/ifinderSearchCorpus.js`) |
| The stack: contents, stand-in, server, proxy, control port | `tests/config/ifinder-e2e-server.mjs` |
| Playwright config, projects `root` and `subpath` | `tests/config/playwright.ifinder.config.js` |
| The specs | `tests/e2e-ifinder/ifinder-browser-real.spec.js` |
| Sign-in, projects through the API, the stand-in's control, the UI steps | `tests/e2e-ifinder/helpers/ifinderHarness.js` |
| The iFinder stand-in (reused, not changed) | `server/tests/golden/surfaces/ifinderStandIn.js` |
| Guard: no interception, the index, unique titles | `server/tests/e2e-ifinder-suite.test.js` |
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

## Results of the last run (2026-12-10)

- `npm run test:e2e:ifinder` with `CI=1` (a fresh stack): `14 passed (38.5s)`, 7 tests × 2 projects
  (`root`, `subpath`); 39 s in all, client build not included, on 4 cores.
- `server/tests/e2e-ifinder-suite.test.js`: 5 of 5; `server/tests/ci-changed-areas.test.js`: 14 of
  14.
- No product bug was found: every scenario behaved as S5 and S6c specify.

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
