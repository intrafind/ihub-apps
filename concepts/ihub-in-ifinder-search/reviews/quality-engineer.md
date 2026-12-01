# Review: quality engineering (2026-12-01)

Reviewer role: quality engineer. Subject: `../README.md` (decisions D1-D8). This is a test strategy,
not test code. A junior should be able to pick up any row below and write the test.

## 1. Risks, ranked

| # | Risk | Why it is likely | Caught by |
|---|---|---|---|
| R1 | A user sees what they may not (false positive) | Three id worlds (iHub user id, JWT `sub`, iFinder principal) and two ACL engines | ACL matrix on a real iFinder (section 3) |
| R2 | Deleted content stays findable | Seven delete paths, processor race (README section 4), 10 h preview cache | Data-protection suite (section 6) |
| R3 | Enabling the `ihub` source check changes other sources | iFinder README: "Defining any source-checks entry replaces the built-in defaults (allow-public + ldap)" | Regression baseline on iFinder side (section 4) |
| R4 | Revocation lags a day | UserInfo expiry is one day | Lag tests (section 3.2) |
| R5 | Chats invisible to their owner | The chat token is the owner's `sub`, but the `ihub` source check uses the `ihub` retriever's tokens only | Matrix row "owner", column "chat" |
| R6 | Silent backlog | Outbox grows when iFinder rejects pushes (TLS, 403, preview flag off) | Chaos + observability tests |
| R7 | Load spills onto other connectors | `PUT` replaces the document, so every chat update and rename re-extracts and re-embeds | Load profiles (section 7) |

## 2. Test levels and where they run

| Level | What | Where | Pattern to copy |
|---|---|---|---|
| Unit (iHub) | Token computation, docId/installation id, outbox coalescing, hash skip, debounce, transcript rendering, item-kind filter, kill switch | `server/tests/*.test.js`, PR CI | `projects-ifinder-tier.test.js` |
| Unit (iFinder) | `ihub` retriever, source-check wiring, card templates | iFinder Jenkins | `NextcloudACLRetrieverTest`, `NextcloudSourceCheckWiringIsolatedJVMTest` |
| Contract | The three interfaces below, from shared JSON fixtures | Both CIs | `NextcloudEndToEndContractTest` (WireMock); iHub `tests/contract/` |
| Integration (iHub) | Outbox, push worker, reconciler, endpoints against **FakeFinder** (a recording Indexing API plus a toy permission check) | PR CI | `projects-ifinder-stubs.test.js` |
| Fault | Kill points in push worker and reconciler | `npm run test:faults` (nightly), smoke on PR | `server/tests/faults/`, `KILLPOINTS.md` |
| E2E (iHub) | Ctrl+K, `?item=` deep link, admin switches, against FakeFinder | Playwright, PR CI | `tests/e2e/`, `tests/security/authz/` |
| E2E (real) | ACL matrix, lag, deletes, previews, cards, chaos | Shared integration system (section 8) | new |
| Load | Chat churn, bulk import, principals endpoint | `tests/load` lab, per release | `tests/load/profiles/*.json` |

**Contracts.** Each one is a set of JSON request/response fixtures checked into iHub
(`tests/contract/search-index/`) and copied into the iFinder module tests. A change to a fixture
breaks both sides.

| Interface | Cases that must exist |
|---|---|
| iHub → Indexing API | `PUT` with `contentExtraction.status: pending`, `accessInfo.download.itemType/itemId`, tokens, `cust.ihub.*`; `DELETE` of a missing id (404 is success); 401, 403 (no `fa_index_write`), 404 (preview flag off), 429, 5xx; body size limit |
| Access service (`DownloadHandlerHttp`) → content endpoint | Bearer ok; wrong or missing credential 401; other service principal 403; deleted 404 (no retry); link kind 404; original with correct `Content-Type` and file name; extracted-text fallback; chat transcript; docId with `../`, `%2f`, foreign installation id |
| Retriever → principals endpoint | Known user; unknown user (`{items: []}`, 200); user id in every format iFinder sends (`DOMAIN\user`, UPN, lower-cased by `ToLower`/`Normalize`); 5,000 tokens; iHub 5xx and timeout must not be cached as "no tokens" |

## 3. Permission test matrix

### 3.1 Visibility

Every fixture entity carries a unique canary string (`CANARY-UPI-7f3a`). A test signs in as the
row's principal, searches for each canary and asserts the **exact** set of hits. A false positive
fails the release; a false negative fails the step.

Columns: UPI = user project item, API = admin project item, App = admin app, PApp = personal app,
ChatP = chat in a project written by another member, ChatX = private chat of another user.

| Principal | UPI | API | App | PApp | ChatP | ChatX |
|---|---|---|---|---|---|---|
| Owner | Y | —¹ | —¹ | Y | Y (own) | Y (own) |
| User member (role `user` or `editor`) | Y | Y² | Y³ | Y | **N** (D4) | N |
| Group member through IdP `mappings` | Y | Y² | Y³ | Y | N | N |
| Member through an inherited group | Y | Y² | Y³ | Y | N | N |
| Signed-in user, only "Global" applies | Y⁴ | Y⁵ | Y³ | Y⁴ | N | N |
| Catalog user (project published) | Y | Y⁵ | Y³ | — | N | N |
| Admin without membership | **N**⁶ | Y | Y | N | N | N |
| Anonymous | N | N | N | N | N | N |
| User removed from the group | N after revoke lag | N | N | N | N | N |
| Never signed in to iHub, in the group | Y with Q1 option A, N with option B | same | same | same | — | — |
| Renamed user, case-different login | Same as the original row: no split, no merge with another user | | | | own chats still Y | |

¹ Admin projects and apps have no owner; content admins fall under "Admin".
² If the principal may use an app, workflow or agent that links it.
³ If a group of the principal lists the app in `permissions.apps`.
⁴ Only when shared with everyone.
⁵ Only when published ("Everyone signed in").
⁶ The compliance read of `projectAccess.js` is not a search right (my decision, section 11).

**Ctrl+K.** It queries iFinder as the user, so the matrix is the same, with two differences:
anonymous users get today's local app search only, and **opening** any hit re-checks the live iHub
ACL, so a revoked user gets "not found" at once even while the hit is still listed.

Each row runs twice: Global as `S-1-1-0` and Global as a directory group (D3). With `S-1-1-0`, the
anonymous row is also run against an iFinder search profile that allows anonymous search.

### 3.2 Lag after a change

| Change | iFinder search and Ctrl+K | Target used by the test |
|---|---|---|
| Item, project or app created or edited | push + extraction + 10 s refresh | ≤ 5 min p95 |
| Rename (document is replaced) | Hit must stay findable by title during re-extraction | 0 gap |
| Chat message | debounce + extraction | ≤ debounce + 5 min |
| Share granted to user or group | UserInfo refresh | ≤ expiry (24 h), documented |
| Shared with everyone, published, unpublished | Document push (the Global token is on the document) | ≤ 5 min |
| Share removed, group membership removed, app permission removed | UserInfo refresh | ≤ 5 min with refresh call (Q2); else a written product decision |
| Any delete, including retention and user deletion | Index, passages, preview, thumbnail | ≤ 5 min |

## 4. Plan per delivery step

**Step 0, spike.** No automated tests; answer, with evidence, the questions in section 10 that
block test design (source-check combination, `S-1-1-0` and anonymous, passages on `DELETE`).

**Step 1, already in iFinder (D5).** Unit: URL normalization per picker, the `contentHash` function
against iFinder's output on the 42-file corpus (`npm run loadtest:corpus`). Integration: the check
runs with the user's JWT, never the technical user; an unreadable match is not offered and its
existence is not revealed; iFinder down or slow (> 2 s) copies as today. E2E: "link instead" and
"keep a copy" on upload and on each picker.

**Step 2, apps and projects.** Unit: token set per entity, fail closed (no token, no push),
coalescing, hash skip, kill switch deletes per entity. Contract: all three suites. Integration:
multi-instance outbox (two workers, `two-workers.fault.test.js`), lock failover during a push,
reconciler after an index wipe. iFinder side: retriever WireMock IT (auth, proxy, redaction of
credentials, as `NextcloudACLRetrieverIT`), source-check wiring test, and a **regression
baseline**: the same queries for LDAP-secured and public documents return the same hits before
and after the `ihub` source check is added (R3). Security: matrix columns API, App, PApp; principals
endpoint reachable only by the retriever's principal; SSL whitelist test with a whitelisted and a
non-whitelisted iFinder host (CLAUDE.md rule). Observability: labels from the closed set, no ids or
names on spans (as the existing telemetry tests).

**Step 3, project documents.** Every copy kind is pushed, every link kind and `page` is not,
`project-item` only as its target, smart-collection projects only as the project. Content endpoint:
auth, traversal, streaming of a 200 MB original, encrypted text decrypted. `excludedFromAi` is
searchable but filtered in Ragtime. Deletes: section 6. Chaos: section 5. Load: bulk import.

**Step 4, Ctrl+K.** Playwright on root and subpath (`playwright.subpath.config.js`), cold load of
`/projects/:id?item=`; if `/chats/:chatId` is added, the known-routes test and a subpath cold load.
Axe baseline (`accessibility.spec.js`). iFinder down: local app search plus a message.

**Step 5, project knowledge.** A fixed question set per test project, answered with BM25 and with
the provider; the provider must not answer worse on a scored rubric. A fresh upload is used in the
next chat (local fallback). `excludedFromAi` never enters the prompt. iFinder down: local provider.

**Step 6, chats.** Off by default. Never `temporary`, never shares, blocked when `identityMode`
pseudonymizes (also when switched on **after** chats were indexed: they must be deleted). Owner
only, including project members (column ChatP). The transcript leaves out tool payloads, retrieved
text, attachments and base64 images. Email change of the owner re-pushes the token. Load: churn.

## 5. Chaos and failure

New kill points (listed in `KILLPOINTS.md`): `search-index-before-put`,
`search-index-after-put-before-ack`, `search-index-reconcile-mid-run`.

| Fault | Expected |
|---|---|
| Crash between `PUT` and recording the hash | Next run pushes again; no lost and no doubled document |
| Crash after the outbox record is removed, before `PUT` | Reconciler pushes it within one run |
| Lost `document.put` event (blob store writes publish nothing) | Reconciler finds it |
| iFinder down 1 h, then back | Outbox drains at the rate limit, no 4xx storm, oldest-entry gauge alerts |
| iFinder index wiped or rebuilt | Reconciler restores; this needs it to compare against iFinder, not only local hashes |
| iHub down during extraction | Processor retries, document not marked failed for good |
| iHub down during UserInfo refresh | Last answer kept; a never-retrieved user sees nothing (fail closed) |
| Push during extraction, delete during extraction | State converges within one reconcile run; the deleted document does not reappear |
| Kill switch off, then on | All iHub documents gone, then all back |
| `fa_index_write` revoked, preview flag off, TLS error | Push fails visibly (admin status, metric), outbox kept |

## 6. Data protection

For each delete path in README section 7 (project, item, chat, chat retention, per-user cap,
project retention, user deletion, entity switched off), one test asserts, on the real system,
that within 5 minutes: the document, its passages and embeddings, preview and thumbnail are gone,
and the content endpoint answers 404. Also: autocomplete and suggestions contain no title of a
deleted document; a pseudonymized installation never gets chats; `docs/projects-data-protection.md`
states plaintext in OpenSearch (review check, not a test).

## 7. Performance and load

New `tests/load/profiles`, with FakeFinder in CI smoke and the real iFinder in the lab:

| Profile | Shape | Pass |
|---|---|---|
| `search-index-churn` | 1,000 active chats, 5,000 messages/h, 200-turn chats | Outbox oldest entry < 15 min; pushes ≤ active chats per debounce window; extraction backlog drains |
| `search-index-bulk` | 500 projects × 50 items (the sources-to-admin-projects upgrade looks like this) | Fully searchable within the agreed time; a canary connector document's index lag rises < 20 % |
| `search-index-principals` | 20,000 users refreshed per day, users with 2,000 and 5,000 tokens, 50,000 projects | p95 < 200 ms; search with 5,000 tokens succeeds (OpenSearch clause limits) |

## 8. Environments, test data, what CI cannot cover

**What exists.** iFinder has no test instance that iHub's GitHub Actions can start: its ITs use
Testcontainers with internal search-engine images (`core/docker-searchengine-insight-qa`) and
Spring slices, and the Nextcloud work uses a docker-compose stack for the **source** system only
(`ifinder/source-systems/nextcloud/dev`), WireMock contracts and a fake client end to end.

| Environment | Runs | Owner |
|---|---|---|
| E1 iHub PR CI | Unit, contract, FakeFinder integration and e2e, fault smoke | iHub |
| E2 iHub nightly | Full fault tier, load smoke | iHub |
| E3 iFinder Jenkins | Retriever, source check, extraction job with an `ihub` source against WireMock, cards | iHub team (D6) |
| E4 Shared integration system | Real iFinder 6.10 + iHub main, Keycloak and OpenLDAP, nightly deploy; matrix, lag, deletes, chaos | iHub team; needs a licence and a self-hosted runner or Jenkins job |
| E5 Load lab | `tests/load/k8s` per release | iHub |

**Test data.** Users: `alice` (owner), `bob` (user member), `carol` (IdP group mapped through
`mappings`), `dave` (inherited group), `erin` (no relation), `frank` (catalog), `admin`, `gina`
(removed during the test), `henry` (in LDAP, never signed in to iHub), `Ivan.Petrov` and
`ivan.petrov`, `judy` whose email changes, and a recycled email reused by a new user. Entities:
one per matrix column and per sharing kind, plus temporary, `projectPrivate` and shared chats.
Seeded by a script like `tests/security/authz/principals.js`, idempotent.

**CI cannot cover:** real permission evaluation and UserInfo timing, IdP group resolution for
users who never signed in, real extraction, previews and cards, OpenSearch limits, Ragtime filters,
cross-version behaviour. These run only on E4 and E5, so E4 is a release gate, not optional.

## 9. Pre-mortem: the bug a customer found

1. **Anonymous extranet search showed "Global" projects.** Global was `S-1-1-0`, and the
   `allow-public` check showed it to an anonymous profile. Caught by: anonymous row with `S-1-1-0`.
2. **All SharePoint results vanished after the upgrade.** The `ihub` source-check entry replaced
   the built-in `allow-public` and `ldap` defaults. Caught by: regression baseline (step 2).
3. **A new employee found her predecessor's chats.** The chat token was the email, and the address
   was recycled. Caught by: recycled-email test data.
4. **Owners never found their own chats.** The chat's `sub` token was not among the `ihub`
   retriever's tokens. Caught by: matrix owner/ChatX on E4.
5. **A GDPR deletion was "done" but the document was found three weeks later.** The processor's
   write resurrected it, and the reconciler compared only local hashes. Caught by: delete during
   extraction plus index-wipe chaos.
6. **`Ivan.Petrov` found nothing.** iFinder lower-cased the id, iHub stored it with capitals.
   Caught by: case-different row and the principals contract.
7. **A restored server doubled every hit.** A new installation id after the restore; the old
   documents were never deleted. Caught by: upgrade test "restore to a new host".
8. **A reorganization left people in a confidential project for a day.** Caught by: revoke lag test.
9. **Connector crawls stalled for two days after an upgrade.** The sources-to-admin-projects
   migration re-pushed everything. Caught by: `search-index-bulk` with a canary connector.
10. **A deleted contract's preview was still served.** Caught by: preview check in section 6.
11. **A department never found its project.** Its members had never signed in to iHub (Q1
    option B). Caught by: `henry`, with the expectation written down.

## 10. Questions nobody has asked yet

1. How do source checks combine when a document matches both `allow-public` (`S-1-1-0`) and
   `sourceName: ihub-<inst>`, and do the owner-`sub` tokens of chats count under the `ihub` check?
2. Can the technical user list `sourceName:ihub-<inst>` ids? Without that, the reconciler cannot
   repair a wiped index or catch resurrected documents.
3. Does `DELETE` remove passages, embeddings, suggestions, saved-search alerts and notification
   snippets, and what about OpenSearch snapshots?
4. Do other iFinder features (summaries, NER enrichments, curated recommendations, notifications)
   read iHub documents, and with which permission check?
5. What lag does the product promise for revocation? Without a number there is no test.
6. Is iHub's "Everyone signed in" the same population as iFinder's `S-1-1-0` (guests, other
   tenants, `TenantPermissionCheck`)?
7. Which iFinder versions does an iHub release support, and how does iHub detect a missing
   preview flag or extraction job at startup?
8. A staging iHub pointed at a production iFinder: what stops it pushing test data?
9. Who owns E4, its licence and its IdP?

## 11. Decisions I took on my own

1. Canary-string oracle with exact-set assertions; a false positive blocks a release.
2. FakeFinder in PR CI; the real iFinder only on E4, nightly and as a release gate.
3. Admin compliance read does not mean search visibility (admin row, UPI = N).
4. Anonymous never gets an iFinder hit, under both D3 options.
5. Lag targets in section 3.2 are my proposals, used as test thresholds until product sets them.
6. Contract fixtures live in iHub and are copied into iFinder; iHub is the source of truth.
7. Chaos uses the existing kill-point fault tier, not a new harness.

## 12. Exit criteria per step

| Step | Exit when |
|---|---|
| 0 | Spike report with measured lag and written answers to questions 1-3 |
| 1 | URL match exact for all pickers; `contentHash` parity measured (or fallback chosen); no offer for unreadable documents; iFinder down does not block uploads |
| 2 | Contracts green in both CIs; matrix columns API, App, PApp 100 % on E4 with zero false positives; regression baseline unchanged; revoke lag meets the agreed number; reconciler restores a wiped index; SSL and telemetry tests green |
| 3 | Every copy kind indexed, no link kind; all delete paths pass section 6; delete-during-extraction converges; bulk profile passes |
| 4 | Ctrl+K e2e on root and subpath; anonymous local only; axe baseline holds; matrix via Ctrl+K green |
| 5 | Rubric score not below BM25; `excludedFromAi` never in a prompt; both fallbacks tested |
| 6 | Column ChatP = N and ChatX owner-only on E4; temporary, shares and pseudonymized never indexed; retention, cap and user deletion propagate; churn profile passes |
