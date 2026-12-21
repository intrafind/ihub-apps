# Model routing — senior engineer: current code map and slice plan

Base: origin/main `945d172d` (2026-12-20). Every reference below was re-read today; the
Oct-2026 concept's line numbers are stale (e.g. resolver `:360-528` → now `:463-708`; filters
`:260-315` → `:400-450`; `openaiProxy.js:388-405` → `:392-440`; `BaseNodeExecutor:371-421` →
`:398-424`).

## 1. Where the model is resolved today

### One choke point for every app run: `RequestBuilder.prepareChatRequest`
`server/services/chat/RequestBuilder.js:463` (the method), wrapped by `ChatService.prepareChatRequest`
(`server/services/chat/ChatService.js:107-120`).

- `:551-567` explicit `modelId`: case-normalised, then a hard `modelAccessDeniedForUser` if outside
  `permissions.models`. An unknown id (today: `"auto"`) silently falls through to fallback.
- `:570` `filterModelsForApp` (`:400-421`: chat type, `allowedModels`, tool support, `settings.model.filter`).
- `:575` `filterModelsForUser` (`:434-438`, `permissions.models` via `filterResourcesByPermissions`).
- `:588-618` empty-list errors `noModelsAvailable | noCompatibleModels | noModelsForUser`.
- `:620-698` fallback chain requested → `preferredModel` → permitted default → global default → first.
- **Insertion point: between `:618` and `:620`.** `permittedModels` is final there and nothing
  model-dependent has run yet. Everything after `:700` depends on `model`: skills budget
  (`:735`, `contextWindow`), history file budget (`:765`), `processMessageTemplates` (`:777`,
  which loads sources and the knowledge planner by model id), `resolveMaxOutputTokens` (`:822`),
  API key check (`:832`), tools/tool search (`:851-875`), native web search (`:880`), voice,
  image config, `llmOptions`.

Callers (all reach `prepareChatRequest`, so `auto` there covers them):

| Entry point | Path to the builder |
|---|---|
| Interactive chat | `routes/chat/sessionRoutes.js:114` (`modelId: req.body.modelId`) → `chatTurnStart.prepareTurn` (`services/chat/chatTurnStart.js:1586`) → `preparedTurnOf` (`:1486-1495`, `requestOptions.modelId`) → `buildModelRequest` (`:1864`) → `assembleTurn` (`:1885`, `services/run/assemble/fromApp.js:79-81`) |
| Inference API, `app:<id>[/<model>]` | `routes/openaiProxy.js:884` and `routes/inference/responses.js:547` → `services/inference/appTurn.js:130,163` (`modelId: target.modelId`) |
| MCP / A2A app invocation | `services/mcp/appInvoker.js:219-243` → `RunService.run` → `_runApp` (`services/run/RunService.js:657,677` `assembleFromApp`, `fromApp.js:39-61`) |
| Scheduled tasks | `services/scheduler/tasks/taskExecution.js:561-568` (`modelId: task.modelId`) |
| Workflow Agent step | `services/run/assemble/fromStep.js:271-288` (step model becomes `preferredModel`, `:152`) via `RunService.js:974` |
| Sub-agent (`delegate`) | `services/delegation/childRun.js:738` takes `currentRunScope().modelId` (the parent's *resolved* id, set in `ChatHost.js:757`) → `RunService.spawnChild` (`:1215,1260`) → `fromBrief.js:201` |

Sub-agents inherit the parent's routed model automatically — good, nothing to do in slice 1.

### Paths that do NOT go through the builder
- **Inference API, plain model**: `routes/openaiProxy.js:392-440` (`llmClient.findModel` `:424`,
  `isModelPermitted` `:434`), and `routes/inference/responses.js:173,282`
  (`resolveInferenceTarget`, `services/inference/modelIdentifier.js:33-42`, `APP_MODEL_PREFIX`).
  `GET /inference/v1/models` lists at `openaiProxy.js:219-236`. `model: "auto"` needs its own
  branch here (no app → candidates = all permitted chat models).
- **Workflows/agents**: `BaseNodeExecutor.resolveModel`
  (`services/workflow/executors/BaseNodeExecutor.js:398-424`), used by Prompt/QueryPlan/QuoteValidator/
  Verifier executors. Still **no `permissions.models` check** (pre-existing gap from #2900 still open).
  A `_modelOverride` of `"auto"` silently misses `byId` and falls to the workflow default.
- **Helper LLM calls**: `LLMClient.resolveModel` (`services/loop/LLMClient.js:659-680`) +
  `LLMClient.complete` (`:1526`). Template to copy for a routing judge:
  `chatTitles.resolveTitleModel` (`services/chat/chatTitles.js:141-153`: configured id, text-capable,
  `canUserAccessResource`, no other fallback) and the call at `:200-210`
  (`retries: 0`, `timeoutMs`, `thinkingEnabled: false`, `telemetry: { autoRun: false, kind: 'utility', purpose: 'chat-title' }`).
  Same pattern in `toolApprovalReview.resolveReviewModel` (`services/tools/toolApprovalReview.js:257-266`).
  Config readers: `chatPersistence.js:242-264` (`chats.titles.modelId`, `chats.compaction.modelId`),
  schema `validators/platformConfigSchema.js:643-690`.

## 2. Pieces to reuse

**Detectors (guardrails).**
- Pattern engine: `shared/guardrails/detect.js:143` `detectPatterns(text, detectors)`, kinds
  `shared/guardrails/kinds.js:16-24` (`email, phone, iban, creditCard, deTaxId, providerKey,
  privateKey`), validators `shared/guardrails/patterns.js:40` (IBAN mod-97), `:57` (Luhn).
- Chain: `services/guardrails/GuardrailChain.js:65` `checkText({stage, parts, user, appId, modelId})`
  — pure, returns kinds/offsets, never text. `runChain.js:105`. Off-thread for big inputs:
  `checkPool.js:31,145` (`OFF_THREAD_MIN_CHARS` 256 KiB, `runChainOffThread`).
- Parts: `messageParts.js:93` `partsFromMessages` (userMessage/attachments/history/systemPrompt).
- Applicability: `guardrailConfig.js:85` `appliesTo(guardrail, {groups, appId, modelId})`.
- Entity model (ONNX NER) `detectors/entities/entityPool.js:120` `detectEntities` and NER HTTP
  `nerService.js:90` `detectWithService` exist but are **only wired into evaluation**
  (`evaluation/entityAdapter.js`), not the live chain. Usable later, not in slice 1.
- Pre-check 428/403 flow: `chatPrecheck.js:150` `precheckChatMessage`, called at
  `chatTurnStart.js:1153-1165`; confirmation tokens `confirmationToken.js`; LLM-call backstop
  `contentGuardrails.js:274,683` invoked from `LLMClient` (`:78-81,608`).

**Recommendation:** the router should not invent a parallel detector config. A route/clearance
rule should reference *finding kinds* (and guardrail ids), and the router runs `checkText` with an
`exhaustive` pass over the routing parts. A "sensitivity level" is then a mapping kind → level in
`modelRouting.json`.

**Model schema**: `validators/modelConfigSchema.js` — `baseModelConfigSchema` is `.strict()` (`:424`),
so new fields (`routing: { description, tier, clearance }`) must be added there (and to
`knownModelKeys`). Existing capability fields: `contextWindow :313`, `maxOutputTokens :324`,
`supportsTools :344`, `supportsVision/Images/Audio/StructuredOutput :381-384`,
`supportsImageGeneration :410`, `modelType :310`, `hint :417`, `enabled :375`, `concurrency :345`.
Cross-field checks live in the `superRefine` at `:441`. No hosting/cost/tier field exists.

**Load balancing / queue**: no endpoint pool in code (the 2026-11-15 concept is not implemented);
throttling is `server/requestThrottler.js` (`recordLlmQueued` `:225,263`) with per-model
`concurrency`. A router could later read queue depth as a tie-breaker; not in slice 1.

**Telemetry**: spans `server/telemetry/spans.js:349` `startSpan` / `:388` `withSpan`,
`errorTypeOf :126`; metrics only via `telemetry/metrics.js` `recordX()` with
`ALLOWED_METRIC_LABELS` (`:47`); guardrail precedent `recordGuardrailCheck :2851`. Need e.g.
`recordModelRouting({ mode, outcome, judge })` (labels closed: `outcome ∈ routed|sticky|fallback|blocked`).
Routing judge calls via `LLMClient.complete` are already instrumented.

**Run events / UI**:
- `run/started` schema already has `model` (`services/loop/contracts/sseV2.js:89-94`), emitted by
  `ChatHost._announce` (`services/run/hosts/ChatHost.js:1247-1252`). `shared/run/runReducer.js:93`
  keeps `model` in RunState. Cheapest: add an optional `routing` object to `runStartedData`
  (`{ mode:'auto', routeId, reason: <closed code>, sticky }`) — server decides, client renders.
- Per-answer model already persists as provenance (`provenance.model.id`,
  `services/provenance/records.js:201`, rendered in `client/src/features/chat/components/ProvenanceInfo.jsx:90-92`).
  The chat document has a single `modelId` (`chatMaterializer.js:413,434`; `ChatRepository.js:532,1561-1598`).
  Store the routing decision next to provenance on the answer, and the last routed model on the
  chat (`routing: { lastModelId, highWater }`) for stickiness.
- Answer chip data: `client/src/features/chat/components/answerBasisModel.js` (has a `model` kind).

**Client**: `ModelSelector.jsx:43-63` (its own app filter copy), hides itself at `:113-118`
(≤1 model or disallowed). `client/src/utils/modelFiltering.js:57-74` `pickInitialModelForApp`.
`useAppSettings.js:254-257` and `:305-306` **drop any saved/chat model id not in the model list** —
`"auto"` would be reset on reload unless special-cased. `AppChat.jsx:743,803,3487,3692` and
`ChatInput.jsx:409-511` look up `models.find(m => m.id === selectedModel)` for context meter,
upload capabilities (`useFileUploadHandler.js:98-117` `modelInputCapabilities`), thinking toggles.

## 3. Traps

1. **Model used before `prepareChatRequest`.** `chatTurnStart.js:861-891` passes
   `settings.modelId || preferredModel` to `resolveChatScopes`/`resolveChatSearches`
   (`services/integrations/scopes/index.js:113-131` `applicableScopeProviders({app, model})`), and
   `:1153-1162` passes it to the guardrail pre-check (which uses it for `appliesTo.models`).
   With `"auto"` the lookup yields `undefined`. Fix: a helper `provisionalModelOf(settings, app)`
   returning the app default for these, and exclude scope-bearing providers (iAssistant) from auto.
   The LLMClient backstop re-checks with the real model, so the guardrail side stays safe.
2. **Agent procedures / @mention workflows** get `draft.settings.modelId` raw
   (`chatTurnStart.js:1342,1364`) → `_modelOverride:"auto"` → workflow default. Acceptable for
   slice 1 but say so; must not crash.
3. **Model fixed per loop.** `AgentLoop.js:366` (`request.model` required); tool results cannot
   switch models. Routing is per turn, never per step. Tool output bringing sensitive data needs
   the later `postTool` seam (`services/loop/seams/`).
4. **Context-window filter needs a size before a model exists.** Use
   `estimateTranscriptTokens` (`services/loop/contextTracker.js:93`) + `estimateFileTokens`
   (`shared/historyFileBudget.js:54`) on the raw messages; skills/sources/tools are added later
   and are budgeted against the chosen model anyway. Leave headroom (e.g. require
   `estimate + maxOutputTokens < 0.8·contextWindow`).
5. **Sources load after model resolution** (`processMessageTemplates` → `PromptService.js:418-442`,
   knowledge planner by model id `:241-263`). Phase 1 can only use declared source metadata.
6. **Prompt caching / provider switch.** `promptCaching` is per model (`modelConfigSchema.js:378`);
   every switch loses the cache and re-bills history. Stickiness must be the default; only
   escalate, never ping-pong down within a chat. Also thinking signatures / provider-specific
   message parts in history must survive a provider change (check adapters on switch).
7. **Durable turn jobs.** The snapshot stores the *requested* id (`chatTurnJob.js:187,265,800,883`)
   before routing. A resumed job re-runs `prepareTurn` (`:1177`) → re-routes; with an LLM judge
   that is nondeterministic. Persist the decision (routed model id) on the run spec
   (`chatTurnStart.js:1907` `turnRunSpec`) or the chat's `routing.lastModelId` and reuse it on resume.
8. **Chat `modelId` overwrite.** `settleUserTurn` writes `modelId` to the chat (`chatMaterializer.js:434`).
   It must keep `"auto"` (the user's choice) — the routed id goes to a separate field, or the
   selector flips to the routed model on reload and auto is lost.
9. **Compare mode** (`AppChat.jsx:492-500`, `CompareModeView`): each panel sends its own
   `modelId`. Disallow `"auto"` as a compare panel in slice 1 (or render the routed model in the header).
10. **Reserved id.** No model is called `auto` today, but nothing forbids it: add a schema refine
    rejecting `id === 'auto'` (and migration check), and in `/inference/v1/models`.
11. **Permissions.** Routing must run on `permittedModels` only; the judge's own model must pass
    `canUserAccessResource` like titles do — or be declared a system helper (decision needed: a
    user who may not use model X still gets X classifying their text).
12. **Retries/failover.** `llmRetry.js` retries the same model; there is no model failover. Don't
    add it in slice 1; `outcome:'fallback'` only means "judge failed → default rule".
13. **Cluster.** Config is per-worker via `configCache` (`configCache.js:209` pattern for
    `config/guardrails.json`); a new `config/modelRouting.json` follows that registration and
    hot-reloads per worker. Judge decisions must not be cached in process memory across turns
    (store on the chat instead) or workers disagree.
14. **Steering/follow-ups.** Steered messages join the running loop (`chatSteering.js`) with the
    already-chosen model; a leftover becomes the next turn and routes then. Fine, but the high-water
    mark must include steered text.
15. **Unattended runs** (scheduled, MCP, A2A, inference) cannot answer a warn: map to block or
    route-silently, like guardrails' `unattended` action.
16. **Capabilities from the turn, not just the app.** Attachments with images → vision; enabled
    tools/websearch → `supportsTools`; `outputFormat:'json'`/schema → structured output;
    thinking requested → thinking. `filterModelsForApp` only covers app-level needs.

## 4. Smallest end-to-end slice

Goal: `modelId: "auto"` in chat, inference `app:` and scheduled tasks; hard filters
(permitted + turn capabilities + context estimate); choose by admin route descriptions with an LLM
judge, else tier default; sticky per chat; `run/started.routing` shown as a badge. No sensitivity
levels yet beyond "route may require kinds absent/present" — sensitivity clearance is slice 2 but
the data model is laid now.

New server modules (`server/services/routing/`):
- `modelRouter.js` — `routeModel({ candidates, messages, app, user, turnNeeds, chatRouting, config })`
  → `{ modelId, routeId, reason, sticky, judge }`. Pure apart from the injected judge.
- `turnNeeds.js` — capabilities + token estimate from messages/options.
- `routeJudge.js` — `LLMClient.complete` with the routing model (resolve like `resolveTitleModel`),
  JSON output `{routeId}`, `retries:0`, ~3 s timeout, only route ids + descriptions + last user
  message (truncated) sent; on any error → default route.
- `routingConfig.js` — reads `config/modelRouting.json` (`enabled`, `judgeModelId`, `routes:[{id,
  description, modelIds|tier}]`, `defaultRoute`, `stickiness`).

Touch:
- `RequestBuilder.js:551-620` — accept `AUTO_MODEL_ID`, call the router on `permittedModels`, set
  `requestedModelId`; return `routing` in `data`.
- `validators/modelConfigSchema.js` — optional `routing: { description, tier }`; refine reserving `auto`.
- `configCache.js` — register `config/modelRouting.json` + `server/defaults/config/modelRouting.json`
  (new file: no migration needed per CLAUDE.md).
- `chatTurnStart.js:861-891,1153-1162` — provisional model for scopes/precheck.
- `ChatHost.js:1247` + `sseV2.js:89` — `routing` on `run/started`; store on answer and chat.
- `chatMaterializer.js` — keep `"auto"` as chat `modelId`; add `routing.lastModelId`.
- `routes/openaiProxy.js:392-440` and `routes/inference/responses.js` — `model:"auto"` on plain path
  (can be slice 1b).
- `telemetry/metrics.js` — `recordModelRouting`; span `route_model` around the judge.
- `shared/apiErrors.js` — `routingNoEligibleModel`.
- Client: `ModelSelector.jsx` ("Automatic" entry, shown when the app/platform allows it),
  `useAppSettings.js:254,305` (keep `auto`), `modelFiltering.js`, `ChatInput.jsx`/`useFileUploadHandler.js`
  (treat auto as the union/most-capable permitted candidate for upload & context meter), a badge
  from `run/started.routing` in the message header; i18n en/de.
- Admin: routing section in Admin → Models (route list + descriptions + judge model); dry-run later.

Tests: unit for `modelRouter` (filters, stickiness, judge failure → default, never outside
permitted), `turnNeeds`, schema reservation; `RequestBuilder` integration (auto with/without config,
`routingNoEligibleModel`); SSE contract test for `run/started.routing`; telemetry label/privacy test
(no text on spans); client known-routes unaffected; one walkthrough journey (pick Automatic, see badge).

Size: server ~900-1200 LOC + ~700 LOC tests; client ~400 LOC + tests; admin UI ~400 LOC. About
2 PRs (server+API, then client/admin), 5-8 engineer-days. Sensitivity clearance + high-water mark +
manual guard is a further ~1 week on top of this slice (it reuses `checkText`).
