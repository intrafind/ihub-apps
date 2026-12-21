# Automatic model routing — the iHub admin's view

Seat: admin of a German mid-size enterprise / authority. Models: 2–3 on vLLM on our own GPUs (gpt-oss-120b, Qwen3, Mistral Small), Azure OpenAI (Sweden/Germany), Claude via Bedrock Frankfurt, maybe Gemini on Vertex EU. A works council (Betriebsrat/Personalrat) and a DPO must sign off before anything goes live.

Inputs read: issue #2900, `concepts/2026-10-20 Automatic Model Selection.md`, `docs/guardrails.md`, `docs/models.md`, `docs/usage-limits.md`, `server/validators/modelConfigSchema.js`.

## 1. Setting it up on a real install

### The order I would actually go in

1. **Classify the models (one afternoon, with the DPO).** Hosting, region and "approved up to level" for each model. This decision is legal, not technical: it follows the AV contracts (DPA) and the TOMs. I want a **"who approved, when, note/reference"** field next to `maxSensitivity` (e.g. "AVV Microsoft 2025-03, DSFA #12"). When the auditor asks in a year, I need to answer without searching mail.
2. **Pick the level scheme.** The four German levels are fine. Authorities will add VS-NfD and will want it to mean "never route; block always" (nothing is approved for it). Supporting a level with no model on purpose ("this level is always blocked") must not show up as a red error forever. It needs to read as "intended: blocked".
3. **Turn on detection in observe mode only**, for 2–4 weeks: compute the level, log it, route nothing. I need numbers ("38% of chats in the general chat would have been confidential, 61% of those because of e-mail addresses") before I go to the works council and before my users find a weaker model answering them.
4. **Floors** for known sensitive apps, groups and sources (HR assistant, HR iFinder index, "legal" group).
5. **Switch the general chat to Automatic**, keep the specialised apps manual.
6. **Turn on the manual guard** last, after the users know the badge and the lock.

The concept puts all of this behind one `enabled` switch. I need **observe → route → enforce** as states, just like guardrails have observe/warn/block. That is the single biggest operator ask.

### What confuses me in the proposed config

- **Two PII engines.** Guardrails already have built-in detectors for e-mail, phone, IBAN, credit card and German tax ID, with Try it, Evaluation, observe mode and a Safety report. The concept adds a second `pattern` detector pack in `modelRouting.json` with the same names. I will tune "email" in one place and forget the other. **One detector library, two consumers.** Preferably: a guardrail gets a new action, e.g. "raise level to *confidential*" (or "route to a model approved for…"), next to observe/warn/block/mask. Then my existing PII guardrail, its evaluation set and its Safety report become the routing input.
- **`baselineLevel` vs. "unset `maxSensitivity` = lowest level" vs. `unreadableContentLevel` vs. `onDetectorError`.** Four knobs that all mean "what level when we don't know". In the admin UI this needs to be one card "When iHub is unsure" with plain sentences, not four dropdowns.
- **`manualSelection`** values are clear, but `off` is a trap: it turns the feature into "only protects people who choose Automatic". Name it honestly: "Only check Automatic (manual picks are not checked)".
- **`modelSelection.mode` on apps plus `allowUserOverride` plus the existing `disallowModelSelection`, `preferredModel`, `allowedModels`, `settings.model.filter`.** I already cannot predict which model an app shows. Please give me a per-app "effective models" preview: for this app and this group, which models can be chosen, which can Automatic pick, at which level.
- **Floors live in `modelRouting.json`, classification lives on sources.** I understand the "one file for the security officer" argument, but then sources should not also carry `classification`. Pick one place; I prefer the object itself (app/source/group edit page shows "minimum level") plus a read-only summary on the Routing page for the DPO.
- **Hosting suggests a clearance.** Fine, as long as nothing is ever set automatically. The migration must not touch `maxSensitivity`; the concept already says so — keep it.
- **`costIndex` / `latencyIndex` 1–5.** I will set them once and never again. I would rather have real prices per million tokens (usage dashboard needs them anyway) and a measured latency.
- **Weights `tier 0.6 / cost 0.3 / latency 0.1` and `stickiness 0.15`.** I will never touch these. Hide them under "Advanced".

### Defaults I want

- Feature off; when switched on, **observe mode** first.
- Unknown model = lowest level (as proposed). Unreadable content = `internal`. Detector error = fail closed (`confidential`).
- `manualSelection: block` only after the observe phase; the wizard should propose `warn` → `block`.
- E-mail: one address = nothing (signatures!), 5+ = confidential. Names alone never raise.
- Classifier off. Complexity routing off.
- High-water mark on, user downgrade off. But give me an **admin** "reset level" on a chat for support cases.

### What I would refuse to turn on

- **An LLM classifier on a cloud model.** The concept already forbids it; enforce it in the schema (classifier model must be approved for the top level, save is refused otherwise).
- **Plain-language routes (Open WebUI "Auto") for sensitivity.** Plain-word descriptions are a great UI for *task* routing ("code questions → Qwen Coder", "translations → small model", "long contracts → Claude"). For data protection they are useless: non-deterministic, injectable, and the router model sees the data. I will happily use descriptions for task routing among models that already passed the hard filter, never as the filter.
- **Keyword lists on "vertraulich".** Every second e-mail footer says "vertraulich". This will send half the traffic to the GPU box. Ship it disabled, or only as a phrase list ("streng vertraulich", "VS-NfD").
- **Failover to another model on outage**, unless it is to a model of the same or higher clearance and I can see it in the log.
- **Showing users the detection details for colleagues' chats** (shared chats): the lock and level yes, the reasons no.

## 2. Day 2: what I need to see and do

- **Try it (simulator)** with app + group + user picker, paste a prompt or attach a file, see: each detector finding (rule, count — never the value), the level, each candidate and why it was dropped ("not approved for Confidential", "no vision", "context too small", "usage limit reached", "endpoint down"), the winner. Same pattern as guardrail Try it: nothing saved, nothing logged. Also **"Replay last 7 days"**: what would change if I save this config (like the guardrail switch confirmation: "would have rerouted 1,240 messages of 210 people, blocked 17").
- **Decision log**: per request — app, requested (auto/manual model), selected, level, rule ids, outcome (`routed`, `rerouted`, `blocked`, `warned`, `observed`). Filterable, linked from Usage Reports like the Safety tab. No content.
- **Usage and cost by route/level/model**: share of traffic per level, per model, per app; tokens and € per model. This is what my CFO asks: "how much did the on-prem cluster save us?", and what the works council asks: "how much is going to the cloud?".
- **Coverage warnings** on the Routing page *and* on the Models page: "Confidential: only 1 model approved (local-gpt-oss), no fallback", "Strictly confidential: no vision model approved — image attachments at this level will be blocked", "Strictly confidential: context window max 32k — long documents will be blocked". Capability × level coverage, not just level.
- **Health alerts**: when the only model approved for a level fails (vLLM down, GPU OOM), *every* confidential chat is blocked. I need: a banner in admin, a metric (`ihub.routing.decisions{outcome="blocked", reason="no_eligible"}` spike) and an OTel-alertable gauge "levels without a healthy model". The user message must say "the internal model is not available right now, try again later", not "your data is too sensitive".
- **Explain a decision to a complaining user**: user gives me the chat link → I see the per-message routing record (level, rules, candidates) without seeing their message text unless I have chat access anyway. And a user-facing badge good enough that most never call me: "Local model · bank details (IBAN) detected".
- **For the DPO / works council**: a one-page, printable **"Routing policy" view** generated from config: levels, which models are approved for which level with hosting/region/approval reference, which detectors run, floors, what happens on manual picks, what is logged and for how long (retention ties to existing `limits-and-retention`). Plus a statement that the router does not store content. Works council point: the decision log is per user → it is a potential performance/behaviour monitoring tool (§87(1) Nr. 6 BetrVG). I need an option to **pseudonymize or drop the user id** in routing decisions and to keep only aggregates beyond N days. Audit entries for blocked/warned manual picks are the most sensitive part: make them configurable and say so in the docs.

## 3. Interaction with what I already configure

- **Guardrails.** Order must be documented and visible in Try it: input guardrails (block/mask) first, then routing on what is left. If a guardrail *masks* an IBAN, the masked text must not raise the level (it no longer contains the IBAN). If a guardrail *blocks*, routing never runs. "Send anyway" on a guardrail must not bypass routing. Best: routing as a guardrail action (see above), so one Safety report shows both.
- **Group model permissions.** Hard upper bound, as proposed. Coverage warnings must be per group: "group `azubis` may only use the cloud model → all their confidential chats are blocked". Otherwise I find out from a ticket.
- **App allowed models.** Same: per app, show if every level has a candidate. An app with `allowedModels: [gpt-4.1]` and a confidential floor is a config error I want flagged at save time.
- **Load balancing / multiple endpoints.** Today a model has one endpoint. If several endpoints per model come (two vLLM nodes, Azure in two regions), clearance must be on the *endpoint* or all endpoints must share hosting and region. A Sweden + US Azure pool under one approved model id is exactly the leak we want to prevent.
- **Usage limits.** A model over the user's budget must be a hard filter for Automatic (pick the next eligible, never a lower clearance), and the block message must say "budget used up", not "sensitive". Manual picks keep today's behaviour.
- **Concurrency** (`concurrency` on the model): the on-prem model will become the bottleneck once all confidential traffic lands there. I need queue/wait metrics per model and, ideally, routing that can prefer a second approved model when the first is saturated.

## 4. Top 10 requirements

1. **Three rollout states**: observe (classify and log only), route (Automatic only), enforce (manual guard on). Per app, not just global.
2. **One detector library** shared with guardrails; routing reads guardrail findings or is a guardrail action. One Try it, one evaluation set, one Safety report.
3. **Fail closed, never a lower clearance**, including failover, usage limits, load-balanced endpoints and the OpenAI-compatible API.
4. **Approval record per model**: approved level + who/when/reference. Never set automatically by migration or hosting.
5. **Coverage matrix** level × capability × group × app, with save-time warnings and an "intentionally blocked" level.
6. **Simulator plus replay** of the last 7 days before saving a change, with the counts of affected messages and people.
7. **Decision log and dashboard**: share per level/model/app, blocked counts, cost in € (real prices).
8. **Health awareness**: alert when a level has no healthy model; distinct user messages for "unavailable" vs. "not approved" vs. "budget".
9. **DPO/works-council view**: printable policy, explicit statement of what is logged and kept, option to pseudonymize per-user routing records.
10. **Plain-language task routes** (Open WebUI style) allowed only *after* the hard filter, as one ranking input among the eligible models, with deterministic tie-break and visible in Try it.

## 5. Top 5 "please don't"

1. **Don't build a second PII engine** next to guardrails with its own pattern names and tuning.
2. **Don't let anything lower a level**: not the classifier, not a plain-language route, not "Send anyway", not a user toggle (admin reset only, audit-logged).
3. **Don't infer clearance from `provider: "local"` or hosting**, and don't auto-approve imported or marketplace models.
4. **Don't silently switch users to a weaker model.** Every reroute is visible on the message; a blocked request says why and what to do. Users who suddenly get worse answers without knowing why will bypass iHub with private ChatGPT.
5. **Don't ship it switched to enforce, or with the "vertraulich" keyword on**, and don't make the per-user decision log mandatory: that is what gets the works council to veto the whole feature.
