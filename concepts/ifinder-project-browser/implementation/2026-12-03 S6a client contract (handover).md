# S6a client contract: handover

**Date:** 2026-12-03
**Slice:** S6a "Client contract, API client, mocks" of the [implementation plan](../2026-12-02%2007%20Implementation%20plan.md) (section 5.2; F0 in [frontend.md](frontend.md)).
**Status:** Built on branch `feat/ifinder-browser-s6a`. No server route exists yet; everything runs against fixtures.
**Next:** S6b (browser core) uses this; S2, S3b, S4a/b and S5 import the same fixtures in their route tests.

This note says what S6a left behind, how to use it, and which choices it made where the plan was open.
The plan stays the source of truth; where this note and the plan disagree, fix this note.

## What exists now

| File | What it is |
| --- | --- |
| `client/src/api/endpoints/ifinderBrowser.js` | `fetchIFinderProfiles`, `fetchIFinderProfileConfig`, `searchIFinderDocuments`, `searchIFinderFacetValues`. All take `signal`. Re-exported from `client/src/api/index.js` |
| `client/src/api/endpoints/projects.js` | `addProjectItems(projectId, items)`: E5 batch add. The single-item `addProjectItem` is unchanged |
| `client/src/api/adminApi.js` | `addAdminProjectItems(projectId, items)`: E6. `addAdminProjectItem` is unchanged |
| `client/src/features/ifinder-browser/contract.js` | Typedefs of every shape of plan 4.2/4.3, closed value sets, `normalizeHit`, `normalizeSearchPage`, `isAbort`, `problemOf`, `errorCodeOf`, `browserErrorOf` |
| `tests/fixtures/ifinder-browser/` | The contract as data. Its `README.md` lists each file, the route it answers and why it looks as it does |
| `tests/unit/client/helpers/ifinderBrowserApiMock.js` | Jest module mock of the API, answered from the fixtures, with `__control` to inject errors, hang until abort, or defer an answer |
| `tests/e2e/helpers/ifinderBrowserRoutes.js` | `mockIFinderBrowser(page, { errors, answers })`: Playwright `page.route` handlers for E1–E6 and the `_config` kinds patch |
| `tests/unit/client/ifinder-browser-api.test.jsx` | Routes and bodies, normalisation, aborts, problem codes, the fixture schema, and the mock helper |

## How to use it in S6b

- **A hook calls the API function and never parses the answer itself.** `searchIFinderDocuments` already
  returns the page through `normalizeSearchPage`: every hit has every field, a denied hit is blanked,
  snippets are segments.
- **Errors.** In a `catch`, call `browserErrorOf(error)`. It returns `null` for an abort (show nothing,
  keep the old state) and otherwise `{ code, status, detail, details, errors, retryAfter, timeout }`.
  Branch on `code` (the state table in frontend.md 1.11); show `detail` only where the table says so.
  `errors[].pointer === '/q'` with `code: 'QUERY_SYNTAX'` marks the query field invalid.
- **Unit tests.** Mock the module with the helper:

  ```js
  jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
    require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
  );
  ```

  Then `api.__control.rejectNext('searchIFinderDocuments', 'rate-limited', { retryAfter: 30 })`,
  `hangNext(name)` for the "newer search aborts the first" test, `deferNext(name)` for a late answer.
  The batch adds live in `projects.js` and `adminApi.js`; the helper's JSDoc shows how to mock them with
  the same controls.
- **Playwright.** `const ifinder = await mockIFinderBrowser(page)` before `page.goto`. `ifinder.requests`
  records each call's body. `{ errors: { search: 'timeout' } }` answers a route with a problem fixture.
  The search for `keine-treffer` answers with no hits.

## Decisions taken in S6a (open in the plan)

Each is small and reversible; the route owners review them with the fixtures.

1. **Hit `source`** is a string (iFinder's source name), not frontend.md's `{ label }`.
2. **Hit `fileType`** is the closed set of frontend.md 1.4 (`pdf`, `word`, `excel`, `powerpoint`, `email`,
   `web`, `image`, `other`). frontend.md's `fileTypeLabel`, `restricted`, `addable` and `notAddableCode` are
   not in plan 4.3 and are left out; the client translates the type.
3. **Denied hit** (plan 2.3): `access: 'denied'`, `documentId` kept, every other field `null` or `[]`.
   `access` is absent on a readable hit. `normalizeHit` blanks a denied hit even if the server sent more.
4. **Tree values in E4** carry `node`: the whole path the server built from the request's `node` plus the
   term. `value`/`label` are the last level, as in plan 4.3.
5. **E3 facet blocks** take backend.md 1.3's shape (`values[{ value, label, count, selected }]`,
   `hasMore`), not frontend.md's (`items`, `complete`). Only terms facets carry counts in v1.
6. **E2 facets** keep backend.md's optional `expanded` and the date facet's `presets`; frontend.md's
   `multi`, `defaultSort` and `browseSort` are not in the contract.
7. **E3 body**: `q` is always sent (`''` browses); `null` and `undefined` members are left out; members the
   plan does not list are dropped, because the server schema is strict.
8. **Batch items** use `provenance.origin: 'linked'`, the value a linked item gets today; the metric's
   `origin: batch` is a telemetry label, not provenance.
9. **`IFINDER_FACET_UNAVAILABLE`** fixture title "The folder view of iFinder is not available." is a
   proposal; S4b registers the code and the text in `shared/i18n`.
10. **`INTEGRATION_SCOPE_NOT_ALLOWED` `details.available`** lists profile ids.
11. **No client cache** in the API module: the hooks cache per dialog (frontend.md 1.6).

## Things noticed, not changed

- `handleApiResponse` logs every failure with `console.error`, aborts included, so each replaced search
  writes "API Error: canceled" to the console. A one-line skip for `isAbort` there would silence it.
- The response interceptor of `api/client.js` retries a GET that got no response after one second. An
  aborted GET (E1, E2) therefore rejects one second late. The sequence guard of the hooks makes this
  harmless; skipping the retry for a cancellation would make it immediate.
- There is no request id in iHub's responses yet, so the "request id for 5xx" of frontend.md 1.11 has
  nothing to read; `browserErrorOf` has no field for it.
