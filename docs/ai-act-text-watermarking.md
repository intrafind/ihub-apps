---
description: "Watermark generated text with vLLM and detect the watermark in iHub."
audience: admin
type: how-to
adminPage: /admin/eu-ai-act
---

# Text Watermarking (vLLM)

EU AI Act Art. 50(2) asks providers of systems that generate synthetic text to mark the output in a
machine-readable way and make it detectable. For **self-hosted vLLM models** iHub does this with vLLM's text
watermark. For hosted models (OpenAI, Anthropic, Gemini, …) iHub cannot watermark; use
`contentMarking.text.by: "provider"` with the provider's written statement ([Provenance Records](provenance.md)).

The watermark is **statistical**. It survives light edits, but not paraphrasing, translation or heavy rewriting, and
a missing hit is **never proof that a person wrote a text**. The exact-text hash lookup of the provenance records
and the watermark detection complement each other: `_verify` tries the hash first and the detection second.

> [!IMPORTANT]
> **Master switch.** While the [EU AI Act features are switched off](ai-act.md#switching-the-features-off) iHub sends no `watermarking` flag, makes no claim and calls no detector. A vLLM started with `"enforce": true` keeps marking until it is restarted without it.

## How it fits together

**iHub holds no watermark key.** The vLLM server that marks the text holds it: iFinder's vLLM image (if-vllm) in
its key files, or a vLLM you start with `--watermark-config`. iHub asks it to watermark, records that it did, and
sends a text to be checked to the detector next to the model.

```
iHub  -- watermarking:true -->  vLLM / if-vllm image (holds the key)          answer is watermarked
iHub  -- text + model key  -->  image: /watermark/v1/detect                    p-value per key file
                          or    iFinder Model Gateway: /v1/gateway/detections/text   verdict
```

- **Server-owned.** iHub adds `watermarking: true` to the request of every model marked `by: "ihub"`. Nothing a
  client sends (`watermarking: false`, `extra_body`, the flattened SDK form) reaches vLLM; with `enforce: true`
  on the vLLM side a client could not switch it off either.
- **Records** of watermarked answers carry `model.watermark = {by: "ihub", scheme: "vllm-gumbel", applied}`. They
  name no key: neither the image nor a gateway says which key file marked an answer. A request that cannot be
  marked is recorded `applied: false` with `reason`: `greedy` or `structured_output`.
- **Detection follows the model.** A model served by an if-vllm image is checked at that image. A model whose
  chat goes through an iFinder Model Gateway is checked by that gateway. Nothing else is configured.

## Prerequisites

- A vLLM **with the watermark switched on**: iFinder's if-vllm image with its watermark key, or a vLLM build with
  the watermarking feature started with `--watermark-config`. vLLM labels the feature a *developer preview*. The
  Prometheus counter `vllm:watermark_requests_total{status="watermarked|skipped|not_watermarked"}` exists only
  when the watermark is configured.
- A detection endpoint for that key: the one built into the if-vllm image (`/watermark/v1/detect`, next to the
  chat API), a standalone `if-vllm-detector` with the same contract, or an iFinder Model Gateway that knows the
  image. Plain vLLM has no detection endpoint of its own.

## Setup

1. **Configure the model** (**Admin → Models → Output marking**, or JSON):

   ```json
   "contentMarking": { "text": { "by": "ihub", "scheme": "vllm-gumbel" } }
   ```

   `by: "ihub"` is accepted for `provider: "local"` and for `provider: "openai"` (pointed at vLLM) only; any other
   provider fails validation, because the `watermarking` request field would be rejected by a hosted API.
   `keyId` is not used with `ihub`: the vLLM server holds the key.
2. **Sample explicitly.** Set `sampling.temperature` (and not `topK: 1`) on the model. If it is unset, vLLM uses the
   model's `generation_config.json`, which iHub cannot see, and that file may say temperature 0 (greedy: no
   watermark) while iHub reports `applied: true`.
3. **Run the self-test:** **Admin → EU AI Act → Text watermark**, or
   `POST /api/admin/eu-ai-act/watermark-detectors/{modelId}/_self-test` (one real generation of about 350 words at
   temperature 1).

| `diagnosis` | Meaning |
| --- | --- |
| `watermark_found` | The detection endpoint found the watermark, of the key file in `matchedKeyLabel`. |
| `no_watermark_found` | vLLM without watermark, or a detector that does not hold the vLLM server's key. |
| `too_short` | The answer had too few scored tokens to decide. |
| `detector_unreachable` | See `_test`. |
| `not_applied` | iHub did not request a mark (see `reason`). |

`POST /api/admin/eu-ai-act/watermark-detectors/{modelId}/_test` checks URL, TLS, API key and response contract
with a fixed sentence.

## Where the watermark is detected

- **At the model image.** The detection endpoint is the model URL's server plus `/watermark/v1/detect` (a path
  before `/v1`, such as a proxy prefix, is kept). iHub sends the text with the model's own API key as bearer
  token, as for the chat API; the image checks it when `VLLM_API_KEY` is set.
- **Through an iFinder Model Gateway.** A model imported from a gateway provider calls
  `…/v1/gateway/proxy/…`. Its text goes to the same gateway's `…/v1/gateway/detections/text`, once per text for all
  models behind that gateway that share a key, and iHub takes the gateway's verdict (`DETECTED`, `NOT_DETECTED`,
  `UNCLEAR`: too few tokens or a detector down). The answer also carries `watermark.gateway` (`verdict`, `alpha`,
  `textSha256`, `detectedAt`, `gatewayVersion`). The request carries the model's API key, the gateway project key.
  The gateway answers that only while its management API is not behind an OAuth2 resource server (its default);
  with a resource server it answers 401 and the configuration check says the detector rejected the key. On this
  path the gateway decides with its own thresholds (by default alpha 0.01 and 50 scored tokens); iHub's `alpha` and
  `minScoredTokens` do not apply. iHub waits at least 40 s for the gateway, or `detectorTimeoutMs` if longer: the
  gateway itself waits up to 30 s for each of its detectors.
- **What a gateway's *detected* means.** The gateway checks with **all** detectors in its own configuration and
  the ones built into its if-vllm deployments, including those of models iHub does not use. A *detected* is
  therefore evidence, not proof of origin: the text is consistent with a watermark that one of the gateway's
  detectors recognises, which need not be one of this iHub's models; the output record answers whether it came
  through this iHub. Likewise a passing self-test shows that one of the gateway's detectors knows the model's
  key.
- **Another endpoint.** `detectorUrl` on the model overrides the endpoint, for example a standalone
  `if-vllm-detector` that also holds retired keys, or an image reached under another address. The model's API key
  goes only to the model URL's own scheme, host and port: a `detectorUrl` on another host gets no key, and a
  detector there that checks one answers 401.
- **The calls.** iHub accepts `https:`; plain `http:` only for loopback and private addresses (or a host on
  `ssl.domainWhitelist` / `ssrf.allowedHosts`); never a link-local or cloud-metadata address, never a URL with
  credentials, never a redirect. The check runs at call time and DNS is pinned. The calls use iHub's HTTP
  client, so `ssl.ignoreInvalidCertificates` with `ssl.domainWhitelist` and the proxy apply.
- **Self-test results** are marked outdated when the model's detection route changes afterwards (another model
  URL, another `detectorUrl`, a move behind a gateway).

### How iHub decides

The image answers with an uncorrected p-value per key file and algorithm (`gumbel`, `dual_key_gumbel`). iHub
decides with the rule of an iFinder Model Gateway, with its own thresholds:

- A check that several images report with the same result counts once (same tokenizer, algorithm, parameters and
  scored tokens, and the p-value up to rounding; the key file name and the vLLM version do not matter).
- The strongest check's p-value times the number of distinct checks must be below `alpha` (Bonferroni; default
  `1e-4`). A small p-value is valid at any length, so a short positive stays *detected*.
- Otherwise the text is *too short* (a check scored fewer than `minScoredTokens`, default 200), *unavailable* (an
  image did not answer, or answered without results) or *not detected*.

The `_verify` answer names the key file (`watermark.keyLabel`), the algorithm, the number of checks
(`watermark.checksMade`) and the route that decided (`watermark.source`: `model` or `gateway`). With several
routes, a detection wins, then *too short*; otherwise a route that could not answer makes the result
*unavailable*, so *not detected* means that every route answered.

Tunables in `platform.json` (all optional): `provenance.watermark.alpha`, `.minScoredTokens`,
`.detectorTimeoutMs` (15000). Measure the false-positive rate on real, unwatermarked traffic before relying on a
threshold; vLLM's documentation recommends the same.

Detection re-tokenizes the final text, so anything changed after generation (citation markers, footers, Markdown
rewriting) lowers the score. Only the visible answer counts toward the scored tokens; hidden reasoning tokens are
marked too but are not in the answer.

## Keys and rotation

The key is managed where vLLM runs, not in iHub: in the if-vllm image's key files, or in `--watermark-config`.
Before you replace a key or undeploy a model, make sure older text stays detectable: an image's built-in detector
holds only the key it marks with now, so after the change older text reads *not detected*. Run a standalone
`if-vllm-detector` with every key still in use and point the model's `detectorUrl` (or the gateway's detector
configuration) at it, then run the self-test.

## Limits

| Limit | Consequence |
| --- | --- |
| Hosted models | Not watermarked by iHub; use `by: "provider"` with a written statement. |
| Greedy decoding (temperature 0, `topK` 1) | No watermark; recorded `applied: false`, `reason: "greedy"`. |
| Structured output (JSON schema, `json_object`) | Grammar-constrained decoding gives a weak mark; recorded `applied: false`, `reason: "structured_output"`. |
| Fewer scored tokens than the minimum (iHub: 200 by default; a gateway: its own) | Cannot be decided: "too short to tell". |
| Paraphrase, translation, heavy editing, summaries | The mark weakens or disappears. A miss is not proof of human origin. |
| Beam search, some speculative-decoding setups | Not marked or weak (iHub never sends beam search). |
| A replaced key or an undeployed model | Older text reads "not detected" unless a standalone detector keeps the old key. |
| A gateway behind an OAuth2 resource server | Answers 401 to the project key; detection through it is unavailable. |
| Workflows, scheduled tasks, Slack/Teams/Office | Records of these have no model config and report no watermark. |

## Unverified vLLM facts

These come from vLLM's documentation and memory and were **not** tested against a running server. Check them on your
vLLM before relying on them:

- What vLLM answers to `watermarking: true` when it was started **without** a watermark key (error or ignored).
  iHub does not assume either; the self-test is the check.
- That a temperature below `1e-5` is treated as greedy (iHub uses that threshold to decide `reason: "greedy"`).
- The feature's maturity: vLLM calls it a developer preview.

## Deployer duties

The provider duty of Art. 50(2) is only part of the picture. Operators who run iHub for others should also:

- keep the disclosure and acknowledgement features on ([EU AI Act](ai-act.md));
- keep `provenance.storeRecords` on so the exact-text lookup works, and tell users that "not found" proves nothing;
- **not remove or defeat marks** in the output. Stripping or rewriting a watermark (for example paraphrasing
  watermarked text to pass it off as human-written) can breach the terms of use of the model and the AI Act's
  marking obligations; do not offer that as a feature of your deployment.

## API summary

| Method and path | Result |
| --- | --- |
| `GET /api/admin/eu-ai-act/watermark-detectors` | `{ items: [{ modelId, detectorApi, detectorUrl, sendsModelKey, urlPolicyOk, urlPolicyProblem? }], nextCursor: null }` |
| `POST /api/admin/eu-ai-act/watermark-detectors/{modelId}/_test` | `200 { reachable, authenticated, contractValid, keySent, latencyMs, error? }` |
| `POST /api/admin/eu-ai-act/watermark-detectors/{modelId}/_self-test` | `200 { ok, diagnosis, status, matchedKeyLabel?, scoredTokens, pValue?, reason? }` |
| `POST /api/eu-ai-act/provenance/_verify` | adds `watermark: { status, scheme?, technique?, keyLabel?, algorithm?, pValue?, scoredTokens?, checksMade?, detectorsChecked?, source?, gateway? }` for a text with no record |
