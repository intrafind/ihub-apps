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
and the watermark detector complement each other: `_verify` tries the hash first and the detector second.

> [!IMPORTANT]
> **Master switch.** While the [EU AI Act features are switched off](ai-act.md#switching-the-features-off) iHub sends no `watermarking` flag, makes no claim and tests no detector; keys stay manageable. A vLLM started with `"enforce": true` keeps marking until it is restarted without it.

## How it fits together

```
iHub  -- watermarking:true -->  vLLM (--watermark-config key, enforce)   answer is watermarked
iHub  -- text + all keys  -->   detector (HTTPS/internal, bearer)         p-value per key
```

With iFinder's vLLM image the image holds the keys instead, and iHub sends only the text (see
[Keys held by the model image](#keys-held-by-the-model-image)):

```
iHub  -- watermarking:true -->  if-vllm image (its own key files)            answer is watermarked
iHub  -- text only        -->   image: /watermark/v1/detect                  p-value per key file
                          or    iFinder Model Gateway: /v1/gateway/detections/text   verdict
```

- **Server-owned.** iHub adds `watermarking: true` to the request of every model marked `by: "ihub"`. Nothing a
  client sends (`watermarking: false`, `extra_body`, the flattened SDK form) reaches vLLM; with `enforce: true`
  on the vLLM side a client could not switch it off either.
- **Keys live in iHub** (`contents/config/watermark-keys.json`, encrypted with `contents/.encryption-key`). The key
  value is never sent to vLLM by iHub; **you** copy it into vLLM's start command. It goes to the detector in the
  request body, which is why the detector is a sensitive component (see below).
- **Records** of watermarked answers carry `model.watermark = {by: "ihub", scheme: "vllm-gumbel", key_id,
  applied}`. A request that cannot be marked is recorded `applied: false` with `reason`: `greedy`,
  `structured_output` or `no_active_key`.

## Prerequisites

- A vLLM build **with the watermarking feature**. vLLM labels it a *developer preview*; there is no release
  number we could verify. Check that it is active: the Prometheus counter
  `vllm:watermark_requests_total{status="watermarked|skipped|not_watermarked"}` exists only when
  `--watermark-config` is set.
- A detector service (below). vLLM itself has no detection endpoint, only an example server
  (`examples/basic/online_serving/watermark_detection_server.py`).

## Setup

1. **Create a key.** `POST /api/admin/eu-ai-act/watermark-keys` with `{}` (generate) or `{ "key": "123456789012" }`. The
   response carries the key once, as a string, and the vLLM flag:

   ```
   --watermark-config '{"algorithm":"gumbel","key":123456789012,"enforce":true}'
   ```

   The key is a **safe integer** (1 to 9007199254740991): vLLM takes an integer, and larger numbers lose precision
   in JSON. Keys below 2^32 are accepted with a `weakKey` warning.
2. **Start vLLM with that flag**, plus the usual model flags
   ([vLLM Server Start Parameters](vllm-server-parameters.md)). `enforce: true` makes the watermark apply even when a
   request says otherwise. If you set `context_width`, set the same `contextWidth` on the iHub model.
3. **Configure the model** (**Admin → Models → Output marking**, or JSON):

   ```json
   "contentMarking": { "text": {
     "by": "ihub", "scheme": "vllm-gumbel",
     "detectorUrl": "https://detector.internal:8443/detect",
     "detectorCredentialRef": "wm-detector",
     "tokenizer": "mistralai/Mistral-Small-3.2-24B-Instruct-2506",
     "algorithm": "gumbel", "prf": "philox", "contextWidth": 4
   } }
   ```

   `by: "ihub"` is accepted for `provider: "local"` and for `provider: "openai"` (pointed at vLLM) only; any other
   provider fails validation, because the `watermarking` request field would be rejected by a hosted API.
   The detector fields are optional and only used to recognise the watermark again (Verify and the self-test):
   without `detectorUrl` the output is still watermarked, and the configuration check shows *Attention*, not
   *Failing*. `detectorCredentialRef` is the id of a `bearer` credential, or of an `oauth2` credential whose token
   iHub fetches with client credentials (**Admin → Credentials**); leave it out for a detector that asks for no
   token. For iFinder's vLLM image, which holds its keys itself, see
   [Keys held by the model image](#keys-held-by-the-model-image). `tokenizer` defaults to the model's `modelId`: set it only when vLLM serves
   the model under a name the detector cannot load as a Hugging Face id or path. `contextWidth` (default 4) is
   vLLM's watermark `context_width`, the number of preceding tokens that seed the watermark, not the model's
   context window. `keyId` is not used with `ihub`: the key store decides.
4. **Sample explicitly.** Set `sampling.temperature` (and not `topK: 1`) on the model. If it is unset, vLLM uses the
   model's `generation_config.json`, which iHub cannot see, and that file may say temperature 0 (greedy: no
   watermark) while iHub reports `applied: true`.
5. **Run the self-test:** `POST /api/admin/eu-ai-act/watermark-detectors/{modelId}/_self-test` (one real generation of about
   350 words at temperature 1).

| `diagnosis` | Meaning |
| --- | --- |
| `keys_match` | iHub and vLLM use the same key. |
| `matches_retired_key` | vLLM still runs an older key: restart it with the active key's flag. |
| `no_watermark_found` | Key mismatch, vLLM without watermarking, or tokenizer/context-width mismatch. |
| `too_short` | The answer had too few scored tokens to decide. |
| `detector_unreachable` | See `_test`. |
| `watermark_found` | `keyHolder: "model"` only: the image or the gateway found the watermark, of the key file in `matchedKeyLabel`. |
| `not_applied` / `no_keys` | iHub did not request a mark (see `reason`) / no key exists yet. |

`POST /api/admin/eu-ai-act/watermark-detectors/{modelId}/_test` checks URL, TLS, token and response contract with a
throwaway random key; no real key leaves iHub.

## Keys held by the model image

iFinder's vLLM image (if-vllm) holds its watermark keys itself, in key files, and has a detection
endpoint built in (`POST /watermark/v1/detect`, next to the chat API). iHub then needs no key of
its own, neither for generating nor for detecting:

```json
"contentMarking": { "text": {
  "by": "ihub", "scheme": "vllm-gumbel",
  "keyHolder": "model"
} }
```

- **Generation.** iHub still sends `watermarking: true` and records the answer as watermarked,
  without an iHub key. The record names no key (`key_id` is absent): neither the image's answer nor
  an iFinder Model Gateway says which key file the image used. iAssistant records it the same way.
- **Detection at the image.** The detection endpoint is the model URL's server plus
  `/watermark/v1/detect` (a path before `/v1`, such as a proxy prefix, is kept);
  `detectorUrl` overrides it. iHub sends the text with the model's own API key as bearer token,
  as for the chat API; the image checks it when `VLLM_API_KEY` is set. The key goes only to the
  model URL's own scheme, host and port: a `detectorUrl` on another host gets no key, and an
  image there that checks one answers 401. Switching the key holder in the model editor clears
  `detectorUrl`. `tokenizer`, `algorithm`, `prf`, `contextWidth` and `detectorCredentialRef` are
  refused with `keyHolder: "model"`.
- **Chat through an iFinder Model Gateway.** A model imported from a gateway provider calls
  `…/v1/gateway/proxy/…`, and the gateway serves no image detection endpoint. Without a gateway
  detection endpoint (next item) such a model has none: the configuration check says so and the
  self-test cannot run. Set the gateway's detection endpoint, or the model container's own
  address as `detectorUrl`.
- **The verdict.** The image answers with an uncorrected p-value per key file and algorithm
  (`gumbel`, `dual_key_gumbel`). iHub decides with the rule of an iFinder Model Gateway, with its
  own thresholds: a check that several images report with the same result counts once (same
  tokenizer, algorithm, parameters and scored tokens, and the p-value up to rounding; the key file
  name and the vLLM version do not matter), the strongest check's p-value times the number of
  distinct checks must be below `alpha` (Bonferroni), otherwise the text is *too short* (a check
  scored fewer than `minScoredTokens`), *unavailable* (an image did not answer, or answered
  without results) or *not detected*. The `_verify` answer names the key file
  (`watermark.keyLabel`), the algorithm, the number of checks (`watermark.checksMade`) and the
  route that decided (`watermark.source`: `ihub`, `model` or `gateway`). With several routes, a
  detection wins, then *too short*; otherwise a route that could not answer makes the result
  *unavailable*, so *not detected* means that every route answered.
- **Through an iFinder Model Gateway.** Where iFinder runs alongside iHub, set the gateway's
  detection endpoint in **Admin → EU AI Act → Text watermark → Detectors and self-test**
  (`provenance.watermark.gatewayUrl`, with `gatewayCredentialRef`: an `oauth2` client whose token
  iHub fetches with client credentials, or a `bearer` or `secret` credential).
  **Prefer the iFinder Administration API** as the endpoint,
  `https://<ifinder>/administration-api/v0/model-gateway/detections/text`: it passes the gateway's
  answer through and needs only the permission `fa_watermark_detection`. The gateway's own
  `/v1/gateway/detections/text` is one of its management routes: without an OAuth2 resource
  server it is open to anyone who reaches the port, and with one *any* valid token may use the
  whole management API (register deployments, which can plant a detector; create project keys).
  A project API key of the gateway does not work there. A gateway credential and every OAuth2
  token are sent over https only (or to the machine itself). Detection of all models with
  `keyHolder: "model"` then goes there, once per text, and iHub takes the gateway's verdict
  (`DETECTED`, `NOT_DETECTED`, `UNCLEAR`: too few tokens or a detector down). The answer also
  carries `watermark.gateway` (`verdict`, `alpha`, `textSha256`, `detectedAt`, `gatewayVersion`).
  On this path the gateway decides with its own thresholds (by default alpha 0.01 and 50 scored
  tokens); iHub's `alpha` and `minScoredTokens` do not apply. iHub waits at least 40 s for the
  gateway, or `detectorTimeoutMs` if longer: the gateway itself waits up to 30 s for each of its
  detectors. A model's `detectorUrl` is ignored while a gateway is set.
  The gateway checks with **all** detectors in its own configuration
  (`intrafind.modelgateway.watermark-detection.detectors`), including those of models iHub does
  not use, and asks none that are only registered in iHub. A *detected* is therefore evidence, not
  proof of origin: the text is consistent with a watermark that one of the gateway's detectors
  recognises, which need not be one of this iHub's models; the output record answers whether it
  came through this iHub. Likewise a passing self-test shows that one of the gateway's detectors
  knows the model's key, not under which detector the model is listed; a model whose key no
  detector knows shows up as a failed self-test.
- **Self-test.** It generates as usual and passes with `watermark_found` (and the key file in
  `matchedKeyLabel`) when the image or the gateway finds the watermark. The result is marked
  outdated when the route changes afterwards (a gateway is set or removed, or its address or the
  image's detection endpoint changes), as it is after a change of the key holder.

iHub's key store and the `ihub` key holder stay as they are for vLLM servers started with
`--watermark-config` by hand.

## Rotation

1. `POST /api/admin/eu-ai-act/watermark-keys` (new key becomes **active**, the previous one **retired**).
2. **Restart vLLM right away** with the new `--watermark-config`, then run the self-test.
3. Retired keys stay in the store and are tried by the detector, so older text is still recognised and reports its
   **old** `keyId`. Delete one only deliberately: text made with it can no longer be recognised, and its id is never
   reused. `POST .../{keyId}/_activate` re-activates a retired key (rollback); in the admin page it is **Make active** on a retired key, behind a confirmation. It is audited (`from`, `to`; never a key value), a no-op on the active key writes no entry, and the key is not shown until you choose *Show key and vLLM option* (audited like Reveal).

Output generated between "rotate in iHub" and "restart vLLM" is recorded under the new `key_id` but marked with
the old key. A reveal (`POST .../{keyId}/_reveal`) is `Cache-Control: no-store`, written to the audit log **before**
the key is returned, and refused (`503`) when the audit log cannot be written.

**Backup.** The keys are encrypted with `contents/.encryption-key`. A backup restored without that file, or on
another installation, loses them (the retired ones included). There is no key export.

## Key ids and the key store

A **key id** names a key without revealing it. It is assigned by the server, never reused (not even after the key is
deleted), and appears in provenance records (`model.watermark.key_id`), in `_verify` answers (`watermark.keyId`),
in detector requests and in the audit log. Treat it as an opaque string.

```
wm-<product>-<installation uuid>-<year>-<seq>

wm-ihub-3c0d2b6e-5a41-4e0f-9d1c-7b8a2f4e6c10-2026-2
```

| Part | Meaning |
| --- | --- |
| `wm` | A watermark key. |
| `product` | `ihub`: the product that made the key. |
| `installation uuid` | The uuid of this installation, the one in `generator.installation_id` of every provenance object (`inst_<uuid>`, without the `inst_`). `IHUB_INSTALLATION_ID` overrides it; characters outside letters, digits, `-` and `_` become `-`. |
| `year` | Year the key was created (UTC). |
| `seq` | Running number within that year, counted per installation. A counter survives deletion, so a number is not handed out twice. |

The installation uuid is what keeps ids from two installations apart (a clone, a restored backup, two installations
sharing one detector): `wm-ihub-<uuid-a>-2026-1` and `wm-ihub-<uuid-b>-2026-1` are different keys. A key id is about 50 characters long.

The keys live in `contents/config/watermark-keys.json`, encrypted with `contents/.encryption-key`; the file is not part
of `platform.json` and is never loaded into the configuration cache.

```json
{
  "version": 1,
  "nextSeq": { "2026": 3 },
  "keys": [
    {
      "keyId": "wm-ihub-3c0d2b6e-5a41-4e0f-9d1c-7b8a2f4e6c10-2026-2",
      "status": "active",
      "key": "ENC[AES256_GCM,...]",
      "source": "generated",
      "label": "Q4 rotation",
      "createdAt": "2026-11-11T10:00:00.000Z",
      "createdBy": "admin"
    },
    {
      "keyId": "wm-ihub-3c0d2b6e-5a41-4e0f-9d1c-7b8a2f4e6c10-2026-1",
      "status": "retired",
      "key": "ENC[AES256_GCM,...]",
      "source": "entered",
      "createdAt": "2026-06-02T08:15:00.000Z",
      "createdBy": "admin",
      "retiredAt": "2026-11-11T10:00:00.000Z"
    }
  ]
}
```

| Field | Notes |
| --- | --- |
| `version` | Format version of the file (`1`). |
| `nextSeq` | Next running number per year. Survives deletion of keys. |
| `keyId` | As above. |
| `status` | `active` (exactly one, as soon as any key exists; the one vLLM should run with) or `retired` (detection only). |
| `key` | The key value, encrypted. A safe integer (1 to 9007199254740991): vLLM takes an integer and larger numbers lose precision in JSON. The admin API shows it as a decimal **string**, and only when a key is created or revealed. |
| `source` | `generated` (random, below 2^48) or `entered` (typed in; below 2^32 gets a `weakKey` warning). |
| `label` | Optional note, at most 100 characters. |
| `createdAt`, `createdBy` | When and by which admin. |
| `retiredAt` | Set when the key stopped being the active one; removed again if it is re-activated. |

Every change keeps the invariant "exactly one `active` key" inside one atomic update, so concurrent requests, also
from several servers sharing the storage, cannot leave two active keys. A value that is already stored is refused
(`409 WATERMARK_KEY_DUPLICATE`).

## Detector contract

iHub does not ship a detector. It calls one over HTTP:

```
POST <detectorUrl>
Authorization: Bearer <token of detectorCredentialRef>     (only when a credential is set)
{ "text": "...", "tokenizer": "...", "algorithm": "gumbel", "prf": "philox", "context_width": 4,
  "keys": [ { "key_id": "wm-ihub-3c0d2b6e-5a41-4e0f-9d1c-7b8a2f4e6c10-2026-2", "key": 123456789012 }, { "key_id": "wm-ihub-3c0d2b6e-5a41-4e0f-9d1c-7b8a2f4e6c10-2026-1", "key": 987654321 } ] }

200 { "num_scored_tokens": 240,
      "results": [ { "key_id": "wm-ihub-3c0d2b6e-5a41-4e0f-9d1c-7b8a2f4e6c10-2026-2", "p_value": 0.47 }, { "key_id": "wm-ihub-3c0d2b6e-5a41-4e0f-9d1c-7b8a2f4e6c10-2026-1", "p_value": 1.2e-9 } ] }
```

- Active key first. `key` is a safe integer; accept a decimal string as well if you can.
- Tokenize with `add_special_tokens=False` and keep vLLM's `deduplicate_contexts` at its default, or the p-values
  are not calibrated. `num_scored_tokens` is lower than the raw token count (repeated contexts are skipped).
- vLLM's example detector answers one key at a time and `is_watermarked` at p < 0.01: put a thin multi-key adapter
  in front. iHub **ignores `is_watermarked`** and any `key_id` it did not send.
- **The detector holds every key.** Run it on an internal network, preferably require a bearer token, and **do
  not log request bodies**. A compromised detector would allow removing or forging watermarks.
- iHub accepts `https:`; plain `http:` only for loopback and private addresses (or a host on `ssl.domainWhitelist` /
  `ssrf.allowedHosts`); never a link-local or cloud-metadata address, never a URL with credentials, never a
  redirect. The check runs at call time and DNS is pinned. When a credential is referenced but cannot be read,
  iHub sends nothing. The call uses iHub's
  HTTP client, so `ssl.ignoreInvalidCertificates` with `ssl.domainWhitelist` and the proxy apply.
- A mock for tests is `server/tests/helpers/mockWatermarkDetector.js`.

### How iHub decides

iHub decides from `p_value`, not from the detector's flag: **detected** when `p < alpha / (keys x detectors)`
(Bonferroni; `alpha` defaults to `1e-4`). A *negative* with fewer than `minScoredTokens` scored tokens (default 200)
is **too short to tell**; a positive stays *detected* at any length, since a small p-value is valid at any length.
Tunables in `platform.json` (all optional): `provenance.watermark.alpha`, `.minScoredTokens`,
`.detectorTimeoutMs` (15000). Measure the false-positive rate on real, unwatermarked traffic before relying on a
threshold; vLLM's documentation recommends the same.

Detection re-tokenizes the final text, so anything changed after generation (citation markers, footers, Markdown
rewriting) lowers the score. Only the visible answer counts toward the 200 tokens; hidden reasoning tokens are
marked too but are not in the answer.

## Limits

| Limit | Consequence |
| --- | --- |
| Hosted models | Not watermarked by iHub; use `by: "provider"` with a written statement. |
| Greedy decoding (temperature 0, `topK` 1) | No watermark; recorded `applied: false`, `reason: "greedy"`. |
| Structured output (JSON schema, `json_object`) | Grammar-constrained decoding gives a weak mark; recorded `applied: false`, `reason: "structured_output"`. |
| Fewer scored tokens than the minimum (iHub: 200 by default; a gateway: its own) | Cannot be decided: "too short to tell". |
| Paraphrase, translation, heavy editing, summaries | The mark weakens or disappears. A miss is not proof of human origin. |
| Beam search, some speculative-decoding setups | Not marked or weak (iHub never sends beam search). |
| One key set for the installation | All `by: "ihub"` models share it; two vLLM servers on different keys give permanent "not detected" for one. |
| Workflows, scheduled tasks, Slack/Teams/Office | Records of these have no model config and report no watermark. |

## Unverified vLLM facts

These come from vLLM's documentation and memory and were **not** tested against a running server. Check them on your
vLLM before relying on them:

- What vLLM answers to `watermarking: true` when it was started **without** `--watermark-config` (error or ignored).
  iHub does not assume either; the self-test is the check.
- The accepted range of `key`. iHub limits itself to safe integers.
- That a temperature below `1e-5` is treated as greedy (iHub uses that threshold to decide `reason: "greedy"`).
- The feature's maturity: vLLM calls it a developer preview, and `dual_key_gumbel` and SynthID-Text are out of scope.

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
| `GET /api/admin/eu-ai-act/watermark-keys` | `{ items: [{ keyId, status, source, label?, createdAt, createdBy?, retiredAt? }], nextCursor: null }`, never a key |
| `POST /api/admin/eu-ai-act/watermark-keys` `{ key?, label? }` | `201` + `Location`; item plus `key` (string), `vllmConfigSnippet`, `weakKey?` |
| `POST /api/admin/eu-ai-act/watermark-keys/{keyId}/_activate` | `200` item |
| `POST /api/admin/eu-ai-act/watermark-keys/{keyId}/_reveal` | `200 { keyId, key, vllmConfigSnippet }`, audited first |
| `DELETE /api/admin/eu-ai-act/watermark-keys/{keyId}` | `204`; `409 WATERMARK_KEY_ACTIVE` for the active key |
| `GET /api/admin/eu-ai-act/watermark-detectors` | `{ items: [{ modelId, detectorUrl, tokenizer, algorithm, prf, contextWidth, credentialRef, hasActiveKey, urlPolicyOk, urlPolicyProblem? }], nextCursor: null }` |
| `POST /api/admin/eu-ai-act/watermark-detectors/{modelId}/_test` | `200 { reachable, authenticated, contractValid, latencyMs, error? }` |
| `POST /api/admin/eu-ai-act/watermark-detectors/{modelId}/_self-test` | `200 { ok, diagnosis, status, matchedKeyId?, scoredTokens, pValue?, reason? }` |
| `POST /api/eu-ai-act/provenance/_verify` | adds `watermark: { status, scheme?, technique?, keyId?, pValue?, scoredTokens?, keysChecked?, detectorsChecked? }` for a text with no record |
