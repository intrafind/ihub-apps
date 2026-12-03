# iFinder browser fixtures

These files are the contract between the iFinder browser in the client and its server routes, written
down as data. The routes, request and response shapes and error codes are those of the implementation
plan, section 4 (`concepts/ifinder-project-browser/2026-12-02 07 Implementation plan.md`), and of
`concepts/ifinder-project-browser/implementation/backend.md` sections 1.2–1.7.

**Changing a file here is a contract change.** The client unit tests, the Playwright route mocks and the
server route tests all read these files, so a change has to keep both sides passing. Agree it with the
owners of the routes it touches first, then change the client, the server and the file in one pull
request. Keep the files pure JSON (no comments, no generated values): the server tests import them as
they are.

The shapes are checked by `tests/unit/client/ifinder-browser-api.test.jsx` ("fixture shapes") against the
strict schemas in `tests/unit/client/helpers/ifinderBrowserSchemas.js`, and the rules a schema cannot
express (cursor hash, denied hit, batch partition, problem titles against `shared/i18n/en.json`, sample
data) by `tests/unit/client/ifinder-browser-fixtures-contract.test.jsx`: a file that no longer matches
plan 4.3 fails there before it misleads anyone.

## Who reads them

| Reader                            | File                                                                    |
| --------------------------------- | ----------------------------------------------------------------------- |
| Client unit tests                 | `tests/unit/client/helpers/ifinderBrowserApiMock.js` (jest module mock) |
| Playwright specs                  | `tests/e2e/helpers/ifinderBrowserRoutes.js` (`page.route` handlers)     |
| Server route tests (slices S2–S5) | import the file and compare the route's answer with it                  |

## Responses

| File                           | Route                                                                                                                | Plan        | What it shows                                                                                                                                                                                                  |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profiles.json`                | E1 `GET /api/integrations/ifinder/profiles`                                                                          | 4.3 E1      | Three profiles, `contracts` the default, nothing fixed, folder facet available                                                                                                                                 |
| `profile-config.json`          | E2 `GET /api/integrations/ifinder/profiles/contracts`                                                                | 4.3 E2      | The profile's own facets (terms, tree, date) and sort options, German labels                                                                                                                                   |
| `profile-config-fallback.json` | E2 `GET /api/integrations/ifinder/profiles/offers`                                                                   | 4.3 E2      | `source: "fallback"` with `fallbackReason`: the fallback facet set, English labels                                                                                                                             |
| `search-page1.json`            | E3 `POST /api/integrations/ifinder/documents/_search`                                                                | 4.3 E3      | Page 1 of 143 for `q: "rahmenvertrag"` in `contracts`, 20 hits with facet counts. Hit 1 is already in the project (`inProject`), hit 7 has `access: "denied"` with its fields blanked; every `fileType` occurs |
| `search-page2.json`            | E3 with `cursor` = page 1's `nextCursor`, `facets: false`                                                            | 4.3 E3      | Page 2: hits 21–40, `facets: null`, a cursor for page 3 (which no fixture answers)                                                                                                                             |
| `search-empty.json`            | E3, a search without hits                                                                                            | 4.3 E3      | `items: []`, `total: 0`, `facets: []`                                                                                                                                                                          |
| `facet-values.json`            | E4 `POST /api/integrations/ifinder/facets/sourceName.keyword/_search`                                                | 4.3 E4      | All values of a terms facet ("Show more")                                                                                                                                                                      |
| `tree-root.json`               | E4 `POST …/facets/navigationTree/_search` with `node: []`                                                            | 4.3 E4, 4.7 | The top level of the folder tree                                                                                                                                                                               |
| `tree-child.json`              | E4 `POST …/facets/navigationTree/_search` with `node: ["SharePoint", "Einkauf"]`                                     | 4.3 E4, 4.7 | The children of `SharePoint › Einkauf`                                                                                                                                                                         |
| `batch-partial.json`           | E5 `POST /api/projects/{projectId}/items` and E6 `POST /api/admin/projects/{projectId}/items` with `{ items }` (201) | 4.3 E5      | Five documents asked: two added, one already a member (hit 1), one skipped for the quota, one not found                                                                                                        |

Notes on choices the plan leaves open (each also listed in the S6a pull request):

- **Hits.** `source` is iFinder's source name as a string. `fileType` is the closed set `pdf`, `word`,
  `excel`, `powerpoint`, `email`, `web`, `image`, `other`, decided by the server. `access` is absent on a
  readable hit; a denied hit keeps `documentId` (and `inProject` when set) and sends every other field as
  `null` or `[]`. `modifiedAt` is ISO 8601 in UTC.
- **Snippets** are segments, never HTML: only iFinder's `<em>` became `match: true`. Text such as
  `<Stand 03/2025>` in hit 3 is text, as the server decodes entities.
- **Tree values.** `value` and `label` are the last level only; `node` is the whole path the server built
  from the request's `node` plus that level, ready to send as the next `node` or as a filter
  `{ facet, node }`. `count` is a number (iFinder sends a string).
- **Facet blocks** of page 1 (`facets[]`) have the shape of backend.md 1.3: `{ id, label, kind, values:
[{ value, label, count, selected }], hasMore }`. Only terms facets carry counts in v1.
- **Profile config.** `expanded` and the date facet's `presets` come from backend.md E2.
- **Cursors** have the real format, `base64url({ v: 1, o, h })`, with `h` the first 16 hex digits of the
  SHA-256 of `{"profileId":"contracts","q":"rahmenvertrag","filters":[],"sort":"relevance","userId":"fixture-user"}`.
  A server test that checks the binding computes its own.
- **Batch items** are serialized as the project routes serialize items, with `provenance.origin: "linked"`
  (what a linked item gets today). The `items` are those of `added` and `alreadyMember`, in that order.

## Errors (`errors/`, `application/problem+json`)

One file per row of plan 4.4. Each is a whole problem body: `type` (`urn:ihub:problem:<code>`), `title`
(the English text of `apiErrors.<code>` in `shared/i18n/en.json`), `status`, `detail`, `code`, and
`details` or `errors` where the row names them. A `Retry-After` header is not part of the body; the mocks
send `Retry-After: 30` with the 429.

| File                                     | Status | Code                            | Situation                                                                                           |
| ---------------------------------------- | ------ | ------------------------------- | --------------------------------------------------------------------------------------------------- |
| `validation-failed.json`                 | 400    | `VALIDATION_FAILED`             | A filter names a facet the profile does not have (`errors[].code: "UNKNOWN_FACET"`)                 |
| `validation-query-syntax.json`           | 400    | `VALIDATION_FAILED`             | iFinder rejects the query syntax (`errors: [{ pointer: "/q", code: "QUERY_SYNTAX" }]`)              |
| `validation-unsupported-characters.json` | 400    | `VALIDATION_FAILED`             | E4: a folder level the internal API cannot carry (`code: "UNSUPPORTED_CHARACTERS"`)                 |
| `invalid-cursor.json`                    | 400    | `INVALID_CURSOR`                | Cursor of another search or user                                                                    |
| `auth-required.json`                     | 401    | `AUTH_REQUIRED`                 | Not signed in                                                                                       |
| `integration-not-configured.json`        | 404    | `INTEGRATION_NOT_CONFIGURED`    | iFinder not configured                                                                              |
| `integration-not-granted.json`           | 403    | `INTEGRATION_NOT_GRANTED`       | No iFinder grant                                                                                    |
| `integration-scope-not-allowed.json`     | 403    | `INTEGRATION_SCOPE_NOT_ALLOWED` | Profile not in the caller's list (`details.available`: profile ids)                                 |
| `not-found.json`                         | 404    | `NOT_FOUND`                     | Unknown `facetId` in the path, unknown or unusable `projectId`                                      |
| `integration-auth-required.json`         | 409    | `INTEGRATION_AUTH_REQUIRED`     | Token exchange has no stored sign-in                                                                |
| `forbidden-upstream.json`                | 403    | `FORBIDDEN`                     | iFinder answered 401 (`details.reason: "upstream"`)                                                 |
| `rate-limited.json`                      | 429    | `RATE_LIMITED`                  | Ours or iFinder's rate limit                                                                        |
| `service-unavailable.json`               | 503    | `SERVICE_UNAVAILABLE`           | iFinder answered 503                                                                                |
| `upstream-error.json`                    | 502    | `UPSTREAM_ERROR`                | Other upstream failure (`details.reason: "unreachable"`)                                            |
| `ifinder-facet-unavailable.json`         | 502    | `IFINDER_FACET_UNAVAILABLE`     | The folder call is unsupported (`details.reason: "unsupported"`); the client hides the Folder facet |
| `timeout.json`                           | 504    | `TIMEOUT`                       | Interactive timeout                                                                                 |
| `quota-files.json`                       | 413    | `QUOTA_FILES`                   | Batch add with no room at all (`details: { limit, used }`), nothing written                         |

`IFINDER_FACET_UNAVAILABLE` is the one new registry code (plan 2.4, decision 6). It is not in
`shared/apiErrors.js` yet; slice S4b adds it, with `apiErrors.IFINDER_FACET_UNAVAILABLE` in
`shared/i18n/en.json` and `de.json`. The title in the fixture is the proposed English text.

A client that went away gets no response, so there is no fixture for it.

## Sample data

All names, companies, hosts and paths are made up: `Mustermann, Erika`, `Doe, Jane`, `Muster GmbH`,
`*.example.com`. Do not add real customer data, real people or real e-mail addresses.
