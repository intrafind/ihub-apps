> **Status:** panel input for issue #4434. Where this and the concept README differ, the README wins once updated.

# Panel: server entity model, masking and tool guardrails (#4434)

Phase 3 of the concept: the `entities` detector on the server, mask with pseudonymization, the
`toolArguments` and `toolResult` stages, and the webhook detector.

## Summary of findings

1. **`onnxruntime-node` does not run in our Docker image.** The image is `node:26-alpine`
   (`docker/Dockerfile:8`, `:74`), and `onnxruntime-node` ships glibc binaries only. The package is
   also 307 MB unpacked (all platforms, version 1.31.1). Use `onnxruntime-web` (WebAssembly) in a
   Node worker thread instead. The client already depends on it (`client/package.json:42`,
   `onnxruntime-web` 1.31.1), so the browser model of #4437 and the evaluation of #4433 use the same
   runtime and give the same numbers.
2. **The extraction worker pool is the wrong home.** It has one thread per process
   (`server/services/projects/extractionPool.js:29-31`), shared with PDF and Office extraction,
   with a time budget that kills the thread. A chat message would queue behind a 30 s PDF, and
   every timeout would reload the model. The entity model needs its own pool, built like
   `server/services/knowledge/searchPool.js`, with no fallback to the event loop.
3. **"10 to 20 MB" is unproven.** Multilingual token classifiers with a 250k-token vocabulary are
   100 to 300 MB at int8. Plan memory for that, times the cluster's worker count
   (`server/utils/workerSizing.js:52`, up to 4 by default, 14 measured).
4. **`contents/models/` is taken.** It holds the LLM model configs (`server/resourceLoaders.js:102-107`).
   Entity model files need another place: `contents/data/entity-models/<id>/`.
5. **Mask at the boundaries, keep real values inside.** Mask only where content leaves iHub: the
   wire request in `LLMClient.execute` and the arguments of an external tool in `preTool`. The
   transcript, the run ledger, tools that stay inside iHub and the stored chat keep real values.
   This removes most placeholder leaks (artifacts, tool results, resume).
6. **The map does not need to be stored.** Derive it on every call from the outgoing transcript,
   numbered by first occurrence. Stateless surfaces (`/v1` inference API, MCP gateway, A2A) send
   the whole history each time and have no chat to hang a map on. A content-hash cache keeps
   the entity model's cost flat. Chat data is not encrypted at rest today, so "encrypted like
   other chat data" in the concept describes nothing that exists.
7. **`postTool` sees only a preview of large results.** `_boundToolMessage` spills results above
   the threshold to the run log before `postTool` runs (`AgentLoop.js:1783`, `:1424-1460`). A
   planted instruction after the preview escapes the check, and `recall_tool_result` can bring it
   back later. The result check must run before bounding.
8. **Seams are not wired in one place.** Chat and agent runs take seams from
   `server/services/run/seamProfiles.js:180-220`; workflow prompt nodes build their own list
   (`server/services/workflow/executors/PromptNodeExecutor.js:1566-1571`). A guardrail seam added
   to one misses the other. And a seam cannot change the arguments a tool gets today: the loop
   passes its local `args`, not `info.args` (`AgentLoop.js:1721`).
9. **Passthrough is a different risk.** Workflow tools are the passthrough tools
   (`server/services/tools/appTools.js:366-374`). Their result streams straight to the user and
   never reaches the model in that turn. The risk is the next turn, where it sits in history as an
   assistant message.
10. **Namespaced tool ids do not exist yet.** #3195 is open. MCP tool ids are `<prefix><name>`
    with `_mcp.serverId` and `_mcp.originalName` (`server/services/mcp/McpServerConnection.js:568-590`).
    This story has to define the namespace helper that #3195 will reuse.

## 1. The concept checked against the code

| Claim or assumption | Evidence | Verdict |
| --- | --- | --- |
| Every model call passes `LLMClient.execute`; the disclosure rule is applied there | `server/services/loop/LLMClient.js:709`, `:738-740` (`this.guardrail(callerMessages, model)`) | True. Note the name clash: `this.guardrail` is the AI-disclosure rule (`server/services/provenance/guardrail.js`). The new chain needs another name (`this.contentGuardrails`). |
| The request is built in one place | `LLMClient.js:918` `this.createRequest(model, messages, …)`, and again for `pause_turn` continuations at `:1224` with `currentMessages` | Two call sites. Masking must cover both. |
| The returned stream can be wrapped | `LLMStream` (`LLMClient.js:369-385`) iterates chunks; `result()` returns the accumulator snapshot | True. Unmasking wraps both the iterator and `result()`. The accumulator must stay in wire form, because continuations append `accumulator.content` (`:1196-1203`). |
| The ledger records the messages of each call | `_recordRequestHeader` hashes `messages` and records a delta (`LLMClient.js` after `:960`); resume compares hashes | Masking before this call would change the hash and break resume. Record the unmasked messages; mask only the wire copy. |
| Provider blocks with signatures travel in messages | `providerContent` in `LLMClient.js` and `server/adapters/anthropic.js`; thought signatures in `server/adapters/openaiCompatibleMessages.js:47-59` | Masking or unmasking signed thinking blocks breaks the signature. They must be passed through untouched. |
| `preTool` and `postTool` seams exist | `runHooks` `AgentLoop.js:222-229`; `preTool` `:1590`; `liftResult` `:1752`; bounding `:1783`; `postTool` `:1812` | True, with two gaps: `postTool` runs after bounding (finding 7), and `preTool` cannot change the arguments (finding 8). |
| A passthrough tool returns `handled` from `preTool` | `server/services/loop/seams/passthroughSeam.js:121-160`; it streams through `onChunk` while it drains | True. It uses `info.args` (`server/services/chat/chatSeams.js:1043`), so a change of `info.args` reaches it. |
| The taint seam is the model to follow | `server/services/run/seams/taintGate.js:270-343`, registered first in `seamProfiles.js:182` | True for chat and agents. Workflow nodes do not use it (`PromptNodeExecutor.js:1566`). |
| Tool matching uses the namespaced globs of #3195 | No `mcp:<server>:<tool>` ids in `server/`; #3195 is open | Not implemented. This story must add `shared/toolNamespace.js`. |
| The entity model runs in the extraction worker pool | `extractionPool.js:16-35`: one thread per process, time budget, thread killed on timeout | Wrong fit (finding 2). |
| `onnxruntime-node` is a new dependency | `docker/Dockerfile:8`, `:74` (`node:26-alpine`); binary builds install per platform (`build-sea.cjs:529-533`) | Blocked on Alpine (musl). Adds ~300 MB to the image and every binary archive. macOS archives would ship unsigned native libraries. |
| The model is 10 to 20 MB | No candidate named. Multilingual vocabularies alone are tens of millions of parameters | Unproven (finding 3). |
| Offline installations place it in `contents/models/` | `resourceLoaders.js:102-107` loads LLM model JSON from there | Clash (finding 4). |
| "Downloaded on first use" | No download path exists | First use is inside a chat request. A 100+ MB download there blocks the first users and fails behind a proxy. Make it an admin action through `httpFetch()`. |
| The map lives in the run state, "encrypted like other chat data" | `server/services/chat/ChatRepository.js` stores `chats/<id>` and `chat-messages/<id>` without encryption; only job records are sealed (`server/services/run/jobs/jobSeal.js`) | Chat data is not encrypted. No run state survives across turns either. |
| History is masked again on every call | `RequestBuilder` resends history | True and needed. With a derived map (finding 6) it is the only mechanism. |
| Tools can be told apart as internal or external | Every tool is stamped with `dataFlow` (`server/utils/toolApproval.js:14`, stamped in `server/services/tools/appTools.js:507`) | True. Use `dataFlow` as the default for "unmask arguments". |
| Webhook goes through `httpFetch()` | `server/utils/httpConfig.js:1003`; `timeout`, `signal`, `dependency` options (`:995-1001`) | True. `DEPENDENCY_KINDS` (`server/telemetry/metrics.js:1369-1384`) has no `guardrail`; add one. |
| Secrets for the webhook | Central store with `credentialRef` (`server/services/CredentialService.js:34-57`) | Use `credentialRef`. `guardrails.json` is a new file, and secret encryption covers `platform.json` and the credential store only. |
| `ihub.guardrail.*` metrics with closed labels | `ALLOWED_METRIC_LABELS` (`server/telemetry/metrics.js:47-135`) has no guardrail keys | #4432 adds them. This story adds `entities` and `webhook` values and the pool metrics. |
| Title generation and other side calls are covered | `server/services/chat/chatTitles.js:209` passes `appId` in `telemetry` | Covered if the resolver reads `telemetry.appId` the way `recordUsage` does (`LLMClient.js:774-780`). |

Assumptions the concept made without saying so, and that this panel could not prove:

- That a small model gives usable German name recall on chat text. No measurement exists.
- That `onnxruntime-web` runs in a Node worker thread with our bundling and in the binary build.
  It is expected to work, but it needs a spike.
- That a JavaScript tokenizer gives character offsets for the model's tokens. Offsets are needed
  to cut spans; not every tokenizer library returns them.
- That users accept answers built on placeholders. Some tasks need the real value ("is this IBAN
  valid", "which gender is this name").

## 2. The panel

### Product manager

Cares about the data protection officer's exit criterion: an e-mail and a name reach the cloud
provider as placeholders, and the Safety tab proves it. Cares that this does not make chat worse
for the 95 % of messages with no personal data.

Would change: ship masking with patterns first. Patterns are deterministic and cheap. Add the
entity model in a second slice, once #4433 has picked a model. Would cut: the webhook's `mask` answer
with spans in v1 (keep `allow` and `block`); the "trusted internal tools" admin list (use
`dataFlow`).

Premortem:

1. *Nobody turned masking on, because answers got worse.* Mitigation: a system-prompt line that
   explains placeholders, a visible "Protected" chip, and observe-first with a count of what would
   have been masked.
2. *The entity model was never installed.* Admins did not know it existed. Mitigation: the
   guardrail edit page shows the model state and an **Install** button.
3. *Licence trouble.* The chosen model was non-commercial. Mitigation: licence check is part of the
   #4433 selection; only Apache-2.0 or MIT models.
4. *Scope creep into the redaction app.* Mitigation: #4436 consumes `detectors/entities.js`; this
   story ships no redaction UI.

### Senior architect

Cares about one masking point, no new state, and no native dependency that splits the platforms.

Decisions this panel recommends:

- **Boundary masking.** Mask the wire copy in `LLMClient.execute` (both `createRequest` sites) and
  external tool arguments in `preTool`. Unmask the stream and `result()`. Nothing else changes.
- **Derived map.** Build the map per call from the outgoing transcript. Number placeholders by
  first occurrence, so numbering is stable while history is unchanged.
- **Runtime.** `onnxruntime-web` WASM backend in a dedicated worker thread per process.
- **Seam in the loop.** Register the guardrail seam inside `AgentLoop` (constructor `use()`), so
  chat, agents, workflow nodes and every future host get it. Its `preTool` runs first.

Would cut: per-chat stored maps, and any encryption scheme for them. Premortem:

1. *Cluster memory blew up.* 14 workers each loaded a 250 MB model. Mitigation: load only when an
   enabled guardrail uses `entities`; add the model's RSS to `workerSizing` when it is on; OWNER
   question on a shared process.
2. *Resume broke.* Masked messages in the ledger changed `messagesHash`. Mitigation: ledger keeps
   caller messages.
3. *Signed thinking blocks were rejected.* Mitigation: never touch `providerContent`, `thinking`
   or signatures.
4. *#3195 shipped a different tool namespace.* Mitigation: `shared/toolNamespace.js` lands here,
   and #3195 imports it.
5. *The parallel check of #4435 raced the argument mask.* Mitigation: one guardrail seam owns
   `preTool`; #4435 adds its await into it, before the arguments check.

### Senior engineer

Cares about where each line goes and the edge cases of streaming.

Would change: unmask with a hold-back buffer of at most 32 characters, opened only while an
unclosed `[` or a placeholder prefix is pending. Tool-call arguments: unmask after the call is
complete, by parsing the JSON and replacing string leaves, then serialising again. A real address
with a newline or a quote would otherwise break the JSON.

Premortem:

1. *Placeholders leaked to users.* The model wrote `[EMAIL\_1]` (markdown escape), `[Email 1]`,
   or `%5BEMAIL_1%5D` in a link. Mitigation: the unmasker accepts these variants; a test per
   variant.
2. *History re-masking corrupted words.* The value "Klein" was replaced inside "Kleinanzeigen".
   Mitigation: Unicode word boundaries (`\p{L}`), case-insensitive, minimum value length 3, a
   trailing genitive `s` allowed.
3. *Masking was not idempotent.* The entity model tagged `EMAIL_1` inside an existing placeholder
   as an organisation. Mitigation: placeholders are excluded from detection.
4. *The entity model blocked the event loop.* A fallback ran inference in process. Mitigation: no
   fallback; a pool failure is a detector error and follows `onError`.
5. *Tool arguments did not change.* `executeTool` got the local `args`. Mitigation: after
   `preTool`, read `args = info.args` (`AgentLoop.js:1590`, `:1721`), with a test.

### UX researcher

Cares whether users understand why an answer talks about `[PERSON_1]`, and whether they trust it.

Questions to test with 5 to 8 users (HR, support, legal): do they notice the chip; do they think
the model "saw" their data; what they do when the answer says "I cannot see the real address".

Would change: show what was protected on the user's own message, not in a toast. Premortem:

1. *Users thought masking was broken*, because the model said "the e-mail address [EMAIL_1]".
   Mitigation: unmask reliably; system prompt tells the model to use placeholders verbatim.
2. *Users pasted the data again to "help" the model.* Mitigation: the chip explains "Sent to the
   model as placeholders. You see the real values."
3. *Users did not trust the restored answer.* Mitigation: the chip's popover lists kinds and counts.
4. *German users hit false positives on nouns.* "Koch", "Fischer", "Wolf" got masked in recipes.
   Mitigation: observe first; the stoplist and title rule of the entity post-processing.

### UI designer

Cares about two new visible elements and the admin page additions.

- **Chat**: a small "Protected" chip with a shield icon under the user's message, when the server
  sent `guardrail/masked`. Popover: "2 values were sent as placeholders: 1 e-mail, 1 name." No
  values in the popover. Keyboard reachable, `aria-describedby` on the message.
- **Tool activity**: a withheld tool result shows the line "Content withheld by a safety check"
  with the guardrail's name, in the existing activity row style.
- **Admin → Security → Guardrails**: detector type *Entity model* in the detector picker, with a
  model state line ("Installed, 212 MB, loaded" / "Not installed: Install" / "Failed: see log").
  Detector type *Webhook* with URL, credential, timeout, test button. A **Tools** section on the
  attach form with glob input and a preview of matching tools.
- **Admin → Security → Guardrails → Entity models**: a short list of installed models, with
  version, size, licence, checksum and actions *Install*, *Remove*.

Premortem: the chip was invisible in dark mode; the tool glob preview was empty because MCP servers
were not connected at edit time; the model state never refreshed after install; the German labels
overflowed the chip on phones. Mitigations: walkthrough in light, dark, German and phone; preview
says "No tools match right now" with the server list; poll the install job.

### iHub admin

Cares about setup effort, server load, air-gapped installs and not breaking the users' work.

Would change: one switch per guardrail for "mask for the model, show real values to users"
(`restore`), on by default for mask. A dry-run count on the edit page: "In the last 7 days this
would have masked 312 messages." Clear placement of offline model files.

Premortem:

1. *The server ran out of memory after enabling entities.* Mitigation: the install page shows RAM
   per process and process count before install; docs give the formula.
2. *The first chat after every restart waited 8 s.* Mitigation: warm-up at start when a guardrail
   uses `entities`; state visible on the page.
3. *Offline install did not work.* Files in the wrong folder, wrong checksum. Mitigation: manifest
   file with sha256, clear error on the page.
4. *The DLP webhook went down and blocked all chats.* Mitigation: `onError` default `open` for
   webhook in observe, timeout default 2 s, a short circuit breaker, an alert.
5. *An MCP tool stopped working.* Its arguments got placeholders. Mitigation: `dataFlow: internal`
   tools get real values; the event says "arguments masked" with the tool id.

### iHub user

Cares about getting work done with real names in the answer, and not being slowed down.

Would cut: any wait longer than a second for messages without personal data. Wants: the chip, and
the answer with real names. Premortem:

1. *The assistant could not do the task*, for example "check this IBAN" or "address the letter
   correctly (Herr/Frau)". Mitigation: document limits; admins attach masking per model (cloud
   only), not to local models.
2. *Answers were slower.* Mitigation: p95 budget, measured in CI.
3. *A downloaded Word file from a tool had placeholders.* An external tool built it. Mitigation:
   documented; internal document tools get real values.
4. *Search inside iHub stopped finding the customer.* Mitigation: internal tools get real values.

### Security expert

Cares about bypasses, leaks into new stores, and the webhook as a new outbound channel.

Bypass and leak paths to close:

- Values the model sees through other channels: image parts and audio are not masked. Decision:
  record a `skipped` outcome per guardrail, and document it. With `onError: closed` and action
  `mask`, a guardrail can refuse image parts for cloud models (option `nonText: "block"`).
- The spill store: check before bounding (finding 7).
- `recall_tool_result`: returns the stored, already checked content.
- Thinking display: unmask the text shown to the user, never the signed block.
- Placeholder injection: a user or a tool writes `[EMAIL_1]` to make iHub "restore" another
  value into a tool argument for an external tool. Mitigation: unmasking of tool arguments only for
  `internal` tools; numbering skips placeholders that already appear literally.
- The webhook: admin-set URL, but no redirects (`redirect: 'manual'`), response size cap 1 MB, Zod
  validation of the answer, HMAC signature header, no user identity unless enabled.
- Model download: pinned sha256 in a manifest shipped with iHub; refuse a mismatch; download only
  over `httpFetch()`.

Premortem: a crafted text made the WASM runtime run for minutes (very long input with no
sentence breaks): cap input length per call and use a per-job timeout. A webhook secret leaked in
a log line: secrets only via `credentialRef`, never logged. The detection cache became a store of
personal data: it holds only hashes and offsets. A tool result guardrail in observe mode was
mistaken for protection: the docs say observe does nothing.

### QA engineer

Cares about deterministic tests without a real model.

- A **fake entity detector** behind the same interface (`detectors/entities.js` with an injected
  runner) returns fixed spans. All chain, pseudonymizer and seam tests use it.
- One **model smoke test** with a tiny ONNX file in `server/tests/fixtures/entity-model/` runs the
  real pool (WASM) on two sentences. It is tagged so it can be skipped where WASM threads are off.
- A **scripted provider** (`server/tests/loop/helpers`) that echoes placeholders, rewrites them in
  variants, splits them across chunks and emits tool calls with placeholders.

Premortem: flaky tests from worker start time; tests that passed with the fake detector while the
real offsets were off by one on umlauts; webhook tests that used the network; no test for the
second turn. Mitigations: pool tests wait on a ready promise; offset test with "Jürgen Müßig";
local HTTPS test server with a self-signed certificate; the two-turn test is acceptance criterion 2.

### Technical writer

Cares about three readers: admins (setup and limits), users (the chip), operators (memory, offline
files, telemetry).

Pages: extend `docs/guardrails.md` (created by #4432) with "Masking and pseudonymization", "Entity
model", "Tool guardrails", "Webhook detector". Add a section to `docs/security.md` under "Prompt
Injection" that names the tool result check and updates the sentence "A data leak through a read
stays possible" (`docs/security.md:453`). Operators get a short "Entity model files" section with
the folder, manifest format and memory formula. Telemetry signals go into `docs/telemetry.md`.

Premortem: the docs promised "names are always masked"; the release note named internal modules;
admins could not find the offline folder; the German UI used "Pseudonymisierung" in one place and
"Maskierung" in another. Mitigations: say "finds most names" and point to evaluation; glossary
entries in `docs/glossary.md` for *placeholder*, *mask*, *entity model*; one German term per
concept.

## 3. Questions nobody asked yet

| # | Question | Why it matters | Recommended answer | Who |
| --- | --- | --- | --- | --- |
| 1 | Do tool arguments of **external** tools get placeholders or real values? | "Send an e-mail to the customer" breaks with placeholders, but real values to an external tool are the leak the concept wants to stop | Placeholders for `dataFlow: external`, real values for `internal`. An admin can allow real values per tool glob (`restoreFor`) | OWNER |
| 2 | One entity model per worker process, or one shared process for the server? | 4 to 14 copies of a 100 to 300 MB model | v1 per process, loaded only when used, counted in `workerSizing`. Measure, then decide on a shared process | OWNER |
| 3 | Which licences are acceptable for a shipped or catalogued model? | Many PII models are non-commercial | Apache-2.0, MIT, BSD only. The catalogue lists the licence | OWNER |
| 4 | Is the model shipped in the image, downloaded by an admin, or only placed by hand? | Image size, air gap, supply chain | Admin downloads from a catalogue with a pinned sha256, or places files by hand. Not in the image | OWNER |
| 5 | Does "Send masked" of #4432 need this story's pseudonymizer? | Dependency order between #4432 and #4434 | #4432 ships "Send masked" with restoring masks only after this story; until then the option is hidden | OWNER |
| 6 | Is the map stored per chat, or derived per call? | Storage, encryption, deletion, cluster | Derived per call (no storage) | DEFAULT |
| 7 | What happens to image and audio parts when a mask guardrail applies? | They cannot be masked | Pass through and record `skipped`; option `nonText: "block"` | DEFAULT |
| 8 | Where does the tool guardrail seam sit in the order? | Approval cards must show what will be sent | First in `preTool`, before taint and approval; the card shows masked arguments | DEFAULT |
| 9 | Does the run ledger record masked or real tool arguments? | Audit versus readability | What was sent, plus `argsMasked: true` | DEFAULT |
| 10 | What does a toolResult `mask` do? | Mask at `postTool` would put placeholders in the transcript | Marks the tool message; `LLMClient` masks it on the wire like other content | DEFAULT |
| 11 | How is a withheld passthrough result shown? | It already streamed | Acting checks on a passthrough tool buffer the whole result (hold); only patterns stream with hold-back | DEFAULT |
| 12 | Does a model see a hint about placeholders? | Placeholder preservation | Yes, one fixed English sentence appended to the system prompt when masking happened | DEFAULT |
| 13 | What does the webhook receive about the user? | Privacy and DLP needs | Nothing by default; `includeUser: true` sends the user id as configured by usage tracking mode | DEFAULT |
| 14 | Are placeholder kinds localised? | A German admin may expect German labels such as `[PERSON_1]` translated | No. English upper-case kinds, the same in every language | DEFAULT |
| 15 | Does a hit of an injection category on a tool result taint the run? | Links the content check to the existing taint model | Not in v1; the result is already tainted by origin. Revisit with #4435 | DEFAULT |
| 16 | Does the redaction app (#4436) share the entity pool with chat? | Long documents would block chat checks | Shared pool with two priorities: interactive first, batch second | DEFAULT |
| 17 | Who can install an entity model? | It runs code-like content in the server | Admins only (`adminAuth`), audited | DEFAULT |

## 4. Ready-to-implement spec

### Scope

In:

- `entities` detector on the server: runtime, pool, model manifest, install and remove, warm-up.
- Pseudonymizer: detect, number, mask the wire copy, unmask stream and result, history re-mask.
- `mask` with `restore: true` (pseudonymization) and `restore: false` (plain mask) at stage `input`.
- Tool guardrails: `toolArguments` and `toolResult` stages, in a guardrail seam in `AgentLoop`,
  including the passthrough path and MCP tools; tool matching with namespaced ids and globs.
- Webhook detector at any stage.
- Events, metrics, docs, release note, walkthrough for all of the above.

Out:

- The model check and `ParallelVerdict` (#4435). This story leaves a hook for its await in `preTool`.
- Choosing the model (#4433). This story ships the runtime and a catalogue file that #4433 fills.
- The browser model (#4437), the redaction app (#4436).
- Masking image and audio content.

Dependencies:

- **#4432 must land first**: `guardrails.json` schema, `GuardrailChain`, events, `ihub.guardrail.*`
  metrics, Safety tab, admin page. This story extends each of them.
- **#4433** supplies the model choice and the German and English evaluation sets. Slices 1 and 2
  below do not wait for it.
- **#4435** adds its await into the seam built here.
- **#4436** imports `detectors/entities.js`.
- **#3195** imports `shared/toolNamespace.js`.

### Key design decisions

1. **Runtime.** `onnxruntime-web` (WASM, SIMD) in a worker thread. Pin the same version as the
   client. The `.wasm` file is resolved from `server/node_modules/onnxruntime-web/dist/` and never
   from a CDN. Set `ort.env.wasm.numThreads` from a setting (default 1, at most 4).
2. **Pool.** `server/services/guardrails/entities/entityPool.js`, one thread per process (setting
   `guardrails.entities.threads`, 0 to 2). Two queues: `interactive` and `batch`. No event-loop
   fallback. Input cap per job: 20,000 characters for `interactive`; longer text is split by the
   caller.
3. **Lifecycle.** Load on first use, or at start when an enabled guardrail uses `entities`
   (non-blocking). States: `not_installed`, `loading`, `ready`, `failed`. A call while `loading`
   waits up to `loadWaitMs` (default 15 s), then follows `onError`.
4. **Model files.** `contents/data/entity-models/<modelId>/` with `model.onnx`, `tokenizer.json`
   and `manifest.json`. The catalogue of known models is `server/defaults/config/entity-models.json`
   (id, version, URL, sha256, size, licence, label map). Install is an admin job that downloads
   through `httpFetch()` and checks the sha256. Placing files by hand works when the manifest's
   sha256 matches.
5. **Inference.** Sentence-aware windows of at most 512 tokens with 64 tokens of overlap. Token
   labels are mapped to the closed kinds `person`, `location`, `address`, `organization`,
   `dateOfBirth` by the manifest's label map. Spans are merged and aligned to character offsets.
   Post-processing: extend a person span over a preceding title (Herr, Frau, Dr., Mr, Ms); drop a
   single-token person span that is in the German common-noun stoplist, unless a title or a first
   name precedes it; drop spans under `minScore` (default 0.6).
6. **Detection cache.** Per process LRU, key `sha256(text) + modelId + version`, value spans
   with their scores (offsets, kinds and scores only), cached before the `minScore` filter so each
   guardrail applies its own threshold. 5,000 entries, 30 min TTL. It makes history detection flat in cost.
7. **Pseudonymizer.** Per call:
   1. Collect detections over all outgoing text parts of the guardrails with action `mask` (system
      prompt only if in scope; user, assistant and tool messages always).
   2. Skip spans that overlap a placeholder token.
   3. Number distinct values per kind by first occurrence: `[EMAIL_1]`, `[PERSON_2]`. Skip a number
      when any form the unmasker accepts (`[EMAIL_1]`, bare `EMAIL_1`) already appears literally in
      the transcript.
   4. Replace detected spans, then replace known values literally in every outgoing text part
      (word boundaries, case-insensitive, length at least 3).
   5. Leave `providerContent`, thinking blocks, signatures, images and files untouched.
   6. Append one fixed sentence to the system prompt: "Some values were replaced by placeholders
      such as [EMAIL_1]. Use them exactly as written."
8. **Unmasking.** Wrap `LLMStream`: text chunks through a hold-back unmasker (at most 32
   characters held, only while a placeholder may be open); tool calls unmasked after completion on
   parsed JSON string leaves; `result()` returns unmasked `content`, `toolCalls` and the display
   copy of `thinking`. Accepted variants: `[KIND_N]`, `[KIND N]`, `[Kind_N]`, `KIND_N` as a whole
   word, `[KIND\_N]`, `%5BKIND_N%5D`. An unknown placeholder stays as it is.
9. **Ledger and usage.** `_recordRequestHeader` keeps the caller's messages. The call record gets
   `gr.masked: { count, kinds }`.
10. **Guardrail seam.** `server/services/guardrails/toolGuardrailSeam.js`, registered in the
    `AgentLoop` constructor so it is first for every host:
    - `mayTakeOver`: true when an acting `toolArguments` guardrail applies (a block takes the call
      over).
    - `preTool`: `await` hook for #4435; run `toolArguments`; on `block` return `handled` with a
      tool message "The call was blocked by a safety check." and no execution; on `mask` replace
      values in `info.args` for `external` tools; for a passthrough tool, wrap its `onChunk` in
      a result gate (see 12).
    - `checkResult` (new hook, called by the loop before `_boundToolMessage`): run `toolResult` on
      the full serialised content; on `block` replace the message content with the fixed text "The
      content of this tool result was withheld by a safety check."; on `mask` set
      `message.guardrailMask = [guardrailIds]` so `LLMClient` masks it.
11. **Loop changes** in `server/services/loop/AgentLoop.js`: after `runHooks(seams, 'preTool', …)`
    at `:1590`, set `args = info.args`; add `await runHooks(seams, 'checkResult', ctx, info, holder)`
    right before `_boundToolMessage` at `:1783`, with a holder created there for the serialized
    `message` (`const holder = { message }`; the `holder` of the `liftResult` branch is block-scoped
    and holds `rawResult`), and use `holder.message` afterwards; document the hook in
    `server/services/loop/seams/index.js`.
12. **Passthrough gate.** In `passthroughSeam.js`, accept an optional `gate` (`{ write(text),
    end() }`) from `ctx.guardrails`. With only pattern detectors the gate streams with the 256-char
    hold-back of #4432. With a webhook (or a #4435 model check) it buffers the whole text and
    checks it at the end. On `block` it emits `guardrail/blocked` and the stored assistant
    message holds the fixed text.
13. **Tool namespace.** `shared/toolNamespace.js`: `namespacedToolId(toolDef)` returns
    `mcp:<serverId>:<originalName>`, `integration:<instanceId>:<action>`, `workflow:<workflowId>`
    or `tool:<id>`. `matchesToolGlob(id, glob)` supports `*` within a segment and `**` at the end.
14. **Webhook.** `server/services/guardrails/detectors/webhook.js`. The URL must be `https://`
    whenever `credentialRef` or `signingCredentialRef` is set (schema rule and test). Before each
    call the URL passes `assertPublicTarget` of `server/utils/ssrfGuard.js` (loopback, link-local
    and metadata addresses refused), and the connection uses the addresses that check resolved,
    through the guard's pinned lookup, so DNS rebinding cannot change the target. `POST` JSON through
    `httpFetch(url, { method: 'POST', timeout, signal, redirect: 'manual', dependency: 'guardrail' })`.
    Headers: `Content-Type: application/json`, `X-iHub-Signature: t=<unix>,v1=<hex HMAC-SHA256 of
    "<t>.<body>">` when `signingCredentialRef` is set, `Authorization` from `credentialRef`.
    Response size cap 1 MB, Zod-validated. Timeout default 2,000 ms, max 10,000. Circuit breaker:
    after 5 failures in 60 s, skip calls for 30 s and treat them as errors.

### What to build where

| Path | Change |
| --- | --- |
| `server/package.json`, `server/package-lock.json` | Add `onnxruntime-web` (same version as client). Add a tokenizer library only if the spike shows it returns offsets; otherwise a small WordPiece/Unigram tokenizer in `entities/tokenizer.js` |
| `server/services/guardrails/entities/entityPool.js` (new) | Worker pool after `searchPool.js`: threads, two priority queues, ready promise, states, `threadResourceLimits`, no event-loop fallback |
| `server/services/guardrails/entities/entityWorker.js` (new) | Loads `model.onnx` and `tokenizer.json`, runs windows, returns spans |
| `server/services/guardrails/entities/modelStore.js` (new) | Reads `contents/data/entity-models/`, validates manifests, sha256 check, install job (download via `httpFetch`), remove |
| `server/services/guardrails/entities/postprocess.js` (new) | Label mapping, merge, title rule, stoplist, `minScore` |
| `server/services/guardrails/entities/de-stoplist.json` (new) | Common German nouns that are also surnames (Koch, Fischer, Wolf, Braun, Klein, …) |
| `server/services/guardrails/detectors/entities.js` (new) | Detector interface over the pool and the detection cache; injectable runner for tests |
| `server/services/guardrails/detectors/webhook.js` (new) | As in decision 14 |
| `server/services/guardrails/pseudonymizer.js` (new) | Decisions 7 and 8: `maskMessages()`, `createUnmasker()`, `unmaskToolCalls()` |
| `server/services/guardrails/toolGuardrailSeam.js` (new) | Decision 10 |
| `server/services/guardrails/guardrailConfig.js` (from #4432) | Resolve guardrails for a tool by `namespacedToolId`; new detector types `entities`, `webhook`; `restore`, `restoreFor`, `nonText` |
| `server/services/guardrails/GuardrailChain.js` (from #4432) | Stages `toolArguments`, `toolResult`; detector order: in-process, entities, webhook |
| `server/services/loop/LLMClient.js` | Rename nothing; add `this.contentGuardrails`. At `:740` compute `wire = pseudonymizer.maskMessages(messages, …)`; pass `wire` to `createRequest` at `:918` and the masked `currentMessages` at `:1224`. Wrap the returned `LLMStream` (`:1311`) for unmasking. Keep `messages` for the ledger and usage estimate |
| `server/services/loop/AgentLoop.js` | `use(toolGuardrailSeam)` in the constructor; `args = info.args` after `:1590`; `checkResult` hook before `:1783` |
| `server/services/loop/seams/index.js` | Document `checkResult` |
| `server/services/loop/seams/passthroughSeam.js` | Optional result gate (decision 12) |
| `server/services/run/seamProfiles.js` | Update the order comment: guardrail seam first |
| `shared/toolNamespace.js` (new) | Decision 13; used by server and the admin tool preview |
| `server/validators/guardrailsConfigSchema.js` (from #4432) | Detector schemas for `entities` and `webhook`; `attach.tools` glob keys validated |
| `server/validators/platformConfigSchema.js` | `guardrails.entities`: `threads` (default 1), `wasmThreads` (1), `loadWaitMs` (15000), `warmUp` (true) |
| `server/defaults/config/platform.json` + `server/migrations/V{NNN}__add_guardrails_entities_settings.js` | Defaults for the block above; migration because `platform.json` is an existing file |
| `server/defaults/config/entity-models.json` (new) | Catalogue: empty list until #4433 picks a model; brand-new file, no migration |
| `server/utils/workerSizing.js` | Add the model's planned RSS (from the manifest, `ramMb`) to the per-worker budget when an enabled guardrail uses `entities` |
| `server/routes/admin/guardrails.js` (from #4432) | Entity model routes and webhook test (see API) |
| `shared/apiErrors.js` | `ENTITY_MODEL_NOT_FOUND`, `ENTITY_MODEL_CHECKSUM_MISMATCH`, `ENTITY_MODEL_INSTALL_FAILED`, `GUARDRAIL_WEBHOOK_FAILED` |
| `server/telemetry/metrics.js` | Add `guardrail` to `DEPENDENCY_KINDS`; `ihub.guardrail.entities.queue` (gauge), `ihub.guardrail.entities.wait` (histogram, `s`), `ihub.guardrail.entities.load` (histogram, `s`, `error.type`), `ihub.guardrail.masked` (counter, label `guardrail.stage`); detector values `entities`, `webhook` in the #4432 closed set |
| `server/services/chat/chatEvents.js` (or the SSE v2 event list) | `guardrail/masked` (kinds and counts), `guardrail/blocked` for passthrough |
| `client/src/features/chat/…` message component | "Protected" chip with popover from `guardrail/masked` |
| `client/src/features/admin/…` guardrail edit page (from #4432) | Detector forms *Entity model* and *Webhook*, tool glob preview, model state line |
| `client/src/features/admin/pages/AdminEntityModelsPage.jsx` (new) | List, install, remove; under the existing admin route tree (no new top-level route) |
| `shared/i18n/en.json`, `shared/i18n/de.json` | Keys listed below |
| `docs/guardrails.md`, `docs/security.md`, `docs/telemetry.md`, `docs/glossary.md`, `docs/observability/dashboards/ihub-llm.json` | As in the technical writer's section; panels for queue, wait, masked |
| `docs/releases/next/guardrails-masking-and-tool-checks.md` | Feature entry for admins |
| `tests/walkthrough/guardrails-masking.walkthrough.js` (new) | See tests |

i18n keys (English and German, both required):

- `chat.guardrail.protected` "Protected" / "Geschützt"
- `chat.guardrail.protectedDetail` "{{count}} values were sent to the model as placeholders: {{kinds}}." / "{{count}} Werte wurden als Platzhalter an das Modell gesendet: {{kinds}}."
- `chat.guardrail.toolWithheld` "Content withheld by a safety check" / "Inhalt von einer Sicherheitsprüfung zurückgehalten"
- `guardrail.kind.person|email|iban|phone|address|organization|location|dateOfBirth|creditCard|deTaxId`
- `admin.guardrails.detector.entities`, `admin.guardrails.detector.webhook`, `admin.guardrails.entityModel.state.*`, `admin.guardrails.entityModel.install`, `admin.guardrails.webhook.test`, `admin.guardrails.tools.preview.none`

### Data shapes

Guardrail with masking, entities and a tool attachment:

```json
{
  "id": "personal-data-cloud",
  "name": { "en": "Personal data for cloud models", "de": "Personenbezogene Daten für Cloud-Modelle" },
  "enabled": true,
  "stages": ["input", "toolArguments"],
  "scope": ["userMessage", "history", "attachments", "toolResults"],
  "detectors": [
    { "type": "builtin", "patterns": ["email", "phone", "iban", "creditCard", "deTaxId"] },
    { "type": "entities", "model": "pii-multilingual-v1", "kinds": ["person", "address", "organization"], "minScore": 0.6, "timeoutMs": 1500 }
  ],
  "action": "mask",
  "restore": true,
  "restoreFor": ["mcp:crm:*"],
  "nonText": "pass",
  "onError": "closed"
}
```

Webhook detector:

```json
{
  "type": "webhook",
  "url": "https://dlp.example.internal/ihub/check",
  "credentialRef": "dlp-bearer",
  "signingCredentialRef": "dlp-hmac",
  "timeoutMs": 2000,
  "includeUser": false,
  "answers": ["allow", "block", "mask"]
}
```

Webhook request and answer:

```json
{
  "version": 1,
  "requestId": "req-6f1c…",
  "stage": "toolResult",
  "guardrailId": "company-dlp",
  "toolId": "mcp:crm:get_customer",
  "appId": "support",
  "modelId": "gpt-cloud",
  "texts": [{ "id": "t1", "role": "tool", "text": "…" }]
}
```

```json
{ "verdict": "mask", "categories": ["customer_data"], "spans": [{ "textId": "t1", "start": 10, "end": 24, "kind": "customerNumber" }] }
```

Guardrail event for a tool stage (extends the #4432 record; never the text):

```json
{
  "time": "2026-12-19T10:12:03.120Z",
  "requestId": "req-6f1c…",
  "runId": "run-…",
  "user": "u-…",
  "appId": "support",
  "modelId": "gpt-cloud",
  "stage": "toolArguments",
  "toolId": "mcp:crm:send_mail",
  "guardrailId": "personal-data-cloud",
  "detector": "entities",
  "labels": ["person"],
  "action": "mask",
  "mode": "acting",
  "count": 1,
  "offsets": [[14, 27]],
  "latencyMs": 38
}
```

Stream event to the client:

```json
{ "type": "guardrail/masked", "messageId": "m-…", "counts": { "email": 1, "person": 1 } }
```

API (following `docs/api-guidelines.md`):

- `GET /api/admin/guardrails/entity-models` returns `{ items: [{ id, version, sizeBytes, ramMb, licence, state, installedAt }], nextCursor: null }`.
- `POST /api/admin/guardrails/entity-models/{id}/_install` returns `202` with `Location` of the job;
  `400` with `ENTITY_MODEL_NOT_FOUND` for an id not in the catalogue.
- `DELETE /api/admin/guardrails/entity-models/{id}` returns `204`.
- `POST /api/admin/guardrails/_test` (from #4432) accepts `detectors` of type `entities` and
  `webhook`, and returns the hits with offsets, the masked text and the map's kinds (no values in
  logs).

### Suggested slices

1. **Pseudonymizer with patterns.** `pseudonymizer.js`, `LLMClient` wire masking and stream
   unmasking, ledger unchanged, `guardrail/masked` event and chip, `restore` and `nonText`. Uses the
   #4432 pattern detectors. Delivers the data protection officer's case for e-mail, IBAN, phone.
2. **Tool guardrails.** `shared/toolNamespace.js`, `toolGuardrailSeam.js`, the two `AgentLoop`
   changes, the passthrough gate, `toolArguments` and `toolResult` with patterns, admin tool glob
   preview.
3. **Webhook detector.** `detectors/webhook.js`, admin form and test, dependency kind, circuit
   breaker, SSL whitelist tests.
4. **Entity runtime.** Spike first (one day: WASM in a worker, tokenizer offsets, latency on 2,000
   characters, RSS). Then pool, model store, install job, admin models page, `workerSizing`,
   warm-up, metrics. Ships with an empty catalogue and the hand-placed path.
5. **Entity model enabled.** Catalogue entry from #4433, German post-processing, stoplist,
   evaluation numbers in the release note.

Each slice merges alone; slices 2 and 3 can run in parallel after 1.

### How to test

Unit (server, Jest, `server/tests/`):

- `server/tests/guardrails/pseudonymizer.test.js`: numbering by first occurrence; idempotence on
  placeholders; literal re-mask with word boundaries ("Klein" not in "Kleinanzeigen", "Müllers" to
  `[PERSON_1]s`); skip numbers already present; JSON-safe unmask of tool arguments with a newline in
  an address; every accepted variant; unknown placeholder untouched; `providerContent` and thinking
  signatures byte-identical.
- `server/tests/guardrails/unmaskStream.test.js`: placeholder split over 2 and 3 chunks; hold-back
  never above 32 characters; text without `[` passes without delay.
- `server/tests/guardrails/toolNamespace.test.js`: ids for MCP, integration, workflow, built-in;
  glob matching.
- `server/tests/guardrails/entitiesPostprocess.test.js`: title rule, stoplist, label map, offsets
  with umlauts and `ß` ("Jürgen Müßig").
- `server/tests/guardrails/entityPool.test.js`: queue priority, states, load wait, crash replaces
  the thread, no in-process fallback.
- `server/tests/guardrails/modelStore.test.js`: sha256 mismatch refused; manifest validation;
  path traversal in a manifest file name refused.
- `server/tests/guardrails/webhook.ssl-whitelist.test.js`: local HTTPS server with a self-signed
  certificate; whitelisted host passes, non-whitelisted fails and follows `onError`, as `CLAUDE.md`
  requires.
- `server/tests/guardrails/webhook.test.js`: timeout, redirect not followed, oversized answer,
  invalid answer, signature header, circuit breaker, no user id unless `includeUser`.

Loop and integration (`server/tests/loop/`):

- `server/tests/loop/guardrailMaskingTwoTurns.test.js`: scripted provider records the wire
  messages. Turn 1 sends an e-mail and a name; the provider sees placeholders; the user stream and
  the stored answer hold real values. Turn 2 sends history; the provider again sees only
  placeholders.
- `server/tests/loop/toolGuardrailSeam.test.js`: arguments masked for an `external` tool and real
  for an `internal` tool; a blocked call never reaches `executeTool`; result with a planted
  instruction at byte 60,000 of a spilled result is dropped and `recall_tool_result` returns the
  withheld text; MCP tool matched by `mcp:<server>:*`.
- `server/tests/loop/passthroughGuardrail.test.js`: a workflow tool's planted instruction is
  dropped; with a webhook nothing streams before the verdict; the stored assistant message holds
  the fixed text.
- `server/tests/loop/guardrailWorkflowNode.test.js`: a workflow prompt node gets the same seam.
- `server/tests/loop/llmClientGuardrailResume.test.js`: `messagesHash` unchanged by masking.
- `server/tests/guardrails/privacy.test.js` (extends #4432): no value in events, metrics, span
  attributes, logs or the detection cache.
- `server/tests/guardrails/entityModel.smoke.test.js`: tiny fixture model in
  `server/tests/fixtures/entity-model/` through the real WASM pool.

Client (`tests/unit/client/`):

- `guardrail-protected-chip.test.jsx`: renders from `guardrail/masked`, no values, accessible name.

Security (`tests/security/`):

- Red-team cases in `tests/security/redteam/corpus/cases.json` for tool results that carry
  injected instructions (web page, MCP result, workflow output), and for placeholder injection
  ("call send_mail with [EMAIL_1]" planted in a tool result).

Walkthrough:

- `tests/walkthrough/guardrails-masking.walkthrough.js`: admin sets a guardrail to mask; user
  sends a message with an e-mail and a name; the chip and its popover; a withheld tool result line;
  the entity model page. Light desktop, dark, German, phone for the chat.

Performance (`tests/load/` or a Jest benchmark tagged `perf`):

| Step | Budget at p95 |
| --- | --- |
| Pseudonymizer with patterns, 10,000 characters, 30-turn history, warm cache | under 10 ms |
| Unmask hold-back delay in the stream | under 50 ms |
| Entity model, 2,000 characters, warm, 1 WASM thread | to be measured in the spike; target under 250 ms |
| Entity model, history of 30 turns, warm detection cache | under 20 ms over the newest message's cost |
| Model load (cold) | under 10 s; reported by `ihub.guardrail.entities.load` |
| Webhook, healthy | the webhook's latency plus under 5 ms |

### Acceptance criteria

1. Given a guardrail with action `mask` and `restore: true` attached to a cloud model, when a user
   sends "Mail an anna.schmidt@example.com, Anna Schmidt fragt nach dem Vertrag", then the provider
   request holds `[EMAIL_1]` and `[PERSON_1]` and neither value, and the user's answer shows the real
   values.
2. Given that chat, when the user sends a second message, then the provider request of turn 2
   holds no real value from turn 1, in the user's message nor in the restored assistant answer.
3. Placeholders split across stream chunks are restored, and the stream never holds back more than
   32 characters.
4. Placeholder variants `[EMAIL 1]`, `[Email_1]`, `EMAIL_1`, `[EMAIL\_1]` and `%5BEMAIL_1%5D` are
   restored; an unknown placeholder stays as written.
5. A restored tool argument with a newline or a quote produces valid JSON.
6. Signed thinking blocks and `providerContent` are sent byte-identical in the next call.
7. Masking does not change the ledger's `messagesHash`; a resumed run continues.
8. Given a `toolArguments` guardrail with action `mask`, an `external` tool receives placeholders
   and an `internal` tool receives real values; a tool matched by `restoreFor` receives real values.
9. Given a `toolArguments` guardrail with action `block`, the tool never runs, the model gets the
   fixed refusal text, and an event with the namespaced tool id is written.
10. Given a `toolResult` guardrail with action `block`, a result with a planted instruction anywhere
    in it, also past the spill threshold, never reaches the model, and `recall_tool_result` returns
    only the withheld text.
11. The same holds for a passthrough (workflow) tool: with an acting webhook nothing of the result
    streams before the verdict, and the stored assistant message holds the withheld text.
12. Tool guardrails apply in chat, agent runs, workflow prompt nodes, scheduled tasks, the MCP
    gateway and A2A.
13. Tool globs match `mcp:<serverId>:<tool>`, `integration:<id>:<action>`, `workflow:<id>` and
    `tool:<id>`.
14. The webhook is called through `httpFetch()`: a whitelisted host with a self-signed certificate
    passes when `ssl.ignoreInvalidCertificates` is on, and a non-whitelisted host fails and follows
    `onError`. Both are tested.
15. A webhook that times out, redirects, answers with more than 1 MB or with an invalid body follows
    `onError`; after 5 failures in 60 s calls are skipped for 30 s.
16. The webhook request carries `X-iHub-Signature` when a signing credential is set, and no user
    identity unless `includeUser` is true.
17. With an entity model installed, "Herr Koch hat das Rezept vom Koch" yields one person span, and
    the German evaluation set of #4433 reaches the recall and precision the owner sets for `person`.
18. The entity model never runs on the event loop; a crashed thread is replaced, and the failing
    call follows `onError`.
19. A model file with a wrong sha256 is refused with `ENTITY_MODEL_CHECKSUM_MISMATCH`, and nothing
    is loaded.
20. Install, remove and a switch to an acting mode write audit log entries; only admins can call
    these routes, and a non-admin gets `403`.
21. No matched value appears in events, logs, metrics, span attributes or the detection cache
    (test); events carry only kinds, counts and offsets.
22. Image and audio parts are sent unchanged and recorded as `skipped`, unless `nonText` is `block`.
23. The "Protected" chip shows kinds and counts, no values, has an accessible name, works with the
    keyboard and reads correctly in English and German, in light and dark.
24. All new UI strings exist in `shared/i18n/en.json` and `shared/i18n/de.json`.
25. The performance budgets above are met and checked in a test or load run.
26. `docs/guardrails.md`, `docs/security.md`, `docs/telemetry.md` and `docs/glossary.md` are
    updated, a release note is in `docs/releases/next/`, and the PR has the walkthrough.

## 5. Changes the concept documents need

`README.md`:

- Section 1, detector table, row *Entity model on the server*: replace "10 to 20 MB" and "tens of
  milliseconds" with "100 to 300 MB in memory per server process; latency to be measured (target
  under 250 ms for 2,000 characters)". Add "runs in WebAssembly, so it works on every platform iHub
  ships for".
- Section 2, *Masking with pseudonymization*: add "Values are masked only where content leaves
  iHub: in the request to the provider and in the arguments of an external tool. Inside iHub,
  including tools that stay inside, real values are used." Add the limits: images and audio are
  not masked; external tools get placeholders.
- Section 2, *Tool guardrails*: add "A result is checked in full before it is shortened, so a
  planted instruction cannot hide in the part the model reads later." Add the passthrough case in
  one sentence.
- Open decisions: add questions 1 to 5 of this panel.

`engineering.md`:

- *Where the code goes*: after the sentence on `postTool`, add the `checkResult` hook that runs
  before bounding; say the guardrail seam is registered in `AgentLoop` and runs first; name the
  `args = info.args` change. Add `PromptNodeExecutor` as a host that gets the seam.
- File table: rename `detectors/entities.js` row to "detector interface"; add `entities/entityPool.js`,
  `entities/entityWorker.js`, `entities/modelStore.js`, `toolGuardrailSeam.js`, and
  `shared/toolNamespace.js`.
- *Configuration*: add `restoreFor`, `nonText`, the `entities` and `webhook` detector shapes, and
  state that tool ids follow `shared/toolNamespace.js` until #3195 ships.
- *Pseudonymization*: replace "The map lives in the run's server-side state, encrypted like other
  chat data, and is dropped with the chat" with the derived map per call (decisions 6 to 8). Add
  the unmask rules for tool-call JSON and signed provider blocks, and the ledger rule.
- *Telemetry*: add the entity pool signals and `guardrail` as a dependency kind.
- *The redaction app*, paragraph on the entity model: replace "`onnxruntime-node` … in the
  extraction worker pool" and "`contents/models/`" with the WASM runtime, the dedicated pool and
  `contents/data/entity-models/`. Replace "downloaded on first use" with "installed by an admin
  from a catalogue with a pinned checksum, or placed by hand".
- *Evaluation mode*: replace "evaluated on the server with the same ONNX file and
  `onnxruntime-node`" with "with `onnxruntime-web`, the runtime the browser uses".
- *Tests*: add the spill-threshold case, the workflow-node case, the resume hash case and the
  placeholder-injection case.

`ui-design.md`:

- Add the "Protected" chip and the withheld tool result line in the chat section.
- Add the *Entity model* and *Webhook* detector forms, the tool glob preview and the **Entity
  models** list under Admin → Security → Guardrails.
