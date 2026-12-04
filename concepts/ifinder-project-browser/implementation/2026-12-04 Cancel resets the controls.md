# Cancel resets the controls to the results on screen

Date: 2026-12-04. Branch `feat/ifinder-browser-s6b-core` (PR 4122). Replaces the PR's earlier decision
"Cancel stops the request only" (handover of S6b PR2, section "Review of PR 4122").

## The decision

The product owner decided: **Cancel should reset.**

When a search is slow, the browser shows "iFinder is taking longer than usual…" with **Cancel**. Before this
change, Cancel only stopped the request. The query field, the facet checkboxes, the chips, the sort and the
profile kept what the user had picked for the cancelled search. The controls could then show a filter that
the list on screen did not have.

Now Cancel does three things:

1. It stops the request (or the change still waiting for its 300 ms debounce).
2. It puts the controls back to the **inputs of the list on screen**: the query field, the submitted query,
   the filters, the sort and the profile of the last first page that arrived.
3. If no first page has arrived yet (the very first search was cancelled), it puts them back to the
   **opening state**: the `start` query, filters and sort, and the profile the listing chose when the browser
   opened.

What does not change:

- The result list stays as it is, and "Load more" goes on with it.
- The selection is not touched (it lives in `useSelection`, not in the search hook).
- Cancel announces nothing of its own (see "Screen readers" below).

## Where it is implemented

| What | Where |
| --- | --- |
| The inputs of each first page | `useIFinderSearch.js`, `run()`: each record in `ranBodyRef` / `shownBodyRef` now has `inputs: { query, filters, sort, profileId }` beside `body` and `filters`. `query` is the submitted query as typed (not trimmed), so the field shows exactly what the user typed. |
| The inputs of the list on screen | `shownBodyRef.current.inputs`, set only when a first page arrives. A profile of `null` (the server chose) is replaced by the page's own profile. |
| The opening state | `openedRef` in `useIFinderSearch.js`: `initial.query`, `initial.filters`, `initial.sort`, `initialProfileId`. `initProfile(id)` fills the profile once when none was given (the browser passes `null` and lets the listing decide). |
| The reset | `cancel()` in `useIFinderSearch.js` sets `query`, `submittedQuery`, `filters`, `sort` and `profileId` from the shown list's inputs, or from `openedRef`. It also sets `ranBodyRef` back to the shown list's record (`null` before any list), so a profile switch after a cancelled first search does not search, as before any search. It returns the restored inputs. |
| The browser | `cancelSlow()` in `IFinderBrowser.jsx`: calls `search.cancel()`; when the restored profile differs from the chosen one, the profile switch never took effect, so the "N filters were removed … Switch back" note is dropped. Focus goes to the query field. |

All controls (query bar, scope selector, facet panel, chips, sort select) read their values from the hook, so
the reset in the hook is enough; no component keeps its own copy.

## Focus

Cancel sits in the slow notice, which disappears when the search stops. Focus therefore moves to the **query
field**. Reasons:

- It is always present (the result list may be empty, the facet panel may be folded away on narrow screens).
- It is the control that was reset most visibly, and a screen reader reads its restored value when it
  receives focus.
- It is where the user most likely continues (change the query, or ↓ into the list).
- It was already the focus target before this change (`ifinder-browser-focus.test.jsx`), so keyboard users
  see no new behaviour there.

## Screen readers

There is no live announcement for Cancel, before or after this change. The slow notice was announced once
("iFinder is taking longer than usual…"); after Cancel the list did not change, so there is nothing new to
announce about results, and a late answer of the cancelled search is dropped and never announced. Focus on
the query field reads out the restored query. The test "Cancel announces nothing of its own" guards that no
stale announcement appears. No new i18n keys were needed.

If the product owner wants Cancel to say that the controls were reset (for example "Search cancelled. The
filters show the results on screen."), that needs a new key in `shared/i18n/en.json` and `de.json`. It was
not added because the brief only asked to keep an existing announcement consistent, and there is none.

## Known edges (not handled, on purpose)

- **Cancel of a "Switch back".** "Switch back" drops its note at once. If that search is slow and is
  cancelled, the profile goes back to the switched-to one, but the note does not come back. The user can
  switch again by hand.
- **Cancel of the fallback search after a profile was taken away.** When iFinder refuses a profile, the
  browser switches to the default and shows "profile gone". If that fallback search is cancelled, the
  controls go back to the refused profile (the list on screen came from it). The next search is refused
  again and the existing handling switches to the default again. This needs a slow fallback search plus a
  Cancel, so it was left as it is.
- **Typed but not submitted text.** If the user typed in the query field without pressing Enter and then
  presses Cancel on a slow filter search, the typed text is replaced by the shown list's query. This follows
  the decision ("the query field goes back").

## Tests

`tests/unit/client/ifinder-browser-cancel-reset.test.jsx` (Given/When/Then names):

- hook: a cancelled facet tick restores the filters; a cancelled sort change restores the sort; a cancelled
  submit restores the typed and the submitted query (and the next filter searches the shown query); a
  filtered and sorted list comes back, not the initial state; a cancelled profile switch restores the profile
  and its filters; Cancel during the debounce resets and sends nothing; a cancelled "Load more" changes
  nothing.
- hook, first search: the opening query, filters, sort and profile come back; without a start profile the
  listing's choice comes back; after that a profile switch does not search.
- browser: the facet checkbox and the chip go back, the list stays, focus is on the query field; the sort
  select shows relevance again; the query field reads the shown query; after a cancelled first search the
  field reads the start query and no list appears; 2 selected documents stay selected; a cancelled profile
  switch shows the old profile, its filter chip and no "Switch back"; Cancel and the late answer announce
  nothing.

Run: `npx jest --config tests/config/jest.config.js tests/unit/client/ifinder-browser-`
