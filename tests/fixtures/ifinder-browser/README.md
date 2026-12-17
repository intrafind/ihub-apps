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
express (cursor structure, facet counts, profile variants, batch partition, problem titles against
`shared/i18n/en.json`, sample data) by `tests/unit/client/ifinder-browser-fixtures-contract.test.jsx`: a
file that no longer matches plan 4.3 fails there before it misleads anyone.

## Who reads them

| Reader                            | File                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------- |
| Both mocks                        | `tests/utils/ifinderBrowserAnswers.js`: which fixture answers which request (one table) |
| Client unit tests                 | `tests/unit/client/helpers/ifinderBrowserApiMock.js` (jest module mock)                 |
| Playwright specs                  | `tests/e2e/helpers/ifinderBrowserRoutes.js` (`page.route` handlers)                     |
| Server route tests (slices S2–S5) | import the file and compare the route's answer with it                                  |

## Responses

| File                              | Route                                                                                                                | Plan        | What it shows                                                                                                                                                                                                        |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profiles.json`                   | E1 `GET /api/integrations/ifinder/profiles`                                                                          | 4.3 E1      | Three profiles, `contracts` the default, nothing fixed, folder facet available                                                                                                                                       |
| `profiles-fixed.json`             | E1                                                                                                                   | 4.3 E1      | One profile that is fixed: only the default may be used                                                                                                                                                              |
| `profiles-single.json`            | E1                                                                                                                   | 4.3 E1      | The caller has exactly one profile, not fixed                                                                                                                                                                        |
| `profiles-hint-forbidden.json`    | E1                                                                                                                   | 4.3 E1      | iFinder refused the profile list (`hint: "forbidden"`): the configured default and allow-list, `source: "configured-default"`, names are the ids                                                                     |
| `profiles-no-tree.json`           | E1                                                                                                                   | 4.3 E1      | As `profiles.json`, with `capabilities.tree: false`: no Folder facet                                                                                                                                                 |
| `profile-config.json`             | E2 `GET /api/integrations/ifinder/profiles/contracts`                                                                | 4.3 E2      | The profile's own facets (terms, tree, date) and sort options, German labels                                                                                                                                         |
| `profile-config-fallback.json`    | E2 `GET /api/integrations/ifinder/profiles/offers`                                                                   | 4.3 E2      | `source: "fallback"` with `fallbackReason`: the fallback facet set, English labels                                                                                                                                   |
| `search-page1.json`               | E3 `POST /api/integrations/ifinder/documents/_search`                                                                | 4.3 E3      | Page 1 of 143 for `q: "rahmenvertrag"` in `contracts`, 20 hits with facet counts. Hit 1 is already in the project (`inProject`); every `fileType` occurs                                                             |
| `search-page2.json`               | E3 with `cursor` = page 1's `nextCursor`, `facets: false`                                                            | 4.3 E3      | Page 2: hits 21–40, `facets: null`, a cursor for page 3. No fixture answers page 3, so the mocks answer page 2 with `nextCursor: null` (a load-more flow ends there)                                                 |
| `search-empty.json`               | E3, a search without hits                                                                                            | 4.3 E3      | `items: []`, `total: 0`, `facets: []`                                                                                                                                                                                |
| `facet-values.json`               | E4 `POST /api/integrations/ifinder/facets/application.keyword/_search`                                               | 4.3 E4      | All values of the terms facet whose page 1 block says `hasMore` ("Show more"); its first five are page 1's, the counts add up to the total of 143                                                                    |
| `facet-values-document-type.json` | E4 `POST …/facets/cust.documentType.keyword/_search`                                                                 | S14         | The values of `cust.documentType.keyword`, a field added through "+ Add filter" (no facet of the profile); the counts add up to 143                                                                                  |
| `tree-root.json`                  | E4 `POST …/facets/navigationTree/_search` with `node: []`                                                            | 4.3 E4, 4.7 | The top level of the folder tree                                                                                                                                                                                     |
| `tree-child.json`                 | E4 `POST …/facets/navigationTree/_search` with `node: ["SharePoint", "Einkauf"]`                                     | 4.3 E4, 4.7 | The children of `SharePoint › Einkauf`                                                                                                                                                                               |
| `fields.json`                     | E8 `GET /api/integrations/ifinder/profiles/{profileId}/fields`                                                       | S14         | The fields "+ Add filter" offers for a listed profile, by label: a date field and three terms fields, none a facet of `profile-config.json`; one label is the bare field name                                        |
| `batch-partial.json`              | E5 `POST /api/projects/{projectId}/items` and E6 `POST /api/admin/projects/{projectId}/items` with `{ items }` (201) | 4.3 E5      | Five documents asked: two added, one already a member (hit 1), one skipped for the quota, one not found. `items` are the stored items of `added` and then `alreadyMember`, as S5's `ProjectService.addItems` answers |

### Decisions the plan left open

These are the S6a decisions (2026-12-03), with the review's corrections. The S6a handover note links here;
the route owners review them with the fixtures. Each one marked "backend.md" is recorded there too.

1. **No access mark on E3 hits** (backend.md E3). E3 searches as the caller, so iFinder returns only what
   the caller may open; a restore with `documentIds` simply leaves out ids that are no longer readable. Plan
   2.3 "Redacted items" (`access: 'denied'`) is about project items (S9b), not search hits. As defence in
   depth, `normalizeHit` blanks a hit to its `documentId` (and `inProject`) when it carries an `access`
   member that is not exactly `'granted'`; that member is not part of the contract.
2. **Hits.** `source` is iFinder's source name as a string, not frontend.md's `{ label }`. `fileType` is
   the closed set `pdf`, `word`, `excel`, `powerpoint`, `email`, `web`, `image`, `other`, decided by the
   server (backend.md 1.3); frontend.md's `fileTypeLabel`, `restricted`, `addable` and `notAddableCode` are
   not in the contract. `deepLink` is an absolute `http:` or `https:` URL; the client drops any other.
   `modifiedAt` is ISO 8601 in UTC. `selectable: false` (S3b) is present only on a hit whose `documentId`
   breaks the one document id rule (a space, a parenthesis, …): the server would refuse that id in a
   restore and in a project add, so the browser shows the hit but does not offer it for selection. No
   fixture hit carries it, since the server's tests read these files; the mocks answer one such hit for
   the query `nicht-auswaehlbar` (`UNSELECTABLE_QUERY` in `tests/utils/ifinderBrowserAnswers.js`).
3. **Snippets** are segments, never HTML: only iFinder's `<em>` became `match: true`. Text such as
   `<Stand 03/2025>` in hit 3 is text, as the server decodes entities.
4. **Tree values carry no `node`** (backend.md E4): `{ value, label, count, hasChildren }`, with `value` and
   `label` one folder level. The client builds the child's path as `[...requestNode, value]`
   (`childNodeOf` in `contract.js`), always as an array, never joined. `count` is a number (iFinder sends a
   string). `tree-root.json` and `tree-child.json` carry `hasChildren: true`, which the real server never
   sends: iFinder does not say whether a folder has children, so the server leaves it out and sends `false`
   only at `MAX_TREE_DEPTH`. Tests of that case strip it (`ifinder-browser-tree.test.jsx`, describe
   "iFinder does not say which folders have subfolders"; the e2e "folders as the real server sends them").
5. **Facet blocks** of page 1 (`facets[]`) have the shape of backend.md 1.3: `{ id, label, kind, values:
[{ value, label, count, selected }], hasMore }`, not frontend.md's (`items`, `complete`). `selected` marks the
   values the request's `filters` name. Only terms facets carry counts in v1.
6. **Profile listing.** `hint` is `forbidden`, `unavailable` or `no-profiles`, and `null` when there is
   nothing to explain (backend.md E1); every hint comes with `source: "configured-default"`, as
   `iFinderScopes.listScopes` sets it.
7. **Profile config.** `expanded` and the date facet's `presets` come from backend.md E2; frontend.md's
   `multi`, `defaultSort` and `browseSort` are not in the contract.
8. **Cursors are opaque** (backend.md 1.3). The client sends `nextCursor` back unchanged and never reads it.
   The fixtures carry example values in the structure of plan 4.3, `base64url({ v: 1, o, h })`, with the
   offsets 20 and 40 of the pages and a made-up `h` of 32 hex digits. The server (S3b) computes `h` as the
   first 32 hex digits of a plain SHA-256 over the canonical search and the user (no key, security.md
   S-D8: the cursor carries no authority), checks that it is exactly 32 lower-case hex digits and compares
   it in constant time. A server test that checks the binding computes its own cursors.
9. **E3 body.** `q` is always sent (`''` browses, also for a `q` that is `undefined` or `null`); other
   `null` and `undefined` members are left out; members the plan does not list are dropped, because the
   server schema is strict. A restore sends `{ q: '', documentIds }` (1–200 ids, never with a `cursor`;
   the client refuses anything else before sending). A restore is a lookup, not a search: the server
   refuses a `q` with text, `filters` that are not empty, any `sort` and a `cursor` beside `documentIds`
   with 400 `VALIDATION_FAILED` and one `NOT_WITH_DOCUMENT_IDS` item at each such member (`/q`,
   `/filters`, `/sort`, `/cursor`), and ignores `limit` and `facets` (backend.md E3). The mocks refuse the
   same members with `validation-not-with-document-ids.json`. A body that is not JSON gets 415
   `JSON_REQUIRED`; the client always sends JSON, so there is no fixture for it.
10. **Batch answer** (backend.md E5). `items` are the project items of `added` only, in that order: Undo
    removes exactly `items`, and an `alreadyMember` document was in the project before. They are serialized
    as the project routes serialize items, with `provenance.origin: "linked"` (what a linked item gets today;
    the metric's `origin: batch` is a telemetry label) and `cache: { ttlSeconds: 7200 }` as `buildItem` sets
    it for a link.
11. **Problems** (backend.md 1.5). `errors[]` entries are `{ pointer, code, message }`; `detail` and
    `message` are iHub's text and never echo `q`, `prefix` or filter values. The client reads a body as a
    problem only when its `type` starts with `urn:ihub:problem:`.
12. **`IFINDER_FACET_UNAVAILABLE`** fixture title "The folder view of iFinder is not available." is
    registered with the code in `shared/i18n` by S4a, which answers it for every folder facet
    (`details.reason: "unsupported"`) until S4b lists folders.
13. **`INTEGRATION_SCOPE_NOT_ALLOWED` `details.available`** lists profile ids. E2 and E3 answer it the same
    way, also when iFinder itself refuses the profile (its 403 or 404 on a search or a restore).
14. **No client cache** in the API module: the hooks cache per dialog (frontend.md 1.6).

## Errors (`errors/`, `application/problem+json`)

One file per row of plan 4.4. Each is a whole problem body: `type` (`urn:ihub:problem:<code>`), `title`
(the English text of `apiErrors.<code>` in `shared/i18n/en.json`), `status`, `detail`, `code`, and
`details` or `errors` where the row names them. A `Retry-After` header is not part of the body; the mocks
send `Retry-After: 30` with the 429.

| File                                     | Status | Code                            | Situation                                                                                                                                                         |
| ---------------------------------------- | ------ | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `validation-failed.json`                 | 400    | `VALIDATION_FAILED`             | A filter names a facet the profile does not have (`errors[].code: "UNKNOWN_FACET"`)                                                                               |
| `validation-query-syntax.json`           | 400    | `VALIDATION_FAILED`             | iFinder rejects the query syntax (`errors: [{ pointer: "/q", code: "QUERY_SYNTAX" }]`)                                                                            |
| `validation-unsupported-characters.json` | 400    | `VALIDATION_FAILED`             | E4: a folder level the internal API cannot carry (`code: "UNSUPPORTED_CHARACTERS"`)                                                                               |
| `validation-node-not-tree.json`          | 400    | `VALIDATION_FAILED`             | E4: a `node` for a facet that is no tree (`errors: [{ pointer: "/node", code: "FACET_NOT_TREE" }]`)                                                               |
| `validation-facet-kind-mismatch.json`    | 400    | `VALIDATION_FAILED`             | E3: values on a facet that is no terms facet, or a range on one that is no date facet (`errors: [{ pointer: "/filters/0/values", code: "FACET_KIND_MISMATCH" }]`) |
| `validation-invalid-sort.json`           | 400    | `VALIDATION_FAILED`             | E3: a sort order the browser does not offer (`errors: [{ pointer: "/sort", code: "INVALID_SORT" }]`)                                                              |
| `validation-too-many-added-fields.json`  | 400    | `VALIDATION_FAILED`             | E3/E4: filters on more than five fields added through "+ Add filter" (S14; `errors: [{ pointer: "/filters/5/facet", code: "TOO_MANY_ADDED_FIELDS" }]`)            |
| `validation-not-with-document-ids.json`  | 400    | `VALIDATION_FAILED`             | E3: a restore with a `q` that has text (`errors: [{ pointer: "/q", code: "NOT_WITH_DOCUMENT_IDS" }]`; `/filters`, `/sort`, `/cursor` likewise)                    |
| `invalid-cursor.json`                    | 400    | `INVALID_CURSOR`                | Cursor of another search or user                                                                                                                                  |
| `auth-required.json`                     | 401    | `AUTH_REQUIRED`                 | Not signed in                                                                                                                                                     |
| `integration-not-configured.json`        | 404    | `INTEGRATION_NOT_CONFIGURED`    | iFinder not configured                                                                                                                                            |
| `integration-not-granted.json`           | 403    | `INTEGRATION_NOT_GRANTED`       | No iFinder grant                                                                                                                                                  |
| `integration-scope-not-allowed.json`     | 403    | `INTEGRATION_SCOPE_NOT_ALLOWED` | Profile not in the caller's list (`details.available`: profile ids)                                                                                               |
| `not-found.json`                         | 404    | `NOT_FOUND`                     | Unknown `facetId` in the path, unknown or unusable `projectId`                                                                                                    |
| `integration-auth-required.json`         | 409    | `INTEGRATION_AUTH_REQUIRED`     | Token exchange has no stored sign-in                                                                                                                              |
| `forbidden-upstream.json`                | 403    | `FORBIDDEN`                     | iFinder answered 401 (`details.reason: "upstream"`)                                                                                                               |
| `rate-limited.json`                      | 429    | `RATE_LIMITED`                  | Ours or iFinder's rate limit                                                                                                                                      |
| `service-unavailable.json`               | 503    | `SERVICE_UNAVAILABLE`           | iFinder answered 503                                                                                                                                              |
| `upstream-error.json`                    | 502    | `UPSTREAM_ERROR`                | Other upstream failure (`details.reason: "unreachable"`)                                                                                                          |
| `ifinder-facet-unavailable.json`         | 502    | `IFINDER_FACET_UNAVAILABLE`     | The folder call is unsupported (`details.reason: "unsupported"`); the client hides the Folder facet                                                               |
| `timeout.json`                           | 504    | `TIMEOUT`                       | Interactive timeout                                                                                                                                               |
| `quota-files.json`                       | 413    | `QUOTA_FILES`                   | Batch add with no room at all (`details: { limit, used }`), nothing written                                                                                       |
| `document-not-readable.json`             | 403    | `DOCUMENT_NOT_READABLE`         | A smart collection's add refused as a whole: the user cannot read a document (`details.documentIds`), nothing written                                             |
| `collection-busy.json`                   | 409    | `COLLECTION_BUSY`               | A smart collection's add while another change holds the collection's lock                                                                                         |
| `ifinder-write-failed.json`              | 502    | `IFINDER_WRITE_FAILED`          | A smart collection's add that iFinder failed (`details: { outcome, added, not }`)                                                                                 |

`IFINDER_FACET_UNAVAILABLE` is the one new registry code (plan 2.4, decision 6). Slice S4a added it
to `shared/apiErrors.js`, with `apiErrors.IFINDER_FACET_UNAVAILABLE` in `shared/i18n/en.json` and
`de.json`; the title in the fixture is the registered English text.

A client that went away gets no response, so there is no fixture for it.

## Sample data

All names, companies, hosts and paths are made up: `Mustermann, Erika`, `Doe, Jane`, `Muster GmbH`,
`*.example.com`. Do not add real customer data, real people or real e-mail addresses.
