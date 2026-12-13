# iFinder browser for projects: delivery plan (product)

> **Superseded where it differs:** this note was merged into the [implementation plan](../2026-12-02%2007%20Implementation%20plan.md). Where they disagree, the plan wins (section 2.3); the points the review of PR #4099 found are corrected here too.

> **Decided after this note was written (2026-12-02, product owner; details in the plan):**
>
> - **No fixed share per document (plan O1, S10).** The "half of the context window" bound is dropped. Each turn
>   computes the room left (context window minus the answer reserve minus what the request already holds); a
>   document that does not fit is answered from iFinder passages (a search for the question filtered to its id).
>   Where this note mentions OQ-1, P1, `PER_DOCUMENT_CONTEXT_SHARE`, `DOC_CONTEXT_SHARE` or `cut: 'context'`, read
>   the plan instead.
> - **"Keep this search" is a secondary link in release 1 (plan O2).** The Q9 wording test runs with the pilots and
>   only decides whether it later becomes an equal choice; it does not gate GA.
> - **Revocation window is an admin setting (plan O8).** `accessCheckMaxAgeSeconds`, default 60, 0–600, stated in
>   the admin field and the data-protection doc.
> - **`getfacetentries` contract read from the iFinder source (plan 4.7).** Filters need `++`/`--`; iFinder escapes
>   values except U+001F; the free-text `sFilter` is never sent; GET only; S4b no longer waits for a recording.

**Date:** 2026-12-02
**Role:** Senior product manager, delivery planning
**Input:** [README.md](../README.md) (merged concept, PR #4093), [01 Product](../2026-12-01%2001%20Product%20(Senior%20PM).md),
[05 Administration](../2026-12-01%2005%20Administration%20(iHub%20Admin).md),
[06 End user](../2026-12-01%2006%20End%20user%20(Bid%20Manager).md); GitHub issues #1036, #2909, #2903,
#2904, #2908 (read 2026-12-02, with comments).

This document turns the concept into something a team can build, test, release and get adopted. It
does not reopen the product owner's decisions (README section 9). Where the concept is silent on
something release or adoption needs, it says so and proposes an answer. The two choices the concept
author made without the product owner's confirmation are listed as open questions (section 8), not
built on silently.

## 1. Issue: a new issue under epic #1036

**Decided (coordinator, 2026-12-02):** a new issue in `intrafind/ihub-apps`, linked to epic #1036,
referencing #2909, #2903, #2904 and #2908 and the concept. The draft is in section 10. The reasons,
for the record:

| Issue | What it is | What it already covers of this concept | Relation to the new issue |
| --- | --- | --- | --- |
| #1036 | The Projects epic | "Every kind has a picker … search within iFinder and pick" (decision 16); issue stack of 8 specs | Parent. Add the new issue to its issue stack under "Implementation" when it is posted. |
| #2909 | Spec 7: UX for every integration's picker, the project page, sharing, admin pages | One line: "search and browse inside iFinder (search profile selector, result list, smart collection list) … multi-select, limits shown against the quota". "Done when" is a reviewed UX brief plus an i18n string list. | **Spec, not delivery.** The new issue is the delivery of the iFinder part of that spec. Extending #2909 would mix a cross-integration design checklist with a 10-slice build plan for one integration and would keep #2909 open until the browser ships. #2909 gets a one-line pointer (a comment linking the new issue); the concept answers its "add-items dialog: … iFinder" bullet. |
| #2903 | Spec 1: project model, API, kind registry | The `ifinder-document` / `ifinder-query` item model and `POST /items` | The new issue changes this model: optional `filters` and `sort` on `ifinder-query` refs, a batch add `{ items }` for the iHub tier, a saved search counting as its hits (D-4). |
| #2904 | Spec 2: knowledge provider and tools | How link items are read (`ItemTextService`, `LocalKnowledgeProvider`) | Slice 9 (title redaction, counts to the model) and slice 10 (reading length) change the provider's behaviour. |
| #2908 | Spec 6: iHub to iFinder mapping, smart-collection iterations 1–2 | Iteration 2 adds documents "through the existing picker" | The browser **replaces** that picker in collection mode, and D-8 (per-document profile) changes the "default profile only" rule. Sequencing must avoid two pickers being built at once (pre-mortem R8). |

## 2. Gaps: what implementation, release and adoption need that the concept does not say yet

| # | Gap | Why it matters | Proposed answer |
| --- | --- | --- | --- |
| G1 | **Baseline metrics do not exist yet.** The concept names the counters (README section 5) but they would ship with the browser, so there is no "before". | Without a baseline, "x2" or "3 or more per add" cannot be judged. | Ship `ihub.projects.items.linked` (with `count_bucket`) and the picker request/duration metrics **in slice 1**, against today's picker. Four weeks of old-picker data at the internal installation and the pilots before slice 6 lands. |
| G2 | **Customer telemetry is optional and not ours.** Metrics live in each customer's OTel collector. | We cannot read pilot numbers unless the customer gives them to us. | Pilot agreement: the customer exports the named series (counts and histograms only, no user labels exist) weekly. IntraFind's own installation is the always-available source. |
| G3 | **Pilot gating with the iFinder grant also gates chat.** D-1 replaces the picker for everyone with the grant; `permissions.integrations` is the same switch that grants iFinder in chat. | A customer whose whole company already uses iFinder in chat cannot run a group pilot without taking iFinder away from chat. | Pilot per **customer installation** (staging or a pre-release build), not per group, at customers whose iFinder chat use is broad. Group pilots only where iFinder is not rolled out in chat yet. Emergency off: `platform.projects.kinds` `{ "ifinder-document": false, "ifinder-query": false }` (exists today; hides the tab). |
| G4 | **F6 is a behaviour change for existing users.** Users without the iFinder grant who used iFinder in projects lose the picker on upgrade. The concept does not say whether their **existing items** still read. | A silent loss of answers for those users; an admin needs to act. | Decide (section 10, question 1). Release note in `breaking-changes.md` either way. |
| G5 | **The reading-length default changes existing projects.** Items without a stored `maxLength` go from 10,000 to 50,000 characters. Load all is capped at `min(loadAllMaxTokens 50,000, 40 % of the context window)`: five linked documents of 50,000 characters already exceed it, so small projects that were **loaded in full become searched**. Token use per answer rises. | Answers of existing projects change on upgrade, without any action. | `breaking-changes.md` entry with the before/after and how to keep 10,000; the knowledge mode an answer used is already shown in **About this answer**. Count reads by `truncated` (M6). |
| G6 | **D-4 changes quota numbers for existing saved searches.** An existing `ifinder-query` item (counted as 1 today) now counts as its `maxResults` (default 10). | Projects near 100 items become "full" on upgrade; users cannot add. | Existing items count with their stored `maxResults`; over-limit projects keep everything (as `limits` already behave) and say so; `breaking-changes.md` entry. |
| G7 | **iFinder logs the queries itself** (Q8: query logging is on by default). The browser multiplies queries: every facet click, page, folder expand and count is a search. | The works council conversation is about two systems; fixing iHub's log line (F7) is not enough. | Customer communication (section 6) says it plainly and names iFinder's flag. Ask the iFinder team whether `getfacetentries` and `getconfiguration` are logged as queries (section 10). |
| G8 | **Supported iFinder versions are not stated.** `getconfiguration` needs `fi_ifinder_allow` (6.9); `getfacetentries` is internal. | Release notes and support need a version matrix; parity can only be promised where it is tested. | Release 1 states: full browser on iFinder 6.9+, with `fi_ifinder_allow`; on 6.8 or without the feature, fallback facets and no folder facet. Recorded responses per supported version in CI. |
| G9 | **Docs, release notes and the data-protection page are not a slice.** | They gate the pilot (works council needs the text before rollout). | Add slice 11 "Docs and release readiness", done before the pilot starts. |
| G10 | **Support has no handle on a failed request.** The concept dropped the admin's diagnostics (2.7). | Tickets will say "it shows nothing". | Release 1: the error state shows the request id (already in every problem+json response's log line). "Check a user" diagnostics stay later. |
| G11 | **The admin project editor.** Today "linking documents in the admin project editor" is not offered (`docs/projects.md`, "Not available yet"). Slice 5 adds the admin batch route, but the concept does not say whether the admin editor opens the browser. | J3 (content admin) is a named job. | Release 1: admin projects get the browser on the project page, as today; the admin editor follows in v1.1. Say so in the docs. |
| G12 | **Laptop scaling.** The usability condition is 1366 × 768, but Windows laptops default to 125 % scaling: the browser viewport is about 1093 × 520 CSS px. | The test would pass on a screen nobody uses. | Test at 1366 × 768 **and** at 125 % scaling (section 6.1). |

## 3. Success metrics

Rules (CLAUDE.md "Observability", `docs/observability-guidelines.md`): every metric is defined in
`server/telemetry/metrics.js` behind a `recordX()` function; every label is a closed set in
`ALLOWED_METRIC_LABELS`; never a query, filter value, facet value, profile id, document id, title,
project id, user or group. No client analytics. Studies and support data cover what telemetry must
not.

| # | Metric | Baseline | Target (90 days after GA) | How measured |
| --- | --- | --- | --- | --- |
| M1 | Median time to add 20 known documents from one profile | Today's picker, measured in the usability study (estimate 8–12 min; the bid manager counted 200–280 clicks for 40) | under 2 min, under 30 clicks | Moderated study (6.1), before and after. Not telemetry. |
| M2 | Documents per iFinder add action (median bucket) | 1 by construction; confirmed by G1 data | `2-5` or higher | `ihub.projects.items.linked`, labels `kind` (`ifinder-document`, `ifinder-query`, `collection`), `origin` (`add_dialog`, `empty_state`, `edit_search`, `api`), `outcome` (`added`, `already_member`, `skipped`, `error`), `count_bucket` (`1`, `2-5`, `6-20`, `21+`) |
| M3 | Share of active projects with at least one iFinder item, on installations with iFinder configured | Read at release from G1 data | x2 | Observable gauge over stored projects: counts only (`ihub.projects.with_ifinder_items`, no labels) |
| M4 | Browser sessions that end without an add or a saved search | Unknown; measured in the pilot | under 40 % | Two counters without session or user labels: sessions opened (first search of a dialog, flag on that request) and sessions completed (add or save, flag on that request). Ratio per **week** |
| M5 | Share of browser searches with zero hits | Unknown | under 15 % | `ihub.projects.picker.requests`, `operation` (`profiles`, `profile_config`, `search`, `facet_values`, `folder_children`, `metadata`, `content`), `outcome` (`ok`, `empty`, `bad_query`, `forbidden`, `timeout`, `upstream_error`, `aborted`) |
| M6 | Share of iFinder document reads that are cut | Today's rate, from G1 data (expected high at 10,000) | halve it | Counter on link reads, labels `kind`, `truncated` (`true`, `false`), `bound` (`setting`, `context`) |
| M7 | p95 browser search latency | Today's picker search (G1) | under 1.5 s; alert at 3 s | `ihub.projects.picker.duration`, `operation=search` |
| M8 | Saved searches with filters as a share of iFinder adds | 0 | depends on open question O2: at least 15 % if "Keep this search" is an equal choice, 5 % if it stays a link | M2's counter, `kind=ifinder-query` |
| M9 | Support tickets tagged "iFinder in projects" per pilot customer and month | Count the 3 months before the pilot | down by half, none about titles or logs | Support system tags. Not telemetry. |
| M10 | Parity with the searchbar | Not measured | 100 % of the sign-off set (6.3) | Acceptance test, pilot customers. Not telemetry. |

A note on M2/M8 privacy: `count_bucket`, `kind` and `origin` are closed sets; nothing per user. The
day/week of a session is the server's receive time, so no client clock is trusted.

## 4. MVP cut line per slice

The README's ten slices plus G9. "Can slip" means: release 1 still fixes the three complaints
("not leveraging the profiles", "not like in the app", "no real browser") without it.

| # | Slice | Must ship in release 1 | Can slip to v1.1 (consequence) |
| --- | --- | --- | --- |
| 1 | Hardening + baseline metrics | Grant check (F6), no query text in logs (F7), `isDefault` (F3), error mapping (F10), metrics of G1 | `documentId` up to 1024 (only long SharePoint ids fail, as today); abort on disconnect (moves to slice 3) |
| 2 | Profile config | `facetConfig` parsing, server-decided labels and kinds, fallback facets marked as such | Facet label translations for languages other than en/de (iFinder's default label shows) |
| 3 | `_search` | Structured filters, sort (relevance, date), cursor, facets with counts, snippet segments, `inProject`, rate limit, telemetry, interactive timeout | Further sort options from the profile; facets on later pages (page 1 only is fine) |
| 4 | Facet values and folder children | "More values" of a facet, `getfacetentries` for folders, fallback that hides the folder facet | Prefix search inside a facet's values (long lists stay scrollable) |
| 5 | Batch add | `POST /api/projects/{projectId}/items` `{ items }` ≤ 200, dedupe, per-document results; admin route on the API | Admin project editor UI (G11; admins use the project page) |
| 6 | Browser UI | Profile first, results with metadata, selection across pages/queries/profiles, "In project", room left, review, preview pane, empty/error/limit states, keyboard and screen reader (BFSG), en/de | Fast path Ctrl+Enter; selection kept in `sessionStorage`; Undo on the project page (Remove still works); phone layout beyond "usable" |
| 7 | Saved search with filters | Live count, "uses the best N", top 5, filters stored; counts as N (D-4) | "Edit a saved search" entry point (users delete and save again) |
| 8 | Folder facet as a tree | Tree in the filter column, one level per click, keyboard tree | Nothing: Q1/D-7 made it part of "a real browser" |
| 9 | Rights in shared projects | Redacted titles, counts to the model, share and review notices, no profile substitution | Nothing for GA. **Can trail the pilot** if pilot projects are not shared beyond the owner's team |
| 10 | Reading length | One setting on the iFinder integration, default 50,000, migration + defaults, "cut" marker | The context-window bound, if O1 is answered "no" |
| 11 | Docs and release readiness (new) | Release notes, `docs/` updates, data-protection text, support FAQ, version matrix | Nothing: gates the pilot |

## 5. Rollout and exposure

**Exposure mechanism.** No feature flag (D-1). Exposure is the existing iFinder grant
(`permissions.integrations` in `groups.json`), which slice 1 makes the picker and the item kinds
respect. Emergency off at an installation: `platform.projects.kinds` switches the two iFinder kinds
off (documented, no new setting). Rollback beyond that is a downgrade **to the S1 release**, which already accepts `filters` and
`sort` on `ifinder-query` refs (expand-first, plan 2.3). Older servers validate refs strictly and
**reject** those fields, so a downgrade below S1 makes saved searches with filters unreadable; the
release note says so.

| Phase | Who | Duration | What ships | Exit criteria |
| --- | --- | --- | --- | --- |
| 0. Slice 1 alone | Every customer, next release | — | Grant check, log fix, error mapping, baseline metrics | Release notes published (breaking: grant; fixes: logs, errors) |
| 1. Internal | IntraFind's own iHub with iFinder (bid and pre-sales teams) | 2 weeks | Slices 2–10 behind the grant | No open blocker; parity set run once internally; usability study 6.1 round 2 done |
| 2. Pilot | 2 customers: one with a works council and a large SharePoint tree (the admin persona's profile), one with many profiles per user. Both on iFinder 6.9 with `fi_ifinder_allow`, user projects on, sharing used | 6 weeks (one tender preparation cycle is 5–8 weeks) | Release candidate on staging, then production; group pilot where iFinder chat is not broad yet (G3) | Go/no-go below |
| 3. GA | Everyone | — | Release; What's New; docs | 90-day metric review |

**Go/no-go for GA** (product owner decides, with engineering and the pilot customers):

1. Parity sign-off (6.3) passed at both pilot customers.
2. Slice 9 shipped and verified in a shared project with a member lacking rights (scenario 3 of the
   bid manager).
3. p95 search ≤ 1.5 s and error rate ≤ 2 % over the last two pilot weeks (M5, M7); no timeouts storm.
4. A log review at both pilots finds **no** query text, filter value or document title in iHub's
   server log, spans or audit at the default log level.
5. Usability: M1 met in round 2; at most one critical finding open, none at 1366 × 768.
6. O1 and O2 answered by the product owner; Q9 wording test done.
7. The works council / data protection officer of the pilot customer with a works council has
   accepted the data-protection text.
8. No open severity 1 or 2 bug; profile fallback (`hint: forbidden`) below 5 % of browser sessions,
   or explained by an iFinder-side onboarding gap.

### Release notes in `docs/releases/next/`

Format as in the existing entries: `##` title that says what is true now, one paragraph, bullets,
**Before upgrading** only in breaking changes; admins are the readers.

| File | Title (draft) | Audience | Slice |
| --- | --- | --- | --- |
| `breaking-changes.md` | Projects: iFinder Documents in Projects Follow the iFinder Grant | Admins | 1 |
| `fixes.md` | iFinder: Search Terms Are No Longer Written to the Server Log | Admins, data protection officers, works councils | 1 |
| `fixes.md` | Projects: iFinder Errors Name the Cause (Bad Query, Profile Not Allowed, Timeout) | Admins, end users | 1 |
| `features.md` | Projects: Search, Filter and Browse iFinder and Add Many Documents at Once | End users, content admins | 2–8 |
| `breaking-changes.md` | iFinder: Linked Documents Are Read up to 50,000 Characters (One Setting for Projects and Chat) | Admins (cost, load in full vs search) | 10 |
| `breaking-changes.md` | Projects: A Saved iFinder Search Counts as Its Hits Against "Items per Project" | Admins, project owners | 7 |
| `fixes.md` | Shared Projects: Members No Longer See Titles of iFinder Documents They Cannot Open | Admins, data protection officers, end users | 9 |

The `/document-feature` skill writes each entry with the PR that ships it; one entry per capability,
later PRs of the same slice extend it.

### Documentation to update (existing files; no new file, so `docs/SUMMARY.md` stays)

| File | Sections |
| --- | --- |
| `docs/projects.md` | "Adding documents" (the browser replaces the two tabs; profile, facets, folder, selection, review); "How much of a linked document is searchable" (the table's 10,000 default and "an item's `ref` cannot be changed" for length); "What users see" and "Roles and sharing" (redacted titles, share notice); "The iFinder tier: smart collections" (the "searches the default profile" sentence goes, D-8); "Platform settings" (D-4 counting); "Not available yet" (admin editor, autocomplete); "API" (batch add, new routes) |
| `docs/iFinder-Integration.md` | "Prerequisites" and "Setup checklist" (`fi_ifinder_allow` for profiles and facets, version matrix); "iFinder installation fields" (Characters read per document); "User interface" (the browser in projects); "Security" ("Long documents are cut at `maxLength`"); "Troubleshooting" (it tells admins to look for the log line "Searching for query in profile", which slice 1 changes; add "user sees raw profile id", "no folder facet", "fewer hits than the searchbar") |
| `docs/projects-data-protection.md` | "Who can read a project" (titles); "Where project text goes" (the iFinder row: queries, filters, facet and folder requests, previews, all as the user); "Logs"; "Audit events" (one entry per batch); "GDPR notes" (iFinder's own query log) |
| `docs/telemetry.md` | Reference entries for every new metric and label set |
| `docs/logging.md` | The iFinder query log line without the query |

### Customer communication

- **Works council / data protection (pilot and GA), four weeks before rollout:** a one-page text
  taken from `docs/projects-data-protection.md`: iHub no longer logs search terms (F7); iHub adds no
  query logging, metrics or audit of its own; what is audited (adding documents: one entry per batch
  naming the project); members see only what iFinder lets them open, titles included (slice 9);
  **iFinder itself logs searches from iHub under the user's identity when its query-logging flag is
  on (default)**, and browsing creates more searches than today. The customer decides about that flag
  in iFinder.
- **Admins:** What's New entries; a pre-upgrade checklist: grant iFinder to the groups that use it in
  projects (G4), decide the reading length and token cost (G5), check projects near the item limit
  (G6), check `fi_ifinder_allow` for project users.
- **End users:** in-product only (the empty-state tile and the tab); a short "what's new" text for
  the customer's intranet, en/de, provided by product marketing.

### Support readiness

- FAQ for support, from the admin persona's expected tickets: different answers between members,
  fewer hits than the searchbar (profile, fallback), raw profile id in "Search in" (403 on
  `getconfiguration`), no folder facet (older iFinder), document marked cut, saved search counts as N,
  "1 document you cannot open".
- Request id shown in the browser's error state (G10); support finds the request in the log by id.
- One walkthrough session for support and customer success before the pilot; the pilot customers'
  admins get a direct channel for the six weeks.

## 6. Test plan summary (product view)

Engineering's unit, contract and e2e tests are in the engineering document; the product sign-offs are
these three.

### 6.1 Usability study (two rounds)

- **When:** round 1 on the clickable mockups before slice 6 starts; round 2 on the built product in
  phase 1.
- **Who:** 7 participants: 3 knowledge workers or bid managers, 2 content admins, 2 heavy iFinder
  searchbar users; at least 4 in German.
- **Setup:** 1366 × 768 at 100 % and at 125 % scaling (G12); the iFinder stand-in with
  realistic German profiles, a folder tree of at least 4 levels and 1,000+ documents.
- **Tasks:** add 20 known documents from one profile (M1); add all PDFs of a folder (bid manager
  scenario 1); switch profile with 12 selected (scenario 4); pick the signed of three same-named
  contracts (scenario 6); keep the SLA search up to date (scenario 2); 40 selected, 2 too large
  (scenario 8); add one known document fast.
- **Measures:** task success, time, clicks, SEQ per task; whether the footer and the review stay
  reachable without zooming.
- **Decision rule:** if more than 2 of 7 cannot reach the selection footer or the preview at
  1366 × 768 / 125 %, the same component opens full screen (README 3.3) before the pilot.

### 6.2 Q9 wording test

- First-click and comprehension test, 10 end users and 5 admins per language (en, de), unmoderated.
- Shown: the review step with "These N documents" and "Keep this search" / "This search, kept up to
  date" (de: "Diese N Dokumente", "Suche behalten", "Diese Suche, immer aktuell"), with "143 match,
  uses the best 20".
- Pass: at least 80 % of end users predict correctly that a kept search adds new matches later and
  that only the best 20 are used; at least 80 % pick "These N documents" when asked to add exactly
  their selection.
- The result answers O2 (section 8).

### 6.3 Parity acceptance test (product sign-off)

- **What:** same user, same profile, same query: the browser's hit count and first 20 hits in order
  equal the iFinder searchbar's.
- **Set per pilot customer:** 3 profiles × 10 searches chosen by the customer's key user: plain
  keywords, a phrase, boolean with IntraFind syntax, an empty query (browse, newest first), one facet
  filter, two filters, sort by date, a folder filter, a German umlaut term, a query with no hits.
- **How:** the key user runs each search side by side in the searchbar and the browser and records
  count and the 20 titles or ids in the customer's own sheet. Nothing leaves the customer; iHub logs
  nothing of it.
- **Pass:** 30 of 30 per customer. A mismatch is accepted only when explained by an index change
  between the two runs and passes on rerun.
- **Signed by:** the product owner and the customer's key user. The CI contract test with recorded
  responses per iFinder version keeps it true after release (README E3).

## 7. Security controls (summary for the issue)

Grant enforcement on every picker route and item kind (F6); no query text, filter value, profile id,
document id or title in logs, metrics, spans or audit (F7); filters compiled and escaped on the
server from structured input, never raw IntraFind strings from the client; snippets as safe text
segments, never iFinder HTML; every iFinder call as the user through `httpFetch()` (SSL whitelist,
proxy), including `getfacetentries`, with a whitelisted and a non-whitelisted host test; reads with
the reader's own token and the user-keyed source cache (`IFinderHandler.getCacheKey` includes the
user); titles of documents a member cannot open are never shown or sent to the model (slice 9); a
stored profile the reader may not use is never sent to iFinder; rate limit on search; batch ≤ 200,
`documentId` ≤ 1024, filters ≤ 20; errors as problem+json codes without raw provider messages; one
audit entry per batch naming the project.

## 8. Open questions

| # | Question | If yes / option A | If no / option B | Owner |
| --- | --- | --- | --- | --- |
| O1 | **A single document never takes more than half of the model's context window** (concept author's choice, not confirmed). | Small-context models (local 8k–32k models) read far less than the 50,000 setting (8k: about 16,000 characters); the cut is marked as `bound=context`. Because load all is capped at 40 % of the window, any document at the bound makes its project searched. The cut depends on the model, so the same document reads differently per app and the source cache holds one entry per length. | The setting alone decides. A 50,000-character document (about 12,500 tokens) on an 8k or 16k model fails with `CONTEXT_WINDOW_EXCEEDED` or crowds out the question and the chat; admins of local models must lower the setting themselves, and the docs must say so. Simpler, one length per document. | Product owner |
| O2 | **"Keep this search" is a secondary link in the review step, not an equal choice** (concept author's choice from Q9 "probably not understood", not confirmed). | Fewer, more deliberate saved searches; less risk of pre-mortem 5 (misunderstood saved searches); J2 (team lead) and admins take one more click; M8 target 5 %. | Two equal choices in the review step (UX D3 layout); more saved searches and more risk of "143 match" read as "143 used"; needs the Q9 test to pass first; M8 target 15 %. **Recommendation:** ship the link, let the Q9 test (6.2) decide before GA. | Product owner |
| O3 | **Q2: "like in the app"** = the iFinder searchbar (a) or iFinder inside an iHub chat (b)? | (a): the parity test (6.3) is a GA gate as planned. | (b): parity becomes a quality target, not a gate; the gate is "same profiles, grants and source cards as the chat". Does not block release 1: it already does both. | Product owner |

## 9. Pre-mortem

*It is September 2027. Release 1 shipped in March. The pilot went fine; the GA did not.*

| # | What went wrong | L | I | Mitigation |
| --- | --- | --- | --- | --- |
| R1 | **The pilot could not be gated.** Both pilot customers used iFinder in chat company-wide; restricting the grant would have taken it from chat, so they turned the browser on for everyone at once and the first bugs hit 3,000 users. | H | M | Pilot per installation on staging first (G3); the `kinds` emergency switch documented; phase 1 internal before customers. |
| R2 | **The upgrade changed answers nobody touched.** The reading-length default moved small projects from "loaded in full" to "searched" and raised token use; admins blamed the release. | H | H | G5: breaking-change note with how to keep 10,000; M6 by `bound`; About this answer already names the mode. |
| R3 | **Projects were full on upgrade.** Old saved searches suddenly counted as 10; owners could not add a single document. | M | M | G6: existing items count their stored `maxResults`, nothing is removed, the over-limit message names the saved searches; breaking-change note. |
| R4 | **We could not tell whether it worked.** The customers ran no OTel collector; the 90-day review had anecdotes. | H | M | G1 baseline in slice 1; pilot agreement to export the named series (G2); internal installation; M1 and M10 do not depend on telemetry. |
| R5 | **The works council blocked it anyway,** because iFinder logged every facet click and folder expand as a search under the user's name. | M | Very H | G7: the communication names iFinder's query log and flag; ask iFinder which internal calls are logged; no claim that "searches are not logged" anywhere. |
| R6 | **The usability test passed on a screen nobody has.** Laptops at 125 % scaling showed one result and no footer. | M | H | G12: test at 125 % scaling; the full-screen decision rule in 6.1. |
| R7 | **Parity held at the pilots and broke at the first 6.8 customer** (no `facetConfig`, no folder facet): "not like the app" again. | M | H | G8 version matrix in the release note; fallback marked in the UI; recorded responses per version in CI. |
| R8 | **Two pickers.** The smart-collection iteration 2 (#2908) extended the old picker while the browser was built; collection projects shipped with the old one. | M | M | Sequence: collection mode is part of slice 6; #2908's "existing picker" means the browser; a note on #2908 and #2909 when the issue is posted. |

## 10. Questions I did not ask

1. What happens to **existing iFinder items** of users who lose the iFinder grant (G4): read on, or
   "not available to you"? (Product owner, security.)
2. Which **iFinder versions** does release 1 support, and does `getfacetentries` behave the same on
   each? (iFinder Search team.)
3. Does iFinder log `getconfiguration`, `getfacetentries` and facet requests as user queries? (iFinder
   product management.)
4. Is `platform.projects.kinds` acceptable as the **emergency off switch**, given D-1 forbids a flag
   that restores the old picker? (Product owner.)
5. Which **two pilot customers**, who owns the relationship, and will they export metric series? (Customer
   success.)
6. Is the **token cost** of the 50,000 default acceptable to sales for customers on metered models?
   (Sales, product owner.)
7. Should slice 1 ship as a **patch release** of the current version, since it fixes a works-council
   blocker that exists today? (Release management.)
8. Does the **admin project editor** need the browser in release 1 (G11)? (Product owner.)

## 11. Decisions I took on my own

| # | Decision | Reversible? |
| --- | --- | --- |
| P1 | Baseline metrics ship in slice 1, not with the browser (G1). | Yes |
| P2 | Slice 11 "Docs and release readiness" added; it gates the pilot. | Yes |
| P3 | Pilot per installation where iFinder chat use is broad; 6 weeks; two customers plus 2 internal weeks. | Yes |
| P4 | Go/no-go thresholds (section 5), parity pass = 30 of 30. | Yes, before the pilot starts |
| P5 | The reading-length and saved-search-counting changes go into `breaking-changes.md`, because existing projects change without admin action. | Yes |
| P6 | Existing saved searches count with their stored `maxResults` under D-4. | Medium: changes users' numbers |
| P7 | M4 is reported per week, measured by server receive time (no client day). | Yes |
| P8 | Usability at 1366 × 768 and 125 % scaling, with a full-screen decision rule. | Yes |
| P9 | Recommend the Q9 test decides O2 before GA; release 1 builds the link. | Yes |
| P10 | MVP cut line in section 4 (Undo, fast path, edit-a-saved-search and the admin editor may slip). | Yes |
| P11 | The error state shows the request id in release 1 (G10). | Yes |

## 12. Issue draft

Title: **Projects: iFinder browser for adding documents (search, facets, folder tree, selection)**

```markdown
> *AI-drafted on behalf of manzke.*

Part of #1036 · Implements the iFinder part of #2909 (spec 7) · Concept: `concepts/ifinder-project-browser/` (merged in #4093)

## Summary

Replace the two iFinder tabs of the project "Add documents" dialog with one iFinder browser that searches like iFinder: the user's profiles under their real names, the profile's own facets, a folder tree as one more facet, snippets and metadata, paging, preview, and a selection that survives pages, queries and profiles. Only at the end does the user choose how the documents enter the project: **these N documents** (linked) or **this search, kept up to date** (a saved search with filters).

## Problem

Today the iFinder tab is a text field and about 10 hits with title, MIME type and URL (`client/src/features/projects/components/item-dialog/ItemPickers.jsx:466-601`). One document per dialog; no snippet, date, author, folder, paging, sort, filter, preview or "already in project" mark. A bid manager counted 200–280 clicks and 40 dialog round trips for 40 documents; colleagues download and re-upload instead, which drops iFinder's access rights. A saved search is stored blind and reads the top 10 hits, and linked documents are cut at 10,000 characters (about four pages). Under the surface: the picker ignores the admin's iFinder grant (`server/routes/projectItemRoutes.js:527-568`), search terms are logged at info level with the user id (`server/services/integrations/iFinderService.js:215-220`), and members of a shared project see titles of documents they cannot open.

## Relation to other issues

- **#2909 (spec 7)** stays the cross-integration UX spec; this issue delivers its iFinder bullet ("search and browse inside iFinder … multi-select, limits shown against the quota").
- **#2903 (spec 1):** `ifinder-query` refs gain optional `filters` and `sort`; batch add `{ items }` for the iHub tier; a saved search counts as its hits (D-4).
- **#2904 (spec 2):** title redaction and counts to the model for unreadable documents; reading length on the iFinder integration.
- **#2908 (spec 6):** the browser's collection mode replaces the "existing picker" of iteration 2; each document is read in the profile it was added with (D-8).

## Scope

**In (release 1):** the browser in the add dialog of user and admin projects (project page) and smart-collection projects; the empty-project tile; editing a saved search; routes under `/api/integrations/ifinder/*` (D-10); batch add; rights in shared projects; one reading-length setting on the iFinder integration (default 50,000 characters).

**Out:** autocomplete, "Recently used", "Add to project" from chat answers, chat attach and Explore this search (v1.1); the answer-first search app (v1.2); adding to an iFinder smart collection from ordinary projects (D-5); freeze for submission (D-6); project-specific iFinder settings (D-9); a flag that brings back the old picker (D-1).

## Slices

- [ ] **1. Hardening and baseline metrics:** iFinder grant on picker routes and item kinds, no query text in logs, `isDefault`, upstream errors as problem+json codes, abort, `documentId` ≤ 1024, picker and linked-item metrics. Ships on its own first.
- [ ] **2. Profile config:** parse `facetConfig` and translations from `getconfiguration`, fallback facets, `GET /api/integrations/ifinder/profiles/{profileId}`.
- [ ] **3. Search:** `POST /api/integrations/ifinder/documents/_search` with structured filters, sort, cursor, facets, snippet segments, `inProject`, rate limit, interactive timeout, telemetry.
- [ ] **4. Facet values and folder children:** `POST …/facets/{facetId}/_search`, folders through `getfacetentries`, folder facet hidden when it fails.
- [ ] **5. Batch add:** `POST /api/projects/{projectId}/items` with `{ items }` (≤ 200, dedupe, per-document results), admin route too.
- [ ] **6. Browser UI** in `client/src/features/ifinder-browser/`, replacing `IFinderDocumentPicker` and `IFinderQueryPicker`: selection, review, preview, states, collection mode, keyboard and screen reader, en/de.
- [ ] **7. Saved search with filters:** live count, top 5, "uses the best N", counts as N.
- [ ] **8. Folder facet as a tree** in the filter column.
- [ ] **9. Rights in shared projects:** redacted titles, counts to the model, notices in review and share, no silent profile substitution. Gate for GA.
- [ ] **10. Reading length** on the iFinder integration: setting, config migration, same default in `server/defaults/`, "cut" marker.
- [ ] **11. Docs and release readiness:** release notes in `docs/releases/next/`, `docs/projects.md`, `docs/iFinder-Integration.md`, `docs/projects-data-protection.md`, `docs/telemetry.md`, support FAQ. Gates the pilot.

## Acceptance criteria

**1.** Given a user whose groups lack the iFinder grant, when they open the add dialog or call a picker route, then the iFinder tab is not offered and the route answers 403. Given any iFinder search, when the server logs it at the default level, then the log line holds no query text. Given the query `Vertrag (2024`, when it is searched, then the user sees "The search could not be read" (code `bad_query`), not a server error.

**2.** Given a profile with type, author, date and a hierarchical facet in iFinder, when the user picks it, then the browser shows exactly those facets with iFinder's labels. Given `getconfiguration` answers 403, when the user opens the browser, then type, source and date facets show, marked as standard filters.

**3.** Given a profile and a query, when the user searches, then each hit shows title, highlighted snippet, source, folder path, author, date and size as far as the profile returns them, and hits already in the project are marked "In project". Given two filters, when one chip is removed, then results and counts return to the one-filter state.

**4.** Given the Folder facet, when the user expands a folder, then all its direct children show with counts, with or without a query. Given an iFinder without `getfacetentries`, then the Folder facet is hidden and search still works.

**5.** Given 40 selected documents, 3 already in the project and room for 30, when the user adds, then one request adds 30, reports 3 as already there and names the rest with the reason; nothing is added twice.

**6.** Given 8 documents ticked on page 1, when the user changes the query and the profile and ticks 5 more, then the selection holds 13, each with its profile, and the review step adds them in one step. Given a 1366 × 768 screen, then the results, the selection footer and "Review and add" are visible without zooming. Given a keyboard-only user, then every step works and the result count and selection changes are announced.

**7.** Given a query with 143 matches and two filters, when the user keeps this search, then the review shows "143 match now", "uses the best [20]" and the top 5, and the saved item takes 20 of the project's items.

**8.** Given a profile with a 4-level folder hierarchy, when the user opens Folder without a query and narrows to a folder, then the results are that folder's documents, newest first.

**9.** Given a shared project with a document member B cannot open, when B opens the project or asks a question, then B sees "1 document you cannot open" without its title, and the model gets a count, not a name. Given a saved search with a profile B does not have, then the item says "search profile not available to you" and nothing is sent to iFinder for it.

**10.** Given a 60-page contract linked to a project, when it is read, then up to the configured characters (default 50,000) are read, and a document cut is marked as cut on its item and in the answer. Given an upgrade, then the setting exists with its default on the iFinder integration.

**11.** Given the pilot starts, then the release notes, the docs sections and the data-protection text are merged.

## Test plan

- Unit and route tests per slice, including the grant check (granted and not granted), no query in logs, and `httpFetch` with a whitelisted and a non-whitelisted host for every new iFinder call.
- Contract tests against recorded `getconfiguration`, search and `getfacetentries` responses per supported iFinder version.
- E2E against the iFinder stand-in at `/` and under a subpath; axe and keyboard checks.
- Usability study in two rounds at 1366 × 768 (100 % and 125 % scaling) and a wording test for "These N documents" / "Keep this search" in en and de.
- **Parity sign-off:** at two pilot customers, 3 profiles × 10 searches, the hit count and the first 20 hits equal the searchbar's (30 of 30).

## Security controls

Grant enforced on every route and item kind; no query text, filter value, profile id, document id or title in logs, metrics, spans or audit; filters compiled and escaped on the server from structured input; snippets as safe segments, never iFinder HTML; every iFinder call as the user through `httpFetch()` (SSL whitelist and proxy); reads with the reader's own token; titles of unreadable documents never shown or sent to the model; a stored profile the reader lacks is never sent; rate limit; batch ≤ 200, filters ≤ 20, `documentId` ≤ 1024; one audit entry per batch, naming the project.

## Rollout

- Slice 1 ships alone in the next release (breaking-change note: iFinder in projects follows the iFinder grant).
- Two weeks internal, then a six-week pilot at two customers (one with a works council), per installation where iFinder chat is already broad, because the iFinder grant gates chat too.
- Exposure is the iFinder grant (`permissions.integrations`); emergency off is `platform.projects.kinds`. No flag (D-1).
- Go/no-go for GA: parity sign-off, slice 9 verified, p95 search ≤ 1.5 s and errors ≤ 2 % at the pilots, no query text in a pilot log review, usability round 2 passed, the works council text accepted, open questions below answered.
- Release notes: three in `breaking-changes.md` (iFinder grant, reading length, saved search counts as its hits), three in `fixes.md` (no search terms in logs, error causes, titles in shared projects), one in `features.md` (the browser).

## Open questions

1. **A single document never takes more than half of the model's context window** (not confirmed). Yes: small-context models read much less than the setting, and a document at the bound makes its project searched. No: the setting alone decides, and small-context models can overflow unless admins lower it.
2. **"Keep this search" is a secondary link in the review step, not an equal choice** (not confirmed). Yes: fewer, more deliberate saved searches. No: two equal choices, more saved searches and more risk that "143 match" is read as "143 used". Proposal: build the link, let the wording test decide before GA.
3. **"Like in the app"**: the iFinder searchbar, or iFinder inside an iHub chat? Does not block release 1; it decides whether parity is a GA gate.
4. Do existing iFinder items still read for users who lose the iFinder grant with slice 1?

## Concept

- [README (merged concept)](https://github.com/intrafind/ihub-apps/blob/main/concepts/ifinder-project-browser/README.md)
- [01 Product](https://github.com/intrafind/ihub-apps/blob/main/concepts/ifinder-project-browser/2026-12-01%2001%20Product%20%28Senior%20PM%29.md)
- [02 Engineering](https://github.com/intrafind/ihub-apps/blob/main/concepts/ifinder-project-browser/2026-12-01%2002%20Engineering%20%28Senior%20Engineer%29.md)
- [03 UX](https://github.com/intrafind/ihub-apps/blob/main/concepts/ifinder-project-browser/2026-12-01%2003%20UX%20%28Senior%20UX%20Designer%29.md)
- [04 UI](https://github.com/intrafind/ihub-apps/blob/main/concepts/ifinder-project-browser/2026-12-01%2004%20UI%20%28Senior%20UI%20Designer%29.md) and [mockups](https://github.com/intrafind/ihub-apps/blob/main/concepts/ifinder-project-browser/designs/mockups.html)
- [05 Administration](https://github.com/intrafind/ihub-apps/blob/main/concepts/ifinder-project-browser/2026-12-01%2005%20Administration%20%28iHub%20Admin%29.md)
- [06 End user](https://github.com/intrafind/ihub-apps/blob/main/concepts/ifinder-project-browser/2026-12-01%2006%20End%20user%20%28Bid%20Manager%29.md)
- [Delivery plan (product)](https://github.com/intrafind/ihub-apps/blob/main/concepts/ifinder-project-browser/implementation/product.md)

---
_Model: claude-opus-5-5_
_Generated by [Claude Code](https://claude.ai/code)_
```

**Note on #2909 (draft, not posted):** when the issue is posted, a one-line comment on #2909: "The
iFinder part of the add-items dialog is delivered in #<new>; concept in
`concepts/ifinder-project-browser/`." with the same preamble and footer.
