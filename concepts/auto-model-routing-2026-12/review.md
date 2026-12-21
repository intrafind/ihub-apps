# Critique and premortem: how the panel's findings were resolved

The first draft of the README was reviewed by all five roles (full reports:
[panel/06](panel/06-review-product-admin.md), [panel/07](panel/07-review-machine-learning.md),
[panel/08](panel/08-review-architecture-engineering.md)). This page lists what changed.

## Critique

| # | Finding (role) | Resolution in the README |
| --- | --- | --- |
| 1 | "One scan" is false: the pre-check scans per guardrail with its own detectors, and its cache is keyed by run id (engineer, ML) | One detector library; one routing pass plus one per applicable guardrail, measured |
| 2 | < 10 ms p95 per 100k fails for German prose, digits and signatures (ML, measured) | Target 25 ms p95, off-thread above 256k, CI benchmark |
| 3 | History hole: chats from before routing, or under an older policy, were never scanned (architect) | Policy revision on the chat, one full rescan when missing or stale |
| 4 | Durable jobs prepare twice; judge could disagree with itself; admission counted under `auto` (architect) | Decision in the turn snapshot, checked on rebuild, job admitted under the selected model |
| 5 | `RequestBuilder` silently falls back to another model (architect) | No fallback with a decision present, final clearance assert, `auto` without decision refused |
| 6 | Helper calls (titles, compaction, summaries, OCR) send chat content to any configured model (architect) | `LLMClient` clearance guard; a refused helper call is skipped |
| 7 | Description routes do nothing without the judge, which was in phase 2 (PM) | Routes and the judge ship together in PR 4 of phase 1 |
| 8 | "No per-user routing log" was false: the level was on usage events (admin) | Usage events carry no level or rule ids; data inventory table; audit of warn and raise off by default |
| 9 | Policy view too late for the works council (admin) | Policy view in phase 1 |
| 10 | Tax id check passes 0.38 % of random numbers; signatures trip the e-mail rule; test IBANs pass (ML) | `minCount: 2` for tax ids, distinct e-mails outside own domains, allowlist with known test values, ≤ 2 % false raises |
| 11 | Detectors don't find what customers call "sensibel" (names with health or HR data) (ML, PM) | "What we claim" section; minimum levels as the main control; Art. 9 word lists in observe; entity model in phase 2 |
| 12 | Tier-based escalation ratchets every chat to the frontier model (ML) | Escalation only through a pattern or judge route; stay when the current model is on the new route |
| 13 | Overlap warning had no method (ML) | At least three examples per route, cross-classified on save |
| 14 | Judge needs an `other` answer; 800 ms is tight (ML) | `other` in the enum; timeout configurable with an alert |
| 15 | Reserved id: disabling a customer's model on upgrade needs asking; schema failures only warn (engineer) | A model `auto` makes routing unavailable with an admin error; the model keeps working |
| 16 | `allowedModels: ["auto"]` would leave no candidates (engineer) | Router ids are split out before filtering |
| 17 | Router entries in `/api/models` would surprise 26 client modules (architect) | Only with `?include=routers` |
| 18 | Error codes must be UPPER_SNAKE; "model down" is 503 (engineer) | Fixed; `ROUTING_MODEL_UNAVAILABLE` with `Retry-After` |
| 19 | `run/started` strips unknown keys; provenance is an external format (engineer) | `routing` added to schema and reducer; decision stored next to provenance |
| 20 | Concurrent turns could lower the level (engineer) | Monotonic merge when the user turn is stored |
| 21 | Metric labels must be namespaced and allowed (engineer) | `routing.*` labels in `ALLOWED_METRIC_LABELS` |
| 22 | "Send anyway" could push Streng vertraulich to the cloud (admin) | `warnUpToLevel` (default Intern) |
| 23 | When the only cleared model is busy, refusing is wrong (admin) | Busy waits in the queue; down is 503 |
| 24 | Detector crash silently raises everything (admin) | Detector error counter and alert; uncovered-level gauge |
| 25 | Support needs to see a chat's level and reset it (admin) | Chat lookup without text, audited reset |
| 26 | "Replay last 7 days" can't work on content-free decisions (admin) | Dropped; evaluation sets instead |
| 27 | Slice 1 was 15 pieces and unusable without the client (engineer) | Split into six PRs; PR 1 is sensitivity in observe |
| 28 | Model chip is valuable on its own (PM) | PR 2, routing on or off |
| 29 | Content arriving after routing (search, tools) (ML) | Source floors when enabled; `postTool` check in phase 2 |
| 30 | Integration scopes use a guessed model (engineer) | iAssistant conversation provider is never auto-selectable |

## Premortem

It is December 2027 and "Automatisch" failed. The stories the panel found, merged:

| Story | Likelihood | Early signal | Prevention now in the concept |
| --- | --- | --- | --- |
| Everything became Vertraulich; users felt "it got dumber" and went to private ChatGPT | High | Share of chats above Intern after go-live; override rate | Observe first with a by-rule report; tighter rules; allowlist; ≤ 2 % false raises |
| A scanned sick note went to the cloud while sales claimed automatic detection | High | "Einstufung falsch?" on misses; questions from DPOs | "What we claim" section; minimum levels as main control; Art. 9 lists; entity model in phase 2 |
| Confidential content reached cloud title and compaction models | High | Helper calls on uncleared models for chats above the lowest level | `LLMClient` clearance guard, a test per helper purpose |
| Old chats leaked their history | High | Routed turns on chats without a policy revision | Policy revision and one-time rescan |
| The works council vetoed the feature as employee monitoring | Medium | Questions about logs during rollout | No level on usage events; aggregates only; data inventory; policy view in phase 1 |
| The on-prem GPU box melted under rerouted traffic | Medium | Projected tokens per model in observe | Observe report with projected tokens; busy waits in the queue; alerts |
| Every long chat drifted to the frontier model; savings never came | Medium | Model tier by turn number | Escalation only by pattern or judge route |
| Latency doubled and per-model queue limits broke | Medium | More than one routing span per run | Snapshot decision; job admitted under the selected model |
| Admins never left observe | Medium | Installs in observe for more than 8 weeks | Clear gate, defaults per level, coverage checks on save |
| Judge timeouts at peak hours | Medium | Judge timeout rate | Configurable timeout, alert, default route on timeout |
| Overlapping route descriptions sent questions to the wrong model | Medium | Override rate per route | Example cross-check on save |
| Demo lost against Open WebUI | Medium | Sales feedback | Routes and the judge in phase 1; the sensitivity story as the lead |
| Users clicked through "warn" | Low to medium | Warned picks per chat | `warnUpToLevel`; `block` as default for manual picks |
| Cost blew up on metered cloud models | Low | Spend per route | Usage limits as a hard filter; tiers; stickiness |
