# S2 "Profile config, E1, E2": test traceability

**Date:** 2026-12-03
**Slice:** S2 of the [implementation plan](2026-12-02%2007%20Implementation%20plan.md) (section 5.2 S2;
4.1 routes, 4.3 shapes, 4.4 errors, 4.5 limits, 4.8 telemetry, 8.1 the CSRF/Origin row) and
[implementation/backend.md](implementation/backend.md) sections 1.4 (E1, E2), 1.9 and "Slice 2".
**Branch:** `feat/ifinder-browser-s2` (based on `feat/ifinder-browser-s1b`).

This page says which test proves which acceptance line, which decisions the slice took and why,
what the iFinder source says, and how to continue. Read it before you change a file listed here.

## How to run

```bash
# Node 24. Seed contents/ first in a fresh worktree, as CI does:
node -e "import('./server/utils/setupUtils.js').then(m => m.performInitialSetup())"
npm run test:server -- iFinderProfileConfig
npm run test:server -- ifinderBrowserRoutes.profiles
npm run test:server -- ifinderBrowser.metrics
npm run test:server -- ifinder          # every iFinder file, S1a's and S1b's included
env -u STAAN_API_KEY JWT_SECRET=ci-response-shapes-secret CI=true node scripts/check-response-shapes.js
```

## Where the code is

| What | File |
| --- | --- |
| E1 and E2, `ifinderGate`, `ifinderBrowserLimiter`, swagger blocks | `server/routes/integrations/ifinderBrowser.js` |
| The interactive request runner (abort, deadline, mapping, metrics), shared with the old pickers | `server/routes/integrations/ifinderRequest.js` `runIFinderRequest` |
| Facets, labels, sort orders, fallback, field catalog cache | `server/services/integrations/ifinder/profileConfig.js` |
| `facetConfig` and `translations` parsing, one cache with the profile list | `server/services/integrations/iFinderSearchProfiles.js` `parseSearchConfiguration`, `getUserSearchConfiguration` |
| The `profileId` rule | `server/validators/ifinderBrowserSchema.js` `parseProfileIdParam` (was `ifinderProfileSchema.js`, folded in by S3b) |
| The limiter (120/min per user, shared across workers) | `server/middleware/rateLimiting.js` `createIFinderBrowserLimiter` |
| CORS allow-list helpers (moved out of `setup.js`) | `server/utils/corsOrigins.js` `isListedCorsOrigin` |
| Fallback counter, `cross_origin_refused` | `server/telemetry/metrics.js` `recordIFinderProfileConfigFallback` |
| `ihub.retrieval.operation` | `server/telemetry/traces.js` `withRetrievalSpan(provider, fn, countOf, { operation })` |
| Labels | `shared/i18n/{en,de}.json` `ifinder.facets.*`, `ifinder.sort.*` |
| `getconfiguration` fixtures, derived from the iFinder source | `server/tests/fixtures/ifinder/getconfiguration/*.json` (each has a `_source` note) |
| Stand-in iFinder and app for route tests | `server/tests/helpers/ifinderBrowserApp.js` |

## Acceptance line → test

| Acceptance line | Test file → test (shortened) |
| --- | --- |
| Supported-version facets, kinds and labels, `source: "ifinder"` | `ifinderBrowserRoutes.profiles` → "a profile with its own facetConfig (iFinder 6.x) … is profile-config.json"; `iFinderProfileConfig` → "the 6.x default profile … order standard, hierarchical, date … cut to ten" |
| 403 → fallback `forbidden`, counter +1 | `ifinderBrowserRoutes.profiles` → "iFinder refuses the configuration (403) … reason forbidden and the counter rises by 1" |
| Legacy config → `legacy_facets`, counter +1 | `ifinderBrowserRoutes.profiles` → "facets use the legacy _facet.* names … legacy_facets" |
| No facet block → `unavailable`, counter +1 | `ifinderBrowserRoutes.profiles` → "a profile without a facet block … profile-config-fallback.json and the fallback counter rises by 1" |
| Id not in the caller's list → 403 `INTEGRATION_SCOPE_NOT_ALLOWED` + `details.available` | `ifinderBrowserRoutes.profiles` → "a profile id that is not in the caller list"; "the configured default only … refused rather than passed unchecked" |
| `If-None-Match` → 304 | `ifinderBrowserRoutes.profiles` → "sends If-None-Match with its ETag, then the answer is 304" |
| 121st call in a minute → 429 + `Retry-After` | `ifinderBrowserRoutes.profiles` → "Given 120 calls of one user within a minute, when the 121st comes" |
| Gate order 401, then Origin 403, then 404, then grant 403, problem+json | `ifinderBrowserRoutes.profiles` → "an anonymous caller … 401"; "an origin the allow-list does not name, when iFinder is not configured or the user has no grant … the Origin check runs first"; "no iFinder installation … reads a profile (E2) … 404"; "groups do not grant it … 403" |
| Origin: unlisted refused, `null` refused even when listed, cross-site/same-site without Origin refused, same-origin passes, no Origin passes | `ifinderBrowserRoutes.profiles` → "origin the CORS allow-list does not name … 403 FORBIDDEN"; "an allow-list that names the opaque origin null"; "no Origin and Sec-Fetch-Site %s … refused" / "… passes"; "an allow-list of * only … still refused"; "from iHub itself, from an origin the allow-list names, or without Origin" |
| `Cache-Control`: E1 and a fallback E2 `private, no-cache`, an iFinder E2 `private, max-age=300` | `ifinderBrowserRoutes.profiles` → "the fallback facets … private, no-cache and keeps its ETag"; "the profile list … private, no-cache"; "sends If-None-Match with its ETag, then the answer is 304" |
| Upstream failures via `toServiceError`, no sentinel or profile id in `detail` | `ifinderBrowserRoutes.profiles` → "the profile listing throws an IFinderError … runIFinderRequest maps it through toServiceError" (the runner's mapping only: the route falls back on iFinder failures) |
| A client abort is a stop on spans (`ihub.aborted`, no `error.type`) | `ifinderBrowser.metrics` → "the field catalog read in flight … the fields span is a stop"; `s2-qa-abort` → "no span of the request is marked as failed" |
| E2's profile id on no SERVER span | `telemetry-span-id-redaction` → "a SERVER span of the iFinder browser profile routes" |
| Malformed percent-encoding → 400, id on no sink | `s2-qa-privacy` → "a profile id that is not valid percent-encoding"; `errorMiddleware` → "the router URIError of a malformed path parameter" |
| Client abort aborts upstream, outcome `aborted`, no error log | `ifinderBrowserRoutes.profiles` → "the field catalog read in flight, when the client closes the connection"; "the profile list read in flight" |
| Label precedence; markup is plain text | `iFinderProfileConfig` → describe "labels" (five tests) |
| Metric label sets exactly allowed; privacy sentinel | `ifinderBrowser.metrics` → "every label set … is exactly an allowed one"; "a fallback reason outside the closed set … other"; "a sentinel profile id … neither is in a label, a span or a log line" |
| Strict parser over every fixture | `iFinderProfileConfig` → "Given %s, when it is parsed strictly" (runs over the directory) |
| Response shape contract | `tests/contract/response-shapes.json` (E1 answers 404 in the seed, E2 skipped: no parent entry) |

## What the iFinder source says

- `getconfiguration` is `GetConfigurationAction.java:20-35` (`ifinder/webapp/service/.../searchbar/action/`),
  wrapped in `BasicResult` (`results`, `systemData`; `.../searchbar/results/BasicResult.java:17-34`) and
  written by Gson by field name, nulls left out (`core/common/.../json/Json.java:21-26`).
- A source is `SourcesHandler.Source` (`.../searchbar/handlers/SourcesHandler.java:219-241`): `value`,
  `name`, `filter`, `isDefault`, `searchFieldConfig`, `facetConfig`. `Source.toMap()` (`default`,
  `facetfields`) is only used by `toString()`; `GetConfigurationActionTest.java:54` prints that form and
  misleads. `MiddlewareIntegrationTest.java:81-82` confirms the wire form.
- `facetConfig` is `SourcesHandler.Facets` (lines 105-141): lists of `{ name }` for `hierarchical`,
  `expanded`, `alphabetical` (= sorted), `standard`, `knowledgemap`, `dateFilter` (= datepicker), and
  `languageFilter` with `hasMonolingual`.
- `isDefault` is true for the **first** assigned profile (`SourcesHandler.java:70-85`), not the user's
  choice; that is the separate `{ defaultSource }` block (`GetConfigurationAction.java:27`,
  `DefaultSourceHandler.java:10-29`), the stored source `value` or `""` (`DefaultSourceProcessor.java:41-48`).
  S1a read `isDefault` as the user's choice. The S2 follow-up applies the searchbar's order
  (`SearchProfiles.ts:218-244`): `defaultSource` when it names a listed source, then `isDefault` (or the
  legacy `default`), then the first source. Tests: the `E1 default profile` block of
  `ifinderBrowserRoutes.profiles.test.js`. Note that a listed installation `defaultSearchProfile` still
  comes first in `iFinderScopes.listScopes`, before the user's choice.
- `$$LANG$$` in a facet name is resolved with the UI language (`FacetsConfiguration.java:43, 328-357`).
  iHub sends no `appLanguage`, so iFinder uses the installation's default UI language
  (`SourcesHandler.java:77-78`, `Locales.java:17-28`); the resulting name, such as
  `sourceName#de.keyword`, holds a `#` and is dropped.
- Translations: `{ translations: { <key>: { label_<lang>_<LANG> } } }` (`ConfigurationHandler.java:43-50,
  115-161`). The searchbar reads a facet label under `ifs.filter.<field>` (`ifs-constants.ts:11`,
  `ifs-language.ts:336-353`).
- Versions established: the 6.x form (`6.x-current.json`, from `defaultConfiguration.yaml:199-247, 301-325`)
  and profiles with pre-6 `_facet.*` names (`legacy-facet-names.json`, from `config.cfg:155-166`).

## Decisions taken in S2

- `capabilities.tree` is `false` until S4b; the route tests compare E1 with every `profiles*.json`
  fixture with `capabilities` set to `{ tree: false }` (`profiles-no-tree.json` matches as is).
- E2 checks the id against the caller's listed profiles itself instead of `validateScope`, which lets an
  id pass unchecked when the list could not be read. A miss is 403 with `details.available`.
- Facet order: first appearance in `standard`, `hierarchical`, `dateFilter`; at most 10. Kind `tree` if
  in `hierarchical`, `date` if in `dateFilter`, else `terms`. Names that are not field ids are dropped;
  all dropped is `unreadable`; any `_facet.*` name is `legacy_facets`; an empty block is no facets.
- Fallback reasons: the listing fell back after a 403 → `forbidden`, otherwise → `unavailable` (no second
  read); a failed re-read 403 → `forbidden`, unreadable answer → `unreadable`, else `unavailable`; profile
  missing from the configuration or without `facetConfig` → `unavailable`; malformed → `unreadable`.
- Sort orders: relevance always; the date orders unless the field catalog says `modificationDate` does not
  sort. The catalog (`getFields`, no progress event) is cached per base URL for 10 minutes, answers only.
  Concurrent callers share one read per base URL; the read is aborted when the last caller has gone. It is
  not read when the listing says `forbidden`, is dropped with the profile lists
  (`iFinderSearchProfiles.onReset`), and a failure is logged once, at warn.
- `detail` texts reuse the existing messages; tests compare `type`, `title`, `status`, `code`,
  `details`/`errors` with the fixtures. Differences from the fixtures' `detail`: `AUTH_REQUIRED` says
  "authentication required", `INTEGRATION_NOT_GRANTED` "Your groups may not use iFinder",
  `INTEGRATION_SCOPE_NOT_ALLOWED` "This iFinder search profile is not available to you".
- No release note: the browser has no client until S6c, whose feature note (plan 7.6) covers it.

## Fix round after the S2 QA (2026-12-03)

The QA added `server/tests/s2-qa-*.test.js` (113 passing tests and 5 `DEFECT:` tests). One commit per
finding or group; a fixed `DEFECT:` test lost only its prefix.

| Finding | What changed | Proven by |
| --- | --- | --- |
| 1 Abort marks spans failed | `isAbortError` (`telemetry/spans.js`) treats `kind: 'aborted'` as a stop, for S1b's search spans too | `s2-qa-abort` "no span … marked as failed"; `ifinderBrowser.metrics` "the fields span is a stop" |
| 2 Profile id on SERVER spans | `ID_SEGMENTS` (`telemetry/spanRedaction.js`) redacts `/integrations/ifinder/profiles/<id>` to `{profile}` | `telemetry-span-id-redaction` |
| 3 Malformed percent-encoding → 500 | `toErrorResponse` maps a `URIError` with a 4xx status through `classifyHttp` (fixed text, debug log) | `s2-qa-privacy`; `errorMiddleware` |
| 4 Gate order | Origin, then configured, then grant | `ifinderBrowserRoutes.profiles` "the Origin check runs first" |
| 5 `Sec-Fetch-Site`, `null` | No Origin + `cross-site`/`same-site` refused; `isListedCorsOrigin` never lists `null` | `ifinderBrowserRoutes.profiles` (three tests) |
| 6 `Cache-Control` | See the table above; swagger names both values, E1 lists 504, E2 no longer 502 | `ifinderBrowserRoutes.profiles` |
| 7 Field catalog | See "Sort orders" above; `getFields({ logFailures: false })` | `iFinderProfileConfig` "one shared catalog read per base URL" (four tests), "not asked for at all", "logged once, at warn" |
| 8 Cache hygiene | Only `ifs.filter.*` keys and `label_xx_XX`; control and bidi characters stripped; names cut to 200; expired entries swept on write | `iFinderProfileConfig` "what the per-user cache keeps" (five tests) |
| 9 Limiter wrapper | Counts `rate_limited` only for `RATE_LIMITED` | `s2-qa-limiter` "the limiter store fails" |
| 10 Default after the allow-list | `ifinder/defaultCandidates.js` keeps the candidates beside the parsed list; `listScopes` marks the first offered one | `s2-qa-profile-routes` "names a profile the allow-list does not offer"; `ifinderBrowserRoutes.profiles` (two tests) |
| 12, 13 Comments, names, docs | `$$LANG$$` comment; three test names; C11 in `implementation/security.md` says the uniform 403 | — |

Left open, waiting for the coordinator:

- **11, a pinned profile iFinder does not list.** Ready as a patch, not committed: the chat input picker
  and the task scopes section would then show the "no-profiles" hint for such a profile, and the old
  project picker would count `fallback`. Validation and tool scope resolution do not change (`fixed`
  comes first in `validateScope`, `listingConfirms` and `askableProfiles`).
- **7, a 60 s failure cache of the catalog.** Not added: `s2-qa-profile-routes` "the field catalog
  fails (500) … and the next read asks again" asserts the opposite.
- **8, a 200-character cap on labels.** Not added: `s2-qa-profile-routes` "a very long label from
  iFinder … unchanged" expects a 5000-character label back whole. Profile names are cut.

## How to continue

- S3b (E3 search) and S4 (E4) add routes to `server/routes/integrations/ifinderBrowser.js` behind
  `authenticatedOnly, ifinderGate, ifinderBrowserLimiter` and run them through `runIFinderRequest`.
  `browserOperation(req)` maps a route path to its `ihub.ifinder.operation`; extend it.
- E3 can take a profile's facet ids from `getProfileConfig` (same cache, no extra request).
- S4b sets `capabilities.tree` and adds `facet_entries` spans (`RETRIEVAL_OPERATIONS` lists it already).
