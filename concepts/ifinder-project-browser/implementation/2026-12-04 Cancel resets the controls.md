# Cancel resets the controls to the results on screen

Date: 2026-12-04. Branch `feat/ifinder-browser-s6b-core` (PR 4122). Replaces the PR's earlier decision
"Cancel stops the request only" (handover of S6b PR2, section "Review of PR 4122"). Updated the same day
after a review of the first version (section "After the review" below).

## The decision

The product owner decided: **Cancel should reset.**

When a search is slow, the browser shows "iFinder is taking longer than usual…" with **Cancel**. Before this
change, Cancel only stopped the request. The query field, the facet checkboxes, the chips, the sort and the
profile kept what the user had picked for the cancelled search. The controls could then show a filter that
the list on screen did not have.

Now Cancel does four things:

1. It stops the request (or the change still waiting for its 300 ms debounce).
2. It puts the controls back to the **inputs of the list on screen**: the query field, the submitted query,
   the filters, the sort and the profile of the last first page that arrived.
3. If no first page has arrived yet (the very first search was cancelled), it puts them back to the
   **opening state**: the `start` query, filters and sort, and the profile the listing chose when the browser
   opened.
4. If that changed any control, it says so once, politely (see "Screen readers").

What does not change:

- The result list stays as it is, and "Load more" goes on with it.
- The selection is not touched (it lives in `useSelection`, not in the search hook).

### Three cases with their own rule

- **"Load more" is cancelled.** Nothing is reset and nothing is announced. "Load more" never read the
  controls, so there is nothing to put back; a reset would only throw away text the user typed meanwhile.
- **The profile of the list on screen is no longer usable.** When iFinder refuses a profile, the browser
  reads the listing again, switches to the default and says "X is no longer available to you. Searching in
  Y instead." If that fallback search is cancelled, the list on screen still comes from X, but X must not
  come back: the scope selector cannot name it, and the next search would be refused again. So the profile
  stays Y. The filters and sort of X do not apply to Y, so they become Y's opening state: the `start` filters
  and sort when Y is the profile the browser opened with, otherwise none. The query comes back from the list
  on screen (a query does not depend on the profile).
- **The "Switch back" search is cancelled.** "Switch back" hides its note at once. If its search is
  cancelled, the profile goes back to the switched-to one, and the note comes back with it, so the removed
  filters can still be restored.

## Where it is implemented

| What | Where |
| --- | --- |
| The inputs of each first page | `useIFinderSearch.js`, `run()`: each record in `ranBodyRef` / `shownBodyRef` has `inputs: { query, filters, sort, profileId }` beside `body` and `filters`. `query` is the submitted query as typed (not trimmed), so the field shows exactly what the user typed. |
| The inputs of the list on screen | `shownBodyRef.current.inputs`, set only when a first page arrives. A profile of `null` (the server chose) is replaced by the page's own profile. |
| The opening state | `openedRef` in `useIFinderSearch.js`: `initial.query`, `initial.filters`, `initial.sort`, `initialProfileId`. `initProfile(id)` fills the profile once when none was given (the browser passes `null` and lets the listing decide). |
| The reset | `cancel({ isUsableProfile })` in `useIFinderSearch.js`. A cancelled "Load more" (status `loadingMore`) only stops and returns `null`. Otherwise it sets `query`, `submittedQuery`, `filters`, `sort` and `profileId` from the shown list's inputs or from `openedRef`, keeps the current profile when `isUsableProfile` refuses the target one, and sets `ranBodyRef` back to the shown list's record (`null` before any list, so a profile switch then waits for a search, as before any search). It returns `{ inputs, from: 'shown' \| 'opened' }`, or `null` when no control changed. |
| The browser | `cancelSlow()` in `IFinderBrowser.jsx`: passes `isUsableProfile` (the profile is in the current listing), drops the switch note when the profile went back, or puts back the note kept in `switchBackRef` when a "Switch back" search was cancelled, announces the reset, and bumps `cancelCount`. A `useLayoutEffect` on `cancelCount` moves focus to the query field. |
| `switchBackRef` | Set by `switchBack()` (only when a search has run, since only then does a search start), cleared when a first page arrives (`onSettled`), on a new profile change, and on Cancel. |

All controls (query bar, scope selector, facet panel, chips, sort select) read their values from the hook, so
the reset in the hook is enough; no component keeps its own copy.

## Focus

Cancel sits in the slow notice, which disappears when the search stops. Focus therefore moves to the **query
field**. Reasons:

- It is always present (the result list may be empty, the facet panel may be folded away on narrow screens).
- It is the control that was reset most visibly, and a screen reader reads its value when it receives focus.
- It is where the user most likely continues (change the query, or ↓ into the list).
- It was already the focus target before this change (`ifinder-browser-focus.test.jsx`).

**Timing.** The first version focused the field in the click handler, before React had committed the reset;
for a moment the field still held the cancelled query, and a screen reader could read that. Focus now moves
in a `useLayoutEffect` after the commit, so the field already holds the restored query. (`flushSync` would
also work, but the repository's lint rule `@eslint-react/dom-no-flush-sync` forbids it.)

## Screen readers

A reset is announced once through the page's one live region (`useAnnounce`, polite):

| Key | en | de |
| --- | --- | --- |
| `ifinderBrowser.announce.cancelled` | Search cancelled. The search settings match the results on screen again. | Suche abgebrochen. Die Sucheinstellungen passen wieder zu den angezeigten Ergebnissen. |
| `ifinderBrowser.announce.cancelledBeforeResults` | Search cancelled. The search settings are back to how they were. | Suche abgebrochen. Die Sucheinstellungen sind wieder wie vorher. |

"Search settings" covers the query, profile, filters and sort in one plain phrase. Nothing is announced when
no control changed: a cancelled "Load more", or a search for exactly what is on screen. A late answer of the
cancelled search is dropped by the sequence guard and never announced.

## Known edge (not handled, on purpose)

- **Typed but not submitted text.** If the user typed in the query field without pressing Enter and then
  presses Cancel on a slow filter search, the typed text is replaced by the shown list's query. This follows
  the decision ("the query field goes back"). Cancelling "Load more" keeps typed text (see above).

## After the review (2026-12-04)

A review of the first version (commit `aec1a44cc`) found no blocker. Fixed:

| Finding | Fix |
| --- | --- |
| Focus moved before the reset was committed | focus in a layout effect after the commit |
| Cancel of the fallback search restored the profile that was taken away | `isUsableProfile`; the fallback stays with its opening filters and sort |
| The "late answer" test never produced a late answer | the test now answers after Cancel with a promise that ignores the abort; without the sequence guard it fails |
| Cancel of the "Switch back" search lost the removed filters | `switchBackRef` brings the note back |
| Cancel of "Load more" reset the controls | it resets nothing |
| No announcement | the two keys above |

## Tests

`tests/unit/client/ifinder-browser-cancel-reset.test.jsx` (Given/When/Then names):

- hook: filters, sort, query (typed and submitted), profile and a filtered and sorted list come back; Cancel
  during the debounce resets and sends nothing; a cancelled "Load more" resets nothing and keeps typed text.
- hook, first search: the opening query, filters, sort and profile come back; without a start profile the
  listing's choice comes back; after that a profile switch does not search.
- hook, next requests: a new search carries the restored profile, filter and sort; "Load more" continues the
  shown list with its sort and filter; "Remove the filter" after Cancel removes only the refused filter; a
  late answer that ignores the abort is dropped.
- hook, unusable profile: the fallback profile stays with no filters and no sort, or with its opening filters
  and sort when it is the opening profile.
- browser: checkbox, chip, sort select and query field show the shown list; the list and the selection stay;
  focus is on the query field and the field holds the restored query when it gets focus; Cancel while a
  second tick waits for its debounce sends nothing more; the fallback after a profile taken away stays chosen
  and named; a cancelled "Switch back" brings its note back and Switch back still restores the filter; a
  completed Switch back does not come back; "Load more" cancelled keeps typed text and announces nothing;
  the reset is announced once, the first-search reset with its own text, and a no-op cancel says nothing.

Run: `npx jest --config tests/config/jest.config.js tests/unit/client/ifinder-browser-`
