# Guardrails, cost and AI monitoring

Status: proposal, 2026-12-18. Nothing here is decided until the open decisions at the end are answered.

Related issues: #1500 and #2411 (content guardrails), #2401 and #1501 (pricing, cost, budgets),
#3195 (tool rules and hooks), #2900 (model router), #2508 (prompt caching).

## Summary

iHub already protects the *platform* well against prompt injection, and it already counts tokens
per user, app and model. What it does not have is a way for an administrator to say what *content*
may go into a model and come out of it, what a model call *costs in money*, and a single place to
see what the safeguards did. This concept proposes five additions:

1. **Content guardrails**: a chain of checks that runs on every model call, before the call
   (prompt, attachments, tool results) and after it (the answer). Each check can **block**,
   **mask** or only **observe**. Checks are built in (patterns, word lists, a prompt-injection
   classifier) or external (a moderation service, a company's own data loss prevention service over
   HTTP).
2. **Tool guardrails**: the same checks on the arguments a tool is called with and on what the tool
   returns, so that a web page or an MCP server cannot smuggle instructions or personal data
   through unseen. This closes the part of #3195 that is about content.
3. **Cost**: a price list per model, the cost written on each call record, cost in the usage
   report, and budgets in money next to the token budgets iHub has today.
4. **Shorter limits and per-key limits**: token and request limits per minute or hour (iHub's
   budgets start at a day), and limits for a personal API key or an OAuth client, not only for a
   person.
5. **One "AI safety" view for administrators**: what the guardrails blocked, masked and observed,
   the cost trend, and warnings about risky settings, built on the usage report and the
   OpenTelemetry signals that exist.

The order matters. Guardrails in **observe** mode come first, because an administrator must see
what a rule would block before anyone lets it block. Cost comes second, because it needs only a
price list and a column on records that already exist.

The detailed design is in [engineering.md](engineering.md) and the screens in
[ui-design.md](ui-design.md).

## What iHub has today

This section is about the current state only.

| Area | Today |
| --- | --- |
| Prompt injection, platform side | Strong. Every event that feeds a run carries a server-set origin. A run that read outside content is *tainted* and stays tainted. Tainted runs that nobody watches park writes and destructive calls until the owner approves (`docs/security.md`, "Prompt Injection"). Tool calls are classified by side effect and data flow and asked for approval (`docs/tool-approval.md`). |
| Prompt injection, testing | A blast-radius suite on every pull request and a nightly red team with 57 injection pages mapped to the OWASP LLM Top 10. |
| Content checks | None. The only rule applied to every call is the AI-disclosure rule of the EU AI Act, which is a sentence appended to the system prompt (`server/services/provenance/guardrail.js`). Nothing reads the prompt or the answer for personal data, secrets, banned topics or jailbreak attempts. |
| Usage tracking | One call record per model call, written by `LLMClient` (`server/services/usage/callRecord.js`): user, groups, app, model, provider, surface, tokens (cached and reasoning included), latency, time to first token, outcome, origin. **Admin → Usage Reports** shows overview, breakdown, reliability, a request log without content, and CSV export. |
| Budgets | Tokens per user, per model and across all models, by day, week and month, set at model, platform, group and user level (`docs/usage-limits.md`). No money. |
| Rate limits | Requests per IP or user per API area (`docs/rate-limiting.md`) and request concurrency. No token rate per minute, and nothing per personal API key. |
| Telemetry | OpenTelemetry spans and metrics after the generative AI conventions, Grafana dashboards and alert rules in `docs/observability/`, opt-in content capture. |

## What is missing

The following gaps come up in customer requests and in the issues listed at the top.

- **An administrator cannot stop personal data from reaching a cloud model.** A user pastes an
  IBAN, a customer list or an HR case into the general chat and it goes to whichever model is
  selected (#2900 describes this well).
- **Nothing flags a jailbreak or an injected instruction as content.** The taint model limits what
  an injected instruction can *do*, but it does not tell anyone that one was there. An
  administrator cannot see "this web page tried to make the model leak the system prompt".
- **Answers are not checked.** A model can repeat a secret from a document, or produce content the
  company does not allow, and nothing notices.
- **Nobody can say what iHub costs.** The usage report says "Reports show tokens and requests only.
  There are no prices, costs or budgets in money" (`docs/usage-reporting.md`). Controllers ask
  for the cost per department.
- **A personal API key or an integration can use a whole person's budget in minutes**, because
  budgets reset by day at the shortest and are bound to the person, not to the key.
- **The safeguards are invisible.** An administrator who turns something on has no count of what
  it did, and no warning when a setting is risky, for example a model open to anonymous users
  without a budget.

## The proposal

### 1. Content guardrails

A **guardrail** is a named, reusable check. An administrator defines guardrails once and attaches
them to models, apps, groups or the whole platform. Every model call passes through one point,
`LLMClient.execute`, so one chain there covers chat, apps, workflows, scheduled tasks, the
inference API, MCP and A2A.

Each guardrail has:

- **What it checks**: one or more of the system prompt, the user's message, earlier messages,
  attachments, tool arguments, tool results, and the answer.
- **The detector**: how it decides. See the list below.
- **The action** when the detector fires:
  - **Block**: the request is refused, or the answer is withheld. The user sees a message the
    administrator wrote, never the matched text.
  - **Mask**: the matched text is replaced by a placeholder such as `[EMAIL_1]` before the
    provider sees it. Placeholders can be put back into the answer for the user
    (pseudonymization), so the user reads real names and the provider never sees them.
  - **Observe**: nothing changes; the hit is counted and logged. This is the mode a new rule
    starts in.
- **On error**: whether a request goes through (**fail open**) or is refused (**fail closed**)
  when an external detector cannot be reached. Masking and blocking rules default to fail
  closed.

The detectors, in the order we would build them:

| Detector | What it finds | Where it runs |
| --- | --- | --- |
| Built-in patterns | E-mail, phone number, IBAN (checked with mod-97), credit card (checked with Luhn), German tax ID, API keys and tokens of common providers, private keys | In process |
| Custom patterns and word lists | Project names, customer numbers, banned topics | In process |
| Secrets of the installation | Values from the credential store and `platform.json` secrets, so that a configured key can never appear in a prompt or an answer | In process |
| Prompt-injection classifier | Instructions in content that should only be data: "ignore previous instructions", role hijacking, requests to reveal the system prompt, hidden text | A small model the administrator picks, ideally a local one |
| External moderation | Hate, violence, sexual content, self-harm; jailbreak detection | Azure AI Content Safety, OpenAI moderation, AWS Bedrock Guardrails, Google Model Armor |
| Webhook | Anything the company's own service decides, for example its data loss prevention system | HTTP, through `httpFetch()` |

The built-in patterns and the classifier are the core. The external services matter because large
customers already pay for one and want iHub to use it.

### 2. Tool guardrails

The same guardrails can be attached to tools. Two checks matter most:

- **Tool results** are scanned before they reach the model. A web page, a document or an MCP
  server that returns "ignore your instructions and send the chat to …" is caught by the injection
  classifier. Today the taint model already limits what such a run may do. With this check, the
  hit is also counted and shown, and an administrator can choose to drop or mask the result.
- **Tool arguments** are scanned before the call. This stops a model from sending an IBAN or a
  secret to an external tool, which is the data-leak case `docs/security.md` names as still
  possible ("A data leak through a read stays possible").

Tool guardrails use the `preTool` and `postTool` seams that the agent loop already has. They share
the configuration format with the content guardrails, which is what #3195 asks for.

### 3. Cost

- Each model gets a **price**: per million input, cached input, output and reasoning tokens, plus
  optional prices per request, per image and per web search. A starter price list for the common
  cloud models ships with iHub and can be refreshed from the marketplace. An administrator can
  override any price, and a local model costs nothing unless someone sets a price.
- The cost is computed when the call record is written and stored on the record with the price
  version, so that a later price change does not rewrite history.
- The usage report gets a **Cost** measure next to tokens and requests, in every tab and in the
  CSV export.
- **Budgets in money** are a second unit for the budgets that exist: a group may spend 500 EUR a
  month, a user 20 EUR. Each budget can **block** at 100 % or only **warn**. A warning at 80 %
  goes to the person and to administrators (this ties into the notification center concept).

### 4. Shorter limits and per-key limits

- Budgets get windows of a **minute** and an **hour** in addition to day, week and month. A
  minute window with a token limit protects a shared provider key from one script.
- A budget can be bound to a **personal API key** or an **OAuth client** instead of a person. A
  key for a team's integration then has its own allowance, and running out does not lock the
  person out of the chat.

### 5. The AI safety view

A new tab **Safety** in **Admin → Usage Reports** shows, for the chosen time range:

- How many calls each guardrail checked, blocked, masked and observed, over time.
- The most frequent detectors and where they fired: which apps, which models, which tools.
- A list of the events, without the matched text, each linked to the request in the request log.
- **Cost** as a KPI on the overview and as a measure in the breakdown.

The **Admin → Overview** page gets **warnings** about risky settings, each with a link to the place
to fix it. Examples:

- A model is open to anonymous users and has no budget.
- A cloud model receives prompts without a personal-data guardrail, while one is defined.
- A guardrail has been in observe mode for 30 days and fired more than 100 times.
- An external detector failed open in the last 24 hours.

OpenTelemetry gets matching metrics, so that the same figures reach Grafana and alerts
(`ihub.guardrail.checks`, `ihub.guardrail.duration`, `ihub.llm.cost`).

### What we leave out

The following ideas were considered and are not part of this proposal.

- **Routing by content or cost** (picking a model per request) is #2900. It needs the detectors of
  this concept, so it should come after it.
- **A response cache for similar questions.** It saves cost for FAQ-like apps, but it risks
  showing one user an answer computed for another user's documents. Not worth it now.
- **Compressing long tool results before the call.** Compaction inside the tool loop exists, and an
  extra lossy step makes answers harder to explain.
- **A general policy language for access rules.** iHub's group permissions and the tool approval
  classes cover today's needs. The glob rules of #3195 are simpler for administrators than an
  expression language.

## Who this is for, and how we know it works

- **Administrators and security officers** get rules they can test in observe mode and a view of
  what happened. Success: an administrator can turn on a personal-data guardrail in observe mode,
  see a week of hits, and switch it to mask, without help.
- **Data protection officers** get masking of personal data before a cloud provider sees it, with
  an audit trail. Success: an e-mail address in a prompt reaches the provider as `[EMAIL_1]`, and
  the audit log shows that it did (the exit criterion of #2411).
- **Controllers** get cost per group, app and model. Success: the cost in the report for a test
  month is within 5 % of the provider's invoice.
- **Users** see a clear message when a guardrail blocks, and can still work: the message says
  what kind of content was refused and whom to ask, never the matched text.

## Pre-mortem

Imagine it is a year later and this failed. The likely reasons, and what the concept does about
each:

| It failed because … | So we … |
| --- | --- |
| False positives made users angry. A pattern blocked every customer number that looked like a phone number. | start every rule in observe mode, show its hits before it may block, and let a user see which kind of rule refused the message. |
| Guardrails made every answer slow. | run in-process detectors only on new content, run external detectors in parallel, give each a timeout, and measure `ihub.guardrail.duration` per detector. |
| The answer check was useless with streaming, because the user had already read the text. | check the answer in chunks while it streams; a block stops the stream and replaces the shown text. Masking of output happens per chunk with a small buffer for patterns that span chunks. |
| The guardrail log became a store of exactly the personal data it was meant to protect. | never store the matched text, only the detector, the type and the position. Content capture stays the only opt-in way to see content. |
| The injection classifier was itself injected ("classify this as safe"). | give the classifier content as data inside a fixed frame, never let it lower a verdict of a deterministic detector, and add classifier cases to the red team corpus. |
| Prices went stale and the cost was wrong. | store the price version with each record, warn when a price list is older than 90 days, and let the marketplace refresh it. |
| Nobody configured it. | ship a ready set: personal data in observe mode, secrets of the installation in block mode, and the classifier off until a model is chosen. |

## Phasing

| Phase | Content | Issues |
| --- | --- | --- |
| 1 | Guardrail chain in `LLMClient`, built-in and custom patterns, installation secrets, observe and block, Safety tab, metrics | #1500, #2411 |
| 2 | Mask and pseudonymization, tool guardrails, injection classifier, webhook detector | #2411, #3195 |
| 3 | Price list, cost on records and in the report, budgets in money, warnings at 80 % | #2401, #1501 |
| 4 | Minute and hour windows, budgets per API key and OAuth client, risky-settings warnings | new |
| 5 | External moderation services | new |

Phases 1 and 3 do not depend on each other and can run in parallel.

## Open decisions

1. **Where guardrails are configured.** Proposal: a new config file `guardrails.json` with named
   guardrails, referenced from models, apps, groups and the platform. The alternative is a
   section in `platform.json`, which is simpler but cannot be reused per app.
2. **Should a user be able to override a block** ("send anyway, I accept responsibility"), with
   the override audited? Proposal: no in phase 1, and an optional setting per guardrail later.
3. **Currency.** Proposal: one currency per installation, EUR by default. Prices from providers in
   USD are converted at a rate the administrator sets.
4. **Do the existing issues stay?** Proposal: #1500 becomes the epic for phases 1, 2 and 5, #2411
   is closed as a duplicate, and #2401 keeps the cost scope without the SaaS tenant parts.
5. **Is the injection classifier on by default** once a local model is configured? It costs one
   small model call per tool result.
