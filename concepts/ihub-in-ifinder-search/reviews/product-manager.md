# Product review: iHub content in iFinder search

Reviewer: senior product manager (review panel). Date: 2026-12-01. Basis: `../README.md` (D1-D8),
the iFinder-tier design, `docs/projects.md`, `docs/chat-persistence.md`, `docs/iFinder-Integration.md`,
issue #4096 (no comments yet), and the iFinder repository at 6.10.0-SNAPSHOT.

## 1. Plan

### Users and jobs to be done

| User | Job | Served by step |
|---|---|---|
| iFinder searcher, member of a shared iHub project | "Find the file a colleague put into our iHub project, without knowing it is there." | 3 |
| iHub project member | "Find a project, a document or my old chat in one place." | 4, later 6 |
| iHub user adding files | "Do not make a stale copy of a file the company already has." | 1 |
| iHub operator | "Keep project knowledge fast as projects grow." | 5 |
| iFinder admin, DPO | "Control what enters the enterprise index, and be sure permissions hold." | Enabler for all |

### Problem each step solves

| Step | Problem | Visible to users? |
|---|---|---|
| 0 Spike | We do not know whether stock iFinder parts carry this. | No |
| 1 Already in iFinder? | Copies go stale and leak past the source's permissions. | Yes |
| 2 Apps and projects | Plumbing: outbox, retriever, ACL path. Containers alone give a searcher little. | Barely |
| 3 Project documents | The real value: shared iHub documents are invisible in enterprise search. | Yes |
| 4 Ctrl+K | iHub has no global search; apps are only filtered on the client (`SmartSearch.jsx`). | Yes |
| 5 Knowledge via iFinder | BM25 rebuild cost. This is an engineering problem; no user has reported it yet. | No |
| 6 Chats | "Where was that answer?" Highest risk, lowest proven demand. | Yes |

### MVP cut

The smallest thing that proves value: **documents of shared user projects (copy kinds) appear in
iFinder search for project members only, with preview, and open in iHub.** That is steps 0, 2 and 3
as one release, without apps. Step 2 alone is an internal milestone, not a release.

Step 1 runs in parallel. It needs no indexing and works with today's iFinder, so it can ship first and
teach us how often users duplicate iFinder content.

### Success metrics

Targets are hypotheses. We fix them after four weeks of baseline at a design partner.

| Question | Metric | Target | Source |
|---|---|---|---|
| Does it work? | Pushed documents with extraction `success` within 15 min | 99 % | Outbox age gauge, extraction status |
| Are permissions right? | Mismatches in a nightly sample: iHub `projectPermissions()` vs iFinder hits per user | 0 outside the lag window | New audit job |
| Is unsharing fast enough? | p95 time from member removed to hit gone | 15 min before GA | Same job |
| Is it used in iFinder? | Weekly iFinder searchers who click an `ihub-*` card | 5 % at 3 months | iFinder UBI events (`ifinder/ubi/`) |
| Is step 1 worth it? | Match rate per upload or pick; share of offers accepted | Match 5 %, accept 30 % | New counter next to `ihub.upload.requests` (`server/telemetry/metrics.js:312`) |
| Is step 5 worth it? | p95 of `ihub.knowledge.index.build.duration` (`metrics.js:389`) for projects above threshold; feedback rating unchanged | Halved, no drop | Existing metrics |

**Kill criteria.** Step 1 below 2 % match rate after two months: stop investing in `contentHash`.
Fewer than 2 % of searchers clicking iHub cards after six months: stop before chats.

### Rollout and packaging

- **Three preview switches are stacked.** iHub user projects are preview, off by default
  (`docs/projects.md:24`). The Indexing API is a preview feature (`IndexingApiPreviewFilter.java`). The
  content extraction job is off by default. So this is a design-partner feature until all three are GA.
- **Target customers.** Those running both products on the same IdP, with `jwtSubjectField` aligned to
  the iFinder login, and iFinder 6.10 or later.
- **Licensing.** iFinder already gates features by license (`@LicensedController(propertyName =
  "feature.iassistant")`, `ConversationsController.java:72`). iHub has no license gate. For the MVP I
  propose no new license. Sales must decide before GA.

**Version matrix.** iHub releases every few weeks (5.7.5 today); iFinder ships quarterly.

| iHub | iFinder | What works |
|---|---|---|
| With step 1 | 6.8 or later | Duplicate check by `url`. By content only if the hash question is solved. |
| With steps 2-3 | 6.9 or earlier | Nothing new. The admin test says "iFinder too old". |
| With steps 2-3 | 6.10 or later with the `ihub` retriever and cards | Projects and documents in iFinder. |
| Older iHub | 6.10 or later | Nothing pushed. The retriever and cards sit idle. |

iHub must probe the capability, as it does for smart collections (`size=0` probe, cached for 5
minutes, `docs/projects.md:1218`).

**Release train.** The retriever, source check and result cards are Java and TypeScript in iFinder. If
they miss the 6.10 branch cut, the MVP slips one quarter. Land them on `main` first, even before the
iHub side is done.

### Backlog (MoSCoW)

| Epic | Priority |
|---|---|
| E0 Spike | Must |
| E1 Already in iFinder? | Must (parallel) |
| E2 Indexing backbone: outbox, push worker, reconciler, principals endpoint, retriever | Must |
| E3 Project documents in iFinder | Must |
| E4 Admin control and transparency: switches, setup test, status, data protection text | Must |
| E5 Ctrl+K search | Should |
| E6 Apps as entities | Could |
| E7 Project knowledge via iFinder | Could, gated by data |
| E8 Chats | Won't in the next 12 months |

### Acceptance criteria, step 1 (Already in iFinder?)

- **S1.1 Picked file.** Given a user picks a SharePoint file that iFinder indexed and the user may read,
  when they add it, then iHub offers "Link the iFinder document" (preselected) or "Keep a copy".
  Linking creates an `ifinder-document` item and stores no copy.
- **S1.2 Not readable or not found.** Given iFinder has the file but the user may not read it, then iHub
  copies as today and reveals nothing about the match.
- **S1.3 Slow iFinder.** Given the check takes longer than 2 s or fails, then iHub copies as today,
  with no error shown.
- **S1.4 Uploads.** Only exact matches (`contentHash`, or `url`) are offered. Name plus size is not
  offered in the MVP.
- **S1.5 Many files.** Given 20 files with 5 matches, then one summary dialog lists the 5.
- **S1.6 Signals.** Counters for offered, accepted and declined by kind (`picked`, `upload`). No file
  names or URLs.
- **S1.7 Not shown** when iFinder is not configured, the user has no JWT subject, or the project is
  iFinder-tier.

### Acceptance criteria, step 2 (backbone, internal milestone)

- **S2.1 Setup test.** Admin → Integrations → iFinder → Test checks: Indexing API reachable, credential
  can write, extraction job on, retriever has called the principals endpoint in the last 24 h. Each
  failure names its fix.
- **S2.2 Member finds it.** Given a project shared with group G, when a member of G searches its name in
  iFinder, then an `ihub-project` card appears within 5 minutes and opens `/projects/:id`.
- **S2.3 Non-member does not.** Given the same project, then a non-member finds nothing, including in
  facet counts and autocomplete.
- **S2.4 Unshare.** Given a member is removed, then they lose the hit within the measured lag. The lag
  is stated in the admin docs.
- **S2.5 Delete.** Given a project is deleted in iHub, then the hit is gone within 5 minutes. If the
  event is lost, the reconciler removes it within one run.
- **S2.6 Kill switch.** Turning indexing off removes every iHub document in iFinder within 1 hour.
- **S2.7 Fail closed.** Given iHub is down and a user has no cached UserInfo entry, then the user sees no
  iHub hits.

## 2. Pre-mortem

"It is December 2027. The feature failed or was rolled back."

| # | What happened | Likelihood | Impact | Early warning | Mitigation |
|---|---|---|---|---|---|
| 1 | A removed member found a confidential project for a day (UserInfo cache, one day expiry). The customer escalated and switched it off. | Medium | High | Unshare lag p95 in the audit job | Single-user refresh before GA (open question 2). Audit job from day one. |
| 2 | No customer could turn it on: user projects preview, Indexing API preview, extraction job off, iFinder 6.10 required. The design partner was on 6.9. | High | High | No design partner on 6.10 by spike end | Pick the partner now. Plan GA of all three previews. |
| 3 | Projects shared with "everyone" flooded enterprise search with drafts and duplicates. The iFinder admins removed `ihub` from the default profile. | Medium | Medium | Share of iHub hits with no click; admin complaints | Own facet or tab; per-project opt-out; notice to owners of global projects at enablement. |
| 4 | Works council or DPO blocked it: per-item encrypted text became plaintext in OpenSearch. | Medium | High, blocks the whole customer | DPIA questions in the partner kickoff | Ready-made data protection text; per-entity opt-in; chats out of scope. |
| 5 | Users who never signed in to iHub did not find documents shared with their group. "It does not work." | High while question 1 is open | Medium | Support tickets; retriever answers with no tokens | Decide question 1 before step 2. Show it in the setup test. |
| 6 | Step 1 went unused: picker URLs differed from crawler URLs; the hash was not reproducible. | Medium | Low to medium | Match rate below 2 % | Measure in the spike on real SharePoint data first. |
| 7 | The iHub team stalled in the iFinder codebase (D6): reviews, release train, no owner for retriever bugs. | Medium to high | Medium | First iFinder PR open more than 3 weeks | Named Search-team co-owner and a maintenance agreement before step 2. |
| 8 | Step 5 gave worse answers than BM25 chunks. Feedback ratings dropped and it was rolled back. | Medium | Medium | Rating split by provider | Ship behind a threshold, A/B by project, keep local as default. |
| 9 | Extraction and embedding of iHub content delayed connector crawls. | Low to medium | Medium | Extraction queue age | Own job query and schedule (README section 7). |

## 3. Questions nobody has asked yet

| # | To whom | Question | Why it matters |
|---|---|---|---|
| 1 | Sales, PO | How many customers run both products, on which versions, with user projects on? | Sizes the market and names the design partner. |
| 2 | PO, data | How many user projects are shared at all? We can count it in storage. | Private projects gain almost nothing from iFinder. |
| 3 | PO | Should "Linked apps only" admin projects be searchable as raw documents? Today users reach them through apps; only "Everyone signed in" says users can read them (`docs/projects.md:422`). | Indexing could expose text the admin meant for the model only. |
| 4 | PO, legal | Does an existing "shared with everyone" mean consent to company-wide search? | Discoverability changes for content that is already shared. |
| 5 | Search team | Do iFinder admins want iHub hits in the default profile or in a separate tab? Who tunes relevance? | Decides failure 3. |
| 6 | Sales | Add-on, bundle or free? Does indexed volume change iFinder sizing (disk, embedding GPU)? | Pricing and hardware sizing. |
| 7 | iFinder PO | When is the 6.10 branch cut? Can the retriever and cards be backported to a 6.9 patch? | Decides whether the MVP lands in Q1 or Q2. |
| 8 | Search team | Who owns the retriever and cards after launch? | D6 says who builds, not who maintains. |
| 9 | PO, UX | Does a project show "searchable in iFinder"? Can an owner opt out? | Users must know where their content goes. |
| 10 | PO | Is "several iHub installations, one iFinder" a real customer case? | Saves complexity if not. |
| 11 | UX | In step 1, does the user understand that a link follows the source and can become "unavailable for you"? | Prevents surprise when the source changes. |

## 4. Decisions I took on my own

| Decision | Reason | If wrong |
|---|---|---|
| MVP = shared project documents; step 2 is not a release | Containers alone do not prove value | Release step 2 alone, accept weak feedback |
| Apps are Could | Ctrl+K already finds apps on the client | Move E6 into the MVP; cost is low |
| Chats are out for 12 months | Highest privacy risk, unproven demand | Re-plan E8 after the MVP metrics |
| "Linked apps only" admin projects are not indexed in the MVP | Possible exposure of model-only text | Add them once question 3 is answered |
| Unshare lag ≤ 15 min is a GA gate | One day is not acceptable for revoking access | If customers accept a day, GA comes earlier |
| No name-plus-size match | False matches cost trust | Add it with confirmation if exact matches are too rare |
| No new license for the MVP | Design partners only | Sales defines packaging before GA |
| Target segment: both products, same IdP, iFinder 6.10 or later | Identity alignment is a precondition | Broader segment needs an identity mapping story |
| Metric targets are hypotheses | No baseline exists | Recalibrate after 4 weeks |

## 5. Disagreements with the concept

- **Delivery order (not a D).** Step 2 as a release has too little user value. Merge steps 2 and 3
  into the MVP release.
- **Challenge to D6.** Agreed only with a named Search-team co-owner and a maintenance agreement.
  Otherwise failure 7 is likely.
- **Challenge to step 5 and D7.** Step 5 solves an engineering cost with a quality risk. With at most 50
  items per project, measure the rebuild cost first. Build step 5 only if the data shows a user-visible
  problem.
- **Concept section 5, default "On" for projects.** I agree for the entity, but the installation switch
  stays off by default, and owners of projects shared with everyone get a notice at enablement.
- **D2 holds** as architecture, with one condition: a single-user refresh call before GA.
- **D1, D3, D4, D5, D8:** no disagreement.
