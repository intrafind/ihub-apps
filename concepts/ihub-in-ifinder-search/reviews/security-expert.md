# Security review: iHub content in iFinder search (2026-12-01)

Reviewer role: security expert on the design panel. Subject: `../README.md`, decisions D1-D8. This is a threat
model of a design. Nothing is implemented, so every finding is about what the design allows. The facts were
checked in the code on 2026-12-01. Paths are relative to the repository they belong to.

## 1. Verdict

The direction is sound: iHub stays the store, sharing changes touch no document, and the per-source check
fails closed for users it has never seen. Three things must change before real data flows. In order of
importance:

1. **The content fetch is a confused deputy (blocks step 3).** `DownloadHandlerHttp` adds the Bearer
   credential in a network interceptor to every request it makes. That includes any host and every redirect
   hop (`DownloadHandlerHttp.java:97-100,132-134`). `IndexingService` checks only `fa_index_write`. Anyone
   holding that authority can therefore do two things. They can point an `ihub` document at their own host
   and receive iHub's credential. Or, without stealing anything, they can push a copy of an iHub document
   id with `aclAllows: S-1-1-0`, and iFinder fetches the decrypted original and publishes it. The concept's
   argument for accepting this ("holders can already write any document") does not hold. The leak turns
   *write to the iFinder index* into *read every iHub project document in clear text*.
2. **Source checks are ORed (blocks step 2).** `MultiSourcePermissionCheck` builds
   `(source1 AND check1) OR (source2 AND check2) …`. The shipped default `ldap` check has no filter field,
   so it applies to iHub documents too (`ifinder/search/security/README.adoc:121-129`). Any directory
   principal whose value equals an `ihub-*` token therefore opens the document. Plain project ids are easy to
   guess: they appear in every deep link.
3. **The meaning of "Global" and of the chat owner token differs between the products (blocks step 2 and
   step 6).** `S-1-1-0` is wider than iHub's "everyone signed in who may hold projects". The email-based owner
   principal is not stable: emails are renamed and reused.

## 2. Assets, trust boundaries, flows

**Assets.** Decrypted project originals and text. Chat transcripts. The membership graph (who is in which
project). Three credentials: iHub's `fa_index_write` user, the access service's Bearer secret for iHub, and
the retriever's secret for iHub. The integrity of the whole iFinder index, which also feeds Ragtime answers.

**Trust boundaries.**

- B1: iHub to iFinder's Indexing API.
- B2: iFinder's access service to iHub's content endpoint.
- B3: iFinder's retriever to iHub's principals endpoint.
- B4: the end user to iFinder's search, preview and Ragtime.
- B5: the end user to iHub's Cmd/Ctrl+K search and its "already in iFinder?" check.
- B6: everything that holds data at rest. That is OpenSearch, its snapshots, the preview cache, search logs
  and the Ragtime history.

A further boundary is often missed. **The iHub admin and the iFinder admin are different people in many
customers.** The design hands an iHub admin a credential that is iFinder-wide.

## 3. Threats

Ratings use impact and likelihood. In the last column, "Blocks" names the step that may not go to a
customer until the mitigation is in place.

| # | Flow | Threat (STRIDE) | Sev. / Lik. | Mitigation | Blocks |
|---|---|---|---|---|---|
| T1 | B2 | **Confused deputy and credential theft through `itemId`** (I, E). See section 1. Redirects re-send the Bearer even if the host is checked first. A forged `itemId` also turns the handler into an SSRF probe, and its responses become indexed content. | Critical / Low-Med | The handler pins a base URL prefix per source, sets `followRedirects(false)` and attaches the credential only for that host. iHub signs every `itemId`, for example `…/content?v=<ver>&sig=HMAC(k, docId\|ver)`. iHub answers only signed ids that are in its push ledger and indexable *now*. iFinder reserves `accessInfo.source=ihub`, `sourceName ihub-<inst>` and the id prefix to the iHub technical user. | Step 3 (and the spike on real data) |
| T2 | B1 | **Blast radius of `fa_index_write`** (T, D, E). If iHub is compromised, an attacker can rewrite or delete any document of any source and poison Ragtime for everyone through `S-1-1-0`. iHub has a far larger attack surface than a connector: LLM tools, MCP, agents, workflows. An iHub admin can also change the iFinder URL and so send the credential to their own host. | High / Med | A scoped authority in `IndexingService` that allows only the id prefix and `sourceName`. Changing the iFinder URL clears the stored secret. Only the push worker module reads the secret, never the tool, workflow or MCP runtime. No `fa_index_read`. iFinder audits every write with the principal. | Step 2: URL binding. First customer: scoped authority |
| T3 | B2 | **The content endpoint reaches too far** (I). With only the credential, a caller can read temporary chats, `projectPrivate` chats, chats while chat indexing is off, and items of switched-off kinds. | High / Med | Serve only ledger entries whose current state is indexable, and answer `404` otherwise. Authorize the caller by a dedicated OAuth client and scope, not by a group: iHub tokens default to the group `oauth_clients` (`middleware/jwtAuth.js:349`). Rate limit. Audit every fetch. | Step 3 |
| T4 | B4 | **Token squatting** (E). The checks are ORed, so a directory group named `ihub-prod-prj-<id>` opens the project. This applies to every unfiltered check whose retriever returns names. Retrievers that return SIDs or GUIDs are not affected. | High / Low-Med | Opaque tokens `ihub-<inst>-prj-<HMAC(secret, projectId)>`. Review every unfiltered check. Document the `ihub-` prefix as reserved. The `ihub` retriever drops answers that lack the prefix. | Step 2 |
| T5 | B4 | **Spoofed iHub results** (S). Another indexer writes `application: iHub` with a phishing `url`, and **Open beside** loads it in the iHub panel. | Med / Low | Cards build links from the configured `iHub.url` plus the id, never from the `url` field. Reserving the prefix (T1) covers the rest. | Step 2 |
| T6 | B4 | **`S-1-1-0` is wider than iHub's "everyone"** (I). The allow-public check shows such a document to every searcher. That includes guest and anonymous searchers, B2B guests, public search profiles and staff without an iHub entitlement. iHub's `everyone` excludes anonymous users, OAuth clients and agents (`projectAccess.js:107-113`). | High / Med | Default to `ihub-<inst>-everyone`, a token the retriever returns to users iHub recognizes. A directory group is the alternative. `S-1-1-0` is opt-in only, with a warning in the admin UI. | Step 2 |
| T7 | B3 | **The admin compliance view leaks** (I). `projectPermissions()` gives a full admin `canView` on every user project (`projectAccess.js:335`). Reusing it as-is gives every iHub admin every private project in search. | High / High | The principals endpoint uses an explicit rule (owner, member, catalog, linked, never `admin`), with a test for it. | Step 2 |
| T8 | B3, B4 | **Identity mismatch** (S, I). The chat ACL is `resolveJwtSubject`, which defaults to `email`. A renamed or reused email (the new John Smith) reads the old owner's chats. Case variants such as `Alice` and `alice` collide in keyword fields. A local `alice` and an OIDC `alice` collide on `username`. | High / Med | The chat token is `ihub-<inst>-usr-<HMAC(stable iHub user id)>`, issued by the retriever. The lookup from iFinder id to iHub user is normalized and unique across auth modes. An ambiguous match answers `[]` and writes an audit entry. | Step 6 (and step 2 for the lookup) |
| T9 | B3 | **Revocation lag** (E). The UserInfo default expiry is 1 day. On an iHub error, `UserInfoRetrieverRefresh` keeps the old groups with no upper bound. Groups stored at login (option 2 of question 1) never expire for users who stop signing in. Access tickets and the 10 h preview cache outlive an unshare. | High / High | A short expiry for the `ihub` retriever (≤15 min, check that it can be set per retriever). A refresh call on unshare, member removal and user deactivation. Stored groups get a maximum age. A deleted or deactivated user gets `200 []`, never `404`, so the cache is overwritten. | Step 2 |
| T10 | B3 | **Fail-open in iHub** (E). An unknown user handled as anonymous gets `anonymousAuth.defaultGroups` (possibly `admins`). A group-resolution error returns a partial or default set. | Med / Med | An unknown user gets `[]`. An internal error gets `5xx`. Never apply default groups. Test both cases. | Step 2 |
| T11 | B6 | **Plaintext at rest** (I). Text, previews, embeddings and OpenSearch snapshots are not encrypted by iHub. iHub's crypto-shredding argument in `docs/projects-data-protection.md` stops applying. | High (compliance) / Certain | Make the admin switch state it explicitly. Add a per-project "do not index" flag. Require encryption at rest for OpenSearch and its snapshots. Update the data processing agreement (DPA) text. | Step 3 |
| T12 | B4 | **Prompt injection** (T). A document in a project shared with Global now reaches the Ragtime answers of everyone, not just project members. Chats feed model output back into RAG. | Med-High / Med | Ragtime and the iHub provider always exclude `ihub-chat`. They honor `cust.ihub.excludedFromAi`. Global-shared content needs an opt-in for RAG. Check that Ragtime does not render remote images or links that could leak data. | Step 3 (RAG), Step 6 |
| T13 | B6 | **Deletion and GDPR** (I, R). Events are lost because the notifier is in-process. The processor re-creates deleted documents. Copies survive in the 10 h preview cache, the passage and embedding index, search logs and UBI, the Ragtime history and snapshots. | High / Med | Tombstones that block re-creation. A durable delete ledger. A cache evict. A written erasure scope and SLA that names every store above. | Step 3 |
| T14 | B5, B3 | **Oracles** (I). The D5 check would leak if the UI tells "exists but not readable" apart, or uses totals computed before the permission filter. The D5 query (file name, URL) lands in iFinder's search logs and analytics as a user search. The principals endpoint lists membership. `container.entries` shows the titles of `ifinder-document` items to everyone holding the project token, which can be Global. | Med / Med | D5 shows only hits that can be read, with no counts. Tag D5 queries so they are not logged as analytics. Tokens are opaque. List only titles that a project member sees anyway, and leave out `ifinder-document` titles on Global projects. | Step 1, Step 2 |
| T15 | B2, B4 | **Hostile files** (T, D). Uploads from any iHub user now reach iFinder's converters (parser bugs, zip bombs). HTML and SVG previews could run script in iFinder's origin. | Med / Low-Med | Size and time limits on conversion for the `ihub` source. Check that previews are sanitized. Serve originals as `attachment`. | Step 3 |
| T16 | B1 | **Clone or restore** (T, D). A staging copy of `contents/` keeps the installation id and the encrypted credential (the key file travels with it). Its reconciler then deletes or overwrites production documents. | High / Med | The installation id is bound to the base URL. Each installation gets its own credential. The reconciler aborts above a deletion ratio (for example 10 %) and asks an admin. | Step 2 |
| T17 | all | **Audit gap** (R). A preview or download in iFinder never shows up in iHub's audit, so "who read this document" is no longer complete in iHub. | Med / Certain | Document the gap. Audit content and principals calls in iHub. Make sure iFinder's own audit covers the `ihub` source. | Step 3 |
| T18 | B4 | **Tenant check** (I). The default tenant check is enabled. A document with a wrong or missing tenant field is either invisible or visible in another tenant. | Med / Low | Bind the installation to one tenant in the configuration. The push fails if the tenant is unset. | Step 2 |
| T19 | B5 | **XSS in iHub search** (T). Highlighted titles and snippets from iFinder are rendered in iHub. | Med / Med | Escape everything and allow only `<em>` from highlights. | Step 4 |

## 4. Security requirements per step

**Step 0 (spike).** MUST use a test system with synthetic data only. MUST NOT reuse production credentials.

**Step 1 (D5 duplicate check).**

- MUST query with the user's own JWT and show only readable hits, with no totals and no "exists" hint.
- MUST NOT send file contents, only the URL or hash.
- SHOULD keep D5 queries out of search analytics and UBI.
- SHOULD ask the user to confirm a match by name and size.

**Step 2 (apps, projects, retriever).**

- MUST: opaque HMAC tokens (T4).
- MUST: an explicit principals rule that excludes the admin view (T7).
- MUST: `[]` for unknown, deleted or ambiguous users, and `5xx` on internal errors (T8, T10).
- MUST: a unique, normalized identity lookup across auth modes (T8).
- MUST: a Global token other than `S-1-1-0` by default (T6).
- MUST: an `ihub` check filtered on `sourceName`, and every unfiltered check reviewed (T4).
- MUST: the retriever expiry set to 15 minutes or less, plus a refresh on unshare and deactivation (T9).
- MUST: the secret cleared when the iFinder URL changes, and readable only by the push worker (T2).
- MUST: a deletion circuit breaker in the reconciler, and the installation id bound to the base URL (T16).
- MUST: result-card links built from `iHub.url` (T5).
- MUST: audit entries and `ihub.auth.events` for every principals call.
- MUST: the iFinder security owner signs off the retriever.
- SHOULD: scoped write authority in iFinder before the first customer (T2).

**Step 3 (documents and content).**

- MUST: handler host pinning, no redirects, and the credential sent only to that host (T1).
- MUST: signed `itemId`s and a ledger-only content endpoint (T1, T3).
- MUST: iFinder reserves the `ihub` source to the iHub technical user (T1).
- MUST: tombstones, a preview-cache evict on delete and on user deletion, and a written erasure scope (T13).
- MUST: an admin switch that states plaintext storage, an updated `docs/projects-data-protection.md`, and a
  per-project opt-out (T11).
- MUST: `excludedFromAi` honored in Ragtime (T12).
- SHOULD: conversion limits for the `ihub` source (T15).

**Step 4 (Cmd/Ctrl+K).**

- MUST: escape results (T19).
- MUST: search only with the user's JWT, never with a technical user.

**Step 5 (iHub retrieval).**

- MUST: the user's JWT, and `excludedFromAi` filtered.
- MUST: iFinder unreachable never widens what the user can see. The fallback is the local provider with
  iHub's own access rules.

**Step 6 (chats).**

- MUST: an `ihub-usr-` token from the retriever, not the email principal (T8).
- MUST: chats never in Ragtime (T12).
- MUST: never `temporary`, shared or pseudonymized chats.
- MUST: deleting a chat reaches every store listed in T13.
- SHOULD: per-user opt-in on top of the admin switch.

## 5. Pre-mortem: what went wrong, twelve months later

1. **A consultant's indexing script** held `fa_index_write` for a custom connector. A copy-paste bug wrote an
   `ihub` `accessInfo` with `S-1-1-0`, and an HR project's originals became searchable company-wide (T1).
2. **An iHub admin who was not an iFinder admin** changed the iFinder URL to a request-catcher "for
   debugging". The push worker sent the `fa_index_write` credential there (T2).
3. **Every iHub admin found every private project** in iFinder search, because the principals endpoint
   reused `projectPermissions()` (T7).
4. **A project shared with "Global" (`S-1-1-0`)** showed up for B2B guest accounts and on a public search
   profile (T6).
5. **A new hire got the email address of a departed colleague** and found the old colleague's chats in
   iFinder (T8).
6. **An M&A project was unshared on Friday** and stayed searchable all weekend. iHub was down for patching,
   and the UserInfo cache kept the old tokens (T9).
7. **A staging iHub restored from a production backup** pointed at production iFinder. Its reconciler deleted
   40,000 documents as "no longer existing" (T16).
8. **An erasure request was confirmed by iHub.** The user's chat transcripts were later found in an
   OpenSearch snapshot, in the Ragtime history and in search logs (T11, T13).
9. **A text hidden in a document of a Global project** steered Ragtime answers for everyone into linking a
   phishing page (T12).
10. **A helpdesk script created AD groups from project names.** One of them matched an `ihub-` token (T4).

## 6. Questions nobody has asked yet

1. Are the iHub admin and the iFinder admin the same trust level at the target customers? If not, an
   `fa_index_write` credential stored in iHub is a privilege escalation for the iHub admin.
2. Does the customer's iFinder allow guest or anonymous search, B2B guests or public search profiles? This
   decides what `S-1-1-0` really means.
3. What do the unfiltered checks (`ldap`, `azure`) return: names, or SIDs and GUIDs?
4. Can the UserInfo expiry be set per retriever? Do access tickets expire, and does a download re-check the
   ACL? `DocFetcher` seems to trust the ticket alone.
5. Which iFinder stores keep iHub content beyond the document: search logs, UBI, Ragtime conversations,
   snapshots? Who answers an erasure request for them?
6. Is the iFinder deployment in the same hosting and jurisdiction as iHub? An iHub in SaaS that pushes into
   an on-premises iFinder, or the reverse, moves personal data across a contract boundary.
7. Do legal hold and retention in iFinder conflict with iHub's retention-driven deletes?
8. Should `excludedFromAi` also mean "do not index", given that indexing makes the content reachable by
   iFinder's RAG?
9. Who rotates the three credentials, how often, and what happens to in-flight jobs during a rotation?

## 7. Decisions I took on my own

- I rated the `itemId` credential path **Critical and blocking**, and answer the concept's question 4 with
  "restrict". Accepting it is not an option.
- Tokens are opaque HMACs, not raw ids.
- "Global" defaults to a retriever-issued `ihub-<inst>-everyone` token. `S-1-1-0` is opt-in.
- The chat owner token comes from the retriever (`ihub-<inst>-usr-…`), not from the iFinder email principal.
- The content endpoint serves only signed ids that are in the ledger and indexable now.
- The admin compliance view never reaches iFinder.
- Groups stored at login (option 2 of question 1) are allowed only with a maximum age.
- The reconciler has a deletion circuit breaker.
- Chats never feed RAG.

## 8. Disagreements with D1-D8

- **D1:** I agree with push plus pull. I do not agree with accepting an unscoped `fa_index_write` and an
  unpinned handler.
- **D2:** I agree. A one-day lag is not acceptable for unsharing. Section 6 says "no retriever is involved"
  for chats. It should be, because of T8.
- **D3:** I disagree that `S-1-1-0` should be a peer option. It must be the exception.
- **D4:** I agree. Implement it with the retriever token.
- **D5:** I agree, with the oracle and logging rules in step 1.
- **D6:** I agree, on one condition. The handler change, the retriever and the source checks are
  security-critical iFinder code, so they need review by the iFinder security owner.
- **D7:** No objection.
- **D8:** I agree. `container.entries` must not leak the titles of `ifinder-document` items to a wider
  audience than the iHub project has today.
