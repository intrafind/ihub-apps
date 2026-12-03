# Features — 5.7.2

## Apps: use all integrations and all skills

**For:** admins · **Available:** on by default

An app can now use every integration and every skill, including ones you install later. A new
MCP server, catalog integration or skill then reaches the app without editing it.

- **Use all integrations** covers every integration that gives the model tools. Web search,
  storage providers and iAssistant keep their own panels and are not included.
- An integration the app also lists by itself keeps its own settings. **Exclude from "All
  integrations"** leaves one out.
- **All skills** offers every skill.
- The user's groups still decide which integrations and skills a user gets.

**Where:** **Admin → Apps → Edit → Integrations → Use all integrations**, and **Skills → All
skills**.
**Configure:** app file → `"integrations": { "*": {} }`, with `"*": { "exclude": ["jira"] }` to
leave one out; `"skills": ["*"]`.
**Learn more:** [Apps → Integrations](../../apps.md#integrations-binding-an-installed-integration),
[Skill settings](../../apps.md#skill-settings)

## Models: limit how long a vLLM reasoning model thinks

**For:** admins · **Available:** off by default

You can now cap how many tokens a vLLM model spends on reasoning. A model like Qwen3 then no
longer thinks through its whole output limit and ends with an empty answer.

- The reasoning effort sets the budget: Minimal 512, Low 2,048, Medium 8,192, High 16,384
  tokens. **Reasoning budget** sets an exact number instead.
- The budget never takes more than 75% of the output limit, so the answer always has room.
- The vLLM server needs a reasoning parser with start and end markers, such as `qwen3`, or
  `--reasoning-config`. Otherwise vLLM rejects the requests.
- When an answer still hits the limit, the chat says whether the model wrote no answer (with
  **Retry**) or an incomplete one.

**Turn it on:** **Admin → Models → Edit → Reasoning → Limit reasoning in tokens**
(`thinking.tokenBudget`; exact value: `thinking.budgetTokens`).
**Learn more:** [Local LLM providers](../../local-llm-providers.md#limiting-reasoning-on-your-own-vllm-server)

## Models: the watermark detector settings are optional and explained

**For:** admins · **Available:** on by default

For a model marked **iHub watermark (vLLM)**, every detector setting is now optional. Each field
shows its default and says what it is for.

- Without a **Detector URL**, answers are still watermarked. Only the check and the self-test
  cannot find the mark, and the EU AI Act check shows *Attention* instead of *Failing*.
- You pick the detector credential from the bearer credentials. A detector that needs no token
  is called without one. A credential that cannot be read still stops the call.
- The watermark context defaults to 4. It is vLLM's `context_width`, not the model's context
  window.

**Where:** **Admin → Models → Edit → Output marking**.
**Learn more:** [Text watermarking](../../ai-act-text-watermarking.md#setup)

## Server: signed SBOM and vulnerability report in the container image

**For:** operators · **Available:** on by default

The container image on `ghcr.io/intrafind/ihub-apps` now carries a software bill of materials
(SBOM) and a vulnerability report, both signed. You can check what an image contains, and what was
known about it at release time, without scanning it yourself.

- The SBOM is CycloneDX and imports into tools such as Dependency-Track.
- The report lists Trivy's findings of every severity on the build day, including waived ones
  marked as suppressed. CVEs published later are not in it.
- Verify and download both with `gh attestation verify --predicate-type …`.
- The image keeps its BuildKit SBOM and build provenance.

**Learn more:** [Security → Verifying a release](../../security.md#verifying-a-release)
