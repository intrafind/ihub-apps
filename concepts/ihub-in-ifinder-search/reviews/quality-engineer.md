# Review: quality engineering (2026-12-01)

Test strategy for `../README.md` (D1-D8). A junior should be able to pick up any row and write the test.

## 1. Risks, ranked

| # | Risk | Why it is likely | Caught by |
|---|---|---|---|
| R1 | A user sees what they may not | Three id worlds: iHub user id, JWT `sub`, iFinder principal | ACL matrix on a real iFinder (section 3) |
| R2 | Deleted content stays findable | Seven delete paths, the processor race (README section 4), the 10 h preview cache | Section 6 |
| R3 | The `ihub` source check changes other sources | iFinder's security README: "Defining any source-checks entry replaces the built-in defaults (allow-public + ldap)" | Regression baseline (step 2) |
| R4 | Owners never find their own chats | The chat token is the owner's `sub`; the `ihub` check uses the `ihub` retriever's tokens | Matrix, owner row |
| R5 | Revocation lags a day | UserInfo expiry is one day | Section 3.2 |
| R6 | Silent backlog | Pushes rejected (TLS, 403, preview flag off) while the outbox grows | Sections 5 and 7 |

## 2. Test levels and where they run

| Level | What | Where | Pattern to copy |
|---|---|---|---|
| Unit (iHub) | Tokens, docIds, outbox coalescing, hash skip, debounce, transcript rendering, item-kind filter, kill switch | `server/tests`, PR CI | `projects-ifinder-tier.test.js` |
| Unit (iFinder) | Retriever, source-check wiring, cards | iFinder Jenkins | `NextcloudACLRetrieverIT` |
| Contract | The three interfaces below | Both CIs | `NextcloudEndToEndContractTest`, iHub `tests/contract/` |
| Integration | Outbox, push worker, reconciler, endpoints against **FakeFinder**: a recording Indexing API plus a toy `aclAllows` check fed by the principals endpoint | PR CI | `projects-ifinder-stubs.test.js` |
| Fault | Kill points in push worker and reconciler | Nightly, smoke on PR | `server/tests/faults/` |
| E2E (iHub) | Ctrl+K, `?item=` link, admin switches, against FakeFinder | Playwright, PR CI | `tests/security/authz/` |
| E2E (real) | ACL matrix, lag, deletes, previews, cards, chaos | E4 (section 8) | new |
| Load | Chat churn, bulk import, principals endpoint | `tests/load`, per release | `tests/load/profiles` |

**Contracts.** JSON request/response fixtures live in iHub (`tests/contract/search-index/`) and are
copied into the iFinder module tests. A copy alone goes stale, so each copied set carries a manifest
with the iHub release tag and the sha256 of every fixture, and an iFinder CI check fails when the
manifest no longer matches that tag in iHub. The pinned tag alone would let a later iHub release drift unnoticed, so two more rules apply. A nightly iFinder job also compares the copy with iHub's latest release and fails when the fixtures differ. And an iHub PR that changes `tests/contract/search-index/` needs the matching iFinder change (copied fixtures and a raised pinned tag) before it merges. A changed fixture then breaks both sides.

| Interface | Cases that must exist |
|---|---|
| iHub → Indexing API | `PUT` with `contentExtraction.status: pending`, `accessInfo.download.*`, tokens, `cust.ihub.*`; `DELETE` of a missing id is success; 401, 403, 404 (preview flag off), 429, 5xx; body size limit |
| `DownloadHandlerHttp` → content endpoint | Bearer ok; bad credential 401; other service principal 403; deleted 404 without retry; link kind 404; original with `Content-Type` and file name; text fallback; chat transcript; docId with `../`, `%2f`, foreign installation id |
| Retriever → principals endpoint | Known user; unknown user is `{items: []}`; every id format iFinder sends (`DOMAIN\user`, UPN, lower-cased by `ToLower` / `Normalize`); 5,000 tokens; a 5xx or timeout is never cached as "no tokens" |

## 3. Permission test matrix

### 3.1 Visibility

Every fixture entity carries a unique canary string (`CANARY-UPI-7f3a`). A test signs in as the
row's principal, searches each canary and asserts the **exact** set of hits. A false positive
blocks the release; a false negative blocks the step.

Columns: UPI user project item, API admin project item, App admin app, PApp personal app, ChatP
chat in a project written by another member, ChatX private chat of another user.

| Principal | UPI | API | App | PApp | ChatP | ChatX |
|---|---|---|---|---|---|---|
| Owner | Y | —¹ | —¹ | Y | Y (own) | Y (own) |
| User member (`user` or `editor`) | Y | Y² | Y³ | Y | **N** (D4) | N |
| Group member through IdP `mappings` | Y | Y² | Y³ | Y | N | N |
| Member through an inherited group | Y | Y² | Y³ | Y | N | N |
| Signed-in, only "Global" applies | Y⁴ | Y⁵ | Y³ | Y⁴ | N | N |
| Catalog user (project published) | Y | Y⁵ | Y³ | — | N | N |
| Admin without membership | **N**⁶ | Y | Y | N | N | N |
| Anonymous | N | N | N | N | N | N |
| Removed from the group | N after revoke lag | N | N | N | N | N |
| In the group, never signed in to iHub | Y with Q1 option A, N with option B | same | same | same | — | — |
| Renamed user, case-different login | As the original row: no split, no merge | | | | own chats still Y | |

¹ No owner; content admins fall under "Admin". ² If the principal may use an app, workflow or agent
that links it. ³ If one of its groups lists the app in `permissions.apps`. ⁴ Only when shared with
everyone. ⁵ Only when published. ⁶ The compliance read in `projectAccess.js` is not a search right.

**Ctrl+K** queries iFinder as the user, so the matrix is the same, except: anonymous users get
today's local app search, and **opening** a hit re-checks the live iHub ACL, so a revoked user gets
"not found" at once while the hit may still be listed.

Every row runs twice: Global as `S-1-1-0` and as a directory group (D3). With `S-1-1-0`, the
anonymous row also runs against a search profile that allows anonymous search.

### 3.2 Lag after a change

| Change | Target used by the test |
|---|---|
| Item, project or app created or edited | ≤ 5 min p95 |
| Rename (the document is replaced and re-extracted) | Stays findable by title throughout |
| Chat message | ≤ debounce + 5 min |
| Share granted to a user or group | ≤ UserInfo expiry (24 h), documented |
| Shared with everyone, published, unpublished (Global token sits on the document) | ≤ 5 min |
| Share, group membership or app permission removed | ≤ 5 min with a refresh call (Q2), else a written product decision |
| Any delete, including retention and user deletion | ≤ 5 min, preview and passages included |

## 4. Plan per delivery step

**Step 0, spike.** No automated tests. Answer questions 1-3 of section 10 with evidence; they
decide how the matrix can be built.

**Step 1, already in iFinder (D5).** Unit: URL normalization per picker; `contentHash` parity with
iFinder on the 42-file corpus (`npm run loadtest:corpus`). Integration: the check uses the user's
JWT, never the technical user; an unreadable match is neither offered nor revealed; iFinder slower
than 2 s or down means a copy as today. E2E: "link instead" and "keep a copy" per picker.

**Step 2, apps and projects.** Unit: token set per entity, fail closed (no token, no push),
coalescing, hash skip, kill switch. Integration: two workers sharing the outbox
(`two-workers.fault.test.js`), lock failover during a push, reconciler after an index wipe.
iFinder: retriever IT (auth, proxy, credential redaction), wiring test, and a **regression
baseline**: identical hits for LDAP-secured and public documents before and after the `ihub` check
is added. Security: matrix columns API, App, PApp; principals endpoint reachable by the retriever's
principal only; SSL whitelist test with a whitelisted and a non-whitelisted iFinder host
(CLAUDE.md). Telemetry: labels from the closed set, no ids, names or tokens.

**Step 3, project documents.** Copy kinds pushed; link kinds and `page` not; `project-item` only as
its target; smart-collection projects only as the project. Content endpoint: auth, traversal, a
200 MB original streamed, encrypted text decrypted. `excludedFromAi` searchable but filtered in
Ragtime. Deletes (section 6), chaos (section 5), bulk load.

**Step 4, Ctrl+K.** Playwright on root and subpath with cold loads; a new `/chats/:chatId` needs
the known-routes test. Axe baseline. iFinder down: local app search plus a message.

**Step 5, project knowledge.** A fixed question set, rubric-scored, BM25 against the provider. A
fresh upload works in the next chat. iFinder down: local provider.

**Step 6, chats.** Off by default. Never `temporary`, never shares. Blocked when `identityMode`
pseudonymizes, and indexed chats are deleted when it is switched on later. Owner only (column
ChatP). Transcript without tool payloads, retrieved text, attachments or base64 images. An owner's
email change re-pushes the token.

## 5. Chaos and failure

New kill points in `KILLPOINTS.md`: `search-index-before-put`, `search-index-after-put-before-ack`,
`search-index-reconcile-mid-run`.

| Fault | Expected |
|---|---|
| Crash between `PUT` and recording the hash | Pushed again; no lost or doubled document |
| Crash after the outbox record is taken, before `PUT` | Reconciler pushes it in its next run |
| Lost event (the blob store publishes none) | Reconciler finds it |
| iFinder down for 1 h | Outbox drains at the rate limit; oldest-entry gauge alerts |
| iFinder index wiped | Reconciler restores it, which needs a comparison with iFinder, not only local hashes |
| iHub down during extraction | Processor retries; not failed for good |
| iHub down during UserInfo refresh | Last answer kept; a never-retrieved user sees nothing |
| Push or delete during extraction | Converges within one reconcile run; no resurrection |
| Kill switch off, then on | Everything gone, then everything back |
| `fa_index_write` revoked, preview flag off, TLS error | Visible in admin status and metrics; outbox kept |

## 6. Data protection

For each delete path in README section 7, one E4 test asserts within 5 minutes: document, passages,
embeddings, preview and thumbnail gone, content endpoint 404, no title left in suggestions. Plus: a
pseudonymized installation never holds chats.

## 7. Performance and load

New profiles in `tests/load/profiles`, with FakeFinder for the CI smoke and the real iFinder in the
lab:

| Profile | Shape | Pass |
|---|---|---|
| `search-index-churn` | 1,000 active chats, 5,000 messages/h, 200-turn chats | Oldest outbox entry < 15 min; at most one push per chat per debounce window |
| `search-index-bulk` | 500 projects × 50 items (the sources-to-admin-projects upgrade looks like this) | Searchable within the agreed time; a canary connector document's index lag rises < 20 % |
| `search-index-principals` | 20,000 users refreshed per day; users with 2,000 and 5,000 tokens; 50,000 projects | p95 < 200 ms; search with 5,000 tokens succeeds (OpenSearch clause limits) |

**Upgrade and version skew** (E4): iHub with the retriever missing and the retriever with an iHub
that has no principals endpoint (both fail closed, nothing cached as empty); a token format change
re-pushes once; a rolling upgrade of two iHub workers on one outbox; restore to a new host keeps the
installation id; `searchIndex` defaults ship off (migration and `server/defaults/`).

## 8. Environments, test data, what CI cannot cover

iFinder has no test instance that iHub's GitHub Actions can start: its ITs use Testcontainers with
internal images (`core/docker-searchengine-insight-qa`); Nextcloud has a compose stack for the
source system only (`ifinder/source-systems/nextcloud/dev`) plus WireMock contracts.

| Env | Runs |
|---|---|
| E1 iHub PR CI | Unit, contract, FakeFinder integration and e2e, fault smoke |
| E2 iHub nightly | Full fault tier, load smoke |
| E3 iFinder Jenkins | Retriever, wiring, extraction job with an `ihub` source against WireMock, cards |
| E4 Shared integration system | Real iFinder 6.10 and iHub main, Keycloak and OpenLDAP, nightly deploy: matrix, lag, deletes, chaos, skew. Needs a licence and a self-hosted runner or a Jenkins job |
| E5 Load lab | `tests/load/k8s`, per release |

**Test data**, seeded idempotently like `tests/security/authz/principals.js`: `alice` owner, `bob`
user member, `carol` mapped IdP group, `dave` inherited group, `erin` no relation, `frank` catalog,
`admin`, `gina` removed mid-test, `henry` in LDAP but never signed in, `Ivan.Petrov` and
`ivan.petrov`, `judy` whose email changes, and a new user who gets a recycled email. One entity per
matrix column and sharing kind, plus temporary, `projectPrivate` and shared chats.

**CI cannot cover** real permission checks, UserInfo timing, IdP groups of users who never signed
in, extraction, previews, cards, OpenSearch limits, Ragtime filters, version skew. E4 is therefore a
release gate.

## 9. Pre-mortem: the bug a customer found

1. **Anonymous extranet search showed Global projects**: `S-1-1-0` passed `allow-public` on an
   anonymous profile. Test: anonymous row with `S-1-1-0`.
2. **All SharePoint hits vanished after the upgrade**: the `ihub` entry replaced the default
   checks. Test: regression baseline.
3. **A new employee found her predecessor's chats**: the token was a recycled email. Test: recycled
   email data.
4. **Owners never found their own chats**: `sub` was not among the `ihub` retriever's tokens.
   Test: owner row, ChatX, on E4.
5. **A GDPR deletion resurfaced three weeks later**: the processor rewrote the document and the
   reconciler compared only local hashes. Test: delete during extraction, index-wipe chaos.
6. **`Ivan.Petrov` found nothing**: iFinder lower-cased the id. Test: case row, principals contract.
7. **A restored server doubled every hit**: new installation id, old documents never deleted.
   Test: restore to a new host.
8. **Connector crawls stalled for two days**: an upgrade migration re-pushed everything. Test:
   `search-index-bulk` with a canary connector.
9. **A department never found its project**: its members had never signed in (Q1 option B). Test:
   `henry`, with the expectation agreed in advance.

## 10. Questions nobody has asked yet

1. How do source checks combine when a document matches `allow-public` and `sourceName:
   ihub-<inst>`, and do the chats' owner-`sub` tokens count under the `ihub` check?
2. Can the technical user list `sourceName:ihub-<inst>` ids? Without that the reconciler cannot
   repair a wiped index or catch resurrected documents.
3. Does `DELETE` remove passages, embeddings, suggestions, alert and notification snippets, and
   what about OpenSearch snapshots?
4. Which other iFinder features (summaries, enrichments, recommendations, notifications) read iHub
   documents, and under which permission check?
5. What revocation lag does the product promise? Without a number there is no test.
6. Is "Everyone signed in" the same population as `S-1-1-0` (guests, other tenants)?
7. Which iFinder versions does an iHub release support, and does iHub detect a missing preview
   flag or extraction job at startup?
8. Who owns E4, its licence and its IdP?

## 11. Decisions I took on my own

1. Canary strings with exact-set assertions; a false positive blocks a release.
2. FakeFinder in PR CI; the real iFinder only on E4, nightly and as a release gate.
3. An admin's compliance read is not search visibility.
4. Anonymous never gets an iFinder hit, under both D3 options.
5. The lag targets in 3.2 are my proposals until product sets numbers.
6. Contract fixtures live in iHub and are copied into iFinder.
7. Chaos reuses the kill-point fault tier.

## 12. Exit criteria per step

| Step | Exit when |
|---|---|
| 0 | Spike report with measured lag and answers to questions 1-3 |
| 1 | Exact URL match for every picker; `contentHash` parity measured or fallback chosen; no offer for unreadable documents; iFinder down never blocks an upload |
| 2 | Contracts green in both CIs; columns API, App, PApp 100 % on E4, no false positive; regression baseline unchanged; revoke lag meets the agreed number; wiped index restored; SSL and telemetry tests green |
| 3 | Every copy kind indexed, no link kind; every delete path passes section 6; delete during extraction converges; bulk profile passes |
| 4 | Ctrl+K e2e on root and subpath; anonymous local only; axe baseline holds; matrix through Ctrl+K green |
| 5 | Rubric score not below BM25; `excludedFromAi` never in a prompt; both fallbacks tested |
| 6 | ChatP = N and ChatX owner only on E4; temporary, shares and pseudonymized never indexed; retention, cap and user deletion propagate; churn profile passes |
