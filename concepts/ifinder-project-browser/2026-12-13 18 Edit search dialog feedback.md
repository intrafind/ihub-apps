# 18 · "Edit search" dialog: product owner feedback

Status: implemented on branch `feat/ifinder-browser-dialog-design` (2026-12-13).

The product owner reviewed the "Edit search" dialog of the iFinder project browser and raised five
points. This note says what changed, where, which decisions were taken, and how to check it. Read
it before you change the dialog header, the browser footer or the token estimate.

## What changed

| # | Feedback | Change | Where |
| - | -------- | ------ | ----- |
| 1 | Sort dropdown and "Keep this search" have different heights | Every control of the results header uses `CONTROL_HEIGHT_CLASS.toolbar` (`h-8`, 44 px on touch through `pointer-coarse:min-h-11`) and no vertical padding | `ifinder-browser/components/buttonClasses.js`, `IFinderResultsHeader.jsx`, the "Filters (n)" button in `IFinderBrowser.jsx` |
| 2 | The "Search in" part does not fill the search box | The scope part is `bg-sunken` from top to bottom, its outer corners follow the box radius (`rounded-md` minus the 1 px border), the query field's border is the full-height divider (mockup 2b) | `IFinderScopeSelect.jsx` (`SCOPE_PART_CLASS`) |
| 3 | No way to close the dialog | A ✕ ("Close", `common.close`) in the header on every tab calls the Modal's `requestClose`; the browser footer has Cancel (`requestClose` passed down as `onCancel`); with one tab there is no tab list | `AddProjectItemDialog.jsx`, `IFinderItemTab.jsx`, `IFinderSelectionBar.jsx`, `IFinderSearchEditBar.jsx` |
| 4 | No clear way to use and edit the search | Edit mode: no "Keep this search" in the header; the footer holds Cancel and the primary "Save search", always enabled; one line of help under the title | `IFinderSearchEditBar.jsx`, `IFinderBrowser.jsx`, `AddProjectItemDialog.jsx` |
| 5 | Where the 50K token budget comes from | Both estimate routes compute the budget with the platform default model (`loadAllBudget`), and return `budgetModel` and `budgetLimitedBy`; the panel names the bound | `server/services/projects/projectEstimate.js` (`estimateBudgetOf`), both estimate routes, `ProjectEstimatePanel.jsx` |

## Decisions

- The ✕ is in the header for all tabs. A single tab (Edit search, a smart collection) shows no tab
  list: one tab is nothing to choose, and the lone pill looked like a button.
- Edit mode: the primary "Save search" sits in the footer (right side, after Cancel) and opens the
  same search review "Keep this search" opens. It is always enabled (when the destination can save
  searches), also for an unchanged search: the number of documents ("uses the best N") is chosen in
  that review, so a count-only change must stay possible. A save that changes nothing sends no
  PATCH. A first version disabled the button with "No changes yet" while the search was the saved
  one; it was dropped in review because it blocked count-only changes.
- The estimate uses the platform default model (enabled, `default: true`). The platform limit
  `loadAllMaxTokens` and its default stay as they are.

## Details a maintainer needs

- **Focus order of the header.** The ✕ follows the title and comes before the tab list in the
  DOM, so Tab goes from the selected tab straight into the tab panel (WAI-ARIA tabs). Expanded it
  is positioned in the top right corner (`absolute`); collapsed it is shown after the tabs
  (`order-last`). It must keep one DOM place in both header states: the header collapses as soon
  as a search runs, and a re-mounted button would drop focus.
- **No tab list.** The content is then a plain `div` (no `tabpanel` role) and the Modal gets no
  `initialFocusRef`; the focus trap starts on the first control, the ✕.
- **Footer Cancel on a phone.** In add mode, Cancel is hidden below 640 px: the footer stays two
  short rows there (UI brief 16), and the ✕ does the same. Edit mode shows it on a phone too.
- **Focus after the review.** "Back to search" focuses `keepSearchButtonRef`; in edit mode that
  ref sits on the footer's "Save search".
- **Budget.** `estimateBudgetOf(models, settings)` returns `budgetTokens`, `budgetModel`
  (`{ id, name, contextWindow }` with `name` as the model list serves it, or `null`) and
  `budgetLimitedBy` (`model` when 40 % of the window is below the limit, otherwise `platform`).
  A chat still uses the model of its app (`loadAllBudget(model, settings)` in the planner).

## Tests

- Client: `tests/unit/client/add-item-dialog-close.test.jsx`,
  `tests/unit/client/ifinder-browser-dialog-actions.test.jsx`,
  `tests/unit/client/project-estimate-panel.test.jsx`; updated
  `ifinder-saved-search.test.jsx`, `ifinder-browser-phone-edit.test.jsx`,
  `project-ifinder-tier.test.jsx`.
  Run: `npx jest --config tests/config/jest.config.js <paths>` from the repository root.
- Server: `node --test server/tests/projects-estimate.test.js server/tests/projects-routes.test.js`.
- Playwright (not run when this was written): `tests/e2e/ifinder-browser.spec.js` (the edit flow
  opens the review from the footer's "Save search": an unchanged save and Cancel send nothing, a
  count-only change sends one PATCH) and
  `tests/e2e-ifinder/walkthrough.spec.js` steps 14–15 (screens 20 and 21).
