# Plan: iHub content in iFinder search, after the review (2026-12-01)

The concept in [`README.md`](README.md) was reviewed by seven roles on 2026-12-01: product manager, UX
designer, UI designer, senior engineer, quality engineer, iHub administrator and security expert. Each
review is in [`reviews/`](reviews/), the flows and mockups are in [`designs/`](designs/). This document
merges them: what blocks, what was wrong, what the reviewers decided on their own, where they disagree,
and what to do next.

## 1. Verdict

The idea holds, and decisions D1 to D8 mostly survive. iHub pushes metadata, iFinder pulls content,
iFinder asks iHub for permissions. But four findings block delivery until they are fixed, and ten
statements in the concept were wrong. Those statements are corrected in the README. The reviewers agree
on the order: the "already in iFinder?" check first, then projects and their documents as one release.
Chats are a separate feature. The requester took every open decision on 2026-12-02 (section 4).

## 2. Blocking findings

| # | Finding | Found by | Fix | Blocks |
|---|---|---|---|---|
| B1 | **The content fetch is a confused deputy.** `DownloadHandlerHttp` sends the iHub credential to any host in the item id and along every redirect (`DownloadHandlerHttp.java:90-99,206`). A holder of `fa_index_write` can steal it. Without stealing anything, they can also push a copy of an iHub item id with `S-1-1-0`, and iFinder fetches and publishes the decrypted original. A `302` from an SSO proxy in front of iHub leaks it too. | Security, engineer | iFinder: an allowed-host list per access source, redirects off. iHub: item ids carry a signature, and the content endpoint serves only ids in its push ledger that are indexable now. | Step 3 |
| B2 | **Source checks are combined with OR.** The shipped `ldap` check has no filter, so it also judges iHub documents. Any directory principal equal to an `ihub-*` token opens a document, and project ids appear in deep links. Defining any source check also replaces the built-in `allow-public` and `ldap` checks. Existing sources can lose or change results. | Security, quality | Opaque tokens `ihub-<inst>-prj-<HMAC(secret, id)>`. Reserve the `ihub-` prefix. Ship the full source-check list (`allow-public`, `ldap`, `ihub`) and test that SharePoint results stay identical. | Step 2 |
| B3 | **The admin compliance view would leak.** `projectPermissions()` gives every full admin `canView` on all projects (`projectAccess.js:335`). Reused for the principals endpoint, every iHub admin would find every private project. | Admin, security, engineer | A separate function, owner/member/catalog/linked only, never admin, with a test that asserts it. | Step 2 |
| B4 | **iHub's signing key can already mint `fa_index_write`.** With `authMode: ihubSigned`, iFinder maps the JWT `scope` claim to authorities with an empty prefix (`IFinderRolesJwtGrantedAuthoritiesConverter.java`). This exists today, without this feature. | Engineer, admin | **Confirmed and accepted on 2026-12-02:** iHub can already create admin tokens for iFinder by design. Not a new risk of this feature. | Nothing |

**What B1's fix does not cover: a copied item id** (CodeRabbit, 2026-12-02). The fix stops the credential
from leaving iHub's host, and a signed item id stops forged ids. It does not stop a writer with
`fa_index_write` from copying a valid, signed item id into a second document that carries `S-1-1-0`.
iFinder then fetches the original through that copy and makes its text public. `DownloadHandlerHttp`
sends only the URL, so iHub cannot tell which iFinder document asks. Two ways to close it:

- **Bind the fetch to the consuming document.** A small `ihub` download handler sends the iFinder document
  id with the request. iHub serves the content only when that id is the one it pushed for the item, and
  only after it has read that document back (`GET /docs/{id}`) and checked that its ACL is the one iHub
  wrote. This costs one more call per fetch and a handler of our own instead of the standard one.
- **Accept it under the trusted-writer assumption.** `fa_index_write` already lets its holder write any
  document and any ACL, and the requester treats index writers and admins as trusted (B4, section 6
  question 14). The copy path then gives such a writer nothing it could not get another way.

This needs a decision; the security review would bind the fetch.

**Gate for general availability** (D18): unsharing takes effect as fast as technically possible, and the
lag is measured at event level and reported. The reviewers had proposed 15 minutes (p95). Today the worst case is one day plus 15
minutes, and unbounded while iHub is unreachable (R2).

## 3. What the concept got wrong (now corrected in the README)

| # | Was | Is | Found by |
|---|---|---|---|
| C2 | Chats carry the owner's login, "no retriever involved" | Under the `ihub` check that chat is invisible to its owner. Owner token from the retriever instead. | Engineer, quality |
| C3 | No chats under pseudonymized `identityMode` | Works with the owner token: iHub computes the owner id per mode. | Engineer |
| C4 | Filter on `sourceName`, cards by `application: iHub` | Both are overwritten by the index pipeline. Filter on `cust.ihub.inst`, cards by `sourceType`. | Engineer |
| C5 | `contentHash` is a locality-sensitive hash | FAST64 over iFinder's own text. Useless for matching uploads. | Engineer |
| C6, C7 | Only `pending` items are fetched; `404` marks a document failed | The job fetches every document without a final status. Every download error, including a `503`, means `failed`. | Engineer |
| C8 | The handler leaks the credential only to a forged URL | Also along redirects. Now blocking (B1). | Engineer, security |
| C9 | Sharing touches no document | Members only. "Everyone" and publishing re-push the project and all its items. | Engineer, admin, CodeRabbit |
| C10 | The outbox is shared by every instance | Only across the workers of one host. Only the filesystem provider exists. | Engineer |
| C11 | Copies often keep the original | Only `upload` with `original_and_text`. | Engineer |
| — | The reconciler repairs a rebuilt index | Not from its own hashes. It needs a verify queue and samples of iFinder (R4). | Admin, engineer, CodeRabbit |

## 4. Decisions

### Taken on 2026-12-02

The requester (manzke) answered these. They are recorded as D9 to D16 in the README.

| # | Decision |
|---|---|
| Q2 | **"Global" maps to `S-1-1-0`**, iFinder's default marker for public content. Documents of projects shared with everyone pass the `allow-public` check, and turning "everyone" on or off re-pushes the project's documents (C9). |
| Q4 | **Admins set the default index mode** and can change it per project; user projects follow the default. Optionally, indexing switches on automatically when a project passes a size or item-count limit (D9). |
| Q6 | **No upload matching now.** Later by a hash of the file. `contentHash` cannot serve, so the index needs a hash of the original bytes (D12). |
| Q9 | **Ctrl/Cmd+K stays local** and does not query iFinder for now (D11). Mockup S2 shows a later state. |
| Q10 | **Chats are a separate feature** with their own concept (D13). |
| Q13 | **Project search uses iFinder when the documents are indexed.** Local BM25 only for small projects and installations without iFinder (D10). Step 5 becomes part of the plan, no longer "measure first". |
| — | **The Indexing API is used as it is** (D14). |
| — | **Access tickets are regenerated on every preview load** with a fresh permission check (D15). |
| — | **Document ACLs follow the current sharing**, also for shares that existed before indexing was turned on (D16). |

### Taken later on 2026-12-02

| # | Decision |
|---|---|
| Q1 | **Projects and documents ship as one release** (D17). |
| Q3 | **Unsharing as fast as technically possible** (D18): shortest feasible retriever expiry, refresh on unshare, stale limit. No fixed number. |
| Q5 | **No snapshot copies in the first release** (D19). |
| Q7 | Deferred with upload matching (D12). |
| Q8 | **"Open in iHub" only for now**; a side panel later (D20). |
| Q11 | **Linked iFinder documents are listed by title** on the project card (D21). This differs from the UI and security reviews, which wanted a count only. |
| Q12 | **iHub signs its own push token**, which makes it the technical user (D22). |
| Q14 | **The iHub team owns the iFinder parts** (D23). |

No decision is open any more.

Decisions reviewers took that need no discussion, unless you object:

- Projects and apps carry their text inline in `content`. Only items go through the content endpoint
  (engineer). Applied in the README.
- `POST /principals/_resolve` with `{ userId, groups }`, not a `GET` with the id in the path (engineer).
- A version in the content URL busts the 10 h preview cache (engineer).
- A marker document `ihub-<inst>-meta` guards against a staging copy writing into production (engineer,
  admin).
- An admin's compliance read never makes a project visible in search (quality, security).
- Anonymous users never get iFinder hits through the `ihub` check. Projects shared with everyone are
  public through `S-1-1-0` (Q2).
- Tests use unique canary strings and assert the exact set of hits. A false positive blocks the release
  (quality).
- An admin "Test and explain" tool: why does user X see or not see document Y (admin).
- Pause and Remove are separate admin actions (admin).

## 5. Merged pre-mortem

The failure stories, deduplicated across the seven reviews. Each has the mitigation the plan now holds.

| # | Story | Raised by | Mitigation | Step |
|---|---|---|---|---|
| R1 | Nobody can turn it on: user projects, the Indexing API and the extraction job are all off by default, and iFinder 6.10 is needed. | PM, admin | A design partner, a setup checklist and a "connection test" page (S5). | 0 |
| R2 | A removed member still finds and previews a confidential document the next morning. While iHub is down, for as long as it is down. | All seven | Q3: expiry, refresh on unshare, 1 h stale limit, the lag shown in the sharing dialog (S6). | 2 |
| R3 | Adding the `ihub` check silently changes SharePoint results. | Quality, security | B2: full check list, before/after comparison of existing searches. | 2 |
| R4 | iFinder is rebuilt or restored; the ledger says "pushed", nothing is pushed again. Or a staging copy deletes production documents. | Admin, engineer | Verify queue, samples per reconcile, re-push above 5 % missing, `ihub-<inst>-meta`. | 2 |
| R5 | iHub restarts during a backfill; thousands of items are `failed` for good. | Engineer | The verify queue re-pushes `failed` a bounded number of times. | 3 |
| R6 | A deleted document comes back: the processor writes the old version after the `DELETE`. Previews stay cached for 10 h. | Quality, security, engineer | Tombstones, verify after delete, cache evict, optimistic concurrency in the processor. | 3 |
| R7 | Plaintext copy in OpenSearch blocks the customer at the works council or DPO. | PM, security, admin | Q4 per-project opt-out, honest admin switch, OpenSearch encryption at rest, updated `docs/projects-data-protection.md`. | 2 |
| R8 | Identities disagree: case, renamed users, reused emails, `DOMAIN\user`. Users find nothing, or someone else's chats. | Quality, security, engineer | HMAC of a stable id, normalized lookup, `POST` body, tests with `\`, `+`, umlauts and mixed case. | 2 |
| R9 | One document, three hits: original, iHub copy, project card. Users stop trusting the results. | UI, UX | Q5 (no snapshot copies), copies grouped under the original, a "Copy in iHub project" label. | 3 |
| R10 | Users see "processing" everywhere and decide search is broken. | UI | Only for the user's own items of the last 24 h, a target for the "oldest waiting" tile. | 4 |
| R11 | Dialog fatigue in S1; a colleague later cannot open a linked document. | UI, UX | One list per batch (Q7), a remembered choice, a lasting "Linked · access as in SharePoint" marker. | 1 |
| R12 | A migration rewrites every project; 100k items are extracted again, connector crawls wait for days. | Engineer | Hash only indexed fields, rate limit, own job schedule. | 2 |
| R13 | The static API key expires; every extraction fails with `401`. | Engineer, admin | Expiry warning 30 days ahead, rotation runbook, overlap during rotation. | 3 |
| R14 | A document in a Global project reaches every Ragtime answer; chats feed model output back into RAG. | Security | Chats never in RAG, `excludedFromAi` honored, RAG over Global content as an opt-in. | 3, 6 |

## 6. Questions nobody had asked

Answered on 2026-12-02. The rest were set aside by the requester and are marked **not pursued**.

**Product owner and customers**

1. How many customers run both products, on which versions, with user projects on? **Not pursued (2026-12-02).**
2. What happens to projects already shared with "everyone" when indexing is turned on? **Their documents
   get ACLs that follow the current sharing (D16).**
3. Should "linked apps only" admin projects be searchable? **Yes, otherwise users cannot reach them.**
4. Do iHub documents appear in every existing search profile on day one? **Yes.**
5. What is the feature called for users? **Not pursued (2026-12-02).**

**iFinder team**

6. Does `S-1-1-0` bypass the `ihub` check? **It is the default marker for public content, and "Global"
   uses it (Q2).**
7. Can the technical user list `cust.ihub.inst` documents? **Yes.**
8. Does `DELETE` also remove passages and embeddings? **Yes.**
9. Which tenant gets iHub documents? **There is no multitenancy; the default `public`.**
10. Who configures Ragtime to honor `cust.ihub.excludedFromAi`? **Not pursued (2026-12-02).** The flag is iHub's existing
    "Not for AI" setting on project items (`docs/projects.md:678-682`): the item stays for people but the
    AI never uses it, so Ragtime must skip it too.
11. Can iHub run inside iFinder? **Yes, it already does.**

**Data protection officer and works council**

12. Can iFinder admins read any document? **Only with direct OpenSearch access, which is accepted like
    database access.**
13. Who erases iHub content from search logs, UBI, Ragtime history and snapshots? **Not pursued (2026-12-02).**
14. Are the iHub admin and the iFinder admin equally trusted? **Yes, they are the same person.**

**Operations**

15. How are the secrets that iFinder sends to iHub rotated? **Not pursued (2026-12-02).**
16. Will iHub's rate limiter throttle the access service during a backfill? **Probably; it must be
    considered** (a separate limit or an exemption for the service principal).

## 7. Revised delivery plan

| Step | Scope | Exit criteria |
|---|---|---|
| 0. Spike | On a test system: push a few items, check C4, C6, C7, C8 and the source-check replacement (B2). Check access tickets (D15): can a ticket be reused, and can a ticket issued before an unshare be redeemed for the first time after it? | Every assumption confirmed or corrected in the README. |
| 1. Already in iFinder? | Match picked files by `url`. No upload matching (D12). Ships alone; no iFinder change. | Match and accept rates measured (PM metrics). |
| 2+3. Projects and documents (MVP) | Outbox, ledger, push worker, verify queue, reconciler, principals endpoint with opaque tokens, content endpoint with signed ids. Index mode with an admin default, per-project change and an optional size limit (D9). ACLs that follow current sharing (D16). A rate limit for the service principal. iFinder: `ihub` retriever with expiry and stale limit, host allow-list without redirects, full source-check list, job query, result cards, refresh endpoint, tickets per preview load (D15). | B1 to B3 fixed. Permission test matrix green (quality review, section 1). Unshare lag measured and as short as the retriever allows (D18). Delete propagation verified including the preview cache. DPO sign-off. |
| 4. Project search via iFinder | Whole-document provider for indexed projects, local BM25 as fallback (D10). | Answers with an indexed project match or beat local BM25 on the same questions. |
| — | Ctrl/Cmd+K through iFinder: deferred (D11). Chats: a separate feature (D13). | — |

Sizes from the engineer's review: step 1 M, steps 2 and 3 L plus M-L, step 4 M. The iFinder parts of
step 2 (retriever, handler change, refresh endpoint) are the critical path, because they ride the iFinder
release train.

## 8. Designs

| Screen | Flow | Mockup |
|---|---|---|
| S1 Already in iFinder? | [ux-flows.md](designs/ux-flows.md) | [s1](designs/s1-already-in-ifinder.png) |
| S2 Ctrl/Cmd+K search (later, D11) | ux-flows.md | [s2](designs/s2-global-search.png) |
| S3 iFinder result cards | ux-flows.md | [s3](designs/s3-ifinder-results.png) |
| S4 Project opened at an item | ux-flows.md | [s4](designs/s4-project-deep-link.png) |
| S5 Admin: search index | ux-flows.md | [s5](designs/s5-admin-search-index.png) |
| S6 Sharing note | ux-flows.md | [s6](designs/s6-sharing-note.png) |
| S7 Chat opt-in (separate feature, D13) | ux-flows.md | — |

Where the mockups and the flows disagree, the decisions win: S1's name-and-size match is deferred (D12),
and S2 shows a later state of Ctrl/Cmd+K (D11).
