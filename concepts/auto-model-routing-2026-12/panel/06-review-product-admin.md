# Review of the routing draft: product manager and iHub admin

Draft reviewed: `concepts/auto-model-routing-2026-12/README.md` (2026-12-20), against panel/01–05.

## Part A: Product manager

### A1. Critique

1. **Phase 1 promises plain-words routes that do nothing.** The Summary says "The admin describes routes in plain words, as Open WebUI does", but the judge is phase 2 (Delivery). In phase 1 only patterns (`"```"`) and the default route decide, so every description and example an admin writes is ignored. An admin who writes "Übersetzungen → kleines Modell" will see that it never fires, and a sales demo against Open WebUI shows exactly that gap. My R1 (panel/01 §3) left question-type routing out on purpose. **Fix:** pick one. (a) Phase 1 = sensitivity plus one ordered preference list per router (default route only, patterns optional), with descriptions hidden until the judge ships. Or (b) ship the judge in the same release, as the architect wants (panel/04 §5.1). I recommend (a): it gets the tender requirement out sooner and avoids a half-built parity feature.
2. **Several routers are over-scoped.** "Automatisch (vertraulich)" (The user's view → Selector) gives users a second auto entry and a choice they cannot judge. App floors and the user raise already cover it. **Fix:** one router in phase 1; `routers[]` stays in the schema but the UI shows only one.
3. **The model chip should not depend on routing.** "The chip also shows on manual picks" sits inside the routing feature. My panel note asked for it in every tenant (panel/01 §9): it answers "which model answered?" today and builds trust before routing exists. **Fix:** slice 0, ships alone, routing off.
4. **No success metrics and no positioning guardrail.** panel/01 §7 (safety, adoption, trust, ops, sales) and the "Erkennung sensibler Inhalte, kein DLP-Ersatz" line are missing. Without them nobody can say in six months whether this worked, and sales will sell it as a guarantee. **Fix:** add a "Success measures" and a "What we claim / don't claim" section.
5. **Out-of-box ranking is unexplained.** `defaultRoute.models: []`, `candidates: ["*"]` and `autoSelectable` true by default (absent field) mean that the first pick on a fresh setup comes from `tier`, which has no defined default. Then `preferredModel`, then config order. Nobody can predict what "Automatisch" picks. **Fix:** turning routing on requires a default model per level (or one ordered list); `tier` gets a defined default; image and embedding models are excluded by type, not by a flag the admin must remember.
6. **The reroute action belongs where admins configure PII.** Both the admin and I proposed "Umleiten" as a guardrail action (panel/01 §3.4, panel/02 §1). The draft builds a separate `levelRules` mapping on its own page. "One detector library" is solved, "one place for what is sensitive" is not. **Fix:** keep the Routing page, but show the level each guardrail kind raises on the guardrail edit page (read and link), and state what happens when a kind is off in guardrails but used by a level rule. Does it still scan?
7. **Sticky escalation is not visible to the user.** Step 4 lets a route escalate mid-chat. The chip says "Thema: Programmierung", not "switched to a stronger model". **Fix:** add a reason code `escalated`.
8. **"Einstufung falsch?" lands nowhere defined.** **Fix:** say it goes to a per-rule counter in the Safety card, with no user and no chat id.

### A2. Disagreements with adopted positions

- **The architect's "both in one release".** Adopted halfway: routes yes, judge no. That gives us the worst of both. See A1.1.
- **The ML 50 ms budget vs the draft's 10 ms.** The draft is right for phase 1. Say that the 10 ms covers only the scan plus the decision.

## Part B: iHub admin

### B1. Critique

1. **"No per-user routing log" is not true as written.** What is stored and sent → the decision goes onto the usage event, and usage events carry the user id. A level on each usage event *is* a per-user log ("who had confidential chats"). Add the audit entries for warned picks and user raises, and our Personalrat will read §87(1) Nr. 6 BetrVG into it. **Fix:** the usage event gets no level and no reason, only the model and `routed: true`. Or make the user id pseudonymized with a retention period. Audit entries for warn and raise are off by default and switched on per install, with documented retention. Write a data inventory table: field, where it is stored, how long, who can see it.
2. **The policy view comes too late.** It is phase 2, yet the draft tells me to take observe numbers to the works council in phase 1. I cannot go there without the printable policy and the data inventory. **Fix:** move it to phase 1, slice 3. It is read-only and cheap.
3. **Coverage is missing groups and apps.** The matrix is level × capability. My real failures are "group `azubis` may only use the cloud model" and "the HR app has `allowedModels: [gpt-4.1]` and a Vertraulich floor". **Fix:** coverage per group and app, plus a save-time error on app and group edits when a floor has no cleared candidate.
4. **Usage limits and queue pressure are not filters.** The refusal text mentions "usage limit reached", but step 2 (Eligible) does not filter on budget. Queue pressure is phase 3. Once all confidential traffic lands on one vLLM box, that box is the bottleneck on day one. **Fix:** budget is a hard filter in phase 1. Saturation means "wait in the queue" for the only cleared model, not "refuse"; red/orange filtering waits for the queue concept.
5. **Observe mode semantics are unclear.** Does observe evaluate every turn, including manual picks and apps without auto, or only "Automatisch" turns? And is "Automatisch" listed at all in observe? **Fix:** observe shadows every in-scope turn and reports four numbers: share per level, hits per rule, would-be refusals, would-be manual blocks. Without would-be refusals the observe phase does not answer the question it exists for.
6. **No admin reset and no explain view.** I asked for an audited admin "reset level" for support cases (panel/02 §1). Decision 5 drops it. I also cannot explain a decision to a complaining user: the decision sits on their answer, which I cannot open. **Fix:** an admin action by chat id that shows the routing records (no text) and can reset the level, audited.
7. **Replay of 7 days is not possible as specified.** Decisions are content-free, so new rules cannot be replayed on them. Replay would mean reading users' chats, which is a works council topic of its own. **Fix:** replay over the evaluation sets only, or drop it.
8. **The reserved id is a breaking change.** "Start-up logs an error and leaves that model disabled" silently takes a model away. **Fix:** a breaking-change release note with Affects you if / What to do. Ask Daniel whether a rename migration is better.
9. **Endpoint pools.** A cleared model id with a Sweden and a US endpoint (load-balancing concept) leaks. **Fix:** a schema rule: all endpoints of a model share hosting and region, or clearance moves to the endpoint.
10. **`warn` is a hole at the top levels.** "Trotzdem senden" sends Streng-vertraulich content to the cloud with one click. **Fix:** a `warnUpToLevel` setting. Above it, warn acts as block.
11. **Missing ops signals.** There is no gauge for "levels without a healthy cleared model" and no detector-error counter, although the draft promises an alert. **Fix:** add both to Telemetry.
12. **Shared chats.** Not addressed. **Fix:** others see the lock, not the reasons.

### B2. Where the draft is right and I'd keep it

Three rollout states with a per-app override; the approval record; "blocked on purpose"; the "When unsure" card; the "vertraulich" keyword off by default; raise-only; judge must be cleared.

## Part C: Premortem (December 2027, the feature failed)

1. **The works council veto (M).** The first large authority's Personalrat found per-user levels in usage exports and audit entries for "Trotzdem senden". The Betriebsvereinbarung was refused and the feature stayed off. *Early signal:* the first customer asks for a field-by-field data inventory and nobody has one. *Prevention:* B1.1 and B1.2. Data inventory and policy view in phase 1; no level on per-user records.
2. **The false-positive flood, "it got dumber" (H).** E-mail signatures, IBANs in invoice footers and pasted CSVs pushed 40 % of chats to Vertraulich. The level never drops, so whole chats ran on Mistral Small. Users went back to private ChatGPT. *Early signal:* observe shows more than 25 % above Öffentlich; manual override rate above 10 %; many "Einstufung falsch?" clicks for one rule. *Prevention:* per-rule hit counts in observe; conservative default rules; the chip names the turn that raised the level; the admin reset; a "Neuen Chat ohne Einstufung" action that carries the last question over.
3. **The false-negative incident (H that it happens, high impact).** A scanned PDF of a sick note (no IBAN, no pattern, a name and a diagnosis) went to Azure. The customer had told the DPO "iHub routes sensitive data automatically". There was a press story. *Early signal:* sales decks that say "erkennt sensible Daten". *Prevention:* a "kein DLP-Ersatz" positioning section; floors on apps and sources as the primary mechanism in docs and demos; unreadable content → Intern by default; entity detection on the roadmap with a date.
4. **The GPU meltdown (M).** Confidential traffic plus "small questions → local model" plus detector-error fail-closed all landed on one vLLM node. p95 latency hit 40 s, refusals spiked ("cleared model is down"), and users blamed routing. *Early signal:* on-prem queue wait p95 climbs during observe; tokens projected per level exceed capacity. *Prevention:* the observe report projects tokens per model; queue instead of refuse; an alert on detector errors so a crashed worker pool does not quietly raise everything to Vertraulich.
5. **Admins never leave observe (M).** Three tabs, routers, routes, tiers, floors, clearance. On switch-on, "Automatisch" picked an unexpected model from tier fallback. Tickets came in and admins switched back. *Early signal:* more than 60 % of enabled tenants still in observe after 90 days; support questions about "which model does Automatisch choose". *Prevention:* a setup checklist that makes the default model per level mandatory; one router; per-app effective-models preview.
6. **The demo flop against Open WebUI (M).** The prospect typed a description route live and it did nothing, because the judge was phase 2. *Early signal:* the presales team asks for a workaround. *Prevention:* A1.1. Descriptions are hidden until they work.
7. **Laundering through "warn" (L–M).** In enforce + warn, users learned to click through. The DPO found thousands of confidential turns sent to the cloud with confirmation. *Early signal:* the warned-pick count grows week over week. *Prevention:* `warnUpToLevel`; reroute as default; warn counts on the Safety card.
8. **The cost blowup on metered cloud (L).** Pasted logs matched the code pattern, escalation to frontier was sticky, and the judge was injectable. Cloud spend tripled for one customer. *Early signal:* frontier share rises after enabling routes. *Prevention:* € per route and model in observe and Safety; a per-router frontier cap as a hard filter (panel/03 §3).

## Part D: Top 5 must-change items

**Product manager**
1. Close the gap between description routes and the missing judge: phase 1 = sensitivity + clearance + one ordered preference list. Show descriptions only when the judge ships (or ship the judge in phase 1).
2. Ship the model chip on every answer as slice 0, independent of routing.
3. Add success measures (panel/01 §7) and a claims section ("kein DLP-Ersatz") to the README.
4. Make the out-of-box result predictable: a required default model per level on switch-on, a defined `tier` default, non-chat models excluded by type, one router in phase 1.
5. Make the observe report decision-ready: share per level, hits per rule, would-be refusals and manual blocks, projected tokens per model.

**iHub admin**
1. Works-council-safe data: no level or reasons on per-user usage events (or pseudonymized with retention), warn/raise audit off by default, a data inventory table, the policy view moved to phase 1.
2. Coverage per group and app with save-time errors; usage budget as a hard filter; queue for the only cleared model, not refusal.
3. Ops signals: a gauge for levels without a healthy cleared model, a detector-error counter and alert, so a crashed scanner does not quietly stampede the GPU.
4. An admin view by chat id: routing records without text and an audited "reset level".
5. Close the leaks and the surprises: `warnUpToLevel`, the same hosting and region for all endpoints of a cleared model, the reserved `auto` id handled as an announced breaking change, and replay limited to evaluation sets.
