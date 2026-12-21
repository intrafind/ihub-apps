# Automatic model routing: product view (PM)

Inputs: issue #2900, `concepts/2026-10-20 Automatic Model Selection.md`, Model Hints and Model Filtering concepts, `concepts/guardrails-and-ai-monitoring/README.md`, `ModelSelector.jsx`, desk research (sources at the end).

## 1. What others show, and what went wrong

| Product | What the user sees | Lesson |
| --- | --- | --- |
| **ChatGPT (GPT-5 router, Aug 2025)** | One "GPT-5" entry; a router silently picked main/mini/thinking. After the backlash: Auto / Fast / Thinking modes, and the model that answered can be found under the regenerate menu. | The worst launch of a router so far. Users felt downgraded ("it got dumber") and could not tell which model answered. The router broke on launch day, and the opacity turned a bug into a trust problem. OpenAI had to bring back the picker and old models. |
| **GitHub Copilot Auto** | "Auto" in the picker. The model that answered is shown on hover (Chat), per response (CLI, cloud agent) or next to "Auto" in the picker. 10 % discount for using Auto. Since Sept 2026 admins can tune cost vs quality. | Best practice: always attribute the answer to a model, give a reason to choose Auto (cost), give admins a coarse knob, not a rule engine. |
| **Cursor Auto** | "Auto" without the model name. | Long-running forum threads: "show which model Auto selected after each response", "which models are behind Auto?", "Auto got worse". Hiding the model is read as cost-cutting at the user's expense. |
| **Open WebUI Router Models (v0.12–0.14)** | Admin creates a router model that appears in the selector like any model. Rules: target model + regex pattern or a plain-words condition ("contract or legal questions"), strategy "first", fallback model. | Very easy to demo and to explain to admins. Weak spots: an LLM judges the plain-words condition (non-deterministic, prompt-injectable), and the chosen model is not shown prominently. It routes by *topic*, not by *what data may go where*. |
| **Microsoft 365 Copilot** | "Try GPT-5" toggle, later GPT-5 default with Auto / Quick response / Think deeper. | Enterprise users accept "Auto" when the alternative is a small set of named *modes*, not a list of model ids. |
| **Perplexity "Best"** | Default mode picks a model per query; Pro users can pin one. | Auto is fine as a default as long as pinning stays one click away. |

**Common pattern**: Auto is a selector entry, the model that answered is always discoverable, the user can override, and the vendor gives a reason to prefer Auto. **Common complaint**: "Which model answered, and why did it get worse?" Nobody else routes by data sensitivity; that is iHub's niche.

## 2. Problem, jobs and personas

### Problem statement

In the general chat one user mixes harmless and sensitive questions in the same hour. Today the only protection is to pick the right model by hand or to use a separate app. Users don't do that reliably, and admins can't prove that personal data never went to a cloud model. The guardrails we ship (block / mask / warn) protect, but they *stop* the user; they do not offer the obvious way out: "answer it, but on our own server".

### Personas and jobs to be done

| Persona | Job | What they fear |
| --- | --- | --- |
| **End user** (Sachbearbeiterin in a Stadtverwaltung, consultant in an enterprise) | "When I paste a case into the chat, I want a good answer without thinking about which model may see it." | Being blocked without a way forward; worse answers without knowing why; being "watched". |
| **App author** | "My HR assistant must never leave our servers; my marketing app should use the best cloud model." | Routing overriding a deliberate model choice; unpredictable output quality between runs. |
| **Admin (iHub admin / IT)** | "Approve each model once for what data it may receive, and have the system enforce it everywhere." Secondary: spend scarce on-prem GPU capacity on the questions that need it. | Hundreds of tickets "why was I blocked"; a misconfiguration that blocks everything; cost surprises. |
| **Data protection officer (DSB)** | "Show me that confidential data only went to approved processors, and how often users tried otherwise." | A router that is silently wrong; logs that themselves contain personal data. |
| **Works council (Betriebsrat)** | "No performance or behaviour monitoring of individual employees." | An audit log listing "employee X pasted health data on Monday". |

### Lead value: sensitivity, not question type

For our customers (German public sector, regulated enterprises) the buying reason is the tender requirement in #2900: *"Je nach Sensibilität der Anfrage … On-Prem-LLM für sensible Daten, Cloud-API für allgemeine Anfragen."* It unlocks the hybrid setup: customers can allow a cloud model at all, because sensitive content is caught and kept on-prem. That is a compliance and sales argument nobody else in the comparison makes.

Question-type routing (Open WebUI style) is a **convenience and cost** feature. It is easy to demo and we will be asked for it, but for most of our customers the on-prem GPU is a fixed cost and cloud spend is small. Its real value for us is GPU capacity (send small talk to the small on-prem model). That is phase 2.

**Positioning in one line**: *"Automatisch: iHub wählt pro Frage ein Modell, das für diese Daten freigegeben ist."* Sensitivity is a hard rule; question type only chooses among the models that are allowed.

## 3. Smallest valuable release (R1)

Opinion: R1 = **sensitivity routing that reuses the shipped guardrail detectors**, plus model clearance, plus transparency. No complexity ranking, no LLM classifier, no new detector engine.

In R1:
1. **Model clearance**: admin sets per model "Freigegeben bis: Öffentlich / Intern / Vertraulich / Streng vertraulich". Unset = lowest level. Hosting (on-prem / private cloud / public cloud) shown, not used for routing.
2. **"Automatisch" model** in the selector and as `model: "auto"` in the API. Among the eligible models, R1 picks by a simple admin-ordered preference list per level ("for Öffentlich prefer GPT-x, then Mistral local"). No scoring.
3. **Detectors = the existing PII guardrail patterns** (IBAN with checksum, tax ID, etc.) and keyword lists, mapped to levels, plus app/source floors. One detection engine for guardrails and routing, one place for admins to configure what counts as sensitive.
4. **A new guardrail action "Reroute" (Umleiten)** next to block/mask/warn. This is the same thing as the manual-selection guard in the concept, but it lives where admins already configure PII handling. Manual pick + confidential content → reroute / block / warn per admin setting.
5. **High-water mark per chat** with a visible lock.
6. **Transparency**: per-answer model badge (always, not only for Auto), reason on hover/tap, blocked message with a way forward.
7. **Admin coverage table and dry run** ("Requests classified Streng vertraulich will be blocked: no model approved").
8. **Counts in the Safety tab**, no content, no per-user ranking.

Later:
- **R2**: question-type rules in plain words (Open WebUI parity) evaluated by an *on-prem* classifier model; tiers (small/standard/frontier); GPU-capacity aware preference; "Schnell / Gründlich" modes as user-facing shortcuts instead of raw model ids.
- **R3**: workflows/agents, failover to the next eligible model, customer DLP over HTTP, routing on source content.

What makes R1 shippable alone: a customer can answer the tender requirement with it, and every user benefits from the per-answer model badge even without routing.

## 4. What the user sees

**Selector entry.** First entry "Automatisch" with a sub-line "Wählt pro Frage ein freigegebenes Modell" (en: "Automatic – picks an approved model for each question"). Named models stay below. If an app is in auto mode, Automatisch is preselected; the user can still pin a model if the app allows it.

**Per-answer indicator.** Small footer chip on each assistant message: "Automatisch · Mistral (lokal)". For manually picked models the chip shows just the model name. Showing the model on *every* answer is the main lesson from GPT-5 and Cursor, and it also fixes today's gap that stored messages don't carry a model at all.

**Reason text** (popover on chip, keyboard reachable): plain language, rule names only, never the matched value.
- "Vertraulich: Bankverbindung (IBAN) erkannt → nur Modelle auf eigenen Servern"
- "Dieser Chat ist seit einer früheren Nachricht als Vertraulich eingestuft."
- "Öffentlich: keine sensiblen Inhalte erkannt → Standardmodell"
Avoid "PII detector rule de-iban-v2 fired".

**Override.** User can pick a named model at any time. If that model is not approved for the chat's level, the admin's setting decides: *Umleiten* (answer from an approved model, chip says "Umgeleitet: GPT-x ist für vertrauliche Inhalte nicht freigegeben"), *Warnen* (dialog: "Trotzdem senden" / "Mit freigegebenem Modell senden" / "Bearbeiten"), or *Blockieren*. Default: Umleiten. A block without a way forward is the fastest path to support tickets.

**Blocked** (no approved model available). Inline message, not a toast: "Diese Nachricht wurde nicht gesendet. Sie enthält vertrauliche Inhalte (Bankverbindung), und derzeit ist kein dafür freigegebenes Modell verfügbar." Actions: "Nachricht bearbeiten", "Maskiert senden" (if the guardrail allows masking), "Neuen Chat beginnen". Nothing has been sent or stored on the LLM side; say so.

**Stickiness.** Within a chat, Auto keeps the previous model unless the level rises or the model becomes ineligible. Rationale: switching models mid-conversation changes tone and quality and feels random. Level never goes down within a chat; the lock in the header shows "Vertraulich" with "Gilt für den ganzen Chat, weil frühere Nachrichten mitgesendet werden." The way out is a new chat; offer it.

**False positives.** A user who sees "Vertraulich" on a harmless chat gets a "Einstufung scheint falsch?" link that sends anonymous feedback (rule id only) to the admin's Safety tab. Users cannot lower the level themselves; they can only raise it (lock toggle "Als vertraulich behandeln").

## 5. What the admin configures

- **Admin → Models**, per model: "Datenfreigabe bis" (level), hosting, region, "Für Automatisch verfügbar" (on/off). Form suggests a level from hosting, never sets it silently.
- **Admin → Model Routing** (or a tab in Guardrails, the panel should decide): enable switch (off by default), level names (rename for VS-NfD), preference order per level, default behaviour for manual picks (Umleiten / Warnen / Blockieren), coverage table, dry run with a pasted text.
- **Guardrails**: which detectors raise which level, and the new Reroute action. One place for "what is sensitive".
- **Floors**: minimum level per app, group and source ("HR app: always Streng vertraulich").
- **Observe mode first**: like guardrails, the router can run in "nur beobachten" mode for two weeks: it logs what it would have routed, without changing anything. Admins switch on with the observed numbers in front of them. This is the single best adoption lever.

## 6. What the app author configures

`modelSelection: manual | auto` on the app, plus the existing `preferredModel` / `allowedModels`. Auto only chooses inside `allowedModels`. A minimum level for the app ("Mindest-Einstufung"). Authors cannot lower a detected level or opt out of the guard; they can only choose to show or hide the selector.

## 7. Success metrics

- **Safety (primary)**: 0 requests with a detected level above a model's clearance reach that model (verified by audit counts). Share of chats with sensitive content that were answered (rerouted) instead of blocked: target > 90 %.
- **Adoption**: share of tenants with routing on 90 days after release; share of chat turns on Automatisch where the selector is visible (target > 50 % in tenants that enable it).
- **Trust**: manual override rate after an Auto answer (< 10 %); false-positive feedback per 1,000 turns; "why was I blocked" tickets.
- **Ops**: added latency p95 < 10 ms for detection; zero increase in failed turns when the feature is on.
- **Sales**: tender requirement answered "erfüllt" with a demo; number of deals where a cloud model was allowed because of routing.

## 8. Risks for adoption and positioning

1. **Trust collapse on false negatives.** One sensitive request that went to the cloud and is found later undoes the whole story. Mitigation: never market it as a guarantee ("Erkennung sensibler Inhalte, kein DLP-Ersatz"), fail closed, observe mode, coverage warnings, DSB-ready report.
2. **False positives make the cloud model useless.** Keyword lists like "vertraulich" in every email footer push every chat to the small on-prem model. Users feel downgraded (GPT-5 effect). Mitigation: observe mode, per-rule hit counts, feedback link, show the level early.
3. **"Which model answered?"** Mitigated by the always-on chip. Non-negotiable for R1.
4. **Quality drop perceived as cost cutting.** In R2, if question-type routing sends hard questions to a small model, users blame iHub. Keep pinning one click away; prefer "Schnell / Gründlich" modes over invisible downgrades.
5. **Works council.** Audit entries for blocked/warned manual picks name a user. Mitigation: aggregate counts in the Safety tab by default; per-user audit entries only if the admin enables them, with a documented retention; say so in the docs for the Betriebsvereinbarung.
6. **Admin overload.** Levels × models × detectors × floors × apps is a lot. Mitigation: a sane default (four levels, PII patterns on, unset models = Öffentlich, on-prem models suggested up to Streng vertraulich), a coverage table, a one-page setup checklist.
7. **Blocking everything after an outage.** If the only approved on-prem model is down, all confidential chats stop. That is correct, but needs a clear message and a health warning to the admin, not a generic error.
8. **Open WebUI comparison.** Prospects will ask "can I describe the routing in plain words?" Answer for R1: "Yes for what is sensitive (keywords, patterns); topic routing in R2, evaluated on your own server, and it can never lower a sensitivity level." That is a stronger answer than parity.
9. **Cost surprise** is low for most customers but real where cloud is metered: routing more traffic to a frontier model by default. Preference order is admin-set; show token spend per model in usage reports.

## 9. Open questions for the panel

- Does routing configuration live in Guardrails or in its own page? (PM lean: detectors and the Reroute action in Guardrails, model clearance in Models, preference/coverage in a small Model Routing page.)
- Show the model chip on every answer for all tenants, even with routing off? (PM lean: yes, it is cheap and answers a general need.)
- Default for manual picks: Umleiten (PM) vs Blockieren (concept). Reroute is friendlier; the DSB may prefer block for auditability.

## Sources

- [Fortune: GPT-5's model router ignited a user backlash](https://fortune.com/2025/08/12/openai-gpt-5-model-router-backlash-ai-future/)
- [TechCrunch: ChatGPT's model picker is back](https://techcrunch.com/2025/08/12/chatgpts-model-picker-is-back-and-its-complicated/)
- [The Decoder: GPT-5 router rollback](https://the-decoder.com/openais-gpt-5-router-rollback-shows-why-ai-requires-unlearning-old-habits/)
- [GitHub Docs: Auto model selection](https://docs.github.com/en/copilot/concepts/models/auto-model-selection)
- [GitHub changelog: Configure cost and quality in Copilot auto model selection](https://github.blog/changelog/2026-09-14-configure-cost-and-quality-in-copilot-auto-model-selection)
- [Cursor forum: Show which model Auto mode selected after each response](https://forum.cursor.com/t/show-which-model-auto-mode-selected-after-each-response/151947)
- [Cursor forum: Which models are behind Cursor Auto mode?](https://forum.cursor.com/t/which-models-are-behind-cursor-auto-mode/167010)
- [Open WebUI docs: Router Models](https://docs.openwebui.com/features/administration/router-models)
- [Microsoft: GPT-5 in Microsoft 365 Copilot](https://news.microsoft.com/source/features/ai/openai-gpt-5/)
- [GPT-5 becomes the default Copilot model](https://m365admin.handsontek.net/gpt-5-becomes-default-copilot-model/)
- Perplexity "Best": from general product knowledge; not verified in this research pass.
