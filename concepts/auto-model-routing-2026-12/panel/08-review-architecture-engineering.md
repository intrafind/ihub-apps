# Review of the routing README: senior architect and senior engineer

Base: main `945d172d`. Every claim below was checked in the code today. "README" means
`concepts/auto-model-routing-2026-12/README.md`.

## 1. Critique against the code

### 1.1 "One scan, guardrails and routing both read the result" is not true as designed

- `precheckChatMessage` (`guardrails/chatPrecheck.js:150`) first resolves the guardrails that apply
  **for a model id** (`resolve({stage, user, appId, modelId})`) and returns early, without scanning,
  when none apply. It scans with each guardrail's own detector configs (`detectPatterns(text,
  detectors)`, `shared/guardrails/detect.js:143`). It produces per-guardrail results, not one reusable
  set of findings.
- The `LLMClient` backstop memo (`contentGuardrails.js:373`) is keyed by
  `runId|configIdentity|appliedGuardrailIds|overruled|hash`. There is no `runId` in PREPARE, so a
  scan in a prepare step cannot fill it.
- The order makes sharing hard in principle: the guardrails that apply depend on the routed model
  (`appliesTo.models`). Routing depends on the findings. So you scan for routing, route, and then the
  precheck scans with the guardrails of the routed model.

**Change:** say "one detector library; one routing pass plus one pass per applicable guardrail
over the new parts" (the pre-check calls `detectPatterns` once per guardrail). The built-in
patterns cost far less than the 10 ms budget. A shared findings cache keyed by
`(detector config hash, part hash)` inside `detectPatterns` is an optimisation for later, if
profiling shows it is needed. Drop "the guardrail memo is filled at the same time" from the flow.

### 1.2 The high-water mark has a history hole

The README scans only **new** parts and trusts `chat.routing.level` for the history. Three cases
break that:

- Chats that existed before routing was on, or that ran in `off` or `observe`.
- An admin adds a rule (a new word list, "Personalakte").
- Forks and imports.

In each case the history was never scanned under the current policy. Turn 6 then routes to a cloud
model with an IBAN from turn 1 in the history it sends. **Change:** store
`routing: { level, lastModelId, policyRev }` on the chat. When `policyRev` is missing or older than
the current policy, run a one-time scan of the whole sent history (off-thread above
`OFF_THREAD_MIN_CHARS`). This is fail-closed by construction.

### 1.3 Durable jobs prepare twice, and the executor counts the wrong model

A stored chat job runs `prepareTurn` when the turn is posted (`chatTurnJob.js:685`). It runs it
**again** when the job runs (`:1177`, `request.storedQuestion`), and again on every resume.
`checkGuardrails` skips rebuilt turns for this reason; a routing step would not. The judge would run
twice, add its latency twice and could disagree with itself. Also, `runStored` passes
`model: snapshot.modelId` to `executor.submit` (`:883`), and admission counts per-model slots by
that id (`run/jobs/admission.js:667`). With `"auto"` in the snapshot, every routed turn shares one
slot bucket called `auto`, which bypasses each model's `concurrency`.

**Change:** `turnSnapshotOf` stores `routing: { requested, selected, level, routeId }`, and the job
spec's `model` is `selected`. On a rebuild the step **verifies instead of deciding**: is `selected`
still enabled, permitted and cleared for `max(snapshot.level, chat level)`? If yes, use it. If not,
route again without the judge (patterns and default route only), or refuse.

### 1.4 RequestBuilder's silent fallback is a fail-open path

`RequestBuilder.js:645-690`: when the requested model is not in `permittedModels`, it falls back,
without any error, to `preferredModel`, then the default, then the first model. The README's
invariant is asserted in `decideRoute`, but the model that is actually called is chosen here, later,
after a config reload or for a job that waited in the queue. **Change:** when `requestOptions.routing`
is present, RequestBuilder never falls back. It checks `clearance(model) ≥ routing.level` at the
**end** of resolution and fails with `ROUTING_NO_ELIGIBLE_MODEL` if not. That is where the invariant
must live.

Also, an unknown id falls through to the default today (`:550`). So `modelId: "auto"` in a scheduled
task, an MCP call or an `app:` inference call already runs, unrouted, on the default model. Until
routing supports a surface, RequestBuilder must refuse `auto` without a decision, not fall back.

### 1.5 Helper model calls carry the same content and are not covered

These calls all send chat text to an admin-configured helper model, which could be a cloud model:
chat titles (`chatTitles.js:200`, the first exchange), compaction and the context summarizer (the
whole history), `goal-check`, `tool-review`, the scheduled-task memory, and OCR (`ocr/pageRecognition.js:261`,
the page images). A chat raised to Vertraulich keeps feeding its IBAN to the title model.

**Change:** add a clearance guard in `LLMClient`, next to the guardrail backstop. It reads the
level from the run scope, or from an explicit `sensitivityLevel` that helpers pass after reading
the chat. A call to a model below that level is refused (`ROUTING_LEVEL_VIOLATION`, internal), and
helpers degrade: the title is derived from the text, compaction uses the chat's own routed model.
The same guard covers sub-agents and workflow nodes for free. OCR runs before the scan, so the
coverage page must require the OCR model to be cleared for the highest level that is not blocked.

### 1.6 Agent procedures, @mention workflows and integration scopes

- `handOffToWorkflow` passes `draft.settings.modelId` as `_modelOverride`.
  `BaseNodeExecutor.resolveModel:405` lets a node's own `config.modelId` win over the override, and
  it has no `permissions.models` check. A procedure app with "Automatisch" therefore sends
  Vertraulich content to whatever model its nodes pin. The routing step should write the concrete id
  into `draft.settings.modelId` and keep `requested: 'auto'` aside. The `LLMClient` guard (1.5) then
  catches the node models. Without the guard, phase 1 must refuse routed turns on apps that have a
  procedure.
- `resolveVariablesAndScopes` runs **before** `buildConversation`. It validates integration scopes
  against `settings.modelId || preferredModel` (`chatTurnStart.js:862-891`). iAssistant's
  `appliesTo` depends on `model.provider === 'iassistant-conversation'`. **Change:** models of that
  provider, and any provider whose scopes depend on the model, are always `autoSelectable: false`.
  The policy compiler enforces this; it is not left to the admin.

### 1.7 Reserved ids and the breaking-change rule

`MODEL_ID_PATTERN` (`shared/validationPatterns.js:22`) is `^[a-z0-9._-]+$`, so `auto:*` can never
be a model id. Only the literal `auto` matters. `createSchemaValidator` (`utils/resourceLoader.js:283`)
only **warns** when validation fails and keeps the item, so "the schema rejects `auto`" does nothing
at load. "Leaves that model disabled" changes an existing installation silently on upgrade, and
CLAUDE.md requires asking first. **Change:** never touch the model. If a model `auto` exists,
routing is unavailable: the admin sees a config error ("rename the model auto"), and requests for
`auto` keep reaching that model as they do today. The admin model save rejects new `auto` ids.

### 1.8 Allowed models, the selector and `/api/models`

- `filterModelsForApp` treats `allowedModels: ["auto"]` as "only the model called auto". The result
  is zero real candidates and `noCompatibleModels`. Router ids must be split out of `allowedModels`
  before filtering: router ids = which routers are offered; model ids = candidates. If there are no
  model ids, the app imposes no candidate limit. The same applies to the client copies
  (`ModelSelector.jsx:44`, `client/src/utils/modelFiltering.js`).
- Putting router entries into every `GET /api/models` response repeats the leak the architect
  rejected for `models.json`. About 26 client modules read that list: admin pickers, workflow
  editors, the upload capability checks, the context meter. **Change:** add router entries only with
  `?include=routers`; only the chat selector asks. Each entry carries server-computed capabilities
  (the union over its candidates that the user may use), so `useFileUploadHandler` and the thinking
  toggles keep working. The ETag must include the routing policy's etag.
- `useAppSettings.js:252-256` and `:304-307` drop a saved model id that is not in the filtered list.
  `auto` needs the router list in that check.

### 1.9 Error codes, events, storage and telemetry

- The codes in `shared/apiErrors.js` are UPPER_SNAKE: `ROUTING_NO_ELIGIBLE_MODEL` (409),
  `ROUTING_MANUAL_BLOCKED` (403), `ROUTING_UNAVAILABLE` (503). The README's camelCase names are wrong.
  409 is defensible under `docs/api-guidelines.md` ("state conflict": the chat's level against the
  fleet). "The cleared model is down" should be 503 with `Retry-After`, not a variant of 409.
  Prepare steps already use `refused(status, message, {code, details})`. Keep that.
- `runStartedData` is a plain `z.object` (`sseV2.js:89`), so unknown keys are stripped. `routing`
  must be added to the schema, to `runReducer` (`:93`) and to its contract test.
- **Do not** put the decision inside `provenance`. It is a versioned external format
  (`intrafind-provenance/1.0`, `provenance/records.js:23`). Store `routing` as a sibling field on the
  assistant message. The chat's `modelId` keeps `auto` (`chatMaterializer.js:434`).
- Raise the chat level in `settleUserTurn`, under the chat lock, as a monotonic merge
  (`max(rank)`) in `ChatRepository`, not at the end of the run. A stopped or failed run has still
  sent the content. Claims make concurrent turns in one chat rare, but supersede and queued
  leftovers interleave prepare and commit. The merge makes the order not matter.
- Metric labels must be namespaced and listed in `ALLOWED_METRIC_LABELS` (`metrics.js:47`):
  `ihub.routing.outcome`, `ihub.routing.level_rank`, `ihub.routing.route_source`,
  `ihub.routing.mode`, each mapped through `inSet`. `gen_ai.request.model` is already allowed, so
  "decisions by model" needs no new label.

### 1.10 Observe mode and steering

- **Observe is ambiguous.** If "Automatisch" is listed in observe, what does the user get? Define
  it like this: observe does **not** list routers. It evaluates **every** turn of the apps in scope
  as a shadow, and records what `enforce` would do with the user's actual model (`would_pass`,
  `would_reroute`, `would_refuse`). Those are the numbers the works council needs. Observe never
  calls the judge, never writes the chat, and is fail-soft: a detector error is counted, and the
  turn goes on.
- **Steering refusal is feasible.** `sendSteer` answers an HTTP request (202), so it can scan
  before it enqueues and answer 409. Today steers get no precheck; only the backstop sees them
  (`lastUserIsSteer`). The scan must run on the route that receives the steer, before
  `steer_relayed` hands it to another worker.
- **Judge in PREPARE** delays the response before the stream opens. State the 800 ms as user-visible
  time to first byte.
- Compare mode: keep it out (agreed).

## 2. Scope: Slice 1 is not one PR

As written, Slice 1 holds about 15 pieces: config and schema, model fields, reserved ids,
`decideRoute`, `routeTurn`, the scan, rules and floors, chat level, stickiness, routes, the prepare
step, RequestBuilder for four entry points, `run/started`, storage, errors, telemetry, and two modes.
That is 2,500+ LOC, and nothing in it is usable without the client, because the selector drops
`auto` on reload. It cannot be reviewed as one PR.

**Proposed first PR: "Sensitivity in observe".** It works on the server only, end to end, and is
safe with `mode: "off"`.

- `server/defaults/config/modelRouting.json` (`mode: "off"`) and
  `server/validators/modelRoutingConfigSchema.js` (the subset `mode: off|observe`, `levels`,
  `unsure`, `levelRules`, `floors.apps|groups`). A `configCache` loader where a missing file means
  off, and a bad file keeps the last good copy, else off (`emptyOnError`, as for guardrails).
- `modelConfigSchema.js`: an optional `dataHandling: { maxSensitivity, approvedBy, approvedAt,
  reference }`, added to `knownModelKeys`. No `auto` yet, since nothing exposes it.
- `shared/routing/levels.js` (rank, compare). `server/services/routing/sensitivity.js` (rules to
  detector configs, `detectPatterns`, level, content-free `levelSources`).
  `server/services/routing/decide.js` (the pure level and eligibility part only: clearance, enabled,
  capabilities).
- A prepare step `assessSensitivity` between `buildConversation` and `checkGuardrails`. It runs only
  in `observe`, never refuses, skips rebuilt turns, and catches every error.
- `recordRoutingAssessment` in `metrics.js` (`ihub.routing.assessments {ihub.routing.mode,
  ihub.routing.outcome, ihub.routing.level_rank, gen_ai.request.model}`, plus a duration histogram).
  A span `assess_sensitivity`. An entry in `docs/telemetry.md`.
- Tests: an IBAN with a valid and a wrong checksum, `minCount`, a keyword rule that is off, a
  property test that `decide` never returns an eligible model below the level, `off` runs no scan
  (spy), `observe` leaves the model unchanged and records one metric, a detector that throws does not
  stop the turn, the loader fallback, the metric labels and the privacy of span attributes. One line
  in the PR: "nothing visible".

Size: about 700 LOC plus tests. The admins get real observe numbers weeks before routing ships.

**PR 2:** `route` for `auto` in the chat only. This covers the snapshot and verify-on-rebuild work,
the chat level with `policyRev` and the history rescan, the RequestBuilder no-fallback guard, the
`LLMClient` clearance guard, `?include=routers`, the minimal client (selector, chip from
`run/started.routing`, keeping `auto`), the error codes and a walkthrough. **PR 3:** routes and
stickiness. **PR 4:** the admin page.

## 3. Premortem (December 2027, it failed for technical reasons)

1. **"The IBAN went to the cloud through the title."** A DPO audit finds Vertraulich content in the
   prompts of the cloud title and compaction models. Likelihood: high, if 1.5 is not done. Early
   signal: `purpose: chat-title` calls on uncleared models for chats with a level above Öffentlich.
   Prevent it with the `LLMClient` clearance guard, and with a test for each helper purpose.
2. **"Old chats leaked after we switched on."** Chats from before routing carried history that was
   never scanned. Likelihood: high. Early signal: routed turns where `chat.routing.policyRev` is
   missing. Prevent it with `policyRev` and a one-time history rescan (1.2).
3. **"Routing doubled the latency and broke queue limits."** Double prepare plus the judge, and
   every routed job counted under `auto`. Likelihood: medium. Early signal: `route_model` spans per
   run > 1, and admission slots with model `auto`. Prevent it with the snapshot decision,
   verify-on-rebuild, and `model: selected` in the job spec (1.3).
4. **"Everything ends up on the frontier model."** Escalate-only stickiness plus a broad pattern
   (```` ``` ````) moves every long chat up a tier for good. The cost savings never come. Likelihood:
   medium-high. Early signal: tier distribution by turn number. Prevent it: stickiness holds within a
   route; a route change may go down when the provider has no prompt cache, or after N turns. Measure
   this in observe first.
5. **"Raise-only made chats useless."** One aggressive rule raised thousands of chats to Streng
   vertraulich, and the only cleared model was slow. Removing the rule fixed nothing. Likelihood:
   medium. Early signal: share of chats above Intern after a policy change, and user override rate.
   Prevent it: decisions record the rule ids; the admin can re-evaluate levels that were raised only
   by a rule since removed (audited); replay before saving (phase 2) moves into PR 4.
6. **"The fallback picked an uncleared model."** A model was disabled between prepare and build, and
   RequestBuilder silently used the default. Likelihood: medium. Early signal: none, because it is
   silent; that is the point. Prevent it with the no-fallback guard and the final clearance
   assertion (1.4).
7. **"Admins could not keep the list of virtual models apart."** Router entries in `/api/models`
   broke workflow pickers and usage reports, and filters keyed on capabilities hid "Automatisch".
   Likelihood: medium. Prevent it with `?include=routers` and server-computed capabilities (1.8).

## 4. Top 5 must-change items

**Senior architect**

1. Enforce clearance where the model is called: a no-fallback rule plus a final assertion in
   `RequestBuilder`, and a run-scoped clearance guard in `LLMClient` that also covers helper calls,
   workflow nodes and sub-agents. `decideRoute`'s assertion alone protects nothing.
2. Close the history hole: `policyRev` on the chat level, and a full-history rescan when it is
   missing or stale.
3. Make durable turns deterministic: put the decision in the turn snapshot, verify it on rebuild
   instead of deciding again, and use the selected model as the job's admission model.
4. Define observe as a shadow evaluation of real turns, with no router listed, no judge and no chat
   writes, and ship it first.
5. Keep routers out of the default `/api/models` (`?include=routers`, server-computed capabilities),
   split router ids out of `allowedModels`, and keep the decision out of `provenance`.

**Senior engineer**

1. Split Slice 1. PR 1 is "Sensitivity in observe" (section 2). Routing for `auto` comes in PR 2,
   with the client.
2. Drop the "one scan" claim and the guardrail-memo coupling. Accept two pattern passes, and
   measure them.
3. Reserved id: never disable a model. A model `auto` makes routing unavailable, with an admin
   error. Only the literal `auto` matters; the id pattern already forbids `auto:*`.
4. Fix the contracts: UPPER_SNAKE codes in `apiErrors.js`, 503 with `Retry-After` for "cleared model
   down", `routing` in the `runStartedData` schema and reducer, namespaced metric labels in
   `ALLOWED_METRIC_LABELS`, the level raised by a monotonic merge in `settleUserTurn`.
5. Close the side doors in phase 1: RequestBuilder refuses `auto` without a decision (it falls back
   today). Write the routed id into `draft.settings.modelId` before `handOffToWorkflow`. Make the
   `iassistant-conversation` provider never auto-selectable. Scan steers on the receiving route.
