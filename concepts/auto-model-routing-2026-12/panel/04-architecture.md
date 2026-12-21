# Automatic model routing — architecture (senior architect)

Inputs read: issue #2900, `concepts/2026-10-20 Automatic Model Selection.md`, the guardrails concept
(README + engineering) **and the code that already shipped from it** (`server/services/guardrails/`,
`shared/guardrails/{patterns,detect,kinds,normalize}.js`, the `checkGuardrails` prepare step), the
load-balancing, queue and target-model concepts, `chatTurnStart.js`, `RequestBuilder.js`,
`openaiProxy.js`, `BaseNodeExecutor.resolveModel`, `run/assemble/*`. Code refs are on main `945d172d`.

## 0. What changed since the 2026-10-20 concept

Three facts reshape the October design:

1. **The detectors exist now.** `shared/guardrails/detect.js` has the validated patterns (IBAN
   mod-97, Luhn, German tax ID, secrets), `kinds.js` the closed kind list, `normalize.js` the NFKC
   pass, and there is an entity worker pool for names/addresses. The router must not grow a second
   `server/services/routing/detectors/patterns/` pack. It consumes the same findings.
2. **The chat has a prepare phase with refusals before commit.** `PREPARE_STEPS`
   (`chatTurnStart.js:1459`) already refuses a turn with an HTTP error before anything is stored
   (`checkGuardrails`, 403/428). The October concept put the router inside
   `RequestBuilder.prepareChatRequest`, which for the chat runs in `buildModelRequest` — a RUN step
   *after* `commitTurn` (`:2176`). A "no eligible model" there is a failed run with a stored question,
   not a clean refusal. The router's chat entry point must move into PREPARE.
3. **`checkGuardrails` guesses the model** (`settings.modelId || preferredModel || default`,
   `:1158`). Guardrails have `appliesTo.models`. With routing, the guess is wrong for `auto`. So
   routing must run **before** guardrails, and guardrails must evaluate against the routed model.

The Open WebUI trigger adds a second, independent axis: *topic/quality routing* by admin-written
route descriptions judged by a small LLM. Sensitivity routing (hard, deterministic, raise-only) and
topic routing (soft, LLM-judged, best effort) must stay architecturally separate: the judge picks a
*preference*, never eligibility.

## 1. Where the router lives

### Module boundaries

```
shared/routing/levels.js          level ranking, clearance compare (client + server)
shared/routing/decision.js        decision schema, outcome + reason codes (closed sets)
server/services/routing/
  decide.js                       PURE: decideRoute(input) -> Decision. No I/O, no config reads, no clock.
  policy.js                       compile modelRouting.json + models + groups into a Policy (memo by etags)
  contentScan.js                  one scan per turn: runs shared/guardrails detectors, memo by content hash
  judge.js                        topic judge: LLMClient.complete, purpose 'routing', timeout, cache
  routeTurn.js                    the shell: gather inputs -> scan -> judge -> decide -> record
  record.js                       persist decision (message, chat mark), usage, audit, metrics
  failover.js                     next candidate from a decision after a pre-first-token failure
```

`decideRoute` is the heart and the thing we property-test. Its input is a plain object:

```js
{
  policy,                // compiled levels, floors, manualSelection, routers
  requested,             // 'auto' | 'auto:<routerId>' | '<modelId>'
  candidates,            // models after app filter + permissions.models (today's two filters)
  findings,              // [{ kind, count, part }] from contentScan — never text
  floors,                // { app, groups[], sources[], tools[], user } level ids
  chatMark,              // stored high-water level of the chat, or null
  judgeVerdict,          // { routeId, status: ok|timeout|error|skipped|cached } or null
  sticky,                // { modelId } of the previous turn, or null
  required,              // { capabilities[], estimatedInputTokens }
  health                 // { [modelId]: 'up'|'down', pressure: green|yellow|orange|red } snapshot
}
```

Output: `Decision` (section 3). Because it is pure, the admin simulator, the chat, the inference
API and workflows run the identical function; the simulator is just `routeTurn` with a fake
recorder. The invariant `rank(selected.maxSensitivity) >= rank(decision.level)` is asserted in
`decideRoute` itself (throw, not just test), so no caller can bypass it.

### Integration points

There are five model-resolution sites today; each calls `routeTurn` instead of growing its own
logic. Recommendation: first extract the shared candidate step (`filterModelsForApp` +
`filterModelsForUser`, `RequestBuilder.js:400-449`) into `server/services/models/candidates.js`
so every site uses it — this also closes the `permissions.models` gap in `BaseNodeExecutor`.

| Surface | Hook | Notes |
| --- | --- | --- |
| Chat (both chat routes) | **New PREPARE step `routeModel`** after `buildConversation`, before `checkGuardrails` | Refusal is a clean HTTP error before commit. Writes `draft.routing` and the concrete `draft.settings.modelId`. `checkGuardrails` uses `draft.routing.selected` instead of its guess. |
| `RequestBuilder.prepareChatRequest` (app: inference, MCP, A2A, scheduled tasks) | When `modelId` is `auto*` and no `routing` was passed in, call `routeTurn`; else trust the precomputed decision and only re-validate it against today's filters | The chat passes its decision through `turn.requestOptions.routing`; RequestBuilder never routes twice. |
| OpenAI-compatible `/v1` plain model | `model: "auto"` / `auto:<id>` → `routeTurn` with candidates = models the principal may use | No app, so no app floor; group floors and content floors apply. Response echoes the concrete model plus `x-ihub-routed-model` header. |
| Workflows / agents (`BaseNodeExecutor.resolveModel`, `run/assemble/fromAgent.js`) | Phase 3. A node or agent with `modelId: "auto*"` routes once per node run | Sub-agents inherit the parent run's level as a floor; they may route their own model. |
| Agent loop | **Not** a hook. The model stays fixed for a run (`AgentLoop.js`). | Only failover (pre-first-token) may change it, as a new decision with `cause: failover`. |

Routing is **per turn, not per loop step.** Switching models mid-loop loses provider state
(thought signatures, `previous_response_id`, prefix cache) and makes evidence hard to read.

### Order relative to guardrails: one scan, two consumers

```
buildConversation
  -> contentScan   (once; detectors = union of what the router policy and the applicable
                    guardrails need; memo by content hash; off-thread above OFF_THREAD_MIN_CHARS
                    via the existing checkPool)
  -> routeModel    (decideRoute on findings; judge in between)
  -> checkGuardrails (verdicts for the ROUTED model, reusing the scan's findings)
  -> commit
```

- The guardrail chain already memoizes by content hash (`params.guardrailState`). `contentScan`
  produces the same memo object, so the precheck and `LLMClient`'s backstop find the work done.
  That is the "one scan, not two".
- Scope difference: guardrails scan `userMessage` + `attachments`; the router logically needs the
  whole payload. The **high-water mark** reconciles this: history was already scanned when it was
  new and its level is in `chat.sensitivity`, so the router also scans only new parts. System
  prompt and sources are covered by floors (declared classification), not content scans, in
  phase 1.
- The router maps **kinds → levels** in its own policy (`levelRules: [{ kind: 'iban', level:
  'confidential', minCount: 1 }]`). Guardrails map kinds → actions. Same findings, separate
  policy owners. A guardrail being `enabled: false` does not disable the router's use of a
  detector.
- Entity model (names/addresses, ~1.5 s budget): used by the router only if a level rule names an
  entity kind. Default rules use patterns and keywords only, to keep the < 10 ms p95 budget.

## 2. Config model

### Recommendation: policy file + virtual models projected from it

Two options:

- **A. "Auto" as an entry in `models.json`** (Open WebUI style). Rejected as storage: a model entry
  is assumed to be a real endpoint by ~every consumer (throttle ids, `LLMClient`, evidence
  `modelSnapshot`, usage, admin model lifecycle, auto-discovery, the queue's pressure, load
  balancing endpoints). A virtual entry leaks into all of them and needs `if (kind === 'router')`
  guards forever.
- **B. Separate `contents/config/modelRouting.json`** (concept). Chosen as storage. But the *user
  surface* is Open WebUI's: each router appears as a selectable entry in `GET /api/models` and
  `/v1/models` with `kind: "router"`, projected at read time.

Router ids live in a reserved namespace: `auto` (the default router) and `auto:<routerId>`, the
same shape as `app:<appId>`. `modelConfigSchema` rejects `id: "auto"` and `auto:*`.

```json
{
  "version": 1,
  "enabled": false,
  "levels": [{ "id": "public", "name": {"en": "Public", "de": "Öffentlich"} }, "..."],
  "baselineLevel": "public",
  "unreadableContentLevel": "internal",
  "levelRules": [
    { "kind": "iban", "level": "confidential" },
    { "kind": "email", "level": "confidential", "minCount": 5 },
    { "keywords": ["streng vertraulich", "Personalakte"], "level": "strictly-confidential" }
  ],
  "floors": { "apps": {"hr-assistant": "confidential"}, "groups": {"hr": "confidential"} },
  "manualSelection": "block",
  "allowUserRaise": true,
  "routers": [
    {
      "id": "default",
      "name": { "en": "Automatic", "de": "Automatisch" },
      "description": { "en": "Picks a suitable approved model for each message." },
      "candidates": ["*"],
      "minLevel": null,
      "judge": { "enabled": false, "modelId": "local-small", "timeoutMs": 800, "maxInputChars": 4000 },
      "routes": [
        { "id": "code", "name": {"en": "Programming"},
          "description": "Writing, reviewing or debugging source code, scripts, SQL.",
          "prefer": ["gpt-frontier", "local-coder"] },
        { "id": "smalltalk", "name": {"en": "Quick questions"},
          "description": "Short factual questions, translations, rephrasing.",
          "prefer": ["local-small", "gpt-mini"] }
      ],
      "defaultRoute": { "prefer": ["gpt-standard", "local-mistral"] }
    },
    { "id": "confidential", "name": {"de": "Automatisch (vertraulich)"},
      "candidates": ["*"], "minLevel": "confidential", "routes": [] }
  ]
}
```

- **Multiple routers: yes**, cheaply, because a router is just `{ candidates, minLevel, routes }`.
  "Auto (vertraulich)" is a router with `minLevel: confidential` — identical to a user lock.
- **`prefer` is an ordered preference, not a whitelist.** Selection = first `prefer` entry that
  survives the hard filter; if none survives, rank the remaining eligible candidates (tier,
  stickiness, `preferredModel`, config order). Routes never make an ineligible model eligible.
- **Model fields** (optional, no migration needed — absence has a defined meaning):
  `dataHandling: { maxSensitivity, hosting, region }`, `routing: { autoSelectable, tier }`.
  Unset `maxSensitivity` = lowest level while routing is on. Defer `costIndex/latencyIndex`;
  the queue concept's pressure level is a better live latency signal than an admin guess.
- **Access:** router ids go through `permissions.models` like model ids (`"*"` already matches).
  No new group field. App `allowedModels` may list `auto` / `auto:confidential`; `preferredModel:
  "auto"` preselects it. Recommend **dropping the concept's `modelSelection.mode` block**: it
  duplicates `preferredModel` + `allowedModels` + `disallowModelSelection` (allowedModels `["auto"]`
  + disallowModelSelection = "forced auto").
- **Sources/tools:** `classification` on source config as a floor (phase 1, declared only).
- **Hot reload:** add to `configCache` `CONFIG_LOADERS`; `policy.js` compiles once per etag tuple
  (modelRouting, models, groups, apps). Every decision records `policyEtag`. Invalid file → refused
  and logged; last good policy stays; if there is none, routing is **off and `auto` is refused**
  (`ROUTING_UNAVAILABLE`) rather than silently mapped to a default model.
- **Migrations:** `modelRouting.json` is a new file → ships in `server/defaults/config/`, copied on
  start; no migration. Model fields are optional → no migration (deliberately not seeding
  `hosting`, since only `maxSensitivity` drives routing and approval is human). One migration
  *is* needed if we reserve `auto`: detect an existing model with id `auto`/`auto:*` and rename it
  (`auto-model`) with references in apps/groups — **PO decision** (CLAUDE.md: ask before compat).

## 3. Decision record, events, API, telemetry

### Decision (persisted, content-free)

```js
{
  v: 1, requested: 'auto', routerId: 'default', selected: 'local-mistral',
  outcome: 'routed',            // routed | manual | manual_rerouted | manual_warned
                                // | blocked_no_model | blocked_manual | failover
  level: 'confidential',
  levelSources: [{ source: 'pattern', rule: 'iban', count: 1 },
                 { source: 'mark' }],               // pattern|keyword|floor_app|floor_group|
                                                    // floor_source|user|mark|unreadable|judge
  route: { id: 'code', source: 'judge' },          // judge|default|sticky|none
  judge: { status: 'ok', modelId: 'local-small', ms: 410 },
  counts: { candidates: 6, eligible: 2, dropped: { clearance: 3, capability: 1 } },
  ranked: ['local-mistral', 'eu-azure-gpt'],       // for failover
  stickyFrom: 'local-mistral', policyEtag: '…', ms: 6
}
```

Persisted on: the **assistant message** (`modelId` + `routing`; today stored messages carry no
model — the materializer already passes `modelId` at `chatMaterializer.js:434`), the **chat**
(`sensitivity` mark, `lastModelId` for stickiness — persistent, not process memory), the **run
ledger header** (so the evidence record shows it without a second store), the **usage event**
(`route`, `level`, `outcome`). Audit entries for `blocked_manual`, `manual_warned`, user lock
raises. Never text, never matched values, never the judge's free-text reason.

### Events (the server decides, the client renders)

A new SSE event `model/selected` (and reducer state `run.routing` in `shared/run/runReducer.js`),
emitted before the first token and again on failover:

```js
{ modelId, modelName, label: 'Automatisch · Lokales Mistral', level: { id, name },
  reasons: [{ code: 'pattern.iban', title: 'Bankdaten (IBAN) erkannt' }],
  cause: 'route' | 'failover', routerId }
```

Labels and reason titles are localized on the server (from closed reason codes + i18n). The client
never infers anything from `routerId` or model ids. Chat-level lock state comes with the chat
resource (`sensitivity: { id, name }`).

### REST (per `docs/api-guidelines.md`)

| Endpoint | Purpose |
| --- | --- |
| `GET /api/admin/model-routing` / `PUT` (ETag + If-Match, `412` like other admin configs) | Whole policy document; Zod in `server/validators/modelRoutingConfigSchema.js` |
| `POST /api/admin/model-routing/_simulate` | Dry run: `{ appId, groups[] or userId, messages[], requested, includeJudge }` → full trace (each finding kind, each candidate and why dropped, judge verdict). No main-model call; judge only with `includeJudge`. |
| `GET /api/admin/model-routing/_coverage` (or part of GET) | Per level: approved enabled models; per router: reachable models |
| `GET /api/models` | Adds router entries `{ id, kind: 'router', name, description }` and per model `clearance: { level, hosting }` |
| Chat routes | Refusals as `ServiceError`: `ROUTING_NO_ELIGIBLE_MODEL` (**409**, a state conflict, not validation), `ROUTING_MANUAL_BLOCKED` (**403**, mirrors `GUARDRAIL_BLOCKED`), `ROUTING_UNAVAILABLE` (503). `details`: `level`, reason codes, models the user may pick instead. `/v1` maps them to OpenAI error format. |

Routers stay inside the one document in v1 (a security officer reviews one file). Sub-resource
CRUD (`/routers/{routerId}`) only if the admin UI needs per-router edits with separate etags.

### Telemetry (closed labels, no content)

- Span `route_model` (INTERNAL), child of the turn span, active while the judge runs (judge LLM
  call is a child, already instrumented by `LLMClient`, `telemetry.purpose: 'routing'`). Attributes:
  `ihub.routing.outcome`, `ihub.routing.level`, `ihub.routing.route_source`,
  `ihub.routing.judge_status`, `gen_ai.request.model` (selected). `error.type` only on internal
  failure; a refusal is an outcome, not an error.
- Metrics in `server/telemetry/metrics.js`: `ihub.routing.decisions` counter {outcome, level,
  route_source}; `ihub.routing.duration` histogram (s) {stage: scan|judge|decide};
  `ihub.routing.judge.calls` counter {status}. `level` is a closed set only if levels are
  admin-defined but capped — use the level **rank** (`0..7`) as the label, not the id.
  Router/route ids are admin config but unbounded in principle: spans yes, metric labels no.
- Security event + audit for `blocked_manual` / `manual_warned`.

## 4. Failure semantics

| Situation | Behaviour |
| --- | --- |
| Judge timeout / error / unavailable | Route falls to `defaultRoute`; `judge.status` recorded. **Fail-soft**, because the judge never decides eligibility or level. |
| Judge not cleared for the turn's level | The judge itself receives the content, so it is a data flow: if `judge.modelId` clearance < level → judge skipped (`skipped_clearance`), default route. Admin coverage view warns. |
| Judge latency | Runs after the scan (needs the level for the clearance check), on the last user message + bounded context, cached by (message hash, router etag). Budget 800 ms; p95 target for routing overall < 1 s with judge, < 10 ms without. |
| No eligible model | Refuse before commit (`409`). Never degrade. Unattended surfaces (scheduled task, workflow) fail the run with the same code. |
| Manual pick below level | `manualSelection`: block (403) / reroute (decision `manual_rerouted`, event explains) / warn (pick stands, audit) / off. |
| Sticky model ineligible (level rose, disabled, permission removed, down) | Re-route; reason `sticky_ineligible`. Otherwise stick unless the judge picked a *different route* — one chat does not flip-flop on similar turns. |
| Provider outage | Order: same-model retry (`llmRetry`) → other endpoint of same model (load-balancing concept) → **next entry of `decision.ranked`**, re-checked against the current policy, only before the first token, only for routed turns (not manual picks), at most once. New `model/selected` with `cause: failover`; decision appended, not overwritten. |
| Queue pressure | Snapshot passed into `decideRoute`: auto excludes `red` models, penalizes `orange`. Manual picks are not affected by routing. |
| Steering / regenerate / fork / wake | Steering text is scanned; if it raises the level above the running model's clearance the steer is refused (the model can't change mid-loop). Regenerate re-routes with level ≥ mark. A fork inherits the mark. A woken run uses the chat's mark. |
| Compare mode | Each pane is its own turn; an `auto` pane routes independently; the scan is shared via the content-hash memo. |
| Routing off / config invalid | `enabled: false`: no scan beyond what guardrails need, `auto` not listed and refused if sent. |
| Cluster / workers | `decideRoute` is pure; scan and judge caches are per-worker optimizations; mark and stickiness live in the chat record; policy via configCache etags; pressure from the primary; endpoint health per worker (as in the load-balancing concept). No new cluster state. |

## 5. Trade-offs, alternatives, decisions for the product owner

**Alternatives rejected:** LLM-only routing for sensitivity (injectable, non-deterministic, and
the router sees the data); an external gateway (LiteLLM/Portkey) — no knowledge of apps, groups,
floors or chat marks; Auto as a `models.json` entry (leaks into every endpoint consumer); routing
per agent step (provider state loss, unreadable evidence); a separate detector pack for the router
(two scans, drift from guardrails).

**Trade-offs we accept:** the mark makes chats "sticky confidential" (false positives persist until
New chat); topic routing quality depends on the admin's prose and a small model; routing after the
scan adds the scan to the critical path for every turn when enabled (budget-bound).

**Decisions for the PO:**

1. Ship order: sensitivity first (issue #2900 phase 1) or topic/judge first (Open WebUI parity)?
   Architect's view: one release with both, because the judge is ~150 lines on the same
   decision function — but the judge must stay route-only.
2. Does guardrail **masking** lower the router's level ("personal data is masked for cloud models,
   so cloud is fine")? Recommend **no** in v1; revisit with pseudonymization.
3. Reserve `auto` / `auto:*` ids: migration that renames an existing model `auto`, or a hard
   validation error on upgrade?
4. Drop the concept's `modelSelection.mode` in favour of `preferredModel: "auto"` + `allowedModels`?
5. Status codes: 409 for no eligible model, 403 for manual block (concept said 422, which the API
   guidelines exclude).
6. May users lower a chat's level (false positive)? Recommend no; admin `allowUserDowngrade` later.
7. Model failover for **manual** picks too, or only for `auto`? Recommend only `auto`.
8. Should the judge be allowed to *raise* sensitivity (a "classifier" role)? Recommend a separate,
   later detector with its own `onError` (fail-closed), not the topic judge.
9. Default for new installs: is "Automatic" preselected in the general chat once enabled?
