# S6a client contract: handover

**Date:** 2026-12-03
**Slice:** S6a "Client contract, API client, mocks" of the [implementation plan](../2026-12-02%2007%20Implementation%20plan.md) (section 5.2; F0 in [frontend.md](frontend.md)).
**Next:** S6b (browser core) uses this; S2, S3b, S4a/b and S5 import the same fixtures in their route tests.

This note says what S6a left behind, how to use it, and which choices it made where the plan was open.
The plan stays the source of truth; where this note and the plan disagree, fix this note.

## What exists now

| File | What it is |
| --- | --- |
| `client/src/api/endpoints/ifinderBrowser.js` | `fetchIFinderProfiles`, `fetchIFinderProfileConfig`, `searchIFinderDocuments`, `searchIFinderFacetValues`. All take `signal` and resolve with the normalised answer. Re-exported from `client/src/api/index.js` |
| `client/src/api/endpoints/projects.js` | `addProjectItems(projectId, items, { signal })`: E5 batch add; 1–200 items, else a `RangeError` before any request. The single-item `addProjectItem` is unchanged |
| `client/src/api/adminApi.js` | `addAdminProjectItems(projectId, items, { signal })`: E6, same rules. `addAdminProjectItem` is unchanged |
| `client/src/api/utils/pathSegment.js` | `pathSegment(id)`: an id as one path segment; throws a `TypeError` for a non-string, `''`, `.` or `..`. Used for `profileId`, `facetId` and the batch adds' `projectId` |
| `client/src/api/utils/apiErrors.js` | `isAbort(error)`, the client's one test for a cancelled request. `handleApiResponse` no longer logs an abort, and the GET retry of `api/client.js` no longer retries one |
| `client/src/features/ifinder-browser/contract.js` | Typedefs of every shape of plan 4.2/4.3, closed value sets, the normalisers (`normalizeHit`, `normalizeSearchPage`, `normalizeFacetBlocks`, `normalizeProfileListing`, `normalizeProfileConfig`, `normalizeFacetValuesPage`), `childNodeOf`, `isAbort` (re-exported), `problemOf`, `errorCodeOf`, `browserErrorOf` |
| `tests/fixtures/ifinder-browser/` | The contract as data. Its `README.md` lists each file, the route it answers, and the decisions S6a took where the plan was open |
| `tests/utils/ifinderBrowserAnswers.js` | Which fixture answers which request: one table for both mocks |
| `tests/unit/client/helpers/ifinderBrowserApiMock.js` | Jest module mock of the API, answered from the table, with `__control` to inject errors, hang until abort, or defer an answer |
| `tests/e2e/helpers/ifinderBrowserRoutes.js` | `mockIFinderBrowser(page, { errors, answers })`: Playwright `page.route` handlers for E1–E6 and the `_config` kinds patch; other `/api/integrations/ifinder/*` paths fall through |
| `tests/unit/client/ifinder-browser-*.test.jsx` | Routes and bodies, normalisation, aborts, problem codes, the fixture schemas and contract rules, both mocks |

## How to use it in S6b

- **A hook calls the API function and never parses the answer itself.** Every function resolves with the
  answer through a normaliser of `contract.js`: every hit has every field, snippets are segments, a
  `deepLink` is an `http(s)` URL or `null`. For a folder, the child's path is
  `childNodeOf(request.node, value)`.
- **Errors.** In a `catch`, call `browserErrorOf(error)`. It returns `null` for an abort (show nothing,
  keep the old state) and otherwise `{ code, status, detail, details, errors, retryAfter, timeout }`.
  Branch on `code` (the state table in frontend.md 1.11); show `detail` only where the table says so.
  `errors[].pointer === '/q'` with `code: 'QUERY_SYNTAX'` marks the query field invalid. The item codes
  are `VALIDATION_ITEM_CODES` of `contract.js`. Two came with S3a (plan 4.4, amended):
  `FACET_KIND_MISMATCH` at `/filters/i/values` or `/filters/i/range` (values on a facet that is no terms
  facet, a range on one that is no date facet) and `INVALID_SORT` at `/sort`. Like `UNKNOWN_FACET` and
  `FACET_NOT_TREE` they mean the client is out of step with the profile, not that the user typed
  something wrong. Both mocks answer them for E3 (`errors/validation-facet-kind-mismatch.json`,
  `errors/validation-invalid-sort.json`).
- **Unit tests.** Mock the module with the helper:

  ```js
  jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
    require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
  );
  ```

  Then `api.__control.rejectNext('searchIFinderDocuments', 'rate-limited')` (with `Retry-After: 30`),
  `hangNext(name)` for the "newer search aborts the first" test, `deferNext(name)` for a late answer.
  The batch adds live in `projects.js` and `adminApi.js`; the helper's JSDoc shows how to mock them with
  the same controls.
- **Playwright.** `const ifinder = await mockIFinderBrowser(page)` before `page.goto`. `ifinder.requests`
  records each call's body. `{ errors: { search: 'timeout' } }` answers a route with a problem fixture,
  `{ errors: { search: { problem: 'timeout', once: true } } }` only its first request. The search for
  `keine-treffer` answers with no hits.

## Decisions taken in S6a (open in the plan)

The list, with the review's corrections of 2026-12-03, is in the fixture README:
[`tests/fixtures/ifinder-browser/README.md`, "Decisions the plan left open"](../../../tests/fixtures/ifinder-browser/README.md#decisions-the-plan-left-open).
The ones that change the binding contract are also recorded in [backend.md](backend.md) sections 1.3–1.5,
marked "Decided in S6a".

## Things noticed, not changed

- There is no request id in iHub's responses yet, so the "request id for 5xx" of frontend.md 1.11 has
  nothing to read; `browserErrorOf` has no field for it.
- The app builder keeps its own `isCancelledRequest`
  (`features/admin/components/app-create/generateErrors.js`): no file in `app-create/` may import an API
  module (`tests/unit/client/user-app-create.test.jsx`, "the source contract"), so it cannot import `isAbort`.
