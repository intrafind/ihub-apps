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
Chats come last, if at all.

## 2. Blocking findings

| # | Finding | Found by | Fix | Blocks |
|---|---|---|---|---|
| B1 | **The content fetch is a confused deputy.** `DownloadHandlerHttp` sends the iHub credential to any host in the item id and along every redirect (`DownloadHandlerHttp.java:90-99,206`). A holder of `fa_index_write` can steal it. Without stealing anything, they can also push a copy of an iHub item id with `S-1-1-0`, and iFinder fetches and publishes the decrypted original. A `302` from an SSO proxy in front of iHub leaks it too. | Security, engineer | iFinder: an allowed-host list per access source, redirects off. iHub: item ids carry a signature, and the content endpoint serves only ids in its push ledger that are indexable now. | Step 3 |
| B2 | **Source checks are combined with OR.** The shipped `ldap` check has no filter, so it also judges iHub documents. Any directory principal equal to an `ihub-*` token opens a document, and project ids appear in deep links. Defining any source check also replaces the built-in `allow-public` and `ldap` checks. Existing sources can lose or change results. | Security, quality | Opaque tokens `ihub-<inst>-prj-<HMAC(secret, id)>`. Reserve the `ihub-` prefix. Ship the full source-check list (`allow-public`, `ldap`, `ihub`) and test that SharePoint results stay identical. | Step 2 |
| B3 | **The admin compliance view would leak.** `projectPermissions()` gives every full admin `canView` on all projects (`projectAccess.js:335`). Reused for the principals endpoint, every iHub admin would find every private project. | Admin, security, engineer | A separate function, owner/member/catalog/linked only, never admin, with a test that asserts it. | Step 2 |
| B4 | **iHub's signing key can already mint `fa_index_write`.** With `authMode: ihubSigned`, iFinder maps the JWT `scope` claim to authorities with an empty prefix (`IFinderRolesJwtGrantedAuthoritiesConverter.java`). This exists today, without this feature. | Engineer, admin | Verify with the iFinder security owner. If confirmed, restrict the authorities an iHub-signed token may carry, independent of this work. | Nothing, but urgent |

**Gate for general availability** (product, security, quality): a removed member stops finding a
document within 15 minutes (p95), measured at event level. Today the worst case is one day plus 15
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

## 4. Decisions you need to take

The reviewers took these on their own, or disagree. Each has a recommendation.

| # | Question | Options and who wants them | Recommendation |
|---|---|---|---|
| Q1 | **Projects and documents in one release?** | PM: steps 2 and 3 together, step 1 first and in parallel. Admin: apps, then projects, then documents. | One release for steps 2 and 3. Apps are a "could". |
| Q2 | **What does "Global" mean?** | D3 says `S-1-1-0` or a directory group. Admin and UX: a directory group by default. Security: a retriever-issued `ihub-<inst>-everyone` token, `S-1-1-0` only as an opt-in with a warning, because it also reaches guests, anonymous and B2B users. | The retriever-issued token. It also removes the re-push on every "everyone" toggle (C9). |
| Q3 | **How fast must unsharing be?** | PM: 15 min p95 before GA. Quality: 5 min. Security: retriever expiry of 15 min or less, plus a 1 h maximum stale age after failed refreshes. | 15 min p95, a per-retriever expiry, a refresh call on unshare (a new iFinder endpoint), and a 1 h stale limit (R2). |
| Q4 | **Per-project "do not index"?** | Admin, UX and security want it (plaintext in OpenSearch, works council). Not in the concept. | Add it as D9. Default: indexed. |
| Q5 | **Snapshots of SharePoint, Drive and Nextcloud files?** | Concept: index them with an origin field. Admin: never index them. | Do not index them in the first release. D5 links most of them anyway. |
| Q6 | **Match uploads by name and size?** | PM: no. UX: yes, with no preselected choice and Add disabled. UI mockup: yes, preselected "Upload". | No for the first release (PM). If you keep it, use the UX rule: no preselection. |
| Q7 | **One review list per batch, or one file per step?** | UX: one list per batch. UI mockup: one per step with a bulk checkbox. | One list per batch. The mockup follows. |
| Q8 | **"Open beside" in iFinder?** | Concept and UI: yes. UX: not possible, because `AppIHub` switches the whole view. UI asks whether iHub can even run in a third-party iframe. | Drop it for the first release. Keep "Open in iHub". |
| Q9 | **Ctrl/Cmd+K while iFinder is down?** | UX: apps and project names stay local. UI: apps local, everything else from iFinder. | Apps and project names local. They are cheap and already in the client. |
| Q10 | **Chats at all?** | PM: out for 12 months. UX: per-user switch and per-chat "hide". UI: own facet, never in "All". Security: never in RAG. | Out of the first year. If they come: owner token, own facet, never RAG, per-chat hide. |
| Q11 | **Linked iFinder documents listed on the project card?** | D8 lists them. UI and security: that leaks titles to members who cannot read the source. | List only copy items. Linked ones by count. |
| Q12 | **Push credential?** | Concept: a technical user. Engineer: iHub-signed JWT in `ihubSigned` mode, no new secret. Security: a write scope limited to `ihub-*` ids. | Technical user now, a scoped write right as an iFinder change before GA. Depends on B4. |
| Q13 | **Should step 5 (project knowledge via iFinder) be built?** | PM: measure the BM25 rebuild cost first. Engineer: sized M. | Measure first. Build only if p95 rebuild time hurts. |
| Q14 | **Who owns the iFinder parts after launch?** | D6 says who builds them. PM and security: a named co-owner in the Search team, and sign-off by the iFinder security owner. | Name both before step 2 starts. |

Decisions reviewers took that need no discussion, unless you object:

- Projects, apps and chats carry their text inline in `content`. Only items go through the content
  endpoint (engineer). Applied in the README.
- `POST /principals/_resolve` with `{ userId, groups }`, not a `GET` with the id in the path (engineer).
- A version in the content URL busts the 10 h preview cache (engineer).
- A marker document `ihub-<inst>-meta` guards against a staging copy writing into production (engineer,
  admin).
- An admin's compliance read never makes a project visible in search (quality, security).
- Anonymous users never get iFinder hits (quality).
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

Merged and grouped by who can answer them.

**Product owner and customers**

1. How many customers run both products, on which versions, with user projects on? How many user
   projects are shared at all? (PM)
2. What happens to projects already shared with "everyone" when indexing is turned on? (UX)
3. Should "linked apps only" admin projects be searchable as documents? Today users reach them only
   through apps. (PM)
4. Do iHub documents appear in every existing search profile on day one, and who tells the users?
   (engineer)
5. What is the feature called for users: "search index", "iFinder search" or "global search"? (UI)

**iFinder team**

6. Does `S-1-1-0` bypass the `ihub` check, and can anonymous search profiles see such documents? (quality)
7. Can the technical user list `cust.ihub.inst` documents, which the reconciler needs? (quality)
8. Does `DELETE` also remove passages, embeddings, suggestions and notification snippets? (quality)
9. Which tenant gets iHub documents? (`TenantProcessor` defaults to `public`.) (engineer)
10. Who configures Ragtime to honor `cust.ihub.excludedFromAi`? (engineer)
11. Can iHub run inside iFinder's iframe (`frame-ancestors`, cookies)? Who ships the iHub icon and the
    card strings, in which release? (UI)

**Data protection officer and works council**

12. iFinder admins with `fa_index_read` can `GET` any document, chats and private projects included,
    permissions ignored. Acceptable? (admin)
13. Which iFinder stores keep iHub content (search logs, UBI, Ragtime history, snapshots), and who erases
    it there? (security, engineer)
14. Are the iHub admin and the iFinder admin equally trusted? (security)

**Operations**

15. How do the static secrets that iFinder sends to iHub authenticate, and how are they rotated? (admin)
16. Will iHub's rate limiter throttle the access service during a backfill (`429` becomes `failed`)?
    (engineer)

## 7. Revised delivery plan

| Step | Scope | Exit criteria |
|---|---|---|
| 0. Spike | On a test system: push a few items, check C4, C6, C7, C8, the source-check replacement (B2) and S-1-1-0 behavior (question 6). | Every assumption above confirmed or corrected in the README. |
| 1. Already in iFinder? | Match picked files by `url`. No upload matching (Q6). Ships alone; no iFinder change. | Match and accept rates measured (PM metrics). |
| 2+3. Projects and documents (MVP) | Outbox, ledger, push worker, verify queue, reconciler, principals endpoint with opaque tokens, content endpoint with signed ids. iFinder: `ihub` retriever with expiry and stale limit, host allow-list without redirects, full source-check list, job query, result cards, refresh endpoint. Per-project opt-out. | B1 to B3 fixed. Permission test matrix green (quality review, section 1). Unshare p95 ≤ 15 min. Delete propagation verified including the preview cache. DPO sign-off. |
| 4. Search in iHub | Ctrl/Cmd+K with local apps and project names, iFinder for the rest. | Works while iFinder is down (Q9). |
| 5. Project knowledge | Only if measurement shows the BM25 rebuild hurts (Q13). | — |
| 6. Chats | Only after Q10. | — |

Sizes from the engineer's review: step 1 M, steps 2 and 3 L plus M-L, step 4 M. The iFinder parts of
step 2 (retriever, handler change, refresh endpoint) are the critical path, because they ride the iFinder
release train.

## 8. Designs

| Screen | Flow | Mockup |
|---|---|---|
| S1 Already in iFinder? | [ux-flows.md](designs/ux-flows.md) | [s1](designs/s1-already-in-ifinder.png) |
| S2 Ctrl/Cmd+K search | ux-flows.md | [s2](designs/s2-global-search.png) |
| S3 iFinder result cards | ux-flows.md | [s3](designs/s3-ifinder-results.png) |
| S4 Project opened at an item | ux-flows.md | [s4](designs/s4-project-deep-link.png) |
| S5 Admin: search index | ux-flows.md | [s5](designs/s5-admin-search-index.png) |
| S6 Sharing note | ux-flows.md | [s6](designs/s6-sharing-note.png) |
| S7 Chat opt-in | ux-flows.md | — (Q10) |

Where the mockups and the flows disagree (Q6, Q7, Q9, the outage state of S2), the flows win once the
decision is taken, and the mockups follow.
