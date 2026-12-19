# Security review: iHub content in iFinder search (2026-12-01)

Reviewer role: security expert on the design panel. Subject: `../README.md`, decisions D1-D8. This is a threat
model of a design that is not implemented. The facts were checked in the code on 2026-12-01.

## 1. Verdict

The direction is sound: iHub stays the store, sharing touches no document, and a user iFinder has never
resolved gets no match (`ACLBasedPermissionCheck.java:143`). Three things must change before real data
flows:

1. **The content fetch is a confused deputy (blocks step 3).** `DownloadHandlerHttp` adds the Bearer
   credential in a network interceptor to every request, on any host and on every redirect hop
   (`DownloadHandlerHttp.java:97-100,132-134`). `IndexingService` checks only `fa_index_write`. Any holder of
   that authority can point an `ihub` document at their own host and receive iHub's credential. Without
   stealing anything, they can also push a copy of an iHub document id with `aclAllows: S-1-1-0`: iFinder
   then fetches the decrypted original and publishes it. The concept's reason for accepting this ("holders
   can already write any document") does not hold. The flaw turns *write to the index* into *read every
   iHub project document in clear text*.
2. **Source checks are ORed (blocks step 2).** `MultiSourcePermissionCheck` builds
   `(source1 AND check1) OR (source2 AND check2)`. The shipped `ldap` check has no filter, so it also
   applies to iHub documents (`search/security/README.adoc:121-129`). Any directory principal equal to an
   `ihub-*` token opens the document, and project ids appear in every deep link.
3. **"Global" and the chat owner mean different things in the two products (blocks steps 2 and 6).**
   `S-1-1-0` is wider than iHub's "everyone signed in". Email principals are renamed and reused.

## 2. Assets and trust boundaries

**Assets:**

- decrypted project originals and texts, and chat transcripts
- the membership graph
- three credentials: the `fa_index_write` user, the access service's Bearer for iHub, and the retriever's
  secret for iHub
- the integrity of the whole iFinder index, which also feeds Ragtime

**Boundaries:**

- B1: the push (iHub to the Indexing API)
- B2: the content fetch (the access service to iHub)
- B3: the principals lookup (the retriever to iHub)
- B4: a user to iFinder's search, preview and Ragtime
- B5: a user to iHub's Cmd/Ctrl+K and the D5 check
- B6: data at rest: OpenSearch, snapshots, the preview cache, search logs and the Ragtime history

The design misses one boundary: in many customers **the iHub admin is not the iFinder admin**, yet iHub
would hold an iFinder-wide credential.

## 3. Threats

Ratings are severity / likelihood. "Blocks" names the step that cannot reach a customer without the
mitigation.

| # | Threat (STRIDE) | Sev./Lik. | Mitigation | Blocks |
|---|---|---|---|---|
| T1 | **Confused deputy, credential theft and SSRF through `itemId`** (I, E). See section 1. | Critical / Low-Med | The handler pins a base URL per source, sets `followRedirects(false)` and sends the credential only to that host. iHub signs each `itemId` (`?v=<ver>&sig=HMAC(k, docId\|ver)`). iHub answers only signed ids from its push ledger. iFinder reserves `accessInfo.source=ihub`, `sourceName ihub-<inst>` and the id prefix to the iHub user. | 3 |
| T2 | **`fa_index_write` blast radius** (T, D, E). A compromised iHub, whose surface includes tools, MCP, agents and workflows, can rewrite or delete any document and poison Ragtime for everyone. An iHub admin can change the iFinder URL and receive the credential. | High / Med | A scoped authority in `IndexingService`, limited to an id prefix and a `sourceName`. Changing the URL clears the secret. Only the push worker reads the secret. No `fa_index_read`. | 2 (URL binding); scoping before the first customer |
| T3 | **The content endpoint reaches too far** (I). With the credential, a caller reads temporary, `projectPrivate` and not-yet-enabled chats. | High / Med | Serve only ledger entries that are indexable now, and `404` otherwise. Use a dedicated OAuth client and scope, never a group: tokens default to the group `oauth_clients` (`jwtAuth.js:349`). Rate limit. Audit each fetch. | 3 |
| T4 | **Token squatting** (E). Because checks are ORed, a directory group named `ihub-prod-prj-<id>` opens the project. This applies wherever a retriever returns names. | High / Low-Med | Opaque tokens `ihub-<inst>-prj-<HMAC(secret, id)>`. Review every unfiltered check. Reserve the `ihub-` prefix. | 2 |
| T5 | **Spoofed iHub results** (S). Another indexer writes `application: iHub` with a phishing `url`, which "Open beside" then loads. | Med / Low | Build card links from `iHub.url` plus the id, never from the `url` field. | 2 |
| T6 | **`S-1-1-0` is wider than iHub's "everyone"** (I). It also reaches guest, anonymous and B2B searchers, public search profiles and staff without iHub. iHub's "everyone" excludes anonymous users, OAuth clients and agents (`projectAccess.js:107-113`). | High / Med | Default to a retriever-issued token `ihub-<inst>-everyone`, or a directory group. Allow `S-1-1-0` only as an opt-in, with a warning. | 2 |
| T7 | **The admin compliance view leaks** (I). `projectPermissions()` gives a full admin `canView` on every project (`projectAccess.js:335`). | High / High | The principals endpoint uses an explicit rule: owner, member, catalog and linked, never admin. Test it. | 2 |
| T8 | **Identity mismatch** (S, I). The chat ACL is `resolveJwtSubject`, which defaults to `email`. A reused email reads the old owner's chats. `Alice` and `alice` differ in keyword fields. A local `alice` and an OIDC `alice` collide. | High / Med | The retriever issues the chat token `ihub-<inst>-usr-<HMAC(stable id)>`. The id lookup is normalized and unique across auth modes. An ambiguous lookup gets `[]` and an audit entry. | 2 (lookup), 6 |
| T9 | **Revocation lag** (E). UserInfo expires after one day. On an iHub error, `UserInfoRetrieverRefresh` keeps the old groups indefinitely. Groups stored at login never expire. Access tickets and the 10 h preview cache outlive an unshare. | High / High | Retriever expiry of 15 minutes or less, if it can be set per retriever. Refresh on unshare and on deactivation. Stored groups get a maximum age. An entry kept after failed refreshes gets a maximum stale age of 1 hour (proposed, to be confirmed); after that the `ihub` retriever answers `[]`, so access is denied until iHub answers again. The 15-minute in-memory token cache on each search node (`ACLRetrieverUserInfo.java:19`) comes on top, so the bound for search is the stale age plus 15 minutes (1 h 15 min). Access tickets and cached previews were a separate path. Decided on 2026-12-02 (README, D15): a ticket is regenerated with a fresh permission check on every preview load, serves that load only, and its redemption re-checks the user's current permission. Only with all three does a preview end together with search access, including for a ticket issued just before the change and redeemed after it. These are requirements: whether `DocFetcher` tickets meet them today is checked in the spike, and until they do the ticket lifetime is a separate, unmeasured bound on previews. A deleted user gets `200 []`, never `404`. | 2 |
| T10 | **Fail-open in iHub** (E). An unknown user is treated as anonymous and gets `anonymousAuth.defaultGroups`. A partial answer goes out on an error. | Med / Med | An unknown user gets `[]`. Errors get `5xx`. Never apply default groups. | 2 |
| T11 | **Plaintext at rest** (I). Text, previews, embeddings and snapshots are outside iHub's encryption and crypto-shredding. | High / Certain | Make the admin switch say so. Add a per-project "do not index" flag. Require OpenSearch encryption at rest. Update the DPA and `docs/projects-data-protection.md`. | 3 |
| T12 | **Prompt injection** (T). A document in a Global project now reaches everyone's Ragtime answers. Chats feed model output back into RAG. | Med-High / Med | Ragtime and the iHub provider exclude `ihub-chat` and honor `excludedFromAi`. RAG over Global content is an opt-in. Check how Ragtime renders links and images. | 3, 6 |
| T13 | **Deletion and GDPR** (I, R). The notifier is in-process, so events get lost. The processor can re-create a deleted document. Copies remain in the preview cache, the passage index, search logs and UBI, the Ragtime history and snapshots. | High / Med | Tombstones. A durable delete ledger. A cache evict. A written erasure scope and SLA. | 3 |
| T14 | **Oracles** (I). The D5 check could show "exists but not readable". D5 queries land in search analytics. The principals endpoint lists membership. `container.entries` shows `ifinder-document` titles to all project-token holders, which may be Global. | Med / Med | Show readable hits only, with no counts. Keep D5 out of analytics. Use opaque tokens. Leave out linked titles on Global projects. | 1, 2 |
| T15 | **Hostile files** (T, D). Any iHub user's upload reaches iFinder's converters. HTML or SVG previews could run in iFinder's origin. | Med / Low-Med | Conversion size and time limits. Verify that previews are sanitized. Serve originals as `attachment`. | 3 |
| T16 | **Clone or restore** (T, D). A staging copy keeps the installation id and the credential, because the key file travels with `contents/`. Its reconciler then deletes production documents. | High / Med | Bind the installation id to the base URL. One credential per installation. The reconciler aborts above a deletion ratio, such as 10 %. | 2 |
| T17 | **Audit gap** (R). Reads in iFinder never appear in iHub's audit. | Med / Certain | Document the gap. Audit the content and principals calls. Make sure iFinder audits the `ihub` source. | 3 |
| T18 | **Tenant check** (I). The default tenant check is on. A missing or wrong tenant field hides the document or crosses tenants. | Med / Low | Bind the installation to one tenant. The push fails if it is unset. | 2 |
| T19 | **XSS in Cmd/Ctrl+K** (T). Highlighted titles and snippets come from iFinder. | Med / Med | Escape them, allowing only `<em>`. | 4 |

## 4. Requirements per step

- **Step 0.**
  - MUST: synthetic data only, and no production credentials.
- **Step 1.**
  - MUST: the user's JWT, readable hits only, and no totals or "exists" hint.
  - MUST: the URL or hash is sent, never the content.
  - SHOULD: D5 queries are excluded from analytics, and a name-and-size match needs the user's confirmation.
- **Step 2.**
  - MUST: opaque tokens (T4).
  - MUST: an explicit principals rule that excludes the admin view (T7).
  - MUST: `[]` for unknown, deleted or ambiguous users, and `5xx` on internal errors (T8, T10).
  - MUST: a unique, normalized identity lookup (T8).
  - MUST: Global is not `S-1-1-0` by default (T6).
  - MUST: the `ihub` check is filtered, and the unfiltered checks are reviewed (T4).
  - MUST: a retriever expiry of 15 minutes or less, and a refresh on unshare (T9).
  - MUST: the secret is bound to the URL and readable only by the push worker (T2).
  - MUST: a deletion circuit breaker, and an installation id bound to the URL (T16).
  - MUST: card links built from `iHub.url` (T5).
  - MUST: an audit entry and `ihub.auth.events` for each principals call.
  - MUST: the iFinder security owner signs off the retriever.
  - SHOULD: a scoped write authority before the first customer.
- **Step 3.**
  - MUST: host pinning and no redirects (T1).
  - MUST: signed `itemId`s and a ledger-only content endpoint (T1, T3).
  - MUST: the `ihub` source is reserved in iFinder (T1).
  - MUST: tombstones, a cache evict on item and user deletion, and an erasure scope (T13).
  - MUST: a plaintext notice, updated docs and a per-project opt-out (T11).
  - MUST: Ragtime honors `excludedFromAi` (T12).
  - SHOULD: conversion limits (T15).
- **Step 4.**
  - MUST: escaped results (T19).
  - MUST: the user's JWT only.
- **Step 5.**
  - MUST: the user's JWT, with `excludedFromAi` filtered.
  - MUST: an unreachable iFinder never widens access. The fallback is the local provider with iHub's own
    rules.
- **Step 6.**
  - MUST: the `ihub-usr-` token (T8).
  - MUST: chats never feed RAG.
  - MUST: never `temporary`, shared or pseudonymized chats.
  - MUST: a delete reaches every store in T13.
  - SHOULD: a per-user opt-in.

## 5. Pre-mortem

1. **A consultant's connector script held `fa_index_write`.** A copy-paste bug wrote an `ihub` `accessInfo`
   with `S-1-1-0`, and HR originals became searchable company-wide (T1).
2. **An iHub admin who was not an iFinder admin** pointed the iFinder URL at a request catcher "to debug". The
   push worker sent the credential there (T2).
3. **Every iHub admin saw every private project** in iFinder, because the principals endpoint reused
   `projectPermissions()` (T7).
4. **A project shared with "Global"** showed up for B2B guests and on a public search profile (T6).
5. **A new hire received a departed colleague's email address** and found that colleague's chats (T8).
6. **An M&A project was unshared on Friday** and stayed searchable all weekend, because iHub was down for
   patching and UserInfo kept the old tokens (T9).
7. **A staging iHub restored from a production backup** deleted 40,000 production documents through its
   reconciler (T16).
8. **An erasure request was confirmed**, yet the transcripts survived in a snapshot, the Ragtime history and
   the search logs (T11, T13).
9. **Hidden text in a Global document** made Ragtime link to a phishing page for everyone (T12).

## 6. Questions nobody has asked

1. Are the iHub admin and the iFinder admin equally trusted at the target customers? If not, a credential
   stored in iHub escalates the iHub admin's rights.
2. Does the customer's iFinder allow guest or anonymous search, B2B guests or public profiles? That decides
   what `S-1-1-0` means.
3. Do the `ldap` and `azure` retrievers return names, or SIDs and GUIDs?
4. Can the expiry be set per retriever? Do access tickets expire? `DocFetcher` seems to trust the ticket
   without checking again.
5. Which iFinder stores keep iHub content outside the document (logs, UBI, Ragtime conversations,
   snapshots), and who erases it there?
6. Do iHub and iFinder run in the same hosting and jurisdiction? An iHub in SaaS that pushes to an iFinder
   on premises moves personal data across a contract boundary.
7. Should `excludedFromAi` mean "do not index" as well? Indexing hands the content to iFinder's RAG.
8. Who rotates the three credentials, and how?

## 7. Decisions I took on my own

- The `itemId` path is Critical and blocking, so question 4 is answered "restrict", not "accept".
- Tokens are opaque HMACs.
- Global defaults to a retriever-issued `ihub-<inst>-everyone` token.
- The retriever issues the chat owner token.
- The content endpoint serves only signed ids that are in the ledger.
- The admin compliance view never reaches iFinder.
- Groups stored at login get a maximum age.
- The reconciler has a deletion circuit breaker.
- Chats never feed RAG.

## 8. Disagreements with D1-D8

- **D1:** I agree with "push, then pull". I disagree with accepting an unscoped `fa_index_write` and an
  unpinned handler.
- **D2:** I agree with the mechanism, but a one-day lag is too slow. Section 6 says chats need "no
  retriever"; they should use one (T8).
- **D3:** I disagree. `S-1-1-0` must be an exception, not a peer option.
- **D4:** I agree, implemented with the retriever token.
- **D5:** I agree, with the oracle and logging rules from step 1.
- **D6:** I agree, provided the iFinder security owner reviews the handler change, the retriever and the
  checks.
- **D7:** No objection.
- **D8:** I agree, provided linked titles do not reach an audience wider than the project's.
