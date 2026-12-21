# Review of the draft concept: machine learning and quality

Reviewer: ML specialist. Input: `README.md` (draft of 2026-12-20), `shared/guardrails/{detect,patterns,kinds,normalize}.js`, `server/services/guardrails/{GuardrailChain,runChain,checkPool,chatPrecheck}.js`. I measured the detectors with a small benchmark and a Monte Carlo run (benchmark scripts not kept in the repository).

## 1. Critique

### 1.1 The feasibility claims ("one scan", "< 10 ms p95 per 100k characters")

I ran `detectPatterns` with all seven built-in kinds over 100k characters on this container, 15 runs per text:

| Text (100k chars) | Median | Max | Found |
| --- | --- | --- | --- |
| English prose (ASCII) | 1.0 ms | 1.3 ms | nothing |
| German prose (umlauts) | 9.1 ms | 12.9 ms | nothing |
| E-mail signatures, repeated | 10.3 ms | 19.9 ms | phone 50, email 50 (+1,526 cut off) |
| CSV with numbers | 4.5 ms | 7.8 ms | iban 50 (+950) |
| Groups of digits | 14.3 ms | 17.6 ms | nothing |

- Any non-ASCII character switches `normalizeForMatching` to its slow path: a loop over each character with two offset arrays. So German text alone takes about 9 ms. **The 10 ms p95 target fails for ordinary German input** before any word list, secrets check or custom regex runs.
- **"One scan" is not how the code works.** `runChain` calls `detectPatterns` once for each guardrail and each part, and normalises the text again every time. Each guardrail runs only its own detectors and scope. Nothing holds a turn-level memo of "all kinds". The README's `contentScan` therefore needs a refactor first: normalise once, run the union of the built-in kinds and the routing word lists once, then let each guardrail filter the findings by kind and scope. Put this into slice 1 and its estimate; it is not free reuse.
- Inputs of 256k characters or more go to the worker pool (`OFF_THREAD_MIN_CHARS`), so routing must be async. That is fine, but the latency claim must cover the off-thread case.
- `MAX_FINDINGS_PER_DETECTOR` caps each kind at 50, and `truncated` is one total across all kinds. Level rules must not count these display-limited findings: allowlisted values and repeats fill the 50 before the ones that count (corrected on PR 4500, routing now asks for up to 1,000 per kind and treats a cut-off scan as unsure). The counts that **Try it** shows will be wrong for large inputs, so it should show "50+".
- **Fix:** set the target to "≤ 25 ms p95 per 100k characters on the reference VM, off-thread above 256k". Add a benchmark test with German, signature and digit-heavy fixtures.

### 1.2 Level rules: false positives

- **IBAN → Vertraulich** fires on every pasted invoice, business letter or footer that carries a company's own bank details. That is business data, not personal data. The textbook example `DE89370400440532013000` passes mod 97. Developers paste test card numbers like `4111 1111 1111 1111`, which pass Luhn. Each such hit locks the chat for its whole life (principle 3).
  - **Fix:** add an allowlist to the policy: the installation's own IBANs and VAT ids, plus a shipped list of well-known test IBANs and test card numbers. Store it hashed in the compiled policy.
- **deTaxId:** 0.38 % of random 11-digit numbers pass the check (Monte Carlo, 10⁶ samples). A spreadsheet with 300 customer or file numbers therefore has a 68 % chance of one hit.
  - **Fix:** for this rule, require a context word such as "Steuer-ID", "IdNr" or "Identifikationsnummer" within about 40 characters, or `minCount ≥ 2`.
- **many-emails (5 → Intern)** counts occurrences, not distinct addresses. One forwarded thread with quoted replies repeats the same signature and reaches 5 quickly; my signature fixture hit the cap at once.
  - **Fix:** count distinct addresses (hashed in memory) and leave out the installation's own domains. Ship the rule in observe-only.
- **Keywords:** "streng vertraulich" also appears in e-mail footers ("Diese E-Mail ist streng vertraulich"). Shipping it off is right. **Try it** should warn when a keyword rule matches inside the last 15 lines of a block that looks like a footer.

### 1.3 Level rules: false negatives

- The phase-1 detectors find payment data, tax ids and keys. They do not find what German customers mean by "sensibel": names together with health data ("Krankmeldung"), salary, HR files, disciplinary letters (Art. 9 GDPR data), or "Verschlusssache" files. The entity model comes in phase 3.
- The tender sentence will be read as covering these cases. **Fix:** say plainly in the admin UI and the docs what is detected and what is not.
  - Make floors (app, group, source) the main control, with content detection as the safety net.
  - Ship opt-in German and English word lists for Art. 9 topics, in observe mode.
  - Move the entity model into phase 2 as an **observe-only** level source; it already runs in evaluation.
- **Word lists and German:** `compileWordlist` with `wholeWord` misses compounds ("Gesundheit" does not match "Gesundheitsdaten"). NFKC does not fold "Kuendigung" to "Kündigung". **Fix:** a `match: prefix | whole | substring` option, and folding of umlauts and digraphs for word lists.
- **Tool results and sources:** content arrives after routing (web fetch, document search, agent file reads). "A source raises the level of every turn that **uses** it" is only known after the tool call. **Fix:** apply source floors when the source is **enabled** for the turn. Treat a tool result that is classified above the running model's clearance as a stop condition (output-stage guardrail), not only as phase-3 work.

### 1.4 Routing technique

- **Patterns → judge → default, embeddings in phase 3.** That leaves phase 1 with regex as its only signal for the type of question, so most turns go to the default route. That is acceptable if phase 1 is honestly framed as sensitivity routing plus a few explicit signals.
  - Add deterministic signals as route conditions: attachment kind, estimated tokens (long-document route), image, tools on, and an explicit request such as "denk gründlich nach".
- **Pattern-first with `"```"` as the shipped example is the worst default.** Logs, JSON and e-mails to translate all contain fences. A pattern should be anchored strong evidence; ship no fence pattern. Run admin patterns through the vm runner with a time budget (`customRegex.js`), because they are admin regexes.
- **Embeddings:** I would move them to phase 2 next to the judge, not phase 3. The ONNX runtime already ships for the entity runner. A multilingual-e5-small encoder (about 120 MB, 5 to 30 ms on CPU) gives a confident route for most turns and calls the judge only when the margin between the top two routes is small. That halves judge load and makes the overlap warning possible.

### 1.5 The overlap warning without embeddings

The README promises it (Admin, tab 2) but names no method. Lexical similarity between short bilingual descriptions is not reliable. **Fix:** an example cross-check.

- Each route needs at least 3 examples.
- On save, and in **Try it**, classify every example with the layers that are configured: patterns, and the judge if it is on.
- Report each example that lands on another route as "Route A and B overlap".
- Without a judge, check only whether patterns match other routes' examples.

This is deterministic, explains itself, and later works unchanged with embeddings.

### 1.6 Stickiness, escalation and tiers

- Step 4 escalates when the route of **one turn** has a higher-tier first model. Nothing ever lowers the model, so one pattern hit (a fence) moves a chat to frontier for good. Over a long chat this ratchet only goes up, and cost creeps.
- **Fix:** only `pattern` or `judge` with an explicit route may escalate, never `default` or a judge "other". Escalate only if the current model is **not in** the new route's eligible list. If it is in the list, stay.
- **Tiers** (3 values, set by the admin) mix cost with capability. A "standard" coding model is not worse than a "frontier" generalist for code. Use tiers only for the fallback order, as the README already does, and decide escalation by route membership.

### 1.7 Judge design

- **Input:** the last user message and the two turns before it, cut to 4,000 characters.
  - Use user turns only, and cut from the middle (keep the head and the tail), as Open WebUI does.
  - Add the chat's current route as a hint, so a short follow-up stays on topic.
- **Output:** the enum must include `other`. Otherwise the judge is forced into a wrong route, and Arch-Router shows that "other" helps. `other` maps to the default route.
- **800 ms timeout:** the SLM benchmark measured a 988 ms median for a 3B model, so about half of the calls would time out on modest hardware. A 1.5B to 4B model on a GPU needs about 150 to 400 ms. The judge shares GPUs with the chat models, so it times out under load, which is exactly when routing to small models matters.
  - Ship the timeout as a setting and alert on the timeout rate.
  - If the judge model is cleared for the **top** level, start it in parallel with the scan, not after it.
- **Caching and clearance:** caching per turn and skipping a judge that is not cleared are both right.

### 1.8 Evaluation and metrics

- The evaluation set arrives in phase 2, but level rules ship in phase 1. Recall on pattern kinds is trivially 100 %. The real risk is the false-positive rate on realistic negatives.
- **Fix:** phase 1 ships a bilingual starter set of about 300 items. It must include hard negatives (signatures, invoices, test data, code with test card numbers, CSV ids) and hard positives (split IBANs, full-width digits).
- Add acceptance criteria: at most 2 % false raises on the hard-negative set, plus a CI benchmark.
- In observe, collect three numbers:
  - **share of chats that end above the lowest level**, by rule id;
  - **share of chats raised by one finding in an attachment**;
  - the rate of "Einstufung falsch?" feedback.

  Without these, the works council gets counts but no error rate.
- **Route quality:** the override after an "Automatisch" answer is a noisy signal (curiosity, habit). Pair it with regenerate-after-auto and thumbs-down, per route. Route ids may not be metric labels, so compute this in the Safety tab from the stored decisions.

## 2. Premortem: December 2027, the feature failed

1. **"Everything is Vertraulich."** Invoices, footers and test data raised most chats. Users learned to start new chats or to pick a cloud model by hand.
   - Likelihood: high.
   - Early signal: in observe, more than 15 % of chats end above Öffentlich, and IBAN is the top rule.
   - Prevent: allowlists, context words for the tax id, distinct e-mail counts, and the share-above-lowest metric shown before the switch from observe to route.
2. **A data protection incident despite "sensitivity routing".** An HR letter with a diagnosis went to a cloud model, because names and health data are not detected. The tender promise was read literally.
   - Likelihood: medium. Impact: severe.
   - Early signal: the DPO asks "what does it detect?" and nobody can answer in one sentence.
   - Prevent: a stated detection scope in the UI and docs, floors as the main control, and the entity model plus Art. 9 word lists in observe in phase 2.
3. **Tool results leaked.** An agent turn routed to cloud fetched a classified intranet document through document search, and the content went to the cloud model.
   - Likelihood: medium.
   - Early signal: routed turns with tools enabled whose decision has no source floor.
   - Prevent: floors when a source is enabled, and a stop on a tool result classified above the running model's clearance.
4. **The ratchet bill.** Long chats drifted to frontier models through one-off pattern hits, and the GPU savings never appeared.
   - Likelihood: medium.
   - Early signal: the share of turns on frontier grows with chat length.
   - Prevent: escalation only by route membership and explicit routes, never by default or `other`.
5. **The judge timed out in peak hours** and everything went to the default route. Admins concluded that routing does nothing and switched it off.
   - Likelihood: medium.
   - Early signal: judge timeouts above 10 % at peak, and a p95 close to 800 ms.
   - Prevent: embedding gate in phase 2, the judge in parallel with the scan, a timeout setting, an alert.
6. **Overlapping routes.** Admins wrote "Analyse" and "Berichte" with near-identical descriptions, so the routes flip-flopped and overrides rose. Nobody could see why.
   - Likelihood: high once the judge is on.
   - Early signal: an override rate that differs per route, and the same example landing on two routes.
   - Prevent: the example cross-check on save, a minimum of 3 examples, and `other` in the enum.
7. **German underperformed.** The judge was chosen on English examples and scored about 60 % on German turns. Compound words slipped past the word lists.
   - Likelihood: medium.
   - Early signal: route accuracy split by language in the evaluation set.
   - Prevent: report German and English separately, fold umlauts, offer prefix matching.

## 3. Top 5 must-change items, ranked

1. **Precision of the level rules before "route" is switched on.**
   - An allowlist: own IBANs and VAT ids, plus well-known test IBANs and card numbers.
   - The tax id only with a context word or `minCount ≥ 2` (0.38 % of random 11-digit numbers pass, which means 68 % for 300 ids).
   - Count distinct e-mail addresses and leave out own domains.
   - Ship the hard-negative starter set and "≤ 2 % false raises" as a phase-1 acceptance criterion.
   - Make "share of chats above the lowest level" the gate from observe to route.
2. **State the detection scope honestly and close the gap with floors.**
   - The UI and docs say what is detected and what is not.
   - Floors are the main control.
   - Art. 9 word lists in observe mode.
   - The entity model as an observe-only level source in phase 2, not phase 3.
3. **Content that arrives after routing.**
   - Source floors apply when the source is enabled, not when it is used.
   - A tool result classified above the running model's clearance stops the run.
4. **Escalation by route membership, not tier.**
   - Only an explicit `pattern` or `judge` route can escalate, never `default` or `other`.
   - Stay when the current model is in the new route's eligible list.
   - Do not ship `"```"` as an example pattern.
   - Run patterns through the vm regex runner.
5. **Make the scan and judge claims real.**
   - A refactor to a turn-level findings memo: normalise once, then filter by guardrail (slice 1).
   - A latency target of ≤ 25 ms p95 per 100k with a CI benchmark on German and digit-heavy text.
   - An `other` value in the judge enum, middle truncation, and the judge started in parallel when it is cleared for the top level.
   - An overlap warning by example cross-check.
   - Embeddings in phase 2 as the judge's gate.
