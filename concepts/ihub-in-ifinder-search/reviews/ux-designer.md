# Review: UX designer (2026-12-01)

Review of `../README.md` (decisions D1 to D8). The flows, states, copy and wireframes for screens S1 to
S7 are in `../designs/ux-flows.md`.

## Summary

The concept is sound for search. Three things decide whether users trust it:

- **Unsharing lag.** A removed member can still find and *preview* documents in iFinder for up to a
  day, because previews come from iFinder's access service, not from iHub's permission check.
- **"Everyone" changes meaning.** Today "everyone" means "everyone signed in to iHub". With D3 it can
  mean everyone in iFinder, and it applies to projects shared before indexing existed.
- **"Link instead of copy" (D5) can hide documents from teammates.** A linked iFinder document is
  shown only to members who may read it in iFinder.

Each screen in `ux-flows.md` makes these effects visible to the person who causes them.

## Part 1 in short

The design choices per screen are listed in Part 4. One finding beyond them: today's `SearchModal.jsx`
does not meet WCAG 2.2 AA. Its input has no combobox semantics, so screen readers do not hear the
selected hit, and group headers sit inside the first option. S2 fixes both.

## Part 2. Pre-mortem: twelve months later, users dislike it

1. **"My document disappeared for half the team."** The owner linked iFinder documents (D5) in a shared
   project. Members without iFinder rights get "unavailable" in answers and do not know why.
   *Mitigation:* the audience note in S1. A "visible to some members" marker on link items. In answers,
   say "you cannot read this document in iFinder" rather than only "unavailable".
2. **"I removed him and he still saw the salary sheet."** The UserInfo cache keeps the old tokens for up
   to a day. iFinder previews the content during that time. *Mitigation:* a per-user refresh on unshare
   (open question 2 of the concept) is a must, not a nice-to-have. Until it exists, the S6 copy says so
   honestly. Consider a shorter cache expiry for the `ihub` source.
3. **"Our 2025 'share with everyone' projects are now in company search."** Indexing applies
   retroactively. Owners chose "everyone" when it meant "people who use iHub". *Mitigation:* at enable
   time, the admin page lists projects shared with everyone. Owners get a one-time notice. Admins can
   choose a directory group (D3) and a user-facing label for it.
4. **"Every upload asks me something."** False positives from name-and-size matches and a slow check
   train users to click "Keep a copy" without reading. *Mitigation:* interrupt only for confident
   matches. Review the whole batch at once. Never block on a slow check.
5. **"Ctrl+K is slow and nobody knows it exists."** Today there is no visible trigger. iFinder answers
   take longer than the instant app filter. Fresh content is missing because of the indexing lag.
   *Mitigation:* a Search button. Local results first. iFinder groups stream in. A lag hint.
6. **"iFinder results got noisy."** Apps match common words. Chats repeat what documents say. A copied
   SharePoint file appears twice: as the original and as the iHub copy. *Mitigation:* an "iHub" facet.
   Lower ranking for apps and chats. Collapse a copy with its original by `cust.ihub.originUrl` ("Also in
   iHub project X").
7. **"The admin page says it works, but nobody finds anything."** Half of the setup is in iFinder.
   iHub's push succeeds while extraction or the retriever is not configured. *Mitigation:* S5 shows when
   iFinder last fetched content and last asked for permissions. S5 also lists the values the iFinder
   admin needs, with copy buttons.
8. **"iFinder's assistant quoted my private chat in a meeting."** Chats are owner-only, but a shared
   screen or Ragtime answers can still show them. *Mitigation:* per-chat exclusion. Chats are left out
   of Ragtime retrieval by default.

## Part 3. Questions nobody has asked yet

**To the product owner**

1. Should Ragtime and iFinder's assistant answer from iHub chats at all? From project documents?
2. Do projects need an owner switch "Not in search"? Item text is encrypted in iHub and plaintext in
   iFinder. Some owners (HR, works council) will want to opt out.
3. What happens to projects shared with "everyone" before indexing was enabled?
4. Project names and descriptions can be localized (`{en, de}`). Which language goes into the iFinder
   title, and which does a card show?
5. Does D5 also apply to "Copy to project" from a chat (`CopyToProjectDialog.jsx`) and to chat
   attachments?
6. A user who links instead of copying will not find that document with Ctrl+K, because the search
   profile is limited to `sourceName:ihub-<inst>` and D8 does not tag the document. Is that acceptable?

**To users** (before step 6 of the delivery plan)

7. Do you want your chats in iFinder search at all? Where do you look for an old answer today?
8. Where do you start a search: iFinder or iHub? This decides whether S2 or S3 matters more.

**To admins and security**

9. Does your iFinder have users who are not employees, or anonymous search? Then `S-1-1-0` is wider
   than iHub's "everyone signed in".
10. Is it acceptable to your data protection officer that a removed member can still find the document until iFinder refreshes its permission cache (up to one day plus 15 minutes today, unbounded while iHub is down), and can open a preview for as long as an access ticket issued before the refresh stays valid? The ticket lifetime is not measured yet (security review, T9).
11. What does the duplicate check cost? It runs one iFinder search per uploaded file, also when the
    search index itself is off.
12. Users with iHub local accounts have no iFinder identity. What should they see in S2?

## Part 4. Decisions I took myself

| Decision | Reason | If wrong |
|---|---|---|
| S1 has no "found but no access" state. | The check runs as the user, so iFinder returns nothing. Showing it would reveal that a file exists. | If a privileged check is added, a new state and a privacy review are needed. |
| S1: exact match preselects "Link". Name-and-size preselects nothing. | Avoid linking the wrong file silently. | If false positives are rare, preselect "Link" for both. |
| S1: a batch review list. A check that is slow or fails falls back to a copy. | Batch uploads exist (`multipleUploads`). Blocking on iFinder makes uploads fragile. | If the PO wants no copies of iFinder files at all, the check must block. |
| S2: local first, iFinder second, merged by id. | Instant results. Fresh projects are found despite the lag. A useful result during an iFinder outage. | If iFinder is fast and lag is short, the local part can go. |
| S2: a visible Search button. | Discoverability and touch. Today only the shortcut opens search. | None. Low cost. |
| S3: "Open in iFinder" instead of "Open beside". | `selectIHub` replaces the view. "Beside" promises a split view that does not exist. | If a side panel is built, rename it back. |
| S3: "Start chat" prefills the query and does not send it. | A query is not a prompt. Sending costs tokens and changes context unexpectedly (WCAG 3.2.2). | If tests show users want instant answers, send it and show the app first. |
| S4: the same message for "deleted" and "no access". | Do not reveal that a project exists. | None for projects. Items inside an accessible project get a specific banner. |
| S5: its own page, with health on both sides, and credentials from the credential store. | Most failures will be in the iFinder half, and only these endpoint calls show it. | If it fits better in the iFinder integration editor, move the status card there. |
| S5/S6: the admin sets a user-facing name for the Global token. | "Everyone in S-1-1-0" means nothing to users. | Without the label, S6 can only say "everyone in iFinder". |
| S7: a per-user switch and a per-chat "Hide from search". | Plaintext storage, shared screens and Ragtime. | If chats never reach Ragtime and few users opt out, keep only the per-chat option. |

## Part 5. Disagreements with the concept

- **D3, challenged.** Do not offer `S-1-1-0` as the default. iHub's "everyone" means "everyone signed in
  to iHub". `S-1-1-0` can be wider. Default to a directory group, allow `S-1-1-0` only after the admin
  confirms, and require a user-facing label.
- **D5, partly challenged.** Agree with the feature. Disagree with the name-and-size fallback as a
  blocking question. It produces false positives and teaches users to ignore the dialog. Ship with
  `url` and `contentHash` matches. Use name and size only as a passive hint, or not at all. Note also that
  an upload check needs the upload first: the server extracts the text, checks, then keeps or discards
  the copy. That is a two-phase upload, not "before a copy is made".
- **D8, a consequence to accept or fix.** Linked iFinder documents are not tagged with the project. So
  iHub's Ctrl+K (limited to iHub's source) does not find them, and an iFinder card cannot say "used in
  project X". This penalizes the users who followed D5. Fix: Ctrl+K also matches the project document's
  `container.entries`, and shows "in project X".
- **D2, the lag.** The decision is fine. The one-day lag is not acceptable as a default for unsharing,
  because iFinder serves previews during that time. The refresh call should be part of step 2 of the
  delivery plan, not an open question.
- **Concept section 8, not a decision.** "Open beside" does not exist as a panel. "Start chat" should
  prefill the query, not send it.
- **D1, D4, D6, D7.** No objection from the UX side. For D4, also leave chats out of Ragtime by default.
