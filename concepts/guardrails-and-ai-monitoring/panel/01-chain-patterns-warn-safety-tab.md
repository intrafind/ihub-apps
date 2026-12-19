> **Status:** panel input for issue #4432. Where this and the concept README differ, the README wins once updated.

# Panel: guardrail chain, patterns, warn and block, browser check level 1, Safety tab (#4432)

This is the foundation story of the guardrails epic. Every later story (#4433 to #4437) builds on the
config file, the chain, the event store and the detector interface defined here. Getting the seams
right matters more than shipping every screen in one pull request.

## 1. The concept checked against the code

### 1.1 What holds

| Claim | Evidence | Verdict |
| --- | --- | --- |
| Every model call passes `LLMClient.execute` | `server/services/loop/LLMClient.js:709`; callers: `AgentLoop.js:756`, `inference/plainTurn.js:146`, `routes/openaiProxy.js:652`, `LLMClient.complete()` at `:1348` (used by titles, magic prompt, workflows, OCR, scheduler, app generator). No other caller of `getAdapter()`/`createCompletionRequest` outside `LLMClient` and the adapters. | Holds |
| The AI-disclosure rule is applied there | `LLMClient.js:591` (constructor option `guardrail`), applied at `:740` | Holds, with a naming clash (1.2) |
| The call record is written there | `recordUsage` closure at `LLMClient.js:754`, written once per call | Holds |
| Usage limits are refused there | `quota.assert` at `LLMClient.js:804`; error `QUOTA_EXCEEDED` built in `services/quota/quotaService.js:243` | Holds. This is the exact precedent for `GUARDRAIL_BLOCKED` |
| Passthrough tools stream inside `preTool` and return `handled` | `services/loop/seams/passthroughSeam.js:116-158`; `AgentLoop.js:1590` | Holds |
| Taint seam is the model | `server/services/run/seams/taintGate.js` | Holds |
| New config files need no migration | `server/utils/setupUtils.js:210` copies **missing** default files on every start, existing installs included | Holds, but see 1.2 (upgrade effect) |
| Optimistic locking for admin config writes exists | `server/utils/configRevision.js` (`assertIfMatch`, `revisionOf`, `setRevisionHeaders`), used in `routes/admin/runLimits.js` | Holds |
| Usage Reports has tabs and a request log | `client/src/features/admin/pages/AdminUsageReports.jsx:116-121` (overview, breakdown, reliability, requests, limits); request log route `GET /api/admin/usage/calls` (`routes/admin/usage.js:212`, `services/usage/callLog.js`) | Holds |
| Shared code is importable by the client | `client/src/api/utils/requestHandler.js:7` imports `shared/apiErrors.js` | Holds |
| A safe-regex helper exists | `server/utils/safeRegex.js` (`validateRegexPattern`, `testRegexSafely` with a `vm` timeout) | Holds, with limits (1.2) |
| A signed-token pattern exists | `server/utils/consentTicket.js` (HMAC, TTL, bound to user), `services/mcp/gatewayRequestState.js:40` (key derived from the encryption key with a label) | Holds |
| An audit API exists | `server/services/AuditLogService.js:197` `logAudit()` | Holds |
| Security counter exists | `server/telemetry/metrics.js:1392` `SECURITY_EVENTS`, `recordSecurityEvent()` at `:1987` | Holds |

### 1.2 Wrong or unproven assumptions

1. **"Admin → Security → Guardrails" does not exist as a place.** **Security** is one flat settings
   page with save sections (`client/src/features/admin/pages/AdminSecurityPage.jsx`), listed in the
   **Platform** sidebar section (`components/AdminSidebarNavData.js:370`). There is no sub-navigation.
   Recommendation: a new sidebar item **Guardrails** at `/admin/guardrails`, in the **Platform**
   section next to **Security** (items are sorted by label, `AdminSidebarNavData.js:413`). Also add it
   to the command palette list (`components/AdminCommandPalette.jsx:39`). It is under `/admin`, so no
   `KNOWN_ROUTES` change.
2. **The name "guardrail" is taken.** `LLMClient` already has `this.guardrail` (the AI-disclosure
   rule, `LLMClient.js:586-595`), `server/services/provenance/guardrail.js`,
   `server/tests/guardrail.test.js`, `server/tests/loop/llmClientGuardrail.test.js`, and the admin and
   user texts of **Admin → EU AI Act** say "guardrail" for the disclosure rule
   (`shared/i18n/en.json:9112`, `docs/ai-act.md:24`). The new chain needs another constructor option
   name (`contentGuardrails`) and the docs need a glossary line that separates the two.
3. **A warning cannot be an HTTP error if it is raised inside `LLMClient` during a chat.** The chat
   POST opens the stream (the commit point) in `runPreparedTurn` (`services/chat/chatTurnStart.js:2131`)
   before the model request is built. An error thrown in `LLMClient.execute` arrives as a failed run on
   the stream, after the user message was stored. The `GUARDRAIL_WARNING` problem body with a token
   only works if the chat checks the message **before** the commit point, in `prepareTurn`
   (`PREPARE_STEPS`, `chatTurnStart.js:1160`). `LLMClient` stays the backstop for every other surface.
4. **There is no "warn" for callers that cannot ask a person.** Workflows, scheduled tasks, the
   inference API (`/v1`), MCP, A2A and machine principals have nobody to click **Send anyway**. The
   concept does not say what `warn` does there (question Q1).
5. **The same user message reaches `LLMClient` many times per turn.** The agent loop calls
   `execute` once per step (`AgentLoop.js:756`), each time with the full history. Checking "the user
   message" on every step would write one event per step. The chain needs a per-run memo of what it
   already checked.
6. **Guardrail events are not "behind the storage abstraction".** The usage event log writes plain
   JSONL with `createJsonlAppender` (`server/services/UsageEventLog.js:19`, `:48`), not through
   `server/storage/`. Guardrail events should use the same appender; they move to S3 when the usage
   events do.
7. **The Safety tab cannot link every event to a request.** A message refused before the model call
   (the chat pre-check in item 3) has no model call and so no request id. Also, the request log route
   has no request-id filter today (`callLog.js:57-66`: user, app, model, surface, outcome, origin). The
   link needs a new `requestId` filter, and pre-check events link to the conversation instead.
8. **The 256-character hold-back does not cost "under 50 ms".** The delay is the time the model needs
   to produce the held characters: about 60 tokens, so 1 s or more at 50 tokens per second, at the
   start of the answer and on every pause. And the shipped *Secrets of this installation* guardrail
   should check answers, so this delay would hit every installation. The buffer must hold back only
   the tail that can still be the start of a match (a prefix trie for literal secrets, a "candidate
   run" rule for patterns), not a fixed window (spec, section 4.4).
9. **`safeRegex` does not fit messages as they are.** `MAX_TESTED_INPUT_LENGTH` is 2,000 characters
   (`server/utils/safeRegex.js:27`); messages and attachments are far longer. Custom patterns need
   their own runner: one reused `vm` script per compiled guardrail set, a time budget per check, and
   a timeout that counts as a detector error (follows `onError`).
10. **The telemetry label set misses `warn`.** `guardrail.action` lists `block`, `mask`, `observe`
    (`engineering.md`, Telemetry). Phase 1 needs `warn`.
11. **"Ready set" changes existing installations.** Because missing default files are copied on
    start (item "new config files" in 1.1), every upgraded installation gets
    *Secrets of this installation* in **block** mode at once. That is a behaviour change and needs a
    breaking-change release note (see the release changelog rules of the repository).
12. **Shipping *Personal data* in observe mode creates new data about employees.** Each event says
    that a person sent personal data at a time, in an app. In German companies that is likely a
    matter for the works council. The concept treats observe as harmless (question Q2).
13. **The audit middleware can write the "Try it" text into the audit log.** `auditLogger` appends
    up to 500 characters of the body of every admin POST when `audit.verbosity` is `request` or
    `full` (`server/middleware/auditLogger.js:120-129`). `POST /api/admin/guardrails/_test` must mark
    the request as handled (`req._auditLogged = true`) and write its own entry without the text.
14. **Run log and debug dumps record the messages.** `_recordRequestHeader` (`LLMClient.js:959`) and
    `dumpRequest` (`:972`) store the request. The input chain must run **before** both, so a blocked
    message is never written there.
15. **Other paths send user text that the concept does not list.** Steering messages
    (`POST /api/runs/{runId}/human-events`, `routes/runs.js:974`, and `onBusy` on
    `POST /api/chats/{chatId}/messages`, `routes/chats.js:248-266`) reach the model through
    `LLMClient` but have no place for a warning dialog. Text-to-speech (`server/tts/`) sends answer
    text to cloud providers outside `LLMClient` (relevant once #4434 restores masked values).
    Provider-side web search sends queries iHub never sees.
16. **Images and scanned pages are not checked.** A pattern check sees text only. A screenshot of
    an IBAN sent to a vision model passes. Not a blocker, but the docs must say it.
17. **Two chat routes exist.** `POST /api/apps/{appId}/chat/{chatId}` (`routes/chat/sessionRoutes.js:965`)
    and `POST /api/chats/{chatId}/messages` (`routes/chats.js:1634`). Both call `startChatTurn`, so a
    step in `PREPARE_STEPS` covers both. The Office add-in and the browser extension use the first one
    and the extension has no warning dialog.

## 2. The panel

### Product manager

Cares about: an administrator reaching "observe, read a week of hits, switch to warn" without
help; a first release that is safe to upgrade into.

Would change: ship *Personal data* **off** (or on with the pseudonymous tracking mode only, see Q2)
and *Secrets of this installation* on. Make the Safety tab useful with zero configuration by showing
the secrets guardrail's checks.

Would cut from this story: in-text underlining in the composer (a findings line under the composer
is enough), the "hits over time" hatched series, CSV on the Safety tables (the existing export
covers call records).

Premortem:

1. *Nobody turned anything on.* Mitigation: the guardrail list opens with the two shipped entries and
   a **Try it** box filled with a sample IBAN; the Safety tab shows an empty state that links there.
2. *A works council stopped the rollout.* Mitigation: Q2 answered before release; the docs page has a
   section "What is recorded about users".
3. *Upgrades broke support chats where people paste keys on purpose.* Mitigation: breaking-change
   note; the block message names whom to ask; an administrator can switch it to warn.
4. *The story never finished because it was one giant PR.* Mitigation: the five slices in 4.6.
5. *The warning annoyed users into "Send anyway" every time.* Mitigation: override rate per guardrail
   on the Safety tab, plus a row hint in the guardrail list.

### Senior architect

Cares about: one decision point, no drift between the chat pre-check and `LLMClient`, no new state
that breaks cluster mode.

Would change: one entry point `checkInput(ctx, parts)` in `GuardrailChain`, called by both the chat
pre-check and `LLMClient`; the result carries content hashes so `LLMClient` skips what the pre-check
already decided. Stateless confirmation tokens (HMAC), never a per-worker store. Compiled guardrails
memoised by the `etag` of `guardrails.json`, `platform.json` and `credentials.json`
(`configCache.get()` returns `{ data, etag }`). Put the attachment list **on each guardrail**
(`appliesTo`) instead of a central `attach` map, so a guardrail is one resource with one URL and one
revision.

Would cut: the `toolArguments` and `toolResult` stages from the schema of this story; #4434 adds
them (additive enum change).

Premortem:

1. *Pre-check and backstop disagreed and a message was blocked after the user confirmed it.*
   Mitigation: same function, same compiled set, hash handover; a test that runs a confirmed message
   end to end.
2. *A hot reload in the middle of a turn changed the verdict.* Mitigation: the turn takes a snapshot
   (`etag`) of the compiled set at pre-check and passes it to `LLMClient`; the run uses that snapshot.
3. *Cluster workers verified tokens differently.* Mitigation: key derived from
   `contents/.encryption-key`, the same on all workers.
4. *Later stories had to change the event format.* Mitigation: version field `v: 1`, detector type
   and stage as open strings validated against registries that later stories extend.

### Senior engineer

Cares about: where exactly the code goes and that streaming stays correct.

Would change, concretely:

- Input stage in `LLMClient.execute` after the disclosure rule (`:740`) and **after** the quota check
  (`:804-811`), **before** `resolveApiKey` (`:891`), `_recordRequestHeader` (`:959`) and
  `dumpRequest` (`:972`). A block calls `failEarly(guardrailBlockedError(...))`, so the call record is
  written with outcome `blocked` and zero tokens, like a quota refusal.
- Output stage inside `iterate()`: between `normalizeChunk` and `accumulator.push` at `:1134` (stream)
  and `:1178`/`:1183` (non-stream). The accumulator must only ever see released text, so
  `stream.result()` (`AgentLoop.js:814`) and stored answers match what the user saw.
- Pass the guardrail context as a top-level `execute` param `guardrails`, not inside `options`
  (`buildAdapterOptions` forwards `options` to the adapter, `LLMClient.js:2012`).

Would cut: masking of output in this story (needs #4434's pseudonymizer).

Premortem:

1. *Pause-turn continuations (`:1190-1236`) re-ran the output filter from zero and leaked a match
   across the boundary.* Mitigation: the output filter lives outside the continuation loop and keeps
   its buffer.
2. *A thrown error mid-stream left partial text in the chat.* Mitigation: output block is not an
   error: the filter emits a final chunk with `metadata.guardrail`, `finishReason: 'guardrail'`, and
   sets `accumulator.content` to the admin's message.
3. *Custom regex froze the event loop.* Mitigation: `vm` runner with a time budget; save-time check
   with `validateRegexPattern`.
4. *Events were written once per agent step.* Mitigation: per-run memo of checked hashes.

### UX researcher

Cares about: whether users understand why they are stopped and what to do next.

Questions to test with 5 to 8 users before slice 4 merges: do they read the dialog or click the
first button; do they understand "Send masked"; do they find the edited text again; does a
yellow answer notice look like an error.

Would change: the dialog lists **kinds and counts**, never the values ("1 IBAN, 2 e-mail
addresses"); the primary button is **Edit**, not **Send anyway**; the composer keeps the text and
puts the caret on the first finding after **Edit**.

Would cut: the hover tooltip on underlines (not reachable by keyboard or touch).

Premortem:

1. *Users thought "Send masked" would hide data from iHub too, and were surprised the history held
   placeholders.* Mitigation: one sentence in the dialog ("The model sees [IBAN_1] instead").
2. *Warnings from the browser and from the server looked different.* Mitigation: one dialog
   component for both.
3. *Users did not know who to ask after a block.* Mitigation: the admin message field has a hint and
   a template sentence with a contact.
4. *Test mode was forgotten and switched on for months.* Mitigation: the guardrail list shows
   "Browser: test" as a badge.

### UI designer

Cares about: consistency with the iHub 6 admin and chat look; dark mode; phone layout.

Would change: the Safety tab reuses `KpiCards`, `ChartSlot`, `UsageChart`, `BreakdownTable`,
`TopList` from `client/src/features/admin/components/usage/` instead of new widgets. The tab goes
between **Reliability** and **Requests** (`AdminUsageReports.jsx:119-120`), icon `shield-check`. The
composer findings line uses the same style as the existing alert line under the composer.

Would cut: in-textarea underlining for phase 1. The composer is a plain `<textarea>`
(`ChatInput.jsx:1212`); underlines need a mirrored backdrop layer that breaks with auto-grow,
expand, RTL and the one-line mode. A findings line ("Looks like: IBAN, e-mail") under the field is
accessible and cheap.

Premortem:

1. *The badge colours for Observe/Warn/Block failed contrast in dark mode.* Mitigation: use the
   existing status tokens; the axe check in `tests/e2e/accessibility.spec.js` covers the new pages.
2. *The edit page grew too long.* Mitigation: sections collapse; **Try it** sticks to the right on
   wide screens, below on phones.
3. *The answer notice and the error bubble were confused.* Mitigation: notice above the answer,
   amber, with a shield icon; errors stay red below.

### iHub admin

Cares about: trying a rule before it bites; knowing what changed; not breaking workflows.

Would change: the observe-to-block confirmation shows numbers from the last 7 days ("would have
blocked 132 messages of 41 people"); a per-guardrail switch "applies to unattended runs"
(workflows, tasks, API).

Questions: can I see which app produced most hits; can I export events; does turning off a
guardrail delete its events (no).

Premortem:

1. *A word list with customer names was readable by every user in the browser.* Mitigation:
   client-config only ships guardrails with the browser check on, and the edit page warns
   "These patterns are sent to users' browsers."
2. *The secrets guardrail blocked a legitimate support case.* Mitigation: warn is available for it;
   the docs explain the switch.
3. *Admins did not trust the counts.* Mitigation: the Try-it panel and the Safety tab use the same
   detector code; counts in the guardrail list come from the same query as the Safety tab.
4. *An admin locked out the whole platform with a bad regex.* Mitigation: save-time compile check,
   runtime timeout, `onError: open` default for observe.

### iHub user

Cares about: not being slowed down, not being treated like a suspect, keeping their text.

Would change: no warning while typing until the user pauses (300 ms debounce, and only when the set
of kinds changes); never a sound or a modal before send.

Premortem:

1. *Answers felt slower.* Mitigation: the smart hold-back (spec 4.4) and a performance test.
2. *My message vanished after a block.* Mitigation: the composer keeps the text (same flow as the
   AI-use acknowledgement, `AppChat.jsx:1067` `onSendRefused`).
3. *The warning appeared for my own e-mail signature every time.* Mitigation: admins see top labels;
   a later option to ignore the user's own address (question Q9).

### Security expert

Cares about: bypass, oracle attacks, token forgery, leaks into logs and telemetry.

Would change:

- Normalise before matching: Unicode NFKC, remove zero-width characters and soft hyphens, map
  full-width digits; keep an index map so offsets point at the original text.
- Secrets detector: only values of at least 16 characters and some entropy; never list them in
  client-config; every secrets hit also writes an audit entry and a security event, because the block
  is an **oracle**: a user can confirm a guessed password by seeing whether the chat blocks it.
  Sources: credential store, decrypted platform secrets, provider API keys from models and
  `process.env` (`*_API_KEY`), the JWT secret, OAuth client secrets.
- Confirmation token: HMAC-SHA256 with a key derived from the encryption key and a fixed label,
  bound to user id, chat id, app id, the content hash and the guardrail ids that warned, 10 minutes.
  It can only turn a `warn` verdict into "sent anyway"; never a `block`.
- Rate-limit `POST /api/guardrails/browser-events` and accept only known guardrail ids and labels.

Premortem:

1. *Zero-width spaces in an IBAN got through.* Mitigation: normalisation, red-team cases.
2. *A token from chat A unlocked a message in chat B.* Mitigation: binding and tests.
3. *Matched text appeared in a log line from a provider error or a `details` field.* Mitigation:
   privacy test across events, logs, spans, metrics, audit, problem bodies.
4. *An attacker edited client-config in the browser to skip the check.* Mitigation: the server check
   always runs; the browser verdict never adds trust.
5. *A user split a secret over two messages or two output chunks.* Mitigation: output buffer across
   chunks; input split across turns is out of scope and documented.

### QA engineer

Cares about: deterministic tests for streaming, warnings, permissions and privacy.

Would change: an LLM stub that streams scripted chunks with chosen boundaries (exists:
`server/tests/e2e-llm-stub.test.js` covers the stub); a fixed set of sample texts shared by unit
tests and the browser-parity test; Playwright tests for the dialog in English and German.

Premortem:

1. *Flaky performance tests in CI.* Mitigation: the strict budget runs in the nightly tier
   (`scripts/run-server-tests.js --tier=nightly`); the PR tier checks a generous bound.
2. *Browser and server findings differed.* Mitigation: one fixture file run in Node and in jsdom.
3. *Nobody tested the Office add-in path.* Mitigation: a unit test of `useOfficeChatAdapter` with a
   428 response.
4. *Cursor paging of events skipped items written during paging.* Mitigation: copy the
   `(ts, i)` cursor of `callLog.js` and its tests.

### Technical writer

Cares about: one main reader per page, the word "guardrail" meaning one thing, UI path first.

Would change: new page `docs/guardrails.md` for admins; a short section in the user guide on
"Why was my message stopped?"; a glossary entry that calls the EU AI Act text the "AI disclosure
rule" and the new feature "guardrails".

Premortem:

1. *Readers confused the disclosure rule with content guardrails.* Mitigation: glossary, and
   **Admin → EU AI Act** wording changed from "guardrail" to "AI disclosure rule" (Q8).
2. *The release note hid the behaviour change.* Mitigation: a separate breaking-change entry for
   the secrets guardrail.
3. *Screenshots showed real-looking personal data.* Mitigation: demo data only, invented IBANs
   that pass mod-97 (for example the documented test IBAN `DE89 3704 0044 0532 0130 00`).

## 3. Questions nobody asked yet

| # | Question | Why it matters | Recommendation | Who |
| --- | --- | --- | --- | --- |
| Q1 | What does `warn` do where nobody can confirm (workflow, task, `/v1`, MCP, A2A, machine principals, steering)? | Otherwise a warn guardrail silently does nothing, or breaks automations. | Per guardrail `unattended: "observe" \| "block"`, default `observe`; the event records `unconfirmed`. Steering messages get the same 428 on the steer route. | OWNER |
| Q2 | Does the shipped *Personal data* guardrail start enabled in observe mode? | It records per-user events on every installation after upgrade; works-council relevance. | Ship it `enabled: false`; the guardrail list offers "Turn on in observe mode". Events follow `features.usageTrackingMode` (default pseudonymous). | OWNER |
| Q3 | Does the shipped *Secrets* guardrail block on upgrade? | Behaviour change for existing installations. | Yes, block, input and output, with a breaking-change note. | OWNER |
| Q4 | Are guardrail events kept when `features.usageTracking` is off? | The Safety tab reads them; tracking off means "keep no usage data". | Follow usage tracking: off keeps no events (metrics and audit entries for blocks and overrides stay). | OWNER |
| Q5 | Does "Send masked" from the browser store placeholders in the chat history? | The browser masks locally and keeps the map in memory; after a reload the user sees `[IBAN_1]`. | Yes in this story; documented. Server-side masking in #4434 keeps real values. | DEFAULT |
| Q6 | Are attachment findings offered "Send masked"? | Attachments are extracted on the server; the browser cannot mask them. | No: the choice is hidden when any finding is in an attachment. | DEFAULT |
| Q7 | Is reasoning text (`thinking`) checked by output guardrails? | Some apps show reasoning to users. | Not in this story; documented as a gap; revisit with #4435. | DEFAULT |
| Q8 | Do we rename the EU AI Act "guardrail" wording? | Two features with one name in the same admin. | Yes: "AI disclosure rule" in UI and docs; keys unchanged. | OWNER |
| Q9 | Should a user's own e-mail address (from their profile) be ignored? | Signatures cause constant warnings. | Not in this story; collect data in observe mode first. | DEFAULT |
| Q10 | Which apps and models get the shipped guardrails? | Attaching *Personal data* to all models also covers local models where it is not needed. | Platform-wide; admins narrow it with `appliesTo`. A later option "only cloud models" needs a model flag (`model.hosting: local \| cloud`) that does not exist yet. | OWNER |
| Q11 | Does a group attachment use the user's effective groups (with inheritance)? | Groups inherit (`admin` → `users` → …). | Yes, the resolved groups on `req.user.groups`. Calls without a user object (scheduled tasks) only get platform, model and app attachments. | DEFAULT |
| Q12 | Who may edit guardrails: full admins only, or also content admins? | Content admins edit apps; guardrails are security policy. | Full admins only (`adminAuth`). | DEFAULT |
| Q13 | Does a guardrail check the system prompt by default? | Admin-written prompts would hit patterns (example e-mails). | No: default scope `userMessage`, `attachments`. | DEFAULT |
| Q14 | What does the browser extension show on a 428 `GUARDRAIL_WARNING`? | It has no dialog. | The problem `detail` reads "This message may contain personal data. Open iHub to review it." | DEFAULT |

## 4. Ready-to-implement spec

### 4.1 Scope

In:

- `contents/config/guardrails.json` with Zod schema, defaults, hot reload, admin CRUD API.
- Chain with stages `input` and `output`; actions `observe`, `warn`, `block`; `onError`.
- Detectors: `builtin` (email, phone, iban, creditCard, deTaxId, providerKey, privateKey), `regex`,
  `wordlist`, `secrets`.
- Chat pre-check with `GUARDRAIL_WARNING` (428) and `GUARDRAIL_BLOCKED` (403), confirmation token,
  dialog in the chat client; `LLMClient` backstop for all surfaces.
- Output: block and warn with a smart hold-back buffer; `guardrail/notice` stream event.
- Events store, `gr` summary on call records, outcome `blocked`.
- Admin page **Admin → Guardrails** with templates and **Try it**.
- **Safety** tab in **Admin → Usage Reports**; shield badge and request-id filter in **Requests**.
- Browser check level 1 with test mode, client-config and browser-events routes.
- Telemetry, dashboard panels, alert; docs, release notes, walkthrough.

Out (other stories): evaluation mode (#4433); entity model, mask and pseudonymisation on the server,
tool guardrails, webhook (#4434); model check (#4435); redaction app (#4436); browser model (#4437).

Dependencies: #4433 to #4437 depend on this story's schema, `GuardrailChain`, detector interface
(`detect(text, ctx) → findings[]`) and event writer. Nothing here depends on them.

### 4.2 What to build where

Server, new module `server/services/guardrails/`:

| File | What |
| --- | --- |
| `guardrailConfig.js` | Load `config/guardrails.json` through `configCache`; `compileGuardrails({ config, platform, credentials })` memoised by the three etags; `resolveApplicable({ user, appId, modelId, stage, surface })`. |
| `GuardrailChain.js` | `checkInput(ctx, parts)` and `createOutputFilter(ctx)`; strictest verdict wins (`block` > `warn` > `observe`); `onError`; returns `{ verdict, findings, hashes, guardrailIds, snapshotEtag }`. Per-run memo of checked hashes (LRU, like `_lastMessagesHash` in `LLMClient.js:603`). |
| `normalize.js` | NFKC, zero-width removal, full-width digits, with an index map back to the original offsets. |
| `detectors/index.js` | Registry `{ builtin, regex, wordlist, secrets }`; later stories register more. |
| `detectors/secrets.js` | Literal set of installation secrets (≥ 16 chars, entropy check), prefix trie for the output buffer. Server only. |
| `detectors/customRegex.js` | `vm` runner with a per-check time budget; reuses `validateRegexPattern` from `server/utils/safeRegex.js` at save time. |
| `outputBuffer.js` | Smart hold-back: release everything except the longest tail that can still start a match. Hard cap 256 characters. |
| `confirmationToken.js` | `issue({ userId, chatId, appId, contentHash, guardrailIds })`, `verify(token, expected)`. HMAC-SHA256, key `HMAC(encryptionKey, 'ihub-guardrail-confirmation-v1')`, TTL 10 min. |
| `guardrailEvents.js` | Build and append event records (`createJsonlAppender`, dir `contents/data/guardrail-events/`), identity via `resolveIdentity` of `services/usage/usageRecorder.js`; cleanup with `usageTracking.eventRetentionDays`; `queryGuardrailEvents()` and `summarizeGuardrailEvents()` with per-day memo for closed days. |
| `errors.js` | `guardrailBlockedError()`, `guardrailWarningError()` as `LLMError` (like `quotaExceededError`, `quotaService.js:243`). |
| `clientConfig.js` | Builds the browser payload: patterns, word lists, modes, choices. Never secrets. |

Shared:

| File | What |
| --- | --- |
| `shared/guardrails/patterns.js` | Built-in patterns and validators (IBAN length per country + mod-97, Luhn + IIN prefix and length 13 to 19, German tax ID ISO 7064 check digit, provider key prefixes, private key headers). Pure ESM, no Node APIs. `maxMatchLength` per pattern. |
| `shared/guardrails/detect.js` | `detectPatterns(text, compiled)` used by server and browser. |
| `shared/guardrails/kinds.js` | Closed list of built-in kinds, used for labels, i18n keys and telemetry. |
| `shared/apiErrors.js` | Add to `LLM_API_ERROR_CODES`: `GUARDRAIL_BLOCKED: 403`, `GUARDRAIL_WARNING: 428`; add `GUARDRAIL_CONFIRMATION_INVALID: 400` to a new `GUARDRAIL_ERROR_CODES` group. |
| `shared/runEvents.js` | `SSE_V2_EVENTS.GUARDRAIL_NOTICE: 'guardrail/notice'` (payload `kind: 'blocked' \| 'warning'`, `guardrailIds`, `message`). |
| `shared/i18n/en.json`, `de.json` | Keys under `guardrails.*` (chat), `admin.guardrails.*`, `admin.usage.safety.*`, `apiErrors.GUARDRAIL_*`. |

Server, changes:

| File | Change |
| --- | --- |
| `server/validators/guardrailsConfigSchema.js` (new) | Zod schema (4.3). |
| `server/defaults/config/guardrails.json` (new) | The ready set. No migration (new file, copied on start). |
| `server/configCache.js` | Add `config/guardrails.json` to `criticalConfigs` (`:259`) and `CONFIG_LOADERS` (`:120`) with `emptyOnError: { guardrails: [] }`; getter `getGuardrails()`. |
| `server/services/loop/LLMClient.js` | Constructor option `contentGuardrails` (default: the chain; tests pass `null`). Input stage between `:811` and `:891`; output filter in `iterate()` before `accumulator.push` (`:1134`, `:1178`, `:1183`). New `execute` param `guardrails` (context from the chat pre-check). `recordUsage` gets `guardrail` summary. |
| `server/services/loop/contracts/errors.js` | `LLM_ERROR_CODES.GUARDRAIL_BLOCKED`, `GUARDRAIL_WARNING`. |
| `server/services/loop/AgentLoop.js` | Pass `guardrails: request.guardrails` at `:756`; when a chunk carries `metadata.guardrail`, emit it to seams and the ledger. |
| `server/services/loop/contracts/runLogEvents.js`, `clientProjection.js` | Ledger event `guardrail/notice`, projected to the SSE event, so a reconnect shows it. |
| `server/services/chat/chatTurnStart.js` | New step `checkGuardrails` in `PREPARE_STEPS` after `buildConversation` and before `describePersistence`. Checks the raw user message text and the extracted upload text; verifies `guardrailConfirmation`; returns a refusal value. |
| `server/validators/index.js` | `chatPostSchema` body (`:90`) and the messages-route schema: optional `guardrailConfirmation: z.string().max(2048)`. |
| `server/routes/runs.js` | Steer path (`:974`): same pre-check; 428 when a guardrail warns (Q1). |
| `server/services/chat/chatErrors.js` | `GUARDRAIL_BLOCKED` and `GUARDRAIL_WARNING` in `CAUSELESS_CODES` (`:50`); message from `details.message`. |
| `server/services/inference/errors.js` | Map both codes in `inferenceErrorStatus` (`:112`) and keep `details` (guardrail ids, kinds; no text). |
| `server/services/usage/callRecord.js` | `OUTCOMES` + `blocked`; `outcomeOf` (`:82`) maps `GUARDRAIL_BLOCKED`; `buildCallRecord` adds `gr: { c, h, a }` (checked count, hit count, strongest action). |
| `server/services/usage/callLog.js` | Filter `requestId` (`rid`) and `guardrail=hit`. |
| `server/routes/admin/usage.js` | `GET /api/admin/usage/guardrails` (summary) and `GET /api/admin/usage/guardrail-events`; CSV columns `guardrailHits`, `guardrailAction`. |
| `server/routes/admin/guardrails.js` (new) | CRUD, `_test`, templates (4.5). Register next to the other admin routes. |
| `server/routes/guardrails.js` (new) | `GET /api/guardrails/client-config`, `POST /api/guardrails/browser-events`. |
| `server/telemetry/metrics.js` | `ihub.guardrail.checks` (counter), `ihub.guardrail.duration` (histogram, `s`), `recordGuardrailCheck()`; labels `guardrail.stage`, `guardrail.detector`, `guardrail.outcome`, `guardrail.action` in `ALLOWED_METRIC_LABELS` (`:47`); `SECURITY_EVENTS` + `guardrail_mode_change`, `guardrail_confirmation_refused`, `guardrail_secret_hit`. |
| `server/telemetry/spans.js` users | Span `guardrail {stage}` via `startSpan`, child of the LLM span; attributes: stage, detector types, outcome, `ihub.guardrail.ids` (attribute, not a label). |
| `docs/observability/dashboards/ihub-llm.json`, `docs/observability/alerts/ihub-alerts.yaml` | Panels for checks by outcome and action, p95 duration; alert: errors plus timeouts above 5 % for 10 minutes. |

Client:

| File | Change |
| --- | --- |
| `client/src/features/admin/pages/AdminGuardrailsPage.jsx`, `AdminGuardrailEditPage.jsx` (new) | List and edit page (ui-design.md sections 1, 2, 3 for patterns only, 4, 5, 6 without tools, 7). |
| `client/src/features/admin/components/guardrails/` (new) | `GuardrailTryIt.jsx`, `PatternToggles.jsx`, `ActionControl.jsx`, `AppliesToPicker.jsx`, `ModeSwitchConfirm.jsx`. |
| `client/src/App.jsx` | Routes `guardrails`, `guardrails/new`, `guardrails/:id` under `/admin` (next to `:980`). |
| `client/src/features/admin/components/AdminSidebarNavData.js`, `AdminCommandPalette.jsx` | Nav item **Guardrails** (Platform section), palette entry. |
| `client/src/features/admin/components/usage/SafetyPanel.jsx` (new) | KPI cards, chart, top guardrails, where they fired, browser choices, events table. Reuses the usage components. |
| `client/src/features/admin/pages/AdminUsageReports.jsx` | Tab `safety` between `reliability` and `requests` (`:119`). |
| `client/src/features/admin/components/usage/RequestLog.jsx` | Shield badge on records with `gr.h > 0`; accepts a `requestId` filter from a deep link. |
| `client/src/features/chat/components/GuardrailWarningDialog.jsx` (new) | One dialog for browser and server warnings; built on `shared/components/Modal.jsx`. |
| `client/src/features/chat/components/GuardrailNotice.jsx` (new) | Answer notice (warning) and blocked answer text. |
| `client/src/features/chat/hooks/useAppChat.js` | In `handleSendError` (`:540`), handle `GUARDRAIL_WARNING` like `AI_ACKNOWLEDGEMENT_REQUIRED`: detach, show the dialog, then resend the same prepared request with `guardrailConfirmation` (Send anyway), or with masked text and the token (Send masked), or give the text back via `onSendRefused` (Edit). `GUARDRAIL_BLOCKED`: give the text back and show the message under the composer. Handle the `guardrail/notice` SSE event. |
| `client/src/features/chat/hooks/useComposerGuardrails.js` (new) | Fetch client-config per app and model; run `shared/guardrails/detect.js` with a 300 ms debounce, in a Web Worker when custom patterns exist; send browser events in batches. |
| `client/src/features/chat/components/ChatInput.jsx` | Findings line under the textarea (`aria-live="polite"`); before `onSubmit` (`:881`) open the dialog in active mode. |
| `client/src/features/office/hooks/useOfficeChatAdapter.js`, `client/src/features/canvas/pages/AppCanvas.jsx` | Same `onSendRefused` handling, already wired; check the dialog renders there. |

Docs and release:

| File | Change |
| --- | --- |
| `docs/guardrails.md` (new, admins) | What guardrails do, the ready set, observe to warn to block, Try it, the browser check and test mode, what is recorded, limits (images, split messages, reasoning). Add to `docs/SUMMARY.md`. |
| `docs/usage-reporting.md` | Section "Safety tab". |
| `docs/security.md` | Link to guardrails under content checks. |
| `docs/llm-client.md` | Section "Content guardrails" (developers): where the chain runs, the context param. |
| `docs/telemetry.md` | The new signals. |
| `docs/glossary.md` | guardrail, observe mode, warning, AI disclosure rule. |
| User guide page on chat | "Why was my message stopped?" |
| `docs/releases/next/features.md`, `breaking-changes.md` | Feature entry; breaking entry for the secrets guardrail on upgrade. |
| `tests/walkthrough/guardrails.walkthrough.js` (new) | See 4.7. |

### 4.3 Data shapes

`contents/config/guardrails.json` (defaults):

```json
{
  "version": 1,
  "guardrails": [
    {
      "id": "installation-secrets",
      "name": { "en": "Secrets of this installation", "de": "Geheimnisse dieser Installation" },
      "enabled": true,
      "stages": ["input", "output"],
      "scope": ["userMessage", "attachments"],
      "detectors": [{ "type": "secrets" }],
      "action": "block",
      "onError": "closed",
      "unattended": "block",
      "message": {
        "en": "This message contains a key or password of this iHub installation. Remove it and send again.",
        "de": "Diese Nachricht enthält einen Schlüssel oder ein Passwort dieser iHub-Installation. Entfernen Sie ihn und senden Sie erneut."
      },
      "appliesTo": { "platform": true },
      "browser": { "enabled": false }
    },
    {
      "id": "personal-data",
      "name": { "en": "Personal data", "de": "Personenbezogene Daten" },
      "enabled": false,
      "stages": ["input"],
      "scope": ["userMessage", "attachments"],
      "detectors": [
        { "type": "builtin", "patterns": ["email", "phone", "iban", "creditCard", "deTaxId"] }
      ],
      "action": "observe",
      "warnChoices": ["edit", "sendMasked", "sendAnyway"],
      "onError": "open",
      "unattended": "observe",
      "message": { "en": "This message looks like it contains personal data.", "de": "Diese Nachricht enthält offenbar personenbezogene Daten." },
      "appliesTo": { "platform": true },
      "browser": { "enabled": true, "mode": "test" }
    }
  ]
}
```

Schema rules (Zod, `guardrailsConfigSchema.js`):

- `id`: `^[a-z0-9][a-z0-9-]{0,62}$`, unique.
- `stages`: non-empty subset of `["input", "output"]` (extended by #4434).
- `scope`: subset of `["systemPrompt", "userMessage", "history", "attachments"]`; default
  `["userMessage", "attachments"]`.
- `detectors[].type`: `builtin | regex | wordlist | secrets` (registry, extended later).
  `regex`: `label` (`^[a-zA-Z][a-zA-Z0-9_]{0,40}$`), `pattern` (≤ 200 chars, passes
  `validateRegexPattern`), optional `flags` from `i`, `u`. If `stages` includes `output`, its
  `maxMatchLength` (computed) must be ≤ 256, else the save fails with `VALIDATION_FAILED` and a field
  error. `wordlist`: `label`, `words` (≤ 2,000 entries, each ≤ 100 chars), `wholeWord` (default true).
- `action`: `observe | warn | block` (`mask` added by #4434). `warnChoices` only with `warn`.
- `onError`: default `closed` for `block`, `open` otherwise.
- `unattended`: `observe | block`, default `observe` (Q1).
- `message`: localized object, `en` required, each ≤ 500 chars.
- `appliesTo`: `{ platform?: boolean, models?: string[], apps?: string[], groups?: string[] }`; at
  least one entry. Additive: a guardrail applies when any entry matches.
- `browser`: `{ enabled: boolean, mode: "test" | "active", model?: boolean }` (`model` used by #4437).
  `secrets` detectors are never sent; a guardrail with only `secrets` cannot enable the browser check.

Guardrail event (one JSON line, `contents/data/guardrail-events/YYYY-MM-DD.jsonl`):

```json
{
  "v": 1, "ts": "2026-12-19T09:14:03.120Z", "type": "hit",
  "rid": "req-…", "run": "run-…", "cid": "c_…", "uid": "u_…", "grp": ["sales"],
  "surf": "chat", "app": "general-chat", "model": "gpt-5-cloud",
  "stage": "input", "part": "userMessage", "src": "server",
  "gid": "personal-data", "det": "builtin", "kinds": { "iban": 1, "email": 2 },
  "spans": [{ "kind": "iban", "start": 120, "end": 142 }],
  "mode": "observe", "act": "observe", "would": "warn", "ms": 0.8
}
```

`type`: `hit`, `error`, `timeout`, `overridden` (Send anyway), `masked_in_browser`, `edited`,
`browser_would_warn`, `unconfirmed`. `src`: `server` or `browser`. `would` is the action in acting
mode while the guardrail observes. No text, no word, no regex source. `spans` are capped at 50 per
event.

Call record addition: `"gr": { "c": 2, "h": 1, "a": "warn" }`.

Problem bodies:

```http
HTTP/1.1 428 Precondition Required
Content-Type: application/problem+json

{
  "type": "https://ihub.app/problems/guardrail-warning",
  "title": "Confirmation required",
  "status": 428,
  "code": "GUARDRAIL_WARNING",
  "detail": "This message looks like it contains personal data.",
  "details": {
    "guardrails": [{ "id": "personal-data", "message": "This message looks like it contains personal data.", "choices": ["edit", "sendMasked", "sendAnyway"] }],
    "findings": [{ "kind": "iban", "part": "userMessage", "start": 120, "end": 142 }],
    "maskable": true,
    "confirmation": "v1.eyJ…"
  }
}
```

`GUARDRAIL_BLOCKED` is 403 with `details.guardrails[].message` and `details.kinds`, no offsets of
attachments, no text. A wrong or expired `guardrailConfirmation` gives 400
`GUARDRAIL_CONFIRMATION_INVALID` (and a security event), never a silent pass.

Stream event: `guardrail/notice` `{ "kind": "blocked", "stage": "output", "guardrailIds": ["installation-secrets"], "message": "…" }`.

Admin API (per `docs/api-guidelines.md`):

| Route | Result |
| --- | --- |
| `GET /api/admin/guardrails` | `{ items: [ { …guardrail, stats7d: { checks, hits, wouldBlock, people } } ], nextCursor: null }`, `ETag` |
| `GET /api/admin/guardrails/{id}` | the guardrail, `ETag` (file revision) |
| `POST /api/admin/guardrails` | `201` + `Location`; `409 CONFLICT` on a duplicate id |
| `PUT /api/admin/guardrails/{id}` | `200`; `If-Match` → `412 PRECONDITION_FAILED`; mode change observe to acting writes `logAudit({ action: 'update', resource: 'guardrail', details: { from, to } })` and `guardrail_mode_change` |
| `DELETE /api/admin/guardrails/{id}` | `204`; events stay |
| `GET /api/admin/guardrail-templates` | the templates of this story (personal data, secrets, banned words) |
| `POST /api/admin/guardrails/_test` | body `{ guardrail, text }` (text ≤ 20,000 chars); `200 { findings: [{ kind, label, start, end, detector }], verdict, maskedPreview, durationMs }`; not written to the audit log |
| `GET /api/admin/usage/guardrails?range=7d` | `{ kpis, previous, series, top, where: { apps, models }, browser }` |
| `GET /api/admin/usage/guardrail-events?range=7d&guardrail=&type=&limit=&cursor=` | `{ items, nextCursor }` |
| `GET /api/guardrails/client-config?appId=&modelId=` | `{ guardrails: [{ id, mode, choices, message, patterns, regex: [{label, source, flags}], wordlists }] , etag }`; `Cache-Control: private, no-store` |
| `POST /api/guardrails/browser-events` | body `{ items: [{ guardrailId, type, kinds, appId, modelId, chatId }] }` (≤ 20 items); `202`; rate-limited per user |

### 4.4 Key behaviours

1. **Resolution.** Applicable = enabled guardrails whose `appliesTo` matches platform, the model id,
   the app id or one of the user's resolved groups, filtered by stage. Surface `guardrail`
   (#4435) skips only model checks.
2. **Order.** Detectors in process, cheapest first: `secrets`, `builtin`, `wordlist`, `regex`. Stop
   early on `block`. Strictest verdict wins; each guardrail still writes its own event.
3. **Chat pre-check** (`checkGuardrails` step). Parts: the raw `message.content` as sent, extracted
   upload text from `readUploads`. Offsets are on the raw text. With a valid confirmation for the
   same content hash, `warn` verdicts of the listed guardrails become `overridden` events; `block`
   stays. The result (`hashes`, `snapshotEtag`, confirmed ids) goes to `LLMClient` through the
   `guardrails` param.
4. **Backstop in `LLMClient`.** Checks the parts in `scope` that were not in the pre-check hashes.
   `warn` on a surface with a person but without a pre-check (magic prompt, title generation is
   system and skipped) behaves as `unattended`. Per-run memo prevents repeated events per step.
5. **Output buffer.** Only active when an output guardrail applies. Keeps the shortest tail that can
   still begin a match: for secrets, the longest suffix that is a prefix of a secret (trie); for
   patterns, the trailing run of characters from the pattern alphabet that contains a digit, `@` or a
   key prefix, capped by `maxMatchLength`. On `complete`, flush and check. On `block`: stop reading,
   abort the provider call, emit the final chunk with `metadata.guardrail`, set the answer to the
   admin's message. On `warn`: the text streams; one `guardrail/notice` with `kind: warning`.
6. **Hot reload.** A changed `guardrails.json`, `platform.json` or `credentials.json` gives a new
   etag; the next check compiles once. A running turn keeps its `snapshotEtag`.
7. **Errors.** A detector exception or the custom regex time budget (default 20 ms per check) is an
   `error`/`timeout` event and follows `onError`.

### 4.5 Admin page behaviour (this story's part of ui-design.md)

- List: name, stages chips, detectors (*Patterns*, *Word list*, *Secrets*), action badge,
  "applies to" summary, hits 7 days, browser badge (*Off*, *Test*, *Active*), on/off switch.
- Edit: name and message per language with preview; stages and scope; built-in toggles with an
  example; custom regex with syntax and safety check; word list; action with warn choices;
  `onError`; `unattended`; browser check; applies to (platform, models, apps, groups); **Try it**.
- Observe to warn or block opens a confirmation with the last 7 days' counts.
- Model check, webhook, entity model and tool pickers are not shown in this story.

### 4.6 Suggested slices

| PR | Content | Visible? |
| --- | --- | --- |
| 1. Foundations | Schema, defaults, `configCache` entry, `shared/guardrails/*`, detectors, `GuardrailChain` (pure, not wired), events writer, error codes, metrics definitions, admin CRUD API + `_test` + templates. | No user change; API only. Release note: none yet (not shipped). |
| 2. Enforcement | `LLMClient` input + output stages, output buffer, outcome `blocked`, `gr` summary, span, chat and inference error mapping, `guardrail/notice` event and ledger, notice rendering in the chat. The ready set becomes active. | Yes: blocked message and blocked answer. Walkthrough: blocked message. Breaking-change note. |
| 3. Admin page and Safety tab | Guardrails list, edit page, Try it, mode-switch confirmation, Safety tab, request log badge and filter, dashboards, alert. | Yes. Walkthrough: edit page, Try it, Safety tab (light, dark, German, phone for the list). |
| 4. Warn | Chat pre-check step, confirmation token, steer route, dialog in `useAppChat`, Office and canvas check, extension fallback text. | Yes. Walkthrough: server warning, Send anyway. |
| 5. Browser check level 1 | client-config, browser-events, `useComposerGuardrails`, findings line, local Send masked with in-memory map, test mode, Safety "Browser check" card. | Yes. Walkthrough: warning while typing, Send masked. Feature release note completed. |

Slices 3 and 4 can run in parallel after 2. The feature release note is written in slice 2 and
updated in each later slice (the feature is unreleased until the tag).

### 4.7 How to test

Unit (server, `node --test` via `scripts/run-server-tests.js`), in `server/tests/guardrails/`:

- `patterns.test.js`: each built-in kind, true and false cases (IBAN wrong check digit, Luhn fail,
  card with a non-card prefix, tax ID check digit), normalisation (zero-width, full-width, NBSP,
  soft hyphen), offsets map back to the original.
- `secrets.test.js`: short or low-entropy values excluded; trie tail for the output buffer.
- `customRegex.test.js`: catastrophic pattern times out and follows `onError`; save-time refusal.
- `guardrailChain.test.js`: order, strictest wins, `onError` both ways, `unattended`, attachments
  additive, group inheritance, per-run memo, snapshot etag.
- `outputBuffer.test.js`: match split over 2 and 3 chunks blocked; text before it released; nothing
  held when no candidate tail; pause-turn continuation keeps the buffer.
- `confirmationToken.test.js`: other user, other chat, other content, other guardrail, expired,
  tampered; a token never lifts `block`.
- `guardrailEvents.test.js`: record shape, tracking modes, retention, cursor paging.
- `privacy.test.js`: a fixed marker value (for example a valid IBAN) runs through input block, input
  warn, output block, `_test`, browser events; assert the value is absent from event files, log
  output, span attributes (in-memory exporter), metric labels, audit entries and problem bodies.
- `server/tests/loop/llmClientContentGuardrails.test.js`: block before `_recordRequestHeader` and
  `dumpRequest` (no ledger header, no dump), call record outcome `blocked`, accumulator holds only
  released text.
- `server/tests/guardrails/patterns.perf.test.js` (nightly tier): 10,000-character message with all
  built-ins, 3 regexes, 2,000 words, 50 secrets: p95 under 5 ms; stream of 2,000 tokens: added time to
  first visible text under 100 ms when no candidate tail exists.

Routes (`server/tests/`): `adminGuardrailsRoutes.test.js` and `adminGuardrailsRoutesErrors.test.js`
(CRUD, 201 + Location, 204, 409, 412, 400 field errors, non-admin 403, content admin 403, `_test`
not in audit log at `verbosity: full`), `guardrailsClientConfig.test.js` (no secrets, only browser
guardrails, per app and model), `guardrailBrowserEvents.test.js` (unknown id 400, rate limit 429),
`chatGuardrailPrecheck.test.js` (428 on both chat routes, resend with token passes and writes
`overridden`, 403 block keeps nothing in the chat store, steer route 428),
`inferenceGuardrailErrors.test.js` (`/v1` error format).

Client (`tests/unit/client/`, Jest + Testing Library): `guardrail-warning-dialog.test.jsx` (focus
order, Escape is Edit, choices hidden as configured, German), `use-app-chat-guardrail.test.jsx` (428
→ dialog → resend with token; Edit gives text back), `composer-guardrails.test.jsx` (debounce,
announce only on change, test mode shows nothing but reports), `safety-panel.test.jsx`,
`shared-patterns-parity.test.jsx` (one fixture file, same findings as the Node run).

E2E (`tests/e2e/`, Playwright): `admin-guardrails.spec.js` (create from template, Try it, switch
to warn with confirmation), `chat-guardrail-warning.spec.js` (browser warning, server warning with
the browser check off, block, answer notice), add both pages to `accessibility.spec.js`.

Walkthrough `tests/walkthrough/guardrails.walkthrough.js`: guardrail list, edit page with Try it,
switch to warn, chat with warning dialog and Send anyway, blocked answer notice, Safety tab with
events. Light desktop always; dark and German (texts and colours change); phone for the list and the
dialog.

Security (`tests/security/redteam/corpus`): obfuscated IBANs and keys (zero-width, homoglyphs,
spaces, dashes, line breaks), secret split across output chunks, token replay across chats, edited
client-config, unknown guardrail ids in browser events.

### 4.8 Acceptance criteria

1. Given a fresh install, `contents/config/guardrails.json` holds *Secrets of this installation*
   (block, input and output, enabled) and *Personal data* (observe, as decided in Q2).
2. Given an upgraded install without the file, the server copies it on start and the release notes
   list the secrets guardrail as a breaking change.
3. Given a saved guardrail with an invalid regex, a pattern over 200 characters, or an output regex
   whose longest match is unbounded or over 256 characters, `PUT` returns 400 `VALIDATION_FAILED`
   with a field error and nothing is saved.
4. Given a change to `guardrails.json`, the next model call uses it without a restart.
5. Given a chat message with a valid IBAN and *Personal data* in observe mode, the answer arrives
   unchanged, one `hit` event with `would: "warn"` (or the acting action) is written, and the Safety
   tab shows it within one minute.
6. Given the agent loop makes four model calls in that turn, exactly one event is written for the
   user message.
7. Given *Personal data* in warn mode, when the user sends the IBAN, the chat shows the warning
   dialog listing "1 IBAN"; nothing is stored in the chat and no model call is made.
8. When the user picks **Send anyway**, the message is sent, an `overridden` event is written with
   the user per tracking mode, and the answer arrives.
9. When the user picks **Edit**, the dialog closes and the composer holds the original text.
10. When the user picks **Send masked**, the model receives `[IBAN_1]`, the answer shows the real
    value where the model echoed the placeholder, and a `masked_in_browser` event is written.
11. Given a confirmation token from another chat, another message, another user, a changed message,
    or older than 10 minutes, the server returns 400 `GUARDRAIL_CONFIRMATION_INVALID` and records a
    security event.
12. Given a guardrail in block mode, the chat returns 403 `GUARDRAIL_BLOCKED` with the admin's
    message in the user's language, the composer keeps the text, and the problem body contains no
    part of the message.
13. Given a workflow, scheduled task or `/v1` call that hits a warn guardrail, the call follows
    `unattended`; with `block`, `/v1` returns its OpenAI-style error with code `GUARDRAIL_BLOCKED`.
14. Given a block on input inside `LLMClient`, no run-ledger request header and no debug dump is
    written, and the call record has outcome `blocked` and zero tokens.
15. Given an answer that contains a configured secret split over several chunks, the user never
    receives any character of the secret, the answer is replaced by the admin's message, and the
    stored answer equals what the user sees after reload.
16. Given an output guardrail in warn mode, the answer streams and a warning notice appears above it,
    also after reload.
17. Given no output guardrail applies, the time to the first visible character does not change
    (perf test).
18. Given a custom regex that backtracks catastrophically, the check stops within the time budget
    and follows `onError`; the event loop is not blocked longer than 50 ms.
19. `GET /api/guardrails/client-config` never contains a secret value, and contains a guardrail only
    when its browser check is on and it applies to the app or model.
20. Given the browser check in test mode, the user sees no underline, line or dialog, and the Safety
    tab counts `browser_would_warn`.
21. Given the browser check active, typing an IBAN shows "Looks like: IBAN" under the composer after
    the user pauses, announced once to screen readers.
22. Events, logs, spans, metrics, audit entries and problem bodies never contain matched text, the
    word of a word list, or a regex source (privacy test).
23. Metric labels come only from closed sets (stage, detector type, outcome, action); the guardrail
    id is a span attribute only.
24. Switching a guardrail from observe to warn or block requires a confirmation that shows the last
    7 days' counts, and writes an audit entry with old and new action.
25. Only full admins can read or change guardrails and the Safety tab; content admins and users get
    403.
26. The Safety tab shows KPIs with the previous period, hits over time by action, top guardrails,
    where they fired (app, model), browser choices and an event list; an event with a request id
    opens the **Requests** tab filtered to that request; an event without one says "Refused before
    the model call".
27. The **Requests** tab shows a shield badge on calls with a guardrail hit.
28. **Try it** highlights each hit with its label and returns within 1 s for 20,000 characters;
    the text does not appear in the audit log at any verbosity.
29. All new texts exist in English and German; the walkthrough runs in German without English
    leftovers.
30. The new admin pages, the dialog and the Safety tab pass the axe check; the dialog traps focus,
    starts on **Edit**, and closes with Escape as **Edit**.
31. `docs/guardrails.md` exists and is linked from `docs/SUMMARY.md`; `docs/usage-reporting.md`,
    `docs/telemetry.md` and `docs/glossary.md` are updated; release note entries exist in
    `docs/releases/next/`.
32. Every new source file has the SPDX header; `npm run lint:fix && npm run format:fix` is clean.

## 5. Changes the concept documents need

README.md:

1. Section 1 ("Each guardrail has"): add **Unattended calls** (what `warn` does where nobody can
   confirm), per Q1.
2. Section 1, ready set paragraph: *Personal data* start state per Q2; say the secrets guardrail
   blocks on upgrade and checks answers.
3. Section 4: replace "underlines a finding" by "shows the findings under the composer" for phase 1;
   underlining in the text is later. Add: "Send masked in the browser stores the placeholders in the
   chat history" (Q5) and "not offered for findings in attachments" (Q6).
4. Section 6: events refused before the model call link to the conversation, not to a request.
5. Phasing table, phase 1: split into the five slices of 4.6, or reference them.
6. Open decision 1: decided, `guardrails.json` with `appliesTo` on each guardrail.
7. Add a short "Limits" paragraph: images and scanned pages are not checked; text split across
   messages; reasoning text (Q7); provider-side web search.
8. Pre-mortem table: add "the shipped observe guardrail created employee-monitoring data" with the
   Q2 mitigation; add "the block worked as an oracle for guessing passwords" with the secrets length
   and audit mitigation.

engineering.md:

1. "Where the code goes": name the exact insertion points (input after the quota check and before
   `resolveApiKey`, `_recordRequestHeader` and `dumpRequest`; output before `accumulator.push`).
   Add the chat pre-check in `PREPARE_STEPS` and the steer route. Note the constructor option name
   `contentGuardrails` (the existing `guardrail` option is the disclosure rule).
2. Configuration: replace the central `attach` map by `appliesTo` per guardrail; tool matching
   moves to #4434. Add `version`, `unattended`, the id pattern, limits on words and patterns, and
   that `secrets` guardrails cannot use the browser check.
3. The chain: warning on input is answered by the pre-check as `428 GUARDRAIL_WARNING`; block is
   `403 GUARDRAIL_BLOCKED`; add `GUARDRAIL_CONFIRMATION_INVALID`. Describe the token key derivation
   and binding (content hash, guardrail ids) and that it never lifts a block. Replace the two stream
   events by one `guardrail/notice` with `kind`, recorded in the run ledger.
4. Add the per-run memo so the agent loop's repeated calls do not repeat events.
5. Streaming output and patterns: replace "keeps the last N characters" by the smart tail rule
   (secrets trie, candidate run), and keep 256 as the hard cap.
6. Add normalisation (NFKC, zero-width, full-width digits) with an offset map.
7. Storage: events use `createJsonlAppender` like `UsageEventLog.js`, not the storage abstraction;
   follow `features.usageTracking` (Q4); add event types `unconfirmed`, `masked_in_browser`,
   `edited`, `browser_would_warn`; add outcome `blocked` to call records; add a `requestId` filter
   to `GET /api/admin/usage/calls`.
8. Telemetry: add `warn` to `guardrail.action`; add security events `guardrail_mode_change`,
   `guardrail_confirmation_refused`, `guardrail_secret_hit`.
9. API: switch to per-guardrail resources (`GET/POST /api/admin/guardrails`,
   `GET/PUT/DELETE /api/admin/guardrails/{id}`), add `GET /api/admin/guardrail-templates`,
   `GET /api/admin/usage/guardrails`, the browser routes; note that `_test` bypasses the audit body
   capture.
10. Performance budget: replace "output hold-back under 50 ms" by "no added delay when no candidate
    tail exists; under 100 ms added to the first visible text at p95"; custom regex time budget 20 ms
    per check.
11. Secrets detector: minimum length 16 and entropy; sources listed; audit and security event per
    hit.

ui-design.md:

1. "Admin → Security → Guardrails" becomes **Admin → Guardrails** (Platform section, next to
   **Security**); Evaluation becomes a tab of that page in #4433.
2. Edit page: add the field **Unattended calls**, the warning that browser patterns are visible to
   users, and hide model check, webhook and tools until their stories.
3. List: add the browser badge (*Off*, *Test*, *Active*).
4. Chat: "Warning while typing" becomes a findings line under the composer; dialog lists kinds and
   counts; **Edit** is the default button; Send masked explains the placeholder.
5. Safety tab: events without a request say "Refused before the model call"; reuse the existing
   usage components.
6. Walkthrough: split per slice as in 4.6.
