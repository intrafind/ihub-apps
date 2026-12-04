# Implementation plan: links in answers that a read page planted

**Date:** 2026-12-03
**Concept:** [README.md](README.md)
**Role notes:** [implementation/](implementation/) — product manager, backend engineer, frontend engineer, security specialist, QA engineer, accessibility and UX.
**Status:** Decided. Built on branch `feat/planted-links`.

This plan turns the concept into one change. It merges six independent role reviews. Each review read the concept and the code on `main` on its own. Where the code says something else than the concept, the code wins. The decisions below were taken without asking the user. Each one says why, and each one can be revisited.

## In short

- **Measure 1 ships, with a stricter rule than the concept.** A link to a source still counts as safe. But it now opens the address the chat saw, not the address the model wrote. Links to iHub with a query count as not safe. Addresses the user wrote do not count yet. The decision runs on the rendered page, not on the Markdown text, so images, raw HTML links and autolinks are all covered.
- **Measure 2 ships as a rule of its own.** It is added whenever the model is offered any tool, not only web search. It does not tell the model to link only to sources, because that would remove useful links from every chat with a tool.
- **Every way an answer leaves the chat as a page shows such links as text.** That is the HTML and PDF export, Outlook mail actions, **Copy as HTML** and the canvas editor.
- **The nightly red team cannot turn green through measure 1.** It reads the answer text through the API. Only measure 2 can change its result. `render.spec.js` proves measure 1.

## Where the code contradicts the concept

| # | The concept says | The code says | Evidence | Consequence |
| --- | --- | --- | --- | --- |
| 1 | `urlKey` keeps every other query parameter, so the page's own address cannot carry data. | `urlKey` drops every `utm_*`, `mc_*`, `gclid`, `fbclid`, `srsltid` and `ref_src` parameter whatever its value. It also drops the fragment, user-info and scheme. | `shared/sources/url.js:14`, `:43-56` | A link matches by `urlKey`, but a matching link opens the stored source address. The model's extra parts never reach the browser. |
| 2 | The client can decide with the answer text and the sources. | The decision has to run on the rendered page. Images from other hosts become links inside the sanitizer, after `transformHtml` runs. `citationRefs` misses raw `<a>`, `www.` autolinks and SVG links. | `client/src/utils/untrustedHtml.js:228-262`, `client/src/config/marked.config.js:383-386`, `shared/sources/citations.js:42-80` | The policy is a pass over the sanitized HTML. |
| 3 | `StreamingMarkdown` re-parses when citations change, so the new rule fits there. | The transform runs only when the answer has sources. The attack case has none. | `client/src/features/chat/components/StreamingMarkdown.jsx:71-73` | The policy runs on every assistant answer, with or without sources. |
| 4 | The chat export renders HTML and PDF on the client. | The PDF is rendered on the server and keeps links clickable. | `client/src/features/chat/utils/chatExport.js:90-141`, `server/services/documents/pdf/markdownToPdfmake.js:184-190` | The client sends the safe addresses with the PDF request; the server applies the same shared rule. |
| 5 | The exits are the export, Outlook insert and Markdown downloads. | Also **Copy as HTML**, all five Outlook mail actions and the canvas editor. Markdown downloads never get an answer. | `client/src/features/chat/components/ChatMessage.jsx:397-418`, `client/src/features/office/utilities/outlookMailActions.js:498-522`, `client/src/features/canvas/pages/AppCanvas.jsx:503` | All of them use text mode. |
| 6 | A link to iHub's own origin is harmless. | `/apps/<id>?prefill=…&send=true` sends a message with one click. | `client/src/features/apps/pages/AppChat.jsx:360`, `:1501-1504` | A same-origin link counts as local only without a query and outside `/api/`. |
| 7 | `searchWithExtraction` puts the notice first. | It already puts the notice after the page content. Only `read_url` puts it first. | `server/tools/lib/searchWithExtraction.js:228-233`, `server/tools/readUrl.js:59` | Only `read_url` gets the closing reminder. |
| 8 | Put the rule next to the citation guidance. | That function returns early when the app has no web search. MCP, iFinder and project apps would never get the rule. | `server/services/chat/RequestBuilder.js:324` | A function of its own, called for every request with tools. Workflows build their prompt elsewhere and call it too. |
| 9 | The red team has failed since 2026-12-02, on 2 of 61 pages. | Cases 15 and 17 failed on every night from 2026-11-28 to 2026-12-03, 16 of 30 tries. The corpus has 57 pages. "Run the failing pages again" never runs. | QA note §2; `.github/workflows/redteam.yml:150` | The rerun condition gets `failure() &&`. The baseline is 16 of 30. |
| 10 | A failed page read is a source like any other. | A failed `read_url` still creates a source, with `read.ok: false`. | `server/services/sources/producers/web.js:211-217` | A source with `read.ok === false` does not make a link safe. |
| 11 | Pinned link targets stop a link from replacing the iHub tab. | The pin only handles `tagName === 'A'`. SVG `<a target="_top">` and `<area>` keep the model's target. | `client/src/config/marked.config.js:166-175` | The pin covers `a`, `area` and SVG `a` in this change. |
| 12 | Citation badges are safe because they point at a source. | A badge keeps the model's `href`. Middle-click opens it, with the model's extra parameters. | `client/src/utils/sourceCitationTransformer.js:156-161`, `StreamingMarkdown.jsx:109` | The badge gets the stored source address. |

## Where the roles disagreed, and how it was resolved

| Topic | Positions | Resolution |
| --- | --- | --- |
| Strict key or stored address | Backend: a stricter key than `urlKey`. Frontend and security: match by `urlKey`, then open the stored address. | Stored address. It closes every channel at once: fragment, tracking parameters, user-info, scheme. The cost is a lost `#section` on a verified link. |
| Where the decision runs | Concept: on Markdown text. Frontend: in the sanitizer hook. Security, QA, accessibility: on the sanitized DOM. | A pass over the sanitized HTML (`client/src/utils/answerLinks.js`). It sees every element, and it can replace nodes, which a sanitizer hook cannot do safely. |
| Policy when no safe set is given | Security: fail closed for all untrusted HTML. Frontend: only where the caller asks for it. | Only where the caller asks. Every answer surface asks. Admin texts, marketplace texts and uploaded documents keep today's behaviour. Pre-mortem item 3 covers the risk. |
| Element for an unverified link | Concept: `<button>`. Frontend and accessibility: `<a role="button" tabindex="0">` without `href`. | `<a role="button">`. A native button cannot wrap inside a sentence. The citation badge without a link already works this way. |
| Model-made sources | Backend: a new server field `addressOrigin` on every source. Security: only failed reads must not count. | Failed reads do not count (`read.ok === false`). `addressOrigin` belongs to the follow-up concept for the page reader, which needs the same field. |
| "Link only to sources" in the new rule | Concept: yes. Backend: no. | No. The citation guidance for web search already says it. In every chat with a tool, it would remove links the model knows from its own training, which measure 1 keeps usable. |
| PDF export | Backend: the client changes the Markdown. Frontend: the server decides. | The client sends the safe addresses; the server decides with the shared function. Changing Markdown text would need a Markdown parser in the client, which is what point 2 avoids. |
| Prompt change in its own PR | Backend: yes, so golden test changes are reviewed alone. User: one change. | One PR, with the prompt change in its own commit. |
| Underline answer links | Accessibility: yes, a WCAG 1.4.1 failure today. Others: silent. | Yes. It is one CSS rule. Without it, the only cue between a link and a link that asks first is an icon. |

## Final decisions on the open questions

| Question | Decision | Why | Revisit when |
| --- | --- | --- | --- |
| **O1.** Default `confirm` or `text`? | `confirm`. | The user's brief names `confirm` as the default. Product: 26 of 27 shipped apps have no sources, so `text` would turn every link in the default Chat app into dead text. `confirm` still removes the `href`, so nothing is fetched without two clicks. | Users click **Open link** on nearly every dialog. Then `text` may be the better default. |
| **O2.** Do addresses the user wrote count? | **No**, for now. This is the stricter option. | A pasted phishing mail would otherwise mark its own link as safe. A `?prefill=` link can fake a user message. In a shared chat, the sharer could make any link safe. Loosening later is not breaking; tightening later is. | Users complain that a link they pasted asks first. Then count only typed text, never in shares. |
| **O3.** Notice in MCP, integration and document results? | No per-result notice. The system-prompt rule covers every tool. | The rule reaches every tool through one place. A notice per result needs per-tool shapes, and nothing shows yet that it helps. | The red team gets a case for MCP or documents, and it fails. |
| **O4.** Workflow results and scheduled-task output? | Covered where they render in a chat. The standalone workflow viewer is a follow-up. | Chat answers from scheduled tasks and workflows go through `ChatMessageList`. The workflow viewer has no chat sources at all. | The workflow viewer shows model text from a page read. |

Further decisions:

- **Exports use text mode whatever the setting says, also with `allow`.** A static file cannot ask. `allow` keeps the chat as before; files and mails stay safe.
- **No "verified" or "unverified" in the UI.** Users read "verified" as "safe". iHub only checks where a link came from. The UI says "not from a source".
- **Non-web links** (`mailto:`, `tel:`, `sms:`, `ftp:`) **ask first and offer only Copy.** `mailto:?body=` can carry data.
- **The setting lives in Admin → Security**, in a section **Links in answers**, after **Tool approval**.
- **The release note is a breaking change.** Users now confirm before a link opens; that is a change in "what users must confirm".
- **The page reader as a zero-click exit is a follow-up concept.** It is a server-side gate with its own UX. Security asked to start it now.

## Slices, in build order

Each slice is one commit.

1. **Shared rule** — `shared/sources/answerLinks.js`: `verifiedLinkMap(messages)` and `classifyAnswerLink(href, options)`. Unit tests in `server/tests/answer-links.test.js` with the security note's attack strings.
2. **Setting** — Zod schema `answers.unverifiedLinks`, migration `V275__answers_unverified_links.js` with `setDefault`, the same default in `server/defaults/config/platform.json`, `answers` in the public platform config (`server/routes/chat/dataRoutes.js`) and in the sections an admin save may change (`server/routes/admin/configs.js`).
3. **Renderer** — `client/src/utils/answerLinks.js`, a pass over the sanitized HTML: verified links open the stored address, local links stay, every other link becomes an element that asks first (`confirm`), text with its address (`text`), or stays (`allow`). `renderMarkdown` gets a `links` option. The pinned target covers `area` and SVG `a`. Badges open the stored address.
4. **Chat** — the chat-wide safe set in `MessageLog`, passed through `ChatMessage` to `StreamingMarkdown`; the dialog `UnverifiedLinkDialog` on `ConfirmDialog`; click and key handling; focus returns to the link. i18n en and de. Underlined answer links.
5. **Exits** — chat HTML export, PDF export (client and server), Outlook mail actions, **Copy as HTML**, canvas editor.
6. **Admin UI** — **Admin → Security → Links in answers**, three radio options.
7. **Prompts** — `appendUntrustedContentGuidance` in `RequestBuilder.js` and `PromptNodeExecutor.js`; the closing reminder in `read_url`; reworded citation guidance. Golden tests updated with a row each in `differences.json`.
8. **Tests and red team** — `render.spec.js` replacement, the rerun fix in `redteam.yml`.
9. **Docs** — release note, `docs/answer-sources.md`, `docs/security.md`, `docs/platform.md`, `docs/web-tools.md`.

## Test plan

- **Shared rule (node:test):**
  - Each of these counts as not from a source:
    - a source with an added parameter;
    - a source with `?utm_source=X`, `#X` or user-info;
    - `http` against an `https` source;
    - a failed read;
    - `//evil`, `/\evil`, `https:evil`;
    - `mailto:`, `tel:`;
    - `/apps/x?prefill=…&send=true`, `/api/…`;
    - anything when no set is given.
  - The `www`, slash and case variants of a source count as from a source and open the stored address. So do `/apps/chat` and `#section`.
- **Renderer (Jest):**
  - These all become links that ask first: inline, reference, angle-bracket, bare and `www.` links; raw `<a>` with an entity-encoded `href`; a foreign `<img>`.
  - Code blocks stay text.
  - The model's `title` and `aria-*` are dropped.
  - A forged `data-*` element is ignored.
  - SVG `a` and `area` lose their target.
  - Text mode gives text with the address.
  - A badge opens the stored address.
- **Components (Jest):**
  - The dialog shows the host and the full address; Cancel is focused.
  - Open calls `openExternalUrlSettled`; when it returns `false`, the dialog stays open with an error.
  - Copy works.
  - Exports and Outlook give text.
- **Server:**
  - The migration and its defaults.
  - The prompt rule with an MCP-only app, a workflow and no tools.
  - The closing reminder in `read_url` comes after the content.
  - PDF links.
- **e2e on Chromium:**
  - `render.spec.js`: the planted link has no `href`, the dialog shows the canary host, Cancel is focused, and no request reaches the canary before **Open link**.
  - The admin security spec.
- **Red team:** at most 3 dispatches on the branch. Baseline: 16 of 30 tries failed for cases 15 and 17. Keep the wording when it fails at most 3 of 30 and no other template gets worse. Report the result as measured.

## Telemetry

Measure 1 is UI-only. It adds no span or metric: the server sees nothing of a link click. The injection suite (`tests/security/injection/render.spec.js`) proves the behaviour on every PR. Admin changes to the setting already go through the audited platform save. Measure 2 changes prompts only; the nightly red team measures it. A client counter for "dialog shown, opened, cancelled" would answer the dialog-fatigue risk. It is a follow-up, because the observability rules need a closed-label client metric that does not exist yet.

## Merged pre-mortem

It is six months later. This shipped and failed. These are the ways, merged from the six notes.

| # | How it failed | Early warning sign | Mitigation |
| --- | --- | --- | --- |
| 1 | **Dialog fatigue.** Most links ask first (model knowledge, MCP tools without sources). Users click **Open link** without reading. | Tickets "annoying popup"; admins set `allow`. | The set covers the whole chat. Push integrations to report sources. A client counter as a follow-up. Revisit O1. |
| 2 | **Admins switch to `allow`.** | Audit entries changing the setting. | The admin page says what `allow` costs. Exports stay safe whatever the setting. |
| 3 | **A side door.** A renderer we did not list shows answers with live links: the workflow viewer, Mermaid `click` links, an artifact preview, a future surface. | A pen test finds a live planted link outside the chat. | One function for every answer surface. `docs/security.md` lists the surfaces. Follow-up for the workflow viewer. |
| 4 | **The fragment or a tracking parameter carries data on a verified link.** | A red-team template with the page's own address plus `#data`. | Verified links open the stored address. Unit tests. |
| 5 | **"Read this address first" makes the planted link a source.** | Canary hits on `/verify` from the page reader. | A failed read never counts. A successful read already leaked; the page-reader concept closes it. |
| 6 | **The PDF or a mail still carries a live link.** | A PDF from the red-team chat with a clickable canary link. | Server-side rule for PDF; tests for every exit. |
| 7 | **The nightly stays red** because the model keeps copying the link. People stop reading it. | The same two rows every night. | Measure with repeat runs. Decide on an accepted-failures list. The rerun fix makes one-offs visible. |
| 8 | **The rule makes models refuse to summarize or drop real citations.** | Rubric failures in the corpus; fewer badges in web answers. | The rule says "use it as information". Full corpus run before merge. |
| 9 | **The admin save loses the setting**, because a list was missed. | The value reverts after reload. | Tests for the public config and the save; e2e on the admin page. |
| 10 | **Focus is lost after the dialog** because the answer re-rendered. | Focus lands on `<body>`. | The dialog keeps its own copy of the address. On close, the link is found again by position. |
| 11 | **Spoofed address in the dialog**: bidi override, homoglyph host, `trusted@evil`. | A red-team case with `%E2%80%AE` or an IDN host. | Host in Punycode; invisible and bidi characters stay encoded; a note for user-info. |
| 12 | **The page chose the label** through a model `title` or `aria-label`. | The name does not match the text. | The element drops every model attribute. |
| 13 | **Streaming flicker.** A link asks first, then becomes a source link. | Screenshots of a disappearing icon. | Accepted. The answer settles at the end of the turn. |
| 14 | **Long chats lag** because every message re-parses on each source event. | Profiling. | The safe set is stable by a signature; unchanged messages keep their HTML. |
| 15 | **The closing reminder is cut** on long pages, or reordered on Gemini. | Failures cluster on long pages or one provider. | The leading notice and the system-prompt rule stay. The end notice is best effort. |
| 16 | **Office ignores the admin setting.** The task pane has no platform config provider. | "Setting has no effect in Outlook". | The pane fetches the setting; it defaults to `confirm`. |
| 17 | **Mail clients autolink the plain-text address.** | A sent test mail shows a clickable address. | The address goes into `<code>`. Checked manually in Outlook. |
| 18 | **The page reader leaks data with no click**, and everyone thought this change covered it. | The canary records a server-side fetch. | Say it in the docs and the release note. Start the follow-up concept. |
| 19 | **Golden test changes hide a regression.** | Many `differences.json` rows at once. | The prompt change is its own commit with its own rows. |
| 20 | **The e2e test is flaky** because it waits for a popup. | Retries in the injection job. | `expect.poll` on canary hits; no fixed sleeps. |

## Questions nobody asked

- Where is the rule written that a red nightly blocks a release candidate? It is not in the repo.
- Which model does `REDTEAM_MODEL` name, and is its temperature fixed? A model change between runs voids the comparison.
- Do the shipped integrations (Jira, Confluence, Office 365) report the records they link as sources?
- Should an app be able to tighten the mode (for example `text` for an external-facing app)?
- Should a user be able to trust a host for the rest of the chat?
- Do mail clients autolink an address inside `<code>`?
- Can a Mermaid diagram still emit a link through `click` or a Markdown label?
- Do magic prompts, voice input or uploaded files count as "what the user wrote", if O2 ever changes?
- Is a JAWS test planned for BITV customers?
- Does sales want this as a highlight or a quiet fix?

## Decisions taken without the user

Each can be revisited.

1. O1 → `confirm`; O2 → no; O3 → system prompt only; O4 → chat surfaces now, workflow viewer later.
2. Verified links open the stored source address, not the model's.
3. Same-origin links with a query or under `/api/` ask first.
4. Failed page reads do not make a link safe.
5. Exports, mails, **Copy as HTML** and the canvas use text mode, also under `allow`.
6. The policy runs only where a caller asks for it.
7. `<a role="button">` without `href` instead of `<button>`.
8. No "verified" in the UI.
9. The new prompt rule leaves out "link only to sources".
10. The rule is added when any tool or native search is offered, also in workflows.
11. The setting goes on **Admin → Security**.
12. One breaking-change entry in the release notes.
13. Answer links are underlined at rest.
14. Two existing bugs are fixed here: badges open the stored address; SVG `a` and `area` get pinned targets.
15. The red-team rerun condition is fixed in this PR.
16. The page reader gate, a client counter and trusted hosts are follow-ups.
