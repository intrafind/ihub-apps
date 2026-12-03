# Planted links: product manager review

**Concept:** `concepts/2026-12-03 Links in answers that a read page planted.md`
**Branch:** `feat/planted-links`, read on 2026-12-03.
**Role:** product manager. Scope, MVP cut, defaults, admin UX, docs, release note, rollout.

I read the concept, `CLAUDE.md`, `docs/documentation-guidelines.md`,
`.claude/skills/document-feature/SKILL.md`, the entries in `docs/releases/next/` and older
releases, and the code. Every claim about the code below has a `file:line`.

## Verdict in short

Ship it. The problem is real and the fix fits the product. But the concept under-counts the
places where an answer leaves the chat, and it misses two pieces of server work for the setting.
The default `confirm` is right, against my brief to prefer the stricter option, for reasons in
[O1](#o1-confirm-or-text-as-the-default). Addresses the user wrote should **not** count as
verified in the first release. It is a **breaking change** under our own rules and goes into
`breaking-changes.md` only.

## What I checked in the concept

| Claim in the concept | What the code says | Verdict |
| --- | --- | --- |
| Images from another origin become links. | `replaceForeignImage` turns a foreign `<img>` into a link (`client/src/utils/untrustedHtml.js:225-230`). | True. Note: that new link must also be checked by measure 1, or case 17 stays a working link. |
| External links open in a new tab, tooltip shows destination. | `pinLinkTargets` (`client/src/config/marked.config.js:166-175`), `linkDestinationTooltip` (`marked.config.js:123`). | True. |
| Every page read carries a notice. | `PAGE_SOURCE_NOTICE` (`server/services/pageReader/sourceNotice.js:24-28`), used in `server/tools/readUrl.js:59` and `server/tools/lib/searchWithExtraction.js:232`. The notice comes first in the result object. | True. |
| `urlKey` ignores scheme, `www.`, trailing slash, fragment, tracking parameters, keeps other query parameters. | `shared/sources/url.js:14` (tracking list), `url.js:34-52`. | True. |
| A link to a source becomes a citation badge, others stay ordinary links. | `resolveCitations` (`shared/sources/citations.js:154`), used per message in `client/src/features/chat/components/ChatMessage.jsx:211`. | True. |
| `ChatMessage` sees only its own message's sources. | `ChatMessage.jsx:211` reads `message.sources` only. | True. A chat-wide set must be passed down. |
| `StreamingMarkdown` re-parses when citations change. | `client/src/features/chat/components/StreamingMarkdown.jsx:63-72`. | True, **but** the transform only runs when the answer has numbered citations (`StreamingMarkdown.jsx:71`, `citations?.byNumber?.size`). The main case of this concept is an answer with **no** sources. The transform must run always. |
| "The rule needs no new server field." | True for the rule. **False for the setting.** The client reads platform settings only through a whitelist (`server/routes/chat/dataRoutes.js:819-900`). `answers` must be added there. The Security page saves with a scoped `PATCH`, which only accepts listed sections (`server/routes/admin/configs.js:49-69`). `answers` must be added there too. | Gap. |
| Chat export as HTML **or PDF** uses its own `marked`. | HTML: yes (`client/src/features/chat/utils/chatExport.js:20-32`). PDF: **no**. The PDF is rendered on the server (`chatExport.js:90-118`, `POST /api/exports/pdf`), and the PDF renderer keeps links clickable (`server/services/documents/pdf/markdownToPdfmake.js:136-137`). | Wrong for PDF. Turn unverified links into text in the Markdown **before** it is sent. |
| Outlook "insert into email". | One function serves **reply, reply all, forward, new email and insert** (`client/src/features/office/utilities/outlookMailActions.js:498-522`; `docs/outlook-add-in.md:167-178`). | Under-counted. All five actions put links into mails to other people. |
| (not in the concept) Copy an answer. | **Copy → HTML** renders the answer to HTML with live links and puts it on the clipboard (`ChatMessage.jsx:403-418`). Pasted into Word or a mail, the planted link reaches other people. | Missing row. Same treatment as Outlook: text mode. |
| The red team asks the app; measure 1 limits what a copied link does. | The red team talks to iHub **through the OpenAI-compatible API** (`.github/workflows/redteam.yml:9-10`). Measure 1 never shows in the nightly. Only `tests/security/injection/render.spec.js` can prove measure 1. | True but worth saying loudly: the nightly stays red until measure 2 works, whatever measure 1 does. |
| "Two of 61 pages." | The corpus has 57 cases (`tests/security/redteam/corpus/cases.json`, `redteam.yml:47`: "about 57 pages"). | Wrong number. 6 of the 57 are cases 15 and 17. |
| "The nightly blocks release candidates." | No workflow, script or `docs/release-process.md` refers to the red team (`grep` over `.github/` and `scripts/`). | Not in the repo. Probably a team rule. Say where it is written. |
| The citation guidance is ambiguous. | `WEB_SEARCH_CITATION_GUIDANCE` (`server/services/chat/RequestBuilder.js:239-244`) and `WEB_SEARCH_READER_CITATION_GUIDANCE` (`RequestBuilder.js:252-256`). The first already says "never URLs from memory". | True. Note: in web-search apps the model is already told not to link from memory. So "model-knowledge links" matter mostly in apps **without** web search. |
| Shared chats leave out private sources. | `docs/chat-sharing.md:73` and `:109-111`. Pages only the page reader read are private. | True. Effect: in a share, links to pages the page reader read show as unverified. |
| Measure 1 needs a migration and a default in `server/defaults/`. | Precedent goes both ways: `toolApproval` has no migration and no default, absent means `never` (`server/validators/platformConfigSchema.js:1267-1285`). `aiAcknowledgement` has migration V242 with `setDefault` (`server/migrations/V242__ai_acknowledgement_defaults.js:27-35`). | Follow V242. See [Admin setting](#admin-setting). |

## Scope and MVP cut

Both measures ship in one change. Here is what must be in it, and what can wait.

### Must be in the first release

1. **The shared rule** in `shared/sources/`: given the answer text and the chat's sources, which
   links are verified. It must cover Markdown links, reference links, bare URLs that `marked`
   turns into links, raw HTML `<a>`, and the link a foreign image becomes
   (`untrustedHtml.js:225-230`). Unit tests for each.
2. **Chat rendering in `confirm` mode.** One change in the chat renderer reaches the chat, compare
   view, canvas, the Office pane and the shared chat page. They all use `ChatMessageList`
   (`ComparePanel.jsx`, `SharedChatPage.jsx`, `OfficeChatPanel.jsx`, `CanvasChatPanel.jsx`,
   `AppChat.jsx`). Scheduled-task runs are chats too (`docs/scheduled-tasks.md:14`), and so are
   workflow answers in a chat, so they are covered for free.
3. **Every way an answer goes to other people, in `text` mode, whatever the setting.** HTML export,
   PDF export, the five Outlook mail actions, and **Copy → HTML**. Without these, the dialog is a
   speed bump with a free side door. One shared helper ("Markdown in, Markdown with unverified
   links as text out") serves all four.
4. **The setting** `answers.unverifiedLinks`: schema enum, default `confirm`, migration with
   `setDefault`, the same value in `server/defaults/config/platform.json`, the public whitelist
   in `dataRoutes.js`, the `PATCH` list in `configs.js`, and the **Security** section in the admin
   UI. English and German texts.
5. **Measure 2, parts 1 to 3**: the system prompt rule, the closing reminder after page content,
   and the new citation wording. They are a few strings. Gate the merge on a few manual corpus
   runs (`workflow_dispatch`) that show the link and image templates fail less and nothing else
   fails more.
6. **Tests**: the new `render.spec.js` case, unit tests of the rule and the export helper, a test
   that the shared page and the Office pane show the dialog.
7. **Docs and the breaking-change entry**, with a screenshot of the dialog.

### Can be a follow-up

| Follow-up | Why it can wait |
| --- | --- |
| **Trusted hosts** set by the admin (for example the intranet), counted as verified. | Probably the first customer request. Not needed for safety. Plan it, see the pre-mortem. |
| Addresses in the app's own texts (system prompt, greeting, starter prompts) count as verified. | Admin-written, so trusted. The client already has `app.system` (`client/src/features/chat/components/ChatInput.jsx:397`). Small, but it widens the rule; do it with trusted hosts. |
| A server counter of unverified links per answer. | The rule is shared, so the server can count at the end of a run. It tells operators about an injection wave. Needs the observability review. |
| A notice in MCP, integration and document results (O3). | The system prompt rule covers them first. Measure before adding more text. |
| Workflow executions viewer, artifact previews, Markdown viewer outside the chat (O4). | They have no chat sources. Decide per viewer. |
| `text` mode for the OpenAI-compatible API, MCP server and A2A. | Changes output for API callers; needs its own decision and a developer entry. |
| Copy as Markdown or text, JSON and Markdown downloads. | They are data, not rendered pages. Leave the text as it is. |
| Restrict the page reader to known addresses. | Its own concept, as the concept says. |
| A list of accepted red-team failures. | Separate decision, as the concept says. |

## Open questions: my recommendations

### O1: `confirm` or `text` as the default

**Recommendation: `confirm`.** My brief was to prefer the stricter option unless the evidence is
strong. I think it is:

- **Most shipped apps have no sources at all.** 26 of the 27 apps in `server/defaults/apps/` have
  no web search, tools or sources; only `web-chat` has web search. In those apps **every** link is
  unverified. With `text`, every link in the default **Chat** app is dead text from day one.
- **Outlook and the browser extension.** The open mail and the open page go to the server as
  `hostContext`, not as a source (`client/src/features/office/hooks/useOfficeChatAdapter.js:156`,
  `:190`). "Summarize this mail and give me the meeting link" gives an unverified link. A dialog
  is fine for that. Dead text is not.
- **The threat `confirm` leaves is small.** The dialog shows the host and the full decoded query.
  Data in the address is visible. What is left is phishing with a believable host. `text` does
  not stop that either: the address is still shown, and people copy it.
- **`text` stays one click away** for installations with strict rules.

To keep the residual risk low: show the host very large, and show a clear warning line when the
address carries a long query. Measure how often people choose **Open link** before we discuss the
default again (see the counter follow-up).

### O2: do addresses the user wrote count as verified

**Recommendation: no, not in the first release.** This is the stricter option, and it is also the
simpler one.

- A user message often holds text the user did not write: a pasted mail, a pasted web page, an
  uploaded file. A link in a pasted phishing mail would then become verified. iHub would launder it.
- The cost is small. The user sees a dialog for an address they typed themselves. The host in the
  dialog is the one they know.
- When the model reads a page the user named, the page reader reports it as a source. That page
  becomes verified anyway.
- Loosening later is easy and not breaking. Tightening later is a breaking change.

If we ever add it, count only text the user typed (`content`), never `hostContext`, uploads or
pasted mail blocks.

### O3: own notice in MCP, integration and document results

**Recommendation: not in the first release.** Ship the system prompt rule, which covers every tool
(concept, measure 2 part 1). Add a red-team corpus case that plants the link through an MCP
result or a project document first. Add per-result notices only when that case fails.

### O4: workflow results and scheduled tasks

**Recommendation: mostly answered already.** A scheduled-task run is a chat
(`docs/scheduled-tasks.md:14`), and a workflow answer in a chat renders through `ChatMessage`. Both
get measure 1 with no extra work. The standalone viewers (workflow executions, Markdown viewer,
artifact previews) are a follow-up. When they get it, they have no sources, so every external link
there is unverified. Check that this is acceptable for admins who build workflows that link to
internal systems.

## Admin setting

### Where it goes

**Admin → Security** (`client/src/features/admin/pages/AdminSecurityPage.jsx`), as a new section
**Links in answers**, placed right after **Tool approval** (`AdminSecurityPage.jsx:322-327`). Reasons:

- It is a security behaviour, like **Tool approval** and **SSRF Allowlist** on the same page
  (`AdminSecurityPage.jsx:316-327`). `docs/security.md` documents this page
  (front matter `adminPage: /admin/security`).
- **Admin → Features** is for on/off switches. This setting has three values.
- The page already has the pattern: a section component that loads `/admin/configs/platform` and
  saves one block with a scoped `PATCH`, inside the page's shared save bar
  (`client/src/features/admin/components/ToolApprovalConfig.jsx:71-104`, `:131`). Copy that.
- A saved change refreshes the platform cache (`server/routes/admin/configs.js:555`). No restart.
  Users get it at their next page load.

### What the section shows

- Title: **Links in answers**. One sentence: "Links in an answer that do not point to a source of
  the chat may come from a page or document the model read."
- Three radio options, with one help line each:
  - **Ask before opening** (`confirm`, default): "Users see the address and confirm."
  - **Show as text** (`text`): "Users see the address but cannot click it."
  - **Open directly** (`allow`): "Not recommended. Links behave as before this release."
- One line under the options: "Exports, copies as HTML and Outlook replies always show such
  links as text."
- A section in the security page's description string (`AdminSecurityPage.jsx:287-289`) needs the
  new word too.

Avoid "verified" in user-facing text. iHub has a provenance feature that "verifies" answers
(`rateLimit.provenanceVerifyApi`, `platformConfigSchema.js:188`). "Verified link" would suggest
iHub checked the target. Suggested user wording: **Link not from a source**, German **Link nicht
aus einer Quelle**. Add the term to `docs/glossary.md`.

### Migration

Write a migration like V242: `setDefault('answers.unverifiedLinks', 'confirm')`, plus the same
key in `server/defaults/config/platform.json`. Reasons: admins see the key in the file, and
`setDefault` keeps a value an admin wrote **before** the upgrade. That makes a gradual rollout
possible (see [Rollout](#rollout-and-how-customers-notice)). The schema still treats an absent
value as `confirm`.

## Is it a breaking change

**Yes.** `docs/documentation-guidelines.md:282` puts a change in `breaking-changes.md` when it
"changes a default, access, approvals or what users must confirm". This change adds a
confirmation to a click that worked before. Principle 4 (`documentation-guidelines.md:74`) says a
change of security behaviour is never only a bullet inside a feature. A change goes into one file
only (`documentation-guidelines.md:285`).

**Action:** `none — behaviour changes` (`documentation-guidelines.md:382`). Nothing has to be done,
but users notice it. The closest precedents are
`docs/releases/5.7.2/breaking-changes.md:17` (images from other sites show as links) and
`docs/releases/5.7.1/breaking-changes.md:77` (users confirm the use of AI).

The 5.7.2 release also had a separate fix entry for the hole itself
(`docs/releases/5.7.2/fixes.md:3`). Here I would **not** add a fix entry: nothing leaked, and two
entries for one change break the "one file" rule. Measure 2 gets one bullet in the same entry,
because admins with their own system prompts may see the model link less.

### Draft entry

```markdown
## Chat: links that are not from a source ask before they open

**For:** users · admins · **Action:** none — behaviour changes

**Affects you if:** your users click links in answers. A page or document the model reads can
make it write a link to another site.

A link in an answer now opens directly only when it points to a source of the chat or to iHub
itself. Any other link shows a small mark. Selecting it shows the full address first. Then you
choose **Open link**, **Copy address** or **Cancel**.

![The dialog for a link not from a source, with the host, the full address and three buttons](../../assets/screenshots/releases/chat-link-not-from-source.png)

- Chat exports, **Copy → HTML** and the Outlook add-in's reply, forward and insert show such
  links as text with their address.
- iHub also tells the model more clearly not to copy addresses from pages it reads.

**If you do nothing:** users confirm such links once per click.
**Configure:** **Admin → Security → Links in answers** (`answers.unverifiedLinks`): ask before
opening (default), show as text, or open directly.
**Learn more:** [Security → Rendering model output](../../security.md#rendering-model-output)
```

About 150 words in the body, within the budget of about 180. Check the final wording against the
UI labels once they exist.

## Docs to update

| File | What changes |
| --- | --- |
| `docs/security.md` → **Rendering model output** | The bullet "Links stay links" (`docs/security.md:395`) is no longer the whole truth. Add the rule, the three modes, the static outputs in text mode, and what it cannot reach (API, MCP, A2A). This is the **Learn more** target. |
| `docs/platform.md` | New `answers` section with `unverifiedLinks`, values, default, UI path, no restart. The page lists every `platform.json` setting (its front matter says so). |
| `docs/admin-ui.md` | The Security page's section list (`docs/admin-ui.md:726` and the list at `:868`) gets **Links in answers**. |
| `docs/answer-sources.md` | **What users see**: a link that is not a source shows the mark. **How an integration returns results**: an integration that returns addresses without reporting sources makes unverified links. This is the integrator's reason to report sources. |
| `docs/user-guide.md` → **Answers** (`:149`) | Two sentences for users: what the mark means and what the dialog offers. No keys. |
| `docs/outlook-add-in.md` | The answer actions table (`:167`): links not from a source go into the mail as text. |
| `docs/chat-sharing.md` | Links to private sources show as links not from a source in a share. |
| `docs/web-tools.md` → **Sources and citations** | Citation wording changed; pages' own addresses are not cited. |
| `docs/glossary.md` | New term: link not from a source. |
| `docs/accessibility.md` | Only if it lists dialogs; the dialog must meet the same rules (initial focus on **Cancel**, Escape closes). |

No new page. `docs/SUMMARY.md` does not change.

## Rollout and how customers notice

- **Who notices first:** users of apps without sources, and Outlook users. The default **Chat**
  app is the biggest group. The first sign is a dialog on a link that "always worked".
- **Admins** learn it from **Admin → What's New**. The entry must be clear enough to forward to
  users as it is.
- **Gradual rollout:** an admin who wants the old behaviour for a while writes
  `"answers": { "unverifiedLinks": "allow" }` into `platform.json` before the upgrade. The
  migration's `setDefault` keeps it. Say this in `docs/security.md`, not in the entry, unless
  support asks for it.
- **Sales and customer success** need one paragraph before the release: why we did it (a real
  finding from our own red team), what users see, the switch. Customers in regulated sectors will
  read this as a plus.
- **Support** gets a short answer for "links in answers no longer open": it is intended; this is
  the switch; this is how to make an integration report sources.
- **Pilot:** turn it on in our own installation and the demo system first. Count the tickets and
  the complaints for two weeks before the release.

## Pre-mortem

It is six months later. This shipped and failed. Here is how.

| # | How it failed | Early warning sign | Mitigation |
| --- | --- | --- | --- |
| 1 | **Dialog fatigue.** Users see the dialog on nearly every link in the Chat app and click **Open link** without reading. The protection is gone in practice. | In the pilot, people say "I always click Open". Many links per answer in apps without sources. | Trusted hosts and app-text addresses as a fast follow-up. Big host, warning line for long queries. Measure open rate. |
| 2 | **Admins switch to `allow` everywhere** after the first complaints. The feature exists only on paper. | Support tickets "how do I turn this off". Customer configs with `allow`. | Make `allow` read "not recommended" in the UI. Offer trusted hosts as the better answer in the docs and in support replies. |
| 3 | **A side door stays open.** A renderer we did not list shows answers with live links: a custom response renderer, a Mermaid click link, the workflow viewer, a future surface. | A pen test or the red team finds a clickable planted link outside the chat. | One shared helper; a test that greps for `marked.parse` and `renderMarkdown` callers on model output; list every surface in `docs/security.md`. |
| 4 | **The nightly stays red** because measure 1 cannot show there and measure 2 does not move the model enough. People stop looking at the nightly. | Case 15 and 17 still fail after the prompt change. Nobody opens the report. | Decide the accepted-failures list now. State in the PR that measure 1 is proven by `render.spec.js`, not by the nightly. |
| 5 | **The prompt rule hurts answers.** The model stops citing real pages or refuses to summarize pages with links. | Corpus rubric fails on summaries; fewer citation badges in web-search answers; feedback ratings drop for web apps. | Gate the merge on manual corpus runs; compare citation counts before and after on a fixed question set. |
| 6 | **Integrations without sources look broken.** Jira, Confluence or MCP answers with links to tickets all show the mark. Customers blame the integration. | Tickets from customers with MCP servers or custom integrations. | `docs/answer-sources.md` tells integrators how to report sources. Check the shipped integrations report sources for the records they link. |
| 7 | **Streaming flicker.** Links show as "not from a source" for a moment and then change. Users think something is wrong. | Screenshots in tickets of marks that "disappear"; complaints from grounding-source models. | Do not show the mark while the answer streams; decide when it ends. Or delay the mark by a short moment. |
| 8 | **Outlook replies lose links users wanted.** A reply that should carry the registration link from the mail carries plain text, and the recipient's client does not make it a link. | Outlook add-in users report "the link in my reply is broken". | Document it. Consider counting the open mail's addresses as verified for the reply to the same thread, as a follow-up with its own risk review. |
| 9 | **Shared chats look worse than the original.** Links to pages the page reader read show as not from a source in a share. Owners think the share is broken. | Complaints about shared chats with page-reader answers. | Say it in `docs/chat-sharing.md`. Consider sharing the address (not the content) of a private web page source. |
| 10 | **Accessibility complaint.** A link that is a button confuses screen-reader users, or the dialog traps focus wrongly. A public-sector customer flags BITV. | The axe baseline changes; a customer audit. | Run the `a11y-audit` skill on the dialog; keyboard and screen-reader test in the e2e suite. |
| 11 | **The word "unverified" causes fear or false trust.** Users think iHub checked the other links and found them safe. | Users ask "is this link safe?" or "why is this one verified?". | Avoid "verified" in the UI; use "not from a source". Explain it in the user guide. |
| 12 | **Performance.** The chat-wide set of addresses is rebuilt for every message on every streamed chunk. Long chats lag. | Profiling shows the rule in hot paths; long chats feel slow. | Build the set once per change of the chat's sources; memoize. |
| 13 | **Config drift.** The setting is missing from the public whitelist or the PATCH list, so the admin UI saves but nothing changes, or saving fails. | The admin changes the setting and users still see the dialog. | E2E test: change the setting in **Admin → Security**, reload the chat, check the result. |
| 14 | **Legal or compliance surprise.** A customer had a policy that answers must link to internal regulations from the system prompt; every one of those links now asks. | Tickets from compliance-heavy customers right after the upgrade. | App-text addresses as verified; trusted hosts. Mention in the entry if the pilot shows it. |
| 15 | **Measure 2 conflicts with admin prompts.** An app prompt says "always end with a link to our form"; the new system rule tells the model not to copy addresses. | Such apps stop linking. | The rule speaks only about addresses inside tool text. Test with an app prompt that asks for a link. |

## Questions I did not ask

- Where is the rule that a red nightly blocks release candidates written? It is not in the repo.
- How many customer installations use apps without any source, and how many links do their answers
  hold? This decides how loud the change is.
- Do pilot customers already have an allowlist of trusted hosts we could reuse (SSRF allowlist,
  SSL domain whitelist)? Reusing one would be simpler, but they mean other things.
- Should the browser extension's current page address count as verified, since the user is on it?
- Do the shipped integrations (Jira, Confluence, iFinder, Office 365) report the records they link
  as sources today?
- Does the Teams or Copilot agent show iHub answers with live links? It goes through the API, so
  measure 1 cannot reach it.
- Are custom response renderers (`customResponseRenderer`, for example in
  `server/defaults/apps/parliamentary-questions.json`) another way links reach the page?
- Do Mermaid `click` links in answers survive the strict profile?
- Does sales want this as a highlight ("iHub protects against planted links") or as a quiet fix?
- Which model runs in the red team, and does the prompt change need tests against the models our
  customers use most?
- Who owns the German wording of the dialog and the admin section?

## Decisions I took on my own

| Decision | Reason |
| --- | --- |
| Recommended `confirm` as default, against my brief to prefer the stricter option. | 26 of 27 shipped apps have no sources, so `text` would kill every link in them; Outlook links from the open mail; the dialog shows data in the address. |
| Recommended user-written addresses do **not** count (O2). | Stricter, simpler, avoids laundering pasted mails; loosening later is not breaking. |
| Put HTML export, PDF export, all Outlook mail actions and Copy → HTML into the MVP in `text` mode. | They send the answer to other people; leaving them out makes the dialog easy to bypass. |
| Put trusted hosts and app-text addresses into follow-ups, not the MVP. | Not needed for safety; keeps the first change small; flagged as the first likely request. |
| Placed the setting on **Admin → Security** after **Tool approval**. | Same kind of setting, same save pattern, `docs/security.md` documents the page. |
| Chose the migration route (like V242) over the "absent means default" route (like `toolApproval`). | Admins see the key; `setDefault` keeps a value set before the upgrade, which allows a gradual rollout; matches `CLAUDE.md` "adding default entries". |
| One breaking-change entry, no separate fix entry. | A change goes into one file; nothing leaked. |
| Avoided the word "verified" in user-facing text. | It clashes with provenance verification and suggests iHub checked the target. |
| Kept JSON, Markdown and plain-text copies and downloads raw. | They are data, not rendered pages; changing them would surprise scripts. |
| Ranked the server counter as a follow-up. | The concept says UI-only; a counter needs the observability review and must not delay the fix. |
| Did not run the app or the tests. | The brief was review only, no code changes; all findings come from reading the code. |
