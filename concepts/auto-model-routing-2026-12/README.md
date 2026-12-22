# Automatic model routing ("Automatisch")

Status: proposal, 2026-12-20, revised after the panel's critique and premortem. Replaces the design
in [2026-10-20 Automatic Model Selection](../2026-10-20%20Automatic%20Model%20Selection.md); that
file stays as background. Issue: #2900 (Jira IPD-640).

- Panel input (product, admin, machine learning, architecture, engineering): [panel/01 to 05](panel/).
- Critique and premortem: [panel/06 to 08](panel/), resolved in [review.md](review.md).
- Where a panel report and this README differ, this README wins.
- Related: guardrails ([../guardrails-and-ai-monitoring/](../guardrails-and-ai-monitoring/README.md),
  whose detectors this feature reuses), model load balancing
  ([2026-11-15](../2026-11-15%20Model%20Endpoint%20Load%20Balancing.md)), model queue
  ([2026-12-02](../2026-12-02%20Model%20Queue%20and%20Back%20Pressure.md)).

## Summary

A user picks **Automatisch** in the model selector, or an app sets it. iHub then picks the model for
each chat turn in two steps:

1. **Where may this content go?** (hard rules). iHub works out how sensitive the chat is. It uses
   the guardrail detectors (IBAN, credit card, tax id, secrets, word lists), minimum levels per app,
   group and source, and the chat's earlier turns. Only models that an admin cleared for that level
   stay in the race. Capabilities (images, tools, context size), permissions and usage limits also
   filter. If nothing is left, iHub refuses the turn before anything is stored or sent. It never
   falls back to a less trusted model.
2. **Which of those fits this question best?** (preference). The admin describes **routes** in
   plain words, as Open WebUI does: "Programming and debugging → Qwen Coder, then Claude", "Short
   questions and translations → small local model". Patterns decide first, then a small local judge
   model reads the descriptions, otherwise the default route applies. A route only orders models
   that passed step 1. It can never make a model eligible.

Every answer shows which model wrote it, and for routed answers why ("Automatisch · Mistral (lokal)
· Bankverbindung erkannt"). The decision record holds no message text and no matched values.

Admins roll out in stages: **observe** (decide and count in the background, change nothing),
**route** (only "Automatisch" is routed) and **enforce** (a manual pick of a model that is not
cleared for the content is rerouted, blocked or warned about).

**What we claim, and what we don't.** iHub keeps content that its rules recognise away from models
that are not cleared for it. It is not a DLP product and does not find every kind of sensitive
data. Phase 1 recognises payment data, tax ids, secrets and admin word lists. It does **not**
recognise names with health data, salaries or HR files by themselves; for those, minimum levels per
app, group and source are the main control. Docs, the admin page and sales material say this.

## Why, and for whom

- **The tender requirement** behind #2900: "Je nach Sensibilität der Anfrage soll das System
  automatisch das am besten geeignete Sprachmodell wählen." Customers who must keep personal or
  classified data on their own servers can then allow cloud models for everything else. No product
  we looked at routes on data sensitivity (panel/01). That is where iHub differs.
- **Question-type routing** is the convenience half, and the reason users like "Auto" in ChatGPT,
  Copilot and Open WebUI: a small local model for small questions saves GPU capacity and money, and
  a strong model for hard ones gives better answers.
- **Lessons from others** (panel/01, panel/03): users must always see which model answered and be
  able to override with one click; the GPT-5 router's launch backlash came from hidden downgrades.
  Trained quality routers (Azure, Bedrock, RouteLLM, Not Diamond) need preference data that we do
  not have for each customer's model fleet. Description routes (Open WebUI, Arch-Router) are the
  admin-friendly standard. Small judge models reach about 80 % accuracy and cost 0.3 to 1 s.

Personas: the user in the general chat, the app author, the admin, the data protection officer and
the works council.

## Principles

1. **Two axes, never one judge.** Sensitivity is deterministic, raise-only and fail-closed. Task
   routing is best effort and fail-soft. The judge's answer has no sensitivity field.
2. **One detector library.** Routing uses the guardrail detectors and their kinds. It ships no
   pattern pack of its own. Routing runs one pattern pass; the guardrail pre-check runs one per
   guardrail that applies. So a turn with two guardrails gets three passes (measured, see
   "Performance"); a shared findings cache can cut that later.
3. **Nothing lowers a level within a chat.** Not a route, not the judge, not guardrail masking, not
   "Send anyway", not the user. Only a new chat, or an audited admin reset, starts low again.
4. **Clearance is a human approval.** It is never derived from `provider: "local"`, a host name, a
   migration or a marketplace import.
5. **Enforced where the model is called.** The chosen model is checked again where the request is
   built and in `LLMClient`, which also covers helper calls (titles, compaction, summaries).
6. **Visible, not silent.** Every answer names its model. A refusal says what happened, that
   nothing was sent, and what the user can do.
7. **The server decides, the client renders.** Labels and reason texts come from the server.
8. **Sticky by default.** A chat keeps its model while that model is eligible and on the new turn's
   route. It never switches down mid-chat (prompt cache, tone, provider state).

## What exists today

Short version; current file references are in panel/05 and panel/08.

- The model comes from the user's pick, the app (`preferredModel`, `allowedModels`,
  `settings.model.filter`) and `permissions.models`. `RequestBuilder.prepareChatRequest`
  (`server/services/chat/RequestBuilder.js:463`) resolves it for chat, `app:` inference, MCP/A2A,
  scheduled tasks, workflow agent steps and sub-agents. When a requested model is not allowed, it
  **silently falls back** to the preferred, default or first model (`:645-690`).
- The chat has a **prepare phase** that can refuse a turn before it is stored
  (`chatTurnStart.js` `PREPARE_STEPS`: `buildConversation` → `checkGuardrails` → …). `RequestBuilder`
  runs later, after the turn is committed. Durable turn jobs run `prepareTurn` when the turn is
  posted and again when it runs or resumes.
- Guardrail detectors: `shared/guardrails/detect.js`, `patterns.js` (IBAN mod-97, Luhn, German tax
  id), `kinds.js`, `GuardrailChain.checkText`, an off-thread pool above 256k characters. The
  pre-check scans with the detectors of the guardrails that apply to a model; there is no shared
  per-turn findings object. Entity models and the NER service are wired into evaluation only.
- `run/started` carries the model; its schema strips unknown keys. Each answer stores
  `provenance.model.id` (a versioned external format, `intrafind-provenance/1.0`).
- Helper model calls (titles, compaction, tool-approval review) use `LLMClient.complete` with a
  configured model id; that is also the pattern for the judge.
- Missing: model clearance, `auto`, model failover (only a same-model retry on 429 in `llmRetry.js`), an endpoint pool, embeddings.

## The user's view

**Model on every answer**, routing on or off, in the chip's popover **About this answer**. The chip
itself stays for "AI-generated" and the basis, so it does not grow (Daniel, 2026-12-21). Routed
answers say "Automatisch" and the reason there, built from closed reason codes:

- "Vertraulich: Bankverbindung (IBAN) erkannt. Nur Modelle auf eigenen Servern."
- "Thema: Programmierung."
- "Wie in den vorherigen Nachrichten."

It never shows the matched value.

**Selector.** "Automatisch" is the first entry when routing is in `route` or `enforce` and the user
may use it. Hint: "Wählt für jede Nachricht ein passendes, freigegebenes Modell."

**Chat level.** When a chat rises above the lowest level, the chat header shows a lock with the
level ("Vertraulich"). The level never goes down in that chat. A user may raise it ("Als
vertraulich behandeln"). "Einstufung falsch?" sends feedback with the reason code only.

**Override.** The selector stays usable; a pick switches the chat to manual. In `enforce`, a pick
not cleared for the chat's level does what the admin chose:

- `block` (default, Daniel 2026-12-21): an inline notice with ways forward ("Nachricht
  bearbeiten", "Neuen Chat beginnen", "Freigegebenes Modell wählen", and the false-positive ways
  below), saying that nothing was sent.
- `reroute`: a cleared model answers, and the chip says so ("Umgeleitet: … ist für vertrauliche
  Inhalte nicht freigegeben").
- `warn`: the user confirms once per chat. Only up to `warnUpToLevel` (default Intern); above it,
  `warn` acts as `block`.

Under "Automatisch" a false positive never blocks: the turn goes to a cleared model. Blocks only
reach people who pick a model by hand.

### False positives: ways out (accepted by Daniel, 2026-12-21)

Daniel's worry: false positives that make people stop using iHub. Proposed answers, cheapest first:

1. **Experts may override** (reuses the guardrail override mechanism: `override.allowed`,
   `override.groups`, `reasonRequired`; stored with the message, audited). PR 6.
2. **Hard and soft rules.** Each rule says who may dismiss it: `hard` (IBAN, secrets: only override
   groups) or `soft` (many e-mails, keywords: any user, with a reason, "Einstufung falsch"). PR 6.
3. **Send masked.** When every finding that raised the level can be masked (IBAN, e-mail, phone),
   offer "Maskiert an … senden": the cloud model sees placeholders, the user the real values
   (guardrail masking). PR 6.
4. **Ask for approval.** "Freigabe anfragen" on the block notice. The user shares the chat and its
   files with a reviewer, who reads them and approves or rejects (see "Review by an admin" below).
   PR 7, in one admin "Freigaben" inbox with 5.
5. **Self-service allowlist.** "Das ist unsere Firmen-IBAN" proposes the value to the admin as a
   hash; approved, it never counts again. Same inbox as 4.
6. **Time-boxed exceptions** per app or group with a DPO reference ("Project X may use the EU
   cloud for Vertraulich until March"). With the admin page.
7. **Noisy-rule alarm**: a rule whose dismiss or override rate passes a threshold is flagged in the
   Safety tab. With the admin page.

### Review by an admin ("Freigabe anfragen")

Daniel (2026-12-21): the reviewer must see the user's chat and the attached files. A count of rule
hits is not enough to judge a false positive. This is the one place where a person other than the
user reads chat content, so it happens only when the user asks, for one chat, and every look is
logged.

**The user asks.** "Freigabe anfragen" opens a dialog that shows what will be shared: this chat up to
and including the blocked message, the files attached in it, the findings marked in the text, and
the model the user wants. The user writes a reason (required) and sends. The dialog says that
admins (later: the reviewer group) will read the chat and that each view is logged. Nothing goes to
the model. The block notice turns into "Freigabe angefragt" with a "Zurückziehen" button.

**What is stored: a review case.** A frozen, read-only copy, taken when the user sends: the messages
up to the blocked one, the attached files (original and extracted text), each finding with rule id
and position, the chat's level, the requested model, the reason. It does not depend on chat history
settings, so it works for temporary chats and with durable chats switched off. It holds no other
chat of the user and nothing written after the request.

**The reviewer reads.** Admin → **Freigaben** lists open cases with content-free columns: requester,
app, level, rule ids, requested model, waiting since. Opening a case shows:

- the chat as a read-only transcript, each finding highlighted with the rule that matched it
  ("IBAN, Prüfsumme gültig → Vertraulich");
- the attached files in the existing file preview, with their findings highlighted in the
  extracted text; download is off by default (`review.allowDownload`);
- the requested model, its clearance, and the reason.

Opening a case or a file is an audit entry (who, which case, when). The list is not.
Reviewers never get access to the user's other chats. A reviewer who needs more context rejects
with a question, and the user can ask again.

**The reviewer decides:**

- **Approve for this chat.** The chat may use the requested model for its current level for
  `review.approvalDays` (default 7). The user is notified, and the notice turns into "Freigegeben:
  jetzt senden". The turn is not sent by itself hours later.
- **Approve and fix the cause.** As above, plus the matched value goes onto the allowlist as a hash
  (way 5), or the rule is marked noisy for the alarm (way 7).
- **Reject**, with a reason from a short list plus optional text. The user is notified and the block
  stays.

A reviewer cannot decide their own request (four-eyes rule).

**Who reviews.** Admins review every request. Dedicated reviewer groups (#4515, built) let business
experts review too: `review.reviewers` lists entries of `groups` and a scope (`levels`, `apps`,
`requesterGroups`; empty means any). A reviewer sees and decides only the requests in their scope,
gets no other admin rights, and needs no extra clearance: the levels of their entry are the admin's
statement of what they may read. Delegated and machine principals never review. The requester's
groups are stored with the request for the scope. Settled with #4515 (open to change):
a separate list rather than custom roles (#4244 is not built); no escalation and no
two-person approval yet; new requests notify nobody yet, since group members are only known once
they sign in.

**How long it is kept.** The case content is deleted `review.retentionDays` (default 30) after the
decision, at once when the user withdraws, and when the user deletes the chat (the request is then
withdrawn). The content-free decision record stays in the audit log.

**Notifications.** Reviewers get an entry in the notification center with no content ("New approval
request, Vertraulich, app Vertragsprüfung"). The requester gets the decision.

**API** (per `docs/api-guidelines.md`): `POST /api/chats/{chatId}/routing-reviews` (201 +
`Location`), `GET /api/routing-reviews/{id}` and `DELETE` (withdraw, 204) for the requester;
`GET /api/admin/routing-reviews` (`{ items, nextCursor }`), `GET /api/admin/routing-reviews/{id}`,
`GET /api/admin/routing-reviews/{id}/files/{fileId}`, `POST /api/admin/routing-reviews/{id}/_approve`
and `/_reject`. The flow follows the existing integration requests (`routes/admin/integrationRequests.js`).

**Telemetry.** `ihub.routing.reviews {routing.review_outcome}` (requested, approved, rejected,
withdrawn, expired) and `ihub.routing.review.wait` (seconds to decision). No ids, no levels by name.

**No cleared model available.** An inline notice: which level was found, that nothing was sent,
which models the user could pick. Distinct texts for "no model is cleared", "the cleared model is
busy or down" (503 with a retry hint) and "usage limit reached". When the only cleared model is
just busy, the turn waits in the model queue like any other turn instead of being refused.

## The admin's view

Admin → **Models → Routing** (one page). Model clearance lives on each model's edit page.

1. **Levels and rules.** Levels default to Öffentlich, Intern, Vertraulich, Streng vertraulich
   (rename, add, remove; at most 8). Rules map detector kinds and word lists to a level ("IBAN →
   Vertraulich"). Minimum levels per app, group and source. One "When unsure" card: starting level,
   level for unreadable content, level when a detector fails. An allowlist of values that never
   count (the installation's own IBANs and VAT ids, known test values) and own e-mail domains. The
   page says plainly what the detectors find and what they don't.
2. **Routers and routes.** The router's name and candidate set. Each route: name, bilingual
   description, at least three examples, optional patterns, an ordered model list. A default
   route. The judge model (must be cleared for the top level). On save, each example is classified;
   an example that lands on another route flags the two routes as overlapping.
3. **Coverage.** A matrix of level × capability (text, images, tools, long context), also per app
   and group, showing which enabled models are cleared. Saving a level, app or group minimum level
   that no model covers is refused, unless the level is marked "blocked on purpose" (for example
   VS-NfD). Turning routing on requires a default model per level.
4. **Try it.** Pick an app and a group, paste a conversation, see each finding kind (counts shown as
   "50+" above the detector cap), each candidate and why it dropped, the route and which layer
   decided. No main model call.
5. **Chat lookup.** By chat id: its level, the rule ids that raised it and each turn's decision,
   without message text. An audited "reset level" for support cases.

**Model edit page**, section "Freigabe": highest level, approved by, approved on, reference
(contract, data protection impact assessment). Unset means the lowest level. Image, embedding and
transcription models are never routed (by model type).

**Rollout state**, global with a per-app override: `off`, `observe`, `route`, `enforce`.

**Observe report** (Safety tab, Routing card): share of turns per level, hits per rule, turns that
would have been rerouted or refused, projected tokens per model (GPU capacity), judge timeouts.
Aggregates only. The gate from observe to route: the share of chats ending above the lowest level,
by rule, looks plausible to the admin.

**Day 2:** the same card after go-live adds refusals by reason, reroutes and user overrides after an
"Automatisch" answer. Alerts: a level without a healthy cleared model; detector errors (a crashed
scanner would otherwise raise every turn to Vertraulich and flood the GPU box).

**Policy view** (phase 1) for the data protection officer and works council: printable; levels,
cleared models with their references, rules, minimum levels, and the data inventory below.

## Configuration

New file `contents/config/modelRouting.json`, hot-reloaded through `configCache`, shipped in
`server/defaults/config/`. A missing file means `off`. An invalid file keeps the last good copy;
with none, routing is off and `auto` is refused. Being a new file, it needs no migration.

The example shows the planned file after phase 1. The first release (PR 1) accepts only the keys
of the shipped `server/defaults/config/modelRouting.json`; `unsure.unreadableContent`,
`floors.sources`, `manualSelection`, `warnUpToLevel`, `allowUserRaise` and `router` come with the
PRs that use them, and the file is refused until then.

```json
{
  "mode": "off",
  "levels": [
    { "id": "public", "name": { "en": "Public", "de": "Öffentlich" } },
    { "id": "internal", "name": { "en": "Internal", "de": "Intern" } },
    { "id": "confidential", "name": { "en": "Confidential", "de": "Vertraulich" } },
    { "id": "strictly-confidential", "name": { "en": "Strictly confidential", "de": "Streng vertraulich" } }
  ],
  "unsure": { "startLevel": "public", "unreadableContent": "internal", "detectorError": "confidential" },
  "levelRules": [
    { "id": "iban", "kinds": ["iban"], "level": "confidential" },
    { "id": "credit-card", "kinds": ["creditCard"], "level": "confidential" },
    { "id": "tax-id", "kinds": ["deTaxId"], "minCount": 2, "level": "confidential" },
    { "id": "secrets", "kinds": ["providerKey", "privateKey"], "level": "strictly-confidential" },
    { "id": "many-emails", "kinds": ["email"], "minDistinct": 5, "level": "internal" },
    { "id": "marked-confidential", "keywords": ["streng vertraulich"], "level": "strictly-confidential", "enabled": false }
  ],
  "allowlist": { "values": [], "emailDomains": [] },
  "floors": { "apps": {}, "groups": {}, "sources": {} },
  "manualSelection": "block",
  "warnUpToLevel": "internal",
  "allowUserRaise": true,
  "router": {
    "name": { "en": "Automatic", "de": "Automatisch" },
    "description": { "en": "Picks a suitable approved model for each message.", "de": "Wählt für jede Nachricht ein passendes, freigegebenes Modell." },
    "candidates": ["*"],
    "judge": { "enabled": false, "modelId": null, "timeoutMs": 800 },
    "routes": [],
    "defaultRoute": { "models": [] },
    "levelDefaults": {}
  }
}
```

A route:

```json
{
  "id": "code",
  "name": { "en": "Programming", "de": "Programmierung" },
  "description": { "en": "Writing, reviewing or debugging code, scripts or SQL.", "de": "Code, Skripte oder SQL schreiben, prüfen oder debuggen." },
  "examples": ["Warum wirft dieser Java-Code eine NullPointerException?", "Write a SQL query that …", "Erkläre diesen Stacktrace"],
  "patterns": [],
  "models": ["qwen3-coder-onprem", "claude-sonnet-eu"]
}
```

- One router in phase 1 (`auto`). The data shape allows more later (`auto:<id>`, for example
  "Automatisch (vertraulich)"), but we don't ship that until someone asks.
- Admin patterns run through the time-limited regex runner (`customRegex.js`).
- `router.levelDefaults` names the default model per level (`{ "confidential": "local-mistral" }`).

On each model (optional; absence has a defined meaning, so no migration):

```json
"dataHandling": { "maxSensitivity": "confidential", "approvedBy": "dsb-team", "approvedAt": "2026-12-01", "reference": "AVV 2026-17" },
"routing": { "autoSelectable": true, "tier": "standard" }
```

- `autoSelectable: false` keeps a model out of the router (very expensive ones, or the iAssistant
  conversation provider, whose integration scopes are tied to a model).
- `tier` (`small` | `standard` | `frontier`, default `standard`) orders eligible models when a
  route's list is exhausted.
- **Access:** `auto` is granted through `permissions.models` like a model id (`"*"` matches). Apps
  list `auto` in `allowedModels` and may set `preferredModel: "auto"`; `["auto"]` plus
  `disallowModelSelection` forces routing. Router ids are split out of `allowedModels` before the
  model filter runs (otherwise `["auto"]` alone would leave no candidates). The October concept's
  `modelSelection.mode` is dropped.
- **`/api/models`** lists the router only with `?include=routers`, with capabilities the server
  computes, so the 26 client modules that read the list are not surprised. `/v1/models` lists it
  when the caller may use it.
- **Reserved id `auto`.** The model id pattern already forbids `auto:*`. If a model with id `auto`
  exists, routing reports "unavailable" with an admin error naming the model; the model keeps
  working. No migration, nothing is disabled.
- **Floors on sources** apply when the source is enabled for the turn, not only when it is used.

## How a turn is routed

```
buildConversation
  → routeModel      sensitivity pass over the new parts (and the whole history once, see below),
                    judge if needed, decideRoute(...)
  → checkGuardrails against the routed model
  → commit          the decision goes into the turn snapshot
  → buildModelRequest  RequestBuilder uses the decision, checks it again, never falls back
```

`decideRoute` is a **pure function** (`server/services/routing/decide.js`): no I/O, no clock, no
config reads. The chat, the inference API, MCP, scheduled tasks, workflows and Try it all call it
through one shell (`routeTurn`). It asserts its own invariant: the selected model's clearance is at
least the decided level.

**Inputs:** compiled policy, requested id, candidate models (after app filter, permissions and
usage limits), findings (kind and count, never text), floors, the chat's stored level, policy
revision and last model, the judge verdict, turn needs (capabilities, estimated tokens), model
health.

**Steps:**

1. **Level** = the highest of: start level, chat level, matched rules, floors (app, groups, enabled
   sources), user raise. A detector error raises to `unsure.detectorError`.
2. **Eligible** = candidates that are routable (`autoSelectable`, chat model type), cleared for the
   level, have the capabilities the turn needs (image → vision; tools on → tools; JSON schema →
   structured output), have a context window ≥ estimate + max output with 20 % headroom, are
   enabled and not down.
3. **Nothing eligible** → refuse with `ROUTING_NO_ELIGIBLE_MODEL` (409), or
   `ROUTING_MODEL_UNAVAILABLE` (503 with `Retry-After`) when cleared models exist but are down.
4. **Route:** the first matching pattern route wins; otherwise the judge verdict (if on, cleared,
   and not `other`); otherwise the default route.
5. **Sticky:** if the chat's last model is eligible and in the chosen route's model list, keep it.
   Only a pattern or judge route can move the chat to another model; the default route never does.
6. **Pick:** the first eligible model in the route's list; then `levelDefaults[level]`; then the
   best eligible model by tier, preferring `standard`; then the app's `preferredModel`; then config
   order.
7. **Manual pick** (rollout `enforce`): if the picked model fails only on clearance, apply
   `manualSelection`. Other reasons (capabilities, permissions) keep today's behaviour.

**History and policy changes.** The chat stores its level together with the policy revision that
produced it. When a chat has no revision (it is older than routing, was used while routing was
`off`, or was forked or imported) or an older one, the next turn scans the whole history once and
merges the result. Later turns scan only new parts. The level is merged monotonically when the user
turn is stored, so two concurrent turns cannot lower it.

**Durable turns.** The decision goes into the turn snapshot. A rebuilt or resumed turn checks the
stored decision against the current policy (the model must still be eligible) instead of deciding
again, so the judge never runs twice for one turn. The job is admitted under the selected model, so
per-model concurrency limits still hold.

**The judge** gets the route ids with descriptions and examples, the last user message and at most
two earlier user messages (cut from the middle to 4,000 characters), the chat's current route as a
hint, and attachment metadata only ("1 PDF, 42 pages"). It answers with one route id or `other`
(JSON schema with an enum), temperature 0, no retries, timeout configurable (default 800 ms) with an
alert on timeouts. It is an on-prem model cleared for the top level, so it can start while the
sensitivity pass runs. Its verdict is part of the decision, so a resumed turn does not ask again.

**Steering.** A steer is scanned like a new turn. If it raises the level above the running model's
clearance, the steer is refused with a notice; the model cannot change mid-run.

**Content that arrives later** (search results, web pages, files an agent reads, tool output) is not
scanned before the model is chosen. Source floors cover declared sources. Phase 2 adds a `postTool`
check: a tool result above the running model's clearance stops the run with a notice.

**Observe mode** is a shadow check of real turns, manual picks included: the decision is computed
and counted, the model is unchanged, no router is listed, no judge runs, nothing is written to the
chat, and an error never stops a turn.

## When a model is busy or down (failover)

Daniel (2026-12-21): when a model cannot answer (too many requests, overloaded, down), iHub should
switch to another model, either on its own or after asking the user. A chat that was on an
internal model must never switch to an external one. This works for models picked by hand and
for "Automatisch", and it works with routing `off`.

**When iHub fails over.** Only for failures that say nothing about the question:

- rate limit (429) after the retries of `llmRetry.js`, or a `Retry-After` longer than
  `failover.maxWaitSeconds` (default 20);
- overloaded or unavailable (503, 529), connection refused, or a timeout before the first token;
- the model queue (#4100) at "orange" or "red" for this model;
- the model switched off or failing its health check (circuit open, below).

Never for a bad request, a refused answer, a guardrail block, a content filter, a usage limit of
the user, or a missing key (401/403: that is the admin's problem, and an alert, not a fallback).

**Where it may go.** A candidate passes every filter of the original turn, plus one rule:

1. **Never down in trust.** The candidate's clearance (`dataHandling.maxSensitivity`) is at least
   the original model's, and at least the chat's level when routing is on.
2. **Never out of the house.** A model marked `dataHandling.hosting: "internal"` (on our servers or
   a private cloud we run) only fails over to other internal models. Unset counts as external.
3. The user may use it (`permissions.models`), the app allows it, it has the capabilities the turn
   needs (images, tools, structured output, a context window that fits the conversation), and the
   user's usage limit for it is not used up.
4. The guardrails that apply to the candidate (`appliesTo.models`) run on the turn before it is
   sent. A block there removes the candidate.

The order: the original model's `failover.models` list (the admin knows "if EU-GPT is down, use
the on-prem Mistral"), then, under "Automatisch", the next model of the routing ranking. Models not
on the list are not tried for a manual pick. No candidate: the existing "busy or down" notice with
a retry hint, or the queue.

**Modes** (`modelRouting.json` → `failover.mode`, per app `failover.appModes`):

- `off`: today's behaviour.
- `ask` (default): the turn stops before anything is sent and the chat shows "**EU-GPT** ist gerade
  überlastet. Mit **Mistral (intern)** antworten?" with the model's name, where it runs and its
  clearance, and three buttons: "Mit Mistral antworten", "Warten und erneut versuchen" (with the
  expected wait when the queue knows it), "Abbrechen". A tick box "Für diesen Chat immer" turns
  later failovers in this chat into `auto`.
- `auto`: iHub switches on its own; the model chip says "Ausweichmodell: Mistral, weil EU-GPT
  überlastet war".
- `failover.userChoice: true` lets each user pick `ask` or `auto` in their settings. Unattended runs
  (scheduled tasks, agents, workflows, the API) use `auto` when the admin allows it, otherwise fail
  as today.

**When it happens.** Before the first visible token, the turn moves to the candidate without the
user seeing a broken answer. After text has streamed, iHub does not switch on its own: the answer
ends with "unterbrochen" and offers "Mit Mistral fortsetzen" (in `ask` and `auto`). Within an
agent run, each model call may fail over; reasoning blocks of the old provider are dropped, tool
calls and results stay.

**Stickiness and health.** After a failover, the rest of the turn stays on the candidate; the next
turn tries the user's model again. A model that failed `failover.circuit.failures` times (default
3) in `failover.circuit.windowSeconds` (60) is skipped for `failover.circuit.cooldownSeconds` (60),
across all workers, so users don't each wait for the same timeout. Helper calls (titles,
compaction) fail over silently under the same rules.

**What is stored and shown.** The decision record gets `outcome: 'failover'`, `requested`,
`selected` and `failover: { reason, mode, asked: true|false }`. The answer's chip and the model
shown under it name the model that answered. Usage counts on the model that answered.

**Telemetry.** `ihub.model.failovers {gen_ai.request.model, failover.reason, failover.outcome}`
(reasons: rate_limit, overloaded, unavailable, timeout, queue, circuit; outcomes: switched,
accepted, declined, no_candidate) and a gauge `ihub.model.circuit_open {gen_ai.request.model}`. An
alert when a model fails over more than N times an hour.

**Configuration, model side** (on each model's edit page):

```json
"dataHandling": { "maxSensitivity": "confidential", "hosting": "internal" },
"failover": { "models": ["mistral-onprem", "llama-onprem"] }
```

**Built first (#4516).** Chat turns, both modes and `off`, the trust and hosting rules, the
capability checks (tools, pictures, context window), the model list, "Automatisch" switching on
its own, the circuit across workers, `maxWaitSeconds`, the two metrics and **About this answer**.
`ask` shows two buttons: answer with the other model, or try again. Since then: "Für diesen Chat
immer" (the tick box under the offer, kept as `chat.failover.auto`) and the guardrail and
usage-limit checks of the candidate before it is offered or switched to (recorded nowhere, since
nothing is sent). Not yet: `userChoice`, the queue signal, "Mit Mistral fortsetzen" after a broken
answer, helper calls, unattended runs, a way to take back "Für diesen Chat immer", and the
outcomes `accepted` and `declined`.

## Where the model is called

- **`RequestBuilder`**: with a routing decision present it never falls back; at the end of model
  resolution it asserts the clearance. A request for `auto` without a decision is refused.
- **`LLMClient` clearance guard**, next to the guardrail backstop: a call that carries a chat level
  is refused when the target model is not cleared for it. This covers chat titles, compaction, the
  context summarizer, goal checks, tool-approval review, scheduled-task memory, OCR, workflow nodes
  that pin their own model, and sub-agents. A refused helper call is skipped (no title), never sent.
- **Workflow hand-off**: the routed model id is set before a turn is handed to an agent procedure or
  an @mention workflow.

## What is stored and sent

**Decision** (content-free), stored on the answer (next to provenance, not inside it), on the run
ledger header and in the turn snapshot:

```js
{ v: 1, requested: 'auto', selected: 'local-mistral',
  outcome: 'routed',   // routed | observed | manual | manual_rerouted | manual_warned | refused
  level: 'confidential', policyRevision: 12,
  levelSources: [{ source: 'rule', id: 'iban', count: 1 }, { source: 'chat' }],
  route: { id: 'code', source: 'pattern' },     // pattern | judge | default | sticky
  judge: { status: 'off' },                     // ok | other | timeout | error | skipped | off
  counts: { candidates: 6, eligible: 2, dropped: { clearance: 3, capability: 1 } },
  ranked: ['local-mistral', 'eu-gpt'], ms: 4 }
```

**Chat record:** `modelId` keeps what the user picked (`auto`), plus
`routing: { level, policyRevision, lastModelId }`. It lives on the chat, not in process memory, so
all workers agree.

**Event:** `run/started` gets an optional `routing` object (added to the schema and the reducer) with
the server-made label, the level (id and name) and reason titles.

**Errors** (RFC 9457, codes in `shared/apiErrors.js`): `ROUTING_NO_ELIGIBLE_MODEL` (409),
`ROUTING_MODEL_UNAVAILABLE` (503, `Retry-After`), `ROUTING_MANUAL_BLOCKED` (403),
`ROUTING_UNAVAILABLE` (503, policy invalid or `auto` reserved by a model). `/v1` maps them to its
format. Unattended runs (scheduled, MCP, A2A, inference) treat `warn` as `block`.

**Telemetry:** spans `assess_sensitivity` and `route_model` (judge call as a child). Metrics, labels
namespaced and in `ALLOWED_METRIC_LABELS`: `ihub.routing.decisions {routing.mode, routing.outcome,
routing.level_rank, routing.route_source}`, `ihub.routing.duration {routing.stage}`,
`ihub.routing.judge.calls {routing.judge_status}`, `ihub.routing.detector_errors`, gauge
`ihub.routing.uncovered_levels`. Level as rank (0 to 7); router, route and rule ids only on spans.

### Data inventory (for the works council)

| What | Where | Kept | Who sees it |
| --- | --- | --- | --- |
| Decision per answer (level, rule ids, route, model) | The user's chat | As long as the chat | The user; admins through chat lookup (audited) |
| Chat level and policy revision | The user's chat | As long as the chat | Same |
| Usage event | Usage log | Usage retention | Selected model and route source only; **no level, no rule ids** |
| Aggregates per level, rule, model, app | Safety tab | 1 h buckets, usage retention | Admins |
| Manual block | Audit log | Audit retention | Admins |
| Review case (chat copy, files, findings, reason) | Review store | Until decision + 30 days; deleted on withdrawal or chat deletion | Reviewers, only after the user asked; each view audited |
| Review decision and views | Audit log | Audit retention | Admins |
| Warned pick, user raise, admin reset | Audit log | Audit retention | Warned pick and user raise: **off by default**; admin reset: always |
| Spans and metrics | Telemetry backend | Operator's choice | Operators; no user, no content |

There is no per-user routing report.

## Performance

Measured on main (panel/07): one pass of all built-in detectors over 100k characters takes 1 ms for
English prose and 9 to 20 ms for German prose, digit groups and repeated signatures. Target: **at
most 25 ms p95 per 100k characters** for the sensitivity pass, off-thread above 256k characters
(async), with a CI benchmark on German, signature and digit-heavy fixtures. The judge adds up to its
timeout; it runs alongside the sensitivity pass. Observe mode runs after the turn has moved on, so
the answer does not wait for it, but the pass still uses CPU on the worker that serves chats.

## Detection quality

- Allowlist values and own e-mail domains never count; known test values (the textbook IBAN
  `DE89 3704 0044 0532 0130 00`, the test card `4111 1111 1111 1111`) are on the shipped allowlist.
- The tax id rule needs two hits (0.38 % of random 11-digit numbers pass the check digit).
- The e-mail rule counts distinct addresses outside own domains (a forwarded thread repeats one
  signature).
- Word lists get prefix matching for German compounds and umlaut folding.
- Opt-in word lists for special categories (Art. 9 GDPR: health, religion, union membership) ship
  in observe.
- A bilingual starter evaluation set with hard negatives (signatures, invoices, test data, CSV ids)
  runs in the guardrail evaluation framework. Acceptance: at most 2 % false raises on it.

## Failure behaviour

| Situation | What happens |
| --- | --- |
| Judge slow, down or answers `other` | Default route. Recorded as `judge.status`; timeouts alert. |
| No eligible model | Refused before commit. Never a less trusted model. |
| Cleared model busy | Waits in the model queue. Down: 503 with a retry hint. |
| Sticky model became ineligible | Route again; reason "previous model not allowed for this content". |
| Detector error | Level `unsure.detectorError`; counter and alert. |
| Provider outage, rate limit, overload | Failover (section "When a model is busy or down"): ask or switch, never down in trust or out of the house. |
| Policy file invalid | Last good policy stays. With none, `auto` is refused (503). |
| Steering raises the level above the running model | The steer is refused. |
| Regenerate, fork, wake | Regenerate routes again with the chat level; a fork inherits level and revision. |
| Compare mode | Not offered for "Automatisch" in phase 1. |

## Success measures

- **Safety:** no request above a model's clearance reaches it (checked by the guard and an audit
  query); detector false raises ≤ 2 % on the evaluation set.
- **Adoption:** share of chats on "Automatisch" in apps that offer it; more than 90 % of turns above
  the lowest level are answered (rerouted), not refused.
- **Trust:** override rate after an "Automatisch" answer under 10 %; "Einstufung falsch?" rate per
  rule.
- **Operations:** routing p95 within budget; judge timeouts under 5 %; no level without a healthy
  model for more than 5 minutes.
- **Sales:** the sensitivity story demos in 5 minutes with the observe report and the policy view.

## Delivery

**Phase 1**

- **PR 1, sensitivity in observe** (server only, nothing visible, safe with `mode: "off"`): config
  file, schema and loader; `dataHandling.maxSensitivity` on models; level logic and a pure
  `decide.js` for level and eligibility; prepare step `assessSensitivity` that runs only in
  `observe`, never refuses and never stops a turn; metrics, span, docs/telemetry.md.
- **PR 2, model chip on every answer** (routing on or off).
- **PR 3, "Automatisch" in the chat:** `route` mode, the turn snapshot decision and its check on
  rebuild, policy revision and history rescan, the `RequestBuilder` and `LLMClient` guards,
  `?include=routers`, selector entry kept across reloads, chip reason, chat lock, refusal notices,
  error codes, walkthrough.
- **PR 4, routes and the judge:** pattern routes, the on-prem judge (off by default), example
  cross-check, stickiness within a route.
- **PR 5, admin:** Routing page (levels and rules, router and routes, coverage, Try it, chat
  lookup), Freigabe section, observe report, policy view.
- **PR F, failover** (after PR 2, independent of PR 3 to 6, works with routing `off`): failure
  classification, `failover` on models and in `modelRouting.json`, `dataHandling.hosting`, the
  ask notice and auto switch, circuit, decision record, metrics. Tracked in #4516.
- **PR 6, enforce:** `manualSelection`, `warnUpToLevel`, audit entries, user raise; expert
  override groups, hard and soft rules, send masked (ways 1 to 3).
- **PR 7, Freigaben:** review cases with chat and file view, self-service allowlist (ways 4 and 5).
  Time-boxed exceptions and the noisy-rule alarm (ways 6 and 7) come with or after PR 5.
- **Built after phase 1:** dedicated reviewer groups (business experts), #4515.

**Phase 2:** `postTool` clearance check, entity model as an observe-only level source, embedding
routes in front of the judge, the OpenAI-compatible `model: "auto"`, evaluation of routes.

**Phase 3:** workflows and agents (`BaseNodeExecutor.resolveModel`, also closing its missing
`permissions.models` check), queue pressure as a filter, scanning source content
before routing, more routers.

## Acceptance criteria (phase 1)

- With `mode: "off"` nothing changes and no extra pass runs.
- In `observe`, the model is unchanged, a decision is counted, and a detector error never stops a
  turn.
- With "Automatisch" and a valid IBAN, the turn goes to a model cleared for Vertraulich and the chip
  says why. An IBAN with a wrong checksum, or one on the allowlist, does not raise the level.
- A later turn without sensitive content stays Vertraulich and keeps the model. A chat from before
  routing with an IBAN in turn 1 is Vertraulich on its first routed turn.
- With no cleared model, the turn is refused with `ROUTING_NO_ELIGIBLE_MODEL` before it is stored and
  before any model call.
- A chat title, compaction or summary call never goes to a model below the chat's level.
- A resumed durable turn keeps its decision; the judge is called once per turn.
- App, group and source minimum levels apply. Capabilities, permissions and usage limits still
  filter.
- A route never selects a model below the level; the default route never moves a chat off its
  model.
- Decisions, usage events, logs and spans hold rule ids and counts at most; usage events hold no
  level.
- The sensitivity pass stays within 25 ms p95 per 100k characters on the CI fixtures.
- At most 2 % false raises on the starter evaluation set.

## Decisions

Daniel decided on 2026-12-21:

1. **Order:** sensitivity first (PR 1 observe, then "Automatisch"), routes and the judge in PR 4.
2. **Manual picks in enforce are blocked by default**; admins can switch `manualSelection` to
   `reroute` or `warn`.
3. **Guardrail masking does not lower the level** in v1. Revisit with pseudonymization.
4. **The judge is a system helper**, cleared for the top level, that may read text of users who
   cannot pick that model, like the guardrail model check.
5. **Users cannot lower a chat's level**; admins can, audited.
6. **"Automatisch" is not preselected** in the general chat; app authors choose it with
   `preferredModel: "auto"`.
7. **A model with id `auto`** makes routing unavailable with an admin error; no rename migration.

Daniel accepted the false-positive ways out on 2026-12-21, with one change: the reviewer of an
approval request sees the user's chat and attached files (section "Review by an admin"). Dedicated
reviewer groups are a later step.
