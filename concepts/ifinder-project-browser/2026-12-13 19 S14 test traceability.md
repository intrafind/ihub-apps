# S14 "Add a filter on any field": test traceability

**Date:** 2026-12-13
**Slice:** S14 of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md) (section 5.2
"S14 Add a filter on any field", decision 2.4-17, route E8). It also answers two review findings of
S13 (PR #4267).
**Branch:** `feat/ifinder-browser-added-filters`, based on `main` (f20b50989d).

This page says which test proves which acceptance line, which decisions the slice took and why,
what is left open, and how to continue. Read it before you change a file listed here.

## What the slice does, in four sentences

A user can filter on a field the search profile does not show. Below the last filter group,
"+ Add filter" opens a searchable list of the fields iFinder knows (E8); choosing one adds a filter
group at the end of the panel, with a remove button. The server accepts a filter on such a field in
E3, E4 and the saved-search read only when it is on the E8 list of that profile, and at most five
added fields per request. A counter shows whether the feature is used, by kind and never by field.

## How to run

```bash
# from the repository root
export PATH=/opt/node24/bin:$PATH ALLOW_UNSUPPORTED_NODE=1

# server
node scripts/run-server-tests.js ifinderAddedFields
node scripts/run-server-tests.js ifinderBrowserRoutes.fields
node scripts/run-server-tests.js ifinderBrowser.addedFilters

# client unit tests
npx jest --config tests/config/jest.config.js \
  tests/unit/client/ifinder-browser-added-filters.test.jsx \
  tests/unit/client/ifinder-browser-group-focus-merge.test.jsx

# e2e with mocked answers (starts the dev server itself), one worker
npx playwright test --config tests/config/playwright.config.js --project=chromium --workers=1 \
  tests/e2e/ifinder-browser.spec.js -g "add a filter on any field"
npx playwright test --config tests/config/playwright.config.js --project=chromium --workers=1 \
  tests/e2e/accessibility.spec.js -g "Add filter"

# walkthrough screens 29-31 against the real server (build the client first)
(cd client && NODE_ENV=production npm run build)
npx playwright test --config tests/config/playwright.ifinder-walkthrough.config.js \
  -g "add a filter on a field"
```

In a container without the browser `@playwright/test` expects, set `PW_CHROMIUM_PATH` to the one
that is installed. Do not run `playwright install`.

## Where the code is

| What | File |
| --- | --- |
| Which catalog fields can be added (types, denylist, cap of 300, labels, sort) | `server/services/integrations/ifinder/addedFields.js` |
| The field catalog read and its cache (`FIELD_CATALOG_TTL_MS`), `readProfileConfig` | `server/services/integrations/ifinder/profileConfig.js` |
| Accepting a filter on an added field, the five-field limit | `server/services/integrations/ifinder/filterCompiler.js`, `server/validators/ifinderBrowserSchema.js` |
| E3 and E4 with added fields; the counter on page 1 | `browserSearch.js`, `browserFacets.js` (same folder) |
| Saved-search read (`knownFacetsOf`) | `server/services/projects/kinds/linkKinds.js` |
| E8 route and its swagger block | `server/routes/integrations/ifinderBrowser.js` |
| Counter `ihub.ifinder.browser.added_filters`, operation `fields` | `server/telemetry/metrics.js` |
| E8 client call and its normalizer | `client/src/api/endpoints/ifinderBrowser.js`, `client/src/features/ifinder-browser/contract.js` |
| E8 list per profile and language | `client/src/features/ifinder-browser/hooks/useIFinderAddableFields.js` |
| The "+ Add filter" combobox | `client/src/features/ifinder-browser/components/IFinderAddFilter.jsx` |
| Added groups in the panel, focus after add, remove and untick | `client/src/features/ifinder-browser/components/IFinderFacetPanel.jsx` |
| Added groups in the browser state, re-derived from filters | `client/src/features/ifinder-browser/components/IFinderBrowser.jsx`, `filters.js` (`addedFacetIdsOf`) |
| The 50-value merge check (finding 2) | `client/src/features/ifinder-browser/filters.js` (`termGroupMergeFits`), `hooks/useIFinderSearch.js` (`setFilterExclude`) |

## Acceptance lines and the tests that prove them

| Acceptance line (plan) | Test |
| --- | --- |
| E8 returns the catalog fields with labels and kinds; no profile facet, no denylisted field, no field that cannot be compiled | `ifinderAddedFields.unit.test.js` "Given a profile with Source and File type …", "The denylist …"; `ifinderBrowserRoutes.fields.test.js` "E8 lists the fields to add" |
| "Author" added and a value ticked: E3 succeeds; a field not on E8's list: 400 `UNKNOWN_FACET` | `ifinderBrowser.addedFilters.test.js` "E3 with an added filter" (first two tests) |
| A saved search with an added filter compiles like E3 (request golden) | `ifinderBrowser.addedFilters.test.js` "A saved search with an added filter" |
| Edit search shows the added group with its value ticked | `ifinder-browser-added-filters.test.jsx` "Edit search re-creates the added groups" |
| Six added fields: 400 | `ifinderBrowser.addedFilters.test.js` "Given five added fields … given six …"; `ifinderAddedFields.unit.test.js` "the sixth is TOO_MANY_ADDED_FIELDS" |
| Catalog unreadable: E8 empty, no button, profile filters work | `ifinderBrowserRoutes.fields.test.js` "E8 when iFinder cannot tell"; `ifinderBrowser.addedFilters.test.js` "Given the field catalog cannot be read …"; `ifinder-browser-added-filters.test.jsx` "Given the field list cannot be read …" |
| Catalog unreadable: E3/E4 with an added field answer 503 `SERVICE_UNAVAILABLE` (not 400/404); other body issues first; profile-only requests work | `ifinderBrowser.addedFilters.test.js` "Given the field catalog cannot be read …" (E3 and E4 blocks), "… and the body has another issue …"; `ifinderBrowserRoutes.facets.test.js` "Given a facet of another profile …" |
| Combobox keyboard, add and remove a group | `ifinder-browser-added-filters.test.jsx` "+ Add filter is a combobox", "an added group"; `tests/e2e/ifinder-browser.spec.js` "add a filter on any field (S14)" |
| S13's Exclude on an added group | `tests/e2e/ifinder-browser.spec.js` S14 desktop test |
| Gates of E8 (401, 403, 404, scope) | `ifinderBrowserRoutes.fields.test.js` "E8 has the gates of E2" |
| Privacy: no field, label, profile or user in labels or logs | `ifinderBrowserRoutes.fields.test.js` "E8 privacy"; `ifinderBrowser.addedFilters.test.js` counter tests; `telemetry-span-id-redaction.test.js` (E8 path) |
| axe with the popup open, then an added group | `tests/e2e/accessibility.spec.js` "+ Add filter with its popup open …" |
| Walkthrough screens | `tests/e2e-ifinder/walkthrough.spec.js` step 21, screens 29-31 |

Finding 1 (focus after unticking an unlisted value) and finding 2 (the 50-value merge) are proved by
`tests/unit/client/ifinder-browser-group-focus-merge.test.jsx`. The finding-1 tests fail without
the fix.

## Decisions taken

- The counter's label is `ihub.ifinder.field_kind` (`terms` or `date`), not `kind`. Labels carry the
  `ihub.` prefix, and the privacy test of S3b forbids "filter" in a label key.
- E8 is counted as the browser operation `fields`, with the outcomes `ok`, `empty` and `fallback`.
- The counter counts once per search, on the first page. A next page, a refused search and a search
  on profile facets only count nothing.
- Terms fields are the catalog types text, keyword and boolean; their id is the `aggregation`
  field. Date fields are date and date_nanos. Numbers and tree fields are not offered.
- The cap of 300 is applied by id before the sort by label, so the same fields are offered in every
  language.
- The denylist is `ADDED_FIELD_DENYLIST` in `addedFields.js`: names starting with `_`, and the ACL
  and permission fields.
- The limit of five counts distinct added fields in the filters of one request. A new validation
  item code, `TOO_MANY_ADDED_FIELDS`, points at the first filter beyond it.
- E8 answers with an ETag and `private, max-age=300`; an empty list because the catalog was
  unreadable is `no-cache`, so the next read asks again.
- E3 and E4 with an unreadable catalog answer a field that is not a profile facet as iFinder's
  outage, `503 SERVICE_UNAVAILABLE` with `Retry-After` (`judgeableIssues`,
  `catalogUnavailableError` in `addedFields.js`), counted as outcome `upstream_error`. This also
  holds when iFinder refused the user its configuration (the catalog is then not asked).
- A saved-search read with an unreadable catalog fails the read; it does not report the search as
  invalid (`INVALID_REF`), because the field may still exist. At add time the check is soft.
- The catalog cache stays at 10 minutes (`FIELD_CATALOG_TTL_MS`); the plan says 5. The value came
  with S2 and E2 shares the cache.
- An added terms group loads its values through E4 only; page 1 of the search does not count it.
- An added date group offers the presets 7 days, 30 days and 12 months, set in the client
  (`ADDED_DATE_PRESETS`), because E8 carries no presets.
- Added groups are reset on a profile switch and re-derived from the filters (Edit search, switching
  back).
- At the limit of five, a note replaces the "+ Add filter" button.
- The popup is as wide as the filter column. A wider popup made the column scroll sideways and cut
  off the group headings; the e2e test checks this.
- Finding 1: after unticking an unlisted value, focus goes to the next row, else the group heading,
  else the panel heading.
- Finding 2: when a switch would merge more than 50 values, the filters stay as they are and a
  message under the group heading says why. The message is also announced.
- Tests that encoded the rule before S14 ("a field the profile does not list is refused") were
  changed to the new rule; each change says so in a comment.
- The real-server stand-in (`tests/config/ifinder-e2e-corpus.mjs`) gained `mediaType` in its field
  catalog, with a label, so the walkthrough has a field with values.

## Open

- The response-shapes entry for E8 was added by hand. `check-response-shapes --update` was not run,
  because two unrelated entries differ in this environment.
- The phone layout of the popup was checked at 390 px in the e2e test; there is no walkthrough
  screen of it.
- An added date group has no counts, as decided in 2.4-13.

## How to continue

To offer more field types (for example numbers), extend `addableOf` in `addedFields.js`, add the
kind to `ADDABLE_FIELD_KINDS` in the client's `contract.js`, and give the panel a group for it. Add a
closed value to `IFINDER_ADDED_FILTER_KINDS` in `metrics.js` and to the label list in
`docs/telemetry.md`.
