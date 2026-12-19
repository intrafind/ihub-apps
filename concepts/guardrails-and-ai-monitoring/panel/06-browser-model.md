> **Status:** panel input for issue #4437. Where this and the concept README differ, the README wins once updated.

# Panel: PII model in the browser (#4437)

This story adds level 2 of the browser check: a small PII model that runs in the user's browser.
It finds names and addresses while the user types, next to the level 1 patterns of #4432. With
**Send masked**, those values never leave the device.

The browser check is a convenience and a privacy gain. It is never a control on its own. The
server guardrails (#4432 patterns, #4434 entity model) stay the control.

## 1. The concept against the code

### What holds

| Claim in the concept | Evidence | Verdict |
| --- | --- | --- |
| `onnxruntime-web` can run in the client | Already a dependency, pinned: `client/package.json` (`"onnxruntime-web": "1.31.1"`). Voice mode runs Silero VAD on it. | Holds, and better than assumed: no new runtime dependency. |
| Served by iHub, no CDN | Precedent: `client/vite-plugins/vite-plugin-vad-assets.js:30-66` copies the ORT runtime from `node_modules` into `dist/vad/`; `client/vite-plugins/vad-asset-files.js:6-9` says CDN defaults are avoided on purpose. | Holds. The runtime files can be reused. |
| Base-path aware URLs | `client/src/features/voice/utils/voiceSession/vadAssets.js:29-36` builds absolute URLs with `buildAssetUrl` (`client/src/utils/runtimeBasePath.js:311`). | Holds; reuse the same helper. |
| Single-threaded ORT works without cross-origin isolation | `client/src/features/voice/utils/voiceSession/vad.js` sets `ort.env.wasm.numThreads = 1` (around line 155). The server sends no COOP/COEP. | Holds. Keep `numThreads = 1`; no `SharedArrayBuffer` needed. |
| Feature flag mechanism | `server/featureRegistry.js:15` (registry), `isFeatureEnabled` at `:428`, `requireFeature` at `:461` (403 `FEATURE_DISABLED`). Flags live in `contents/config/features.json` and reload (`server/configCache.js:272`). | Holds. |
| Composer is one component | `client/src/features/chat/components/ChatInput.jsx` (1,818 lines), plain `<textarea>` at `:1212`, `handleSubmit` at `:867`, `handleInputChange` at `:915`. Used in 5 places: `AppChat.jsx:3510`, `AppChatStarter.jsx:382`, `OfficeStartPage.jsx:293`, `OfficeChatPanel.jsx:1374`, `CanvasChatPanel.jsx:80`. | Holds, but the hook point is #4432's. |

### What is wrong or unproven

1. **"Web Worker" has no precedent in the client.** No `new Worker(` exists in `client/src`. The only worker is pdf.js through `GlobalWorkerOptions.workerSrc` (`client/src/features/upload/utils/fileProcessing.js:33,250`). VAD runs ORT on the main thread's audio worklet path, not in a worker.
2. **Vite has no `worker` config.** `client/vite.config.js` sets no `worker.format`; the default is `iife`. ORT imports its loader with a dynamic `import()` (`vadAssets.js:23-26` explains this). A module worker with code splitting needs `worker: { format: 'es' }`. Without it the production build fails or the worker cannot load ORT.
3. **There is no helmet and no app CSP.** No `helmet` in `server/package.json` or `package.json`. The SPA gets a CSP only for `frame-ancestors`, and only when embed origins are set (`server/routes/staticRoutes.js:87-90`, `server/utils/frameAncestors.js:43-48`). So iHub itself needs no change for `'wasm-unsafe-eval'`. Customers whose proxy sets a CSP do; this is documented for voice in `docs/security.md:671-673` and `docs/microphone-feature.md:323`.
4. **The 7 to 15 MB size is unproven for a multilingual model.** A multilingual vocabulary of 100k+ tokens costs tens of MB in embeddings alone at int8. A 7 to 15 MB model likely needs a German and English vocabulary or a heavily pruned one. The size class must come out of #4433, not be assumed.
5. **The runtime is not "loaded once, small".** The ORT WebAssembly binary is about 14 MB uncompressed (`vad-asset-files.js:25`). The first load is runtime plus model, about 25 to 30 MB uncompressed. It is shared with voice mode, so a voice user pays once.
6. **`application/wasm` is not compressed.** iHub does compress now (`server/middleware/compression.js:11-20`, mounted at `server/middleware/setup.js:234`), but `application/wasm` is not in `COMPRESSIBLE_TYPES`. `docs/microphone-feature.md:322` still says "iHub does not compress responses itself", which is out of date.
7. **`/vad/` files are not cached long.** Only `assets/` gets `immutable` (`server/routes/staticRoutes.js:31-35,81-83`). `/vad/*` gets default revalidation (an `If-None-Match` round trip per load).
8. **`contents/models/` is taken.** It is the raw config namespace for LLM model JSON files (`server/storage/namespaces.js:71`, "JSON documents one level deep"). The concept puts the server entity model file there (`engineering.md:341-345`). Binary model files belong elsewhere.
9. **Two switches where one is enough.** `engineering.md:212-213` names a platform setting `guardrails.browserModel.enabled` *and* a feature flag. `platform.json` partly needs a restart; `features.json` reloads. A kill switch must act without a restart, so the feature flag should be the one switch.
10. **The service worker does not cache it.** `server/services/pwa/PwaService.js:205-212` skips `/api/` and only caches precache URLs. Logout deletes caches whose name contains `ihubApps` or `api` (`client/src/shared/contexts/AuthContext.jsx:705-716`). A model cache must not use those words, or it is wiped at every logout.
11. **There is no client telemetry endpoint.** Load success, load time and failures can only reach the server through #4432's `POST /api/guardrails/browser-events`. That endpoint must accept model status events.
12. **The npm package and the browser extension are different.** The npm package bundles VAD files into the host's build (`client/src/embed/packageAssets.js:27-56`); adding a 15 MB model there bloats every host. The extension (`browser-extension/manifest.json`) loads cross-origin. Neither is covered by "served by iHub".
13. **No bundle size budget exists.** No CI check and no test watch `dist/` sizes; `chunkSizeWarningLimit: 1000` only warns. "The pattern check stays independent of the model" needs a test, or a static import will pull ORT into the start page.
14. **#4432 is not built yet.** No guardrail code exists (`grep -ri guardrail server client/src shared` finds only the EU AI Act disclosure guardrail in `server/services/provenance/guardrail.js` and `LLMClient.js`). Everything here builds on #4432's client-config, browser-events, findings and **Send masked**.

## 2. The panel

### Product manager

Cares about: names and addresses are what users paste most, and patterns cannot find them. The model is the feature that makes the browser warning feel smart. It must never make the chat feel slow.

Would change: ship it as a preview feature, on per guardrail, off by default. Publish the measured recall on the German set in the release note.

Would cut: custom models uploaded by admins, WebGPU, mobile support in v1.

Premortem:
1. *Nobody switched it on.* Admins did not find it. Mitigation: show it in the guardrail edit page with the evaluation numbers next to the checkbox.
2. *It warned on every German noun.* Users learned to click **Send anyway**. Mitigation: a precision floor in the acceptance criteria, `sendAnyway` rate on the Safety tab.
3. *Sales promised it as data loss prevention.* Mitigation: docs and the admin hint say "not a control on its own".
4. *The model never got good enough in German.* Mitigation: the go/no-go is #4433's evaluation; if it fails, the story stops after slice 1.

### Senior architect

Cares about: one model pipeline for browser, server evaluation (#4433) and the server entity model (#4434). Same tokenizer, same label mapping, same span decoding.

Would change: put tokenizer and decoding in `shared/guardrails/entityModel/`, used by the worker and by `onnxruntime-web` in the server's entity pool. Store model files in `contents/data/entity-models/<modelId>/`, not `contents/models/`. One store service serves both stories.

Would cut: a second platform switch. The feature flag `guardrailBrowserModel` is the kill switch.

Premortem:
1. *Browser and server disagreed.* Different tokenizers gave different spans. Mitigation: shared code, a parity test on the same fixture in Node and jsdom.
2. *The first user waited for a server download.* Mitigation: the server downloads when an admin turns the flag on, not on a user request.
3. *The worker pulled ORT into the start bundle.* Mitigation: dynamic import only, a build check on the entry chunk.
4. *Cluster nodes had different model files.* Mitigation: the manifest pins `sha256`; every node verifies before serving.

### Senior engineer

Cares about: a worker with a clean message protocol, cancellation, stale results, offsets.

Would change: a `PiiModelClient` on the main thread with an injectable worker factory (like `createSileroVad` in `vad.js:114`), so Jest can test it without a real worker. Messages: `load`, `analyze {rev, text}`, `cancel {rev}`, `dispose`. Results carry `rev`; stale ones are dropped. Text above 512 tokens is split into overlapping windows. Unchanged paragraphs are cached by hash.

Would cut: running on every keystroke. Run 600 ms after the last keystroke, and on send.

Premortem:
1. *Offsets were wrong for umlauts.* NFD text from macOS shifted spans. Mitigation: offset map from normalized text back to the original UTF-16 indexes; tests with NFD input, emoji and `ß`.
2. *The build broke on the worker.* Mitigation: `worker: { format: 'es' }` in `client/vite.config.js`, a build smoke test.
3. *Send waited forever for the model.* Mitigation: wait at most 500 ms on send, then go on with pattern findings.
4. *Memory grew per chat.* Mitigation: one worker per tab, reused; `dispose` on logout and on kill switch.

### UX researcher

Cares about: does a warning about a name help or annoy? Users paste letters and HR notes; names are everywhere.

Would change: run test mode for two weeks before active mode, and look at the would-warn rate per message. Ask five users from HR and support to try active mode with real tasks. Let the user dismiss a single finding ("not personal data") for this message.

Would cut: a visible loading indicator. Users do not need to know a model is loading.

Premortem:
1. *Users did not see the difference between "masked" and "blocked".* Mitigation: the dialog lists what is masked, by kind and count.
2. *Model findings appeared late, after the user had sent.* Mitigation: the send-time check waits briefly; findings that arrive later are dropped silently.
3. *Users thought iHub reads their text.* Mitigation: the tooltip says "Checked on your device".
4. *False positives on company and product names eroded trust.* Mitigation: per-finding dismiss, precision floor.

### UI designer

Cares about: model findings look the same as pattern findings, so users see one check, not two.

Would change: same wavy underline and tooltip as #4432, with the kind label ("Looks like a name"). No colour difference by source. In the dialog, counts by kind: "2 names, 1 IBAN". The admin checkbox shows the model's size and evaluation result inline.

Would cut: confidence scores in the user UI.

Premortem:
1. *Underlines jumped while typing.* Mitigation: show model underlines only after a pause; keep them in place while the text before them does not change.
2. *Dark mode underline was invisible.* Mitigation: use the warning token from the theme; walkthrough in dark.
3. *German labels were cut off in the dialog.* Mitigation: German walkthrough at 390 px.
4. *The disabled checkbox gave no reason.* Mitigation: the hint names **Admin → Features** and the flag.

### iHub admin

Cares about: one switch that removes it everywhere, at once. Knowing whether it works on the company's laptops. Air-gapped installs.

Would change: a model status card: "Ready, version, 12.4 MB, checked", "Not downloaded", or "Download failed: place the files in …". A **Download now** button. Load success and failure counts on the Safety tab.

Would cut: per-group model switches in v1.

Premortem:
1. *The kill switch needed a restart.* Mitigation: the switch is in `features.json`, which reloads.
2. *The proxy CSP blocked WebAssembly and nobody knew.* Mitigation: the client reports `csp` as failure reason; the Safety tab shows it; the docs list the directives.
3. *The air-gapped install had no model.* Mitigation: documented manual placement, status card names the folder and file hashes.
4. *Thin clients got a 30 MB download each morning.* Mitigation: long cache with `immutable`, `wasm` compressed, device check skips weak machines.

### iHub user

Cares about: typing stays smooth. The warning is right more often than wrong. **Send masked** really keeps the name on the device.

Would change: a short explanation in the dialog: "Masked values stay in your browser. The model sees placeholders." Dismiss a wrong finding.

Would cut: anything that delays sending.

Premortem:
1. *Typing lagged on my old laptop.* Mitigation: worker only, no main-thread work, skip on weak devices.
2. *My phone tab crashed.* Mitigation: off on devices with less than 4 GB memory or with data saver.
3. *The model found my name in a later message but not in the first.* Mitigation: once a value is masked in a chat, later messages mask the same string, model or not.
4. *The answer showed `[NAME_1]` after a reload.* Mitigation: #4432 owns the map's lifetime; this story documents it.

### Security expert

Cares about: no text leaves the device for this check. The browser result never lowers the server's verdict. The model file is what we think it is.

Would change: pin each model file's `sha256` in code. The server verifies on download and on start; the worker verifies with WebCrypto before creating the session. Download the upstream file through `httpFetch()` (SSL whitelist and proxy). Model files need the same auth as the composer, with a rate limit.

Would cut: admin-uploaded model files in v1 (a new supply-chain path).

Premortem:
1. *A user turned it off in the dev tools and sent names.* Expected; mitigation: admin hint when a guardrail has `browser.model` but no server `entities` detector.
2. *Events were forged to inflate or hide numbers.* Mitigation: closed sets in Zod, per-user rate limit, Safety tab labels them "reported by browsers".
3. *A swapped model file on a node.* Mitigation: hash check, refusal to serve, audit entry.
4. *Text leaked in an error report.* Mitigation: the worker never logs text; error reasons are a closed set; a Playwright test asserts no request body contains a sentinel string.
5. *The public file route was used to exhaust bandwidth.* Mitigation: auth required, rate limit, conditional requests.

### QA engineer

Cares about: repeatable tests without a 15 MB download in CI, and a performance measurement that means something.

Would change: a tiny fixture ONNX token classifier (under 200 KB, toy vocabulary, committed under `tests/fixtures/guardrails/`) for pipeline and e2e tests. The real model runs in a separate, opt-in suite with an environment flag, like `VOICE_E2E` in `tests/e2e/voice-mode.spec.js:290`. Performance runs in Playwright with CPU throttling.

Would cut: manual "typical laptop" claims without numbers.

Premortem:
1. *The perf number was measured on a developer machine.* Mitigation: fixed reference profile (4x CPU throttle in Chromium), numbers in the PR.
2. *Jest had no Worker.* Mitigation: injectable worker factory, protocol tested with a fake.
3. *Parity broke silently after an ORT bump.* Mitigation: parity test Node vs browser on the fixture model; asset existence test like the VAD one.
4. *Subpath deployments failed to load the worker.* Mitigation: e2e in `tests/config/playwright.subpath.config.js`.

### Technical writer

Cares about: admins understand it is optional, local, and not enforcement. Operators know the CSP, cache and size facts.

Would change: one section "The model in the browser" in the guardrails admin page (`docs/guardrails.md`, created by #4432), a CSP line in `docs/security.md`, a caching line in `docs/production-reverse-proxy-guide.md`, and the fix of the compression sentence in `docs/microphone-feature.md:322`.

Would cut: architecture words in the user docs (worker, ONNX, WebAssembly).

Premortem:
1. *Admins read "PII protection in the browser" as a guarantee.* Mitigation: the first sentence of the section says what it is not.
2. *Air-gapped steps were missing.* Mitigation: a step list with file names and hashes.
3. *The release note claimed numbers that were not measured.* Mitigation: the numbers come from the #4433 run, linked.
4. *German UI words differed from the docs.* Mitigation: use the strings from `de.json`.

## 3. Questions nobody asked yet

| # | Question | Why it matters | Recommendation | Who |
| --- | --- | --- | --- | --- |
| Q1 | What recall and precision count as "agreed" on the German set? | The issue's done-when depends on it. | Names: recall at least 0.80, precision at least 0.75. Street addresses: recall at least 0.70, precision at least 0.70. English the same. Below that, the feature stays behind the flag. | OWNER |
| Q2 | Is the size limit hard? What if the best German model is 25 MB? | Item 4 above: 7 to 15 MB multilingual may not exist. | Hard ceiling 30 MB for model files, compressed transfer counted. Quality first within that. | OWNER |
| Q3 | Does the browser use the same model as the server entity model (#4434)? | One model means one evaluation, one download, the same findings in browser and server. | Yes if one model passes both the server's and the browser's bar. Otherwise two models, same pipeline. | OWNER |
| Q4 | One switch or two? | The concept names a platform setting and a feature flag. | One: feature flag `guardrailBrowserModel` (preview, default off) in `features.json`. Drop `guardrails.browserModel.enabled`. | DEFAULT |
| Q5 | Where do model files come from on a normal install? | Not in the repo (size), not from a CDN at run time. | The server downloads pinned files from the model's upstream host when the flag goes on, through `httpFetch()`. Air-gapped: admin copies them into `contents/data/entity-models/<modelId>/`. | DEFAULT |
| Q6 | Which surfaces get the model? | npm package and extension are cross-origin or host-bundled. | Main web app and the Office add-in (same origin). Patterns only in the npm package, browser extension, Teams and Nextcloud embed for v1. | DEFAULT |
| Q7 | Should phones and weak laptops get it? | Memory and download size. | Skip when `navigator.deviceMemory < 4`, `hardwareConcurrency < 4`, data saver is on, or WebAssembly is missing. Report `skipped`. | DEFAULT |
| Q8 | Does send wait for the model? | A slow model must not block sending; a fast one should count. | Wait at most 500 ms for a result of the current text. Then send with pattern findings only and report `model_late`. | DEFAULT |
| Q9 | Which kinds does the model report? | Generic NER flags "Berlin" in "meeting in Berlin". | Only `name` and `address` in v1; organisations and plain locations are dropped by the label map. | DEFAULT |
| Q10 | Can a user dismiss a single finding? | Precision will never be perfect in German. | Yes, per message, reported as `browser_dismissed` with the kind. | OWNER (UX scope) |
| Q11 | Should the cached model be deleted when the admin switches it off? | "Removes the download" is ambiguous. | No new download, the worker stops, and the client deletes its Cache Storage entry on the next config load. | DEFAULT |
| Q12 | Does the admin see a warning when the browser model is the only name detector? | Otherwise names are "checked" only where users cannot be forced. | Yes, a hint on the guardrail edit page. | DEFAULT |
| Q13 | When does the model load? | Loading at page load wastes bandwidth; loading on send is too late. | On first focus of a composer whose guardrails ask for it, in `requestIdleCallback`. | DEFAULT |
| Q14 | What is the license of the chosen model and its training data? | We redistribute it to every browser. Some PII datasets forbid commercial use. | A license check is part of #4433's model choice; record it in `REUSE.toml`, `NOTICE` and the docs. | OWNER (legal sign-off) |
| Q15 | Is masking consistent across messages? | The model may find "Müller" once and miss it later. | Values masked earlier in the chat are matched as exact strings in later messages. | DEFAULT |

## 4. Ready-to-implement spec

### Scope

**In:**
- Model store on the server: pinned manifest, download, hash check, status, file serving.
- Feature flag `guardrailBrowserModel`; per guardrail `browser.model` (field defined by #4432).
- Worker with ORT web, tokenizer and span decoding shared with the server.
- Merge of model findings with pattern findings in the composer (same UI as #4432).
- Model status events through `browser-events`; Safety tab counts.
- Device check, cache, kill-switch behaviour, CSP and caching docs.
- Admin: status card, **Download now**, hint when the server has no `entities` detector.

**Out:** WebGPU, admin-uploaded models, model in the npm package, the extension, Teams and Nextcloud embed, per-group switches, confidence tuning in the admin UI.

**Depends on:**
- #4432: `GET /api/guardrails/client-config`, `POST /api/guardrails/browser-events`, the composer underline and warning dialog, **Send masked** with the browser-side map, the Safety tab, `guardrails.json` with `browser.model`.
- #4433: the shipped German and English sets, the evaluation run, the model choice, the license check. Evaluation and the parity test run the server pipeline that is selected for the model (`onnxruntime-web` in the entity pool with the shared tokenizer and decoder of `shared/guardrails/entityModel/`), not a separate runtime, so the numbers hold for what the browser runs.
- #4434: shares the model store and the shared tokenizer if Q3 is "same model". Whichever story lands first builds `shared/guardrails/entityModel/`.

### What to build where

| Path | Change |
| --- | --- |
| `server/featureRegistry.js` | New entry `guardrailBrowserModel`, `category: 'preview'`, `default: false`, `preview: true`, English and German name and description. |
| `shared/guardrails/entityModel/manifest.js` (new) | The pinned model manifest: `modelId`, `version`, files with `name`, `sha256`, `size`, upstream URL, `labels` map to kinds, `maxTokens`, `stride`, per-kind thresholds. |
| `shared/guardrails/entityModel/tokenizer.js` (new) | Tokenizer for the chosen model (WordPiece or Unigram), with an offset map to the original UTF-16 string, NFC normalisation. No dependencies. |
| `shared/guardrails/entityModel/decode.js` (new) | Logits to BIO labels to spans; window split and merge; label map to `name` / `address`; thresholds. |
| `shared/guardrails/findings.js` (new or #4432's) | `mergeFindings(patternFindings, modelFindings)`: on overlap the masked span is the union of both spans, so no part of either is left visible, and the pattern finding sets the kind. Adjacent model spans of the same kind join. |
| `server/services/guardrails/models/GuardrailModelStore.js` (new) | Files in `contents/data/entity-models/<modelId>/`. `status()`, `ensureDownloaded()` (via `httpFetch()`, streamed to a temp file, hash verified, then renamed), `verifyOnStart()`, `openFile(name)`. Audit entry on download and on hash failure. |
| `server/routes/guardrails/browserModelRoutes.js` (new) | `GET /api/guardrails/browser-model` (manifest for the client) and `GET /api/guardrails/browser-model/files/{sha256}/{fileName}`. Both behind `requireFeature('guardrailBrowserModel')` and the chat's auth. Files: `Cache-Control: private, max-age=31536000, immutable`, `ETag` = sha256, `Content-Type: application/octet-stream`. OpenAPI comment in the route file. |
| `server/routes/admin/guardrailModels.js` (new) | `GET /api/admin/guardrail-models` (status list) and `POST /api/admin/guardrail-models/{modelId}/_download` (`202` with `Location` of the status). |
| `server/routes/guardrails/*` (#4432) | `client-config`: add `browserModel: { allowed, modelId, version }`; `allowed` only when the flag is on, the store is ready and at least one guardrail for this app has `browser.model: true`. `browser-events`: accept the model events below. |
| `shared/apiErrors.js` | `GUARDRAIL_MODEL_NOT_READY: 409` (file missing or failed hash), `GUARDRAIL_MODEL_DOWNLOAD_FAILED: 502`. `FEATURE_DISABLED` exists already. |
| `server/middleware/compression.js:11` | Add `application/wasm` to `COMPRESSIBLE_TYPES`. |
| `server/routes/staticRoutes.js:31` | Treat `vad/` as cache-for-long only if the file names carry the version; otherwise leave it and rely on `ETag`. Recommend: rename the runtime folder to `ort-<version>/` in a later slice. |
| `server/telemetry/metrics.js` | `recordGuardrailBrowserModel({ outcome, reason })` counter `ihub.guardrail.browser_model.loads`; histogram `ihub.guardrail.browser_model.load_duration` (`s`, label `ihub.guardrail.browser_model.cached`); `recordGuardrailModelDownload` histogram `ihub.guardrail.model.download.duration` with `error.type`. New keys in `ALLOWED_METRIC_LABELS`: `ihub.guardrail.browser_model.outcome` (`loaded`, `failed`, `skipped`), `ihub.guardrail.browser_model.reason` (`unsupported`, `device`, `save_data`, `network`, `integrity`, `memory`, `csp`, `timeout`, `other`), `ihub.guardrail.browser_model.cached` (`true`, `false`). |
| `server/telemetry/spans.js` | CLIENT span `guardrail_model.download` for the upstream download. |
| `client/vite.config.js` | `worker: { format: 'es' }`. Add `'pii-model'` to `lazyChunks` in `modulePreload.resolveDependencies` (line 80). |
| `client/src/features/guardrails/browserModel/piiModel.worker.js` (new) | Imports `onnxruntime-web/wasm`, sets `wasmPaths` from the message (reuse `vad/` ORT files), `numThreads = 1`. Fetches model files, verifies sha256 with `crypto.subtle`, stores them in Cache Storage `ihub-guardrail-model-<version>` (no `api`, no `ihubApps` in the name). Handles `load`, `analyze`, `cancel`, `dispose`. Never logs text. |
| `client/src/features/guardrails/browserModel/piiModelClient.js` (new) | Main-thread wrapper, injectable `createWorker`. Revision counter, 600 ms debounce, 500 ms send-time wait, paragraph cache. |
| `client/src/features/guardrails/browserModel/deviceSupport.js` (new) | `canRunBrowserModel()`: WebAssembly, `deviceMemory`, `hardwareConcurrency`, `connection.saveData`, surface (npm package, extension). |
| `client/src/features/guardrails/browserModel/modelCache.js` (new) | Delete Cache Storage entries of other versions and all entries when `allowed` is false. |
| `client/src/features/guardrails/useBrowserGuardrails.js` (#4432) | When `browserModel.allowed`, start the client on first composer focus; merge findings with `mergeFindings`; report a `browser_would_warn` (or warn event) for every checked message with a model finding. Only the load-status events (`browser_model_loaded`, `browser_model_failed`) are limited, to once per session and model version. |
| `client/src/features/admin/...` guardrail edit page (#4432) | Checkbox "Also use the model in the browser": disabled with hint when the flag is off; hint when no server `entities` detector is in the guardrail. |
| `client/src/features/admin/components/guardrails/GuardrailModelStatusCard.jsx` (new) | Status, version, size, hash check, **Download now**, manual placement path. Shown on the guardrails list page. |
| `shared/i18n/en.json`, `shared/i18n/de.json` | Keys under `guardrails.browserModel.*` and `admin.guardrails.models.*`, `apiErrors.GUARDRAIL_MODEL_NOT_READY`, `apiErrors.GUARDRAIL_MODEL_DOWNLOAD_FAILED`. |
| `REUSE.toml`, `NOTICE` | License of the model (downloaded, not shipped, but redistributed to browsers). |
| `docs/guardrails.md` (#4432's page) | Section "The model in the browser": what it finds, what it is not, how to switch it on and off, air-gapped steps, devices. |
| `docs/security.md:671`, `docs/production-reverse-proxy-guide.md:628` | CSP: `'wasm-unsafe-eval'` and `worker-src 'self'` also for the browser model. Caching of `/api/guardrails/browser-model/files/*`. |
| `docs/microphone-feature.md:322` | Fix: iHub compresses JavaScript and, after this story, WebAssembly. |
| `docs/releases/next/features.md` | Entry with recall and precision from #4433, **For:** admins, **Available:** preview, off by default. |
| `tests/walkthrough/guardrail-browser-model.walkthrough.js` (new) | Admin flag, model status, guardrail checkbox, user warning with a name, **Send masked**. |

No migration: the flag defaults to off through the registry, and `browser.model` is a new optional field of #4432's new file. No new top-level client route.

### Data shapes

Feature flag in `contents/config/features.json`:

```json
{ "guardrailBrowserModel": true }
```

Guardrail (field from #4432):

```json
{
  "id": "personal-data",
  "detectors": [{ "type": "builtin", "kinds": ["email", "iban"] }, { "type": "entities", "kinds": ["name", "address"] }],
  "action": "warn",
  "browser": { "enabled": true, "mode": "test", "model": true }
}
```

`GET /api/guardrails/client-config?appId=hr-assistant` (addition):

```json
{
  "guardrails": [{ "id": "personal-data", "mode": "test", "model": true, "warnChoices": ["edit", "sendMasked", "sendAnyway"] }],
  "browserModel": { "allowed": true, "modelId": "pii-de-en", "version": "1.0.0" }
}
```

`GET /api/guardrails/browser-model`:

```json
{
  "modelId": "pii-de-en",
  "version": "1.0.0",
  "files": [
    { "name": "model.onnx", "size": 12988416, "sha256": "9f2c…", "url": "/api/guardrails/browser-model/files/9f2c…/model.onnx" },
    { "name": "vocab.json", "size": 402113, "sha256": "41aa…", "url": "/api/guardrails/browser-model/files/41aa…/vocab.json" }
  ],
  "runtime": { "loader": "vad/ort-wasm-simd-threaded.mjs", "wasm": "vad/ort-wasm-simd-threaded.wasm" },
  "maxTokens": 512,
  "stride": 64
}
```

Flag off: `403` `application/problem+json` with `code: FEATURE_DISABLED`. Files missing: `409` `GUARDRAIL_MODEL_NOT_READY`.

`POST /api/guardrails/browser-events` (model events, added to #4432's list):

```json
{
  "items": [
    { "type": "browser_model_loaded", "appId": "hr-assistant", "modelVersion": "1.0.0", "cached": true, "durationMs": 840 },
    { "type": "browser_model_failed", "appId": "hr-assistant", "reason": "csp" },
    { "type": "browser_would_warn", "guardrailId": "personal-data", "appId": "hr-assistant", "kinds": ["name"], "sources": ["model"] }
  ]
}
```

Response `202`, the same contract as #4432's endpoint (`items` with a `type`, at most 20). No text, no offsets, no lengths of findings. `durationMs` is clamped to 0 to 120,000.

Stored event (`contents/data/guardrail-events/`, #4432's format, stage `browser`):

```json
{ "ts": "2026-12-19T10:12:03Z", "stage": "browser", "event": "browser_would_warn", "guardrailId": "personal-data", "appId": "hr-assistant", "kinds": ["name"], "sources": ["model"], "modelVersion": "1.0.0", "reportedBy": "browser" }
```

`GET /api/admin/guardrail-models`:

```json
{ "items": [{ "modelId": "pii-de-en", "version": "1.0.0", "usedBy": ["browser", "server"], "status": "ready", "sizeBytes": 13390529, "verifiedAt": "2026-12-19T09:00:00Z", "path": "contents/data/entity-models/pii-de-en/" }], "nextCursor": null }
```

`status` is one of `ready`, `missing`, `downloading`, `failed`, `hash_mismatch`.

Worker protocol:

```text
main → worker  { type: 'load', manifest, runtimeUrls, cacheName }
worker → main  { type: 'ready', cached, durationMs } | { type: 'failed', reason }
main → worker  { type: 'analyze', rev, text }
worker → main  { type: 'result', rev, findings: [{ start, end, kind, score }] }
main → worker  { type: 'cancel', rev } | { type: 'dispose' }
```

### Suggested slices

1. **Shared pipeline and server model store** (no UI): `shared/guardrails/entityModel/*`, `GuardrailModelStore`, the two browser-model routes, admin status and `_download`, feature flag entry, error codes, telemetry for the download, `wasm` compression. Fixture model and parity tests. Can merge before #4432 if #4433 needs the pipeline for evaluation.
2. **Worker and client** behind the flag: Vite worker config, worker, client wrapper, device check, Cache Storage, model events in `browser-events`, merge with #4432's findings, kill-switch behaviour. Needs #4432.
3. **Admin UI**: status card, guardrail checkbox state and hints, Safety tab rows for model load outcomes.
4. **Measured release**: German and English evaluation numbers from #4433, performance runs on the reference profile, docs, release note, walkthrough.

### How to test

**Unit (server and shared, `npm run test:server`, `server/tests/`):**
- `server/tests/guardrails/entityModelTokenizer.test.js`: offsets for NFC and NFD input, `ß`, emoji, Windows line ends, 20,000 characters.
- `server/tests/guardrails/entityModelDecode.test.js`: BIO to spans, windows with overlap give no duplicates, label map drops plain locations, thresholds.
- `server/tests/guardrails/mergeFindings.test.js`: a partial overlap masks the union of both spans with the pattern's kind; model-only spans kept; adjacent spans join.
- `server/tests/guardrails/guardrailModelStore.test.js`: download through a stub, hash mismatch refuses and audits, temp file never served, verify on start.
- `server/tests/guardrails/browserModelParity.test.js`: the fixture model with `onnxruntime-web` in a worker thread gives the same spans as the expected JSON the client test uses.
- `server/tests/guardrails/modelDownloadSsl.test.js`: a whitelisted and a non-whitelisted host, as `CLAUDE.md` requires.
- `server/tests/telemetry/guardrailBrowserModelMetrics.test.js`: labels from the closed sets, `other` for unknown reasons, no text.

**Route tests (`tests/integration/api/`):**
- `guardrail-browser-model.test.js`: flag off gives `403 FEATURE_DISABLED` on manifest and files; flag on and missing files gives `409`; files return `immutable` and `ETag`; a wrong sha in the path gives `404`; anonymous without anonymous auth gives `401`.
- `guardrail-browser-events-model.test.js`: model events with unknown `reason` give `400`; a `text` field is rejected (strict schema); rate limit per user.
- `admin-guardrail-models.test.js`: non-admin `403`; `_download` gives `202` and `Location`.

**Client (`tests/unit/client/`, Jest with jsdom):**
- `guardrail-pii-model-client.test.jsx`: fake worker; stale `rev` results dropped; send waits at most 500 ms; dispose on `allowed: false`.
- `guardrail-device-support.test.jsx`: each skip reason.
- `guardrail-browser-model-lazy.test.jsx`: importing `ChatInput` does not import `onnxruntime-web` (mock and assert not loaded).
- `guardrail-model-cache.test.jsx`: cache name has no `api` or `ihubApps`; old versions deleted.

**Build check:** `tests/unit/client/browser-model-assets.test.js`: the ORT files named in the manifest exist in `node_modules` (like the VAD asset list). A small script in slice 2 asserts that no entry chunk in `client/dist/assets/` contains `onnxruntime`.

**E2E (`tests/e2e/`, Playwright):**
- `guardrail-browser-model.spec.js` with the fixture model: a name is underlined; **Send masked** sends a placeholder (request body inspected); test mode shows nothing and posts `browser_would_warn`; flag off makes no request to `/api/guardrails/browser-model*`.
- Privacy: type a sentinel string, intercept all requests until send, assert none carries it.
- Same spec under `tests/config/playwright.subpath.config.js`.
- `guardrail-browser-model-perf.spec.js`, opt-in with `GUARDRAIL_MODEL_E2E=1` and the real model: CPU throttle 4x; type 2,000 characters at 10 characters per second while the model loads; record long tasks with `PerformanceObserver`.

**Performance budget (reference: Chromium, 4x CPU throttle, 8 GB):**

| Measure | Target |
| --- | --- |
| Main-thread long tasks caused by the browser model while loading or running | none over 50 ms |
| Keystroke to paint, p95, while the model loads | under 50 ms |
| Model ready from cache | under 3 s |
| Analysis of 2,000 characters | under 400 ms |
| Worker memory | under 200 MB |
| Start bundle growth | under 5 KB (only the lazy loader) |

**Security tests:** forged events with text fields are refused; manifest never lists files whose hash failed; a model file with a changed byte is refused by the worker (`integrity`); `client-config` with the flag off has `allowed: false` even when a guardrail says `model: true`.

**Walkthrough:** `tests/walkthrough/guardrail-browser-model.walkthrough.js`: light desktop, dark, German, phone (shows patterns only, model skipped).

### Acceptance criteria

1. Given the flag `guardrailBrowserModel` is off, when a user opens any chat, then the browser makes no request to `/api/guardrails/browser-model` or its files, and `client-config` returns `browserModel.allowed: false`.
2. Given the flag is switched off while a user has the model loaded, when the client next loads `client-config`, then the worker is stopped and the Cache Storage entry is deleted. No server restart is needed.
3. Given the flag is on and the model files are ready, and a guardrail of the app has `browser.enabled` and `browser.model`, when the user first focuses the composer, then the model loads in a Web Worker and no main-thread task over 50 ms is caused by it (perf spec).
4. Given the reference profile, when the user types 2,000 characters while the model loads and runs, then keystroke-to-paint stays under 50 ms at p95; the numbers are in the PR and in `docs/guardrails.md`.
5. Given the text "Bitte schicken Sie den Vertrag an Herrn Jörg Müller, Hauptstraße 12, 80331 München", when the model has run, then "Jörg Müller" is underlined as a name and "Hauptstraße 12, 80331 München" as an address, with the same style as pattern findings.
6. Given a pattern finding and a model finding overlap, then the dialog lists one finding of the pattern's kind.
7. Given active mode and **Send masked**, when the user sends, then the request body has placeholders for model findings and not the values; the chat shows the original text.
8. Given a name was masked earlier in the chat, when the user writes it again and the model misses it, then it is masked again.
9. Given test mode, when the model finds a name, then the user sees nothing and a `browser_would_warn` event with `sources: ["model"]` is stored.
10. Given the model has not answered within 500 ms after send, then the message is sent with pattern findings only and `model_late` is counted; the user is never blocked by the model.
11. Given a device with `deviceMemory` under 4, data saver on, or no WebAssembly, then the model is not downloaded, patterns still work, and `browser_model_failed` or `skipped` is reported with the reason.
12. Given a proxy CSP without `'wasm-unsafe-eval'`, then the pattern check still works, the model reports `reason: csp`, and the Safety tab shows the failure count.
13. Given the model's file hash does not match the manifest, then the server reports `hash_mismatch`, does not serve it, and writes an audit entry; the worker refuses a changed file with `integrity`.
14. On the shipped German set, the browser model reaches the recall and precision agreed in Q1, measured by #4433's evaluation with the same file; the numbers are in the release note.
15. No event, log line, span, metric or request made by this feature contains the message text, a finding's value, its offsets or a file name of a user upload (privacy tests, sentinel e2e).
16. The server verdict is the same with and without the browser model; a client that sends without running the browser check is still checked on the server (test).
17. When a guardrail has `browser.model: true` and no server `entities` detector, the edit page shows the hint that names are then only checked in browsers.
18. The admin status card shows ready, missing, downloading, failed or hash mismatch; **Download now** works through the SSL whitelist and proxy; on an air-gapped install the card names the folder and file hashes.
19. All new strings exist in English and German; the walkthrough shows light, dark, German and phone without cut-off text.
20. The checkbox, the status card and the warning are reachable by keyboard; the underline is not shown by colour alone; the dialog announces counts by kind to screen readers (axe baseline in `tests/e2e/accessibility.spec.js` unchanged).
21. Docs: `docs/guardrails.md` section, CSP and caching lines in `docs/security.md` and `docs/production-reverse-proxy-guide.md`, the compression fix in `docs/microphone-feature.md`, and a release note entry exist.
22. The start bundle grows by less than 5 KB, and no entry chunk contains `onnxruntime`.

## 5. Changes the concept documents need

1. **README.md, section "4. The check in the browser", paragraph "Level 2"**: replace "7 to 15 MB" with "about 10 to 30 MB, the exact size from the evaluation". Add: "The first load also fetches the WebAssembly runtime (shared with voice mode). Phones and weak laptops skip the model and keep the patterns."
2. **README.md, same section**: add a sentence: "The model runs only in the main web app and the Office add-in; the npm package, the browser extension and embeds use the patterns."
3. **README.md, section "Not a control on its own"**: add: "When a guardrail uses the model in the browser but has no entity model on the server, the admin page says that names are then only checked in browsers."
4. **engineering.md, "The check in the browser", bullet "The model (level 2)"**: replace "The platform setting `guardrails.browserModel.enabled` (default off) switches it on; a feature flag guards it until the evaluation is done" with "The preview feature `guardrailBrowserModel` (default off, `features.json`, no restart) is the one switch. Per guardrail, `browser.model` asks for it." Also: "Loaded on the first focus of the composer, not on page load. Send waits at most 500 ms for the model."
5. **engineering.md, same bullet**: add "Files are pinned by `sha256` in `shared/guardrails/entityModel/manifest.js`, stored in `contents/data/entity-models/<modelId>/`, served by `GET /api/guardrails/browser-model/files/{sha256}/{fileName}` with `immutable` caching. The runtime reuses the `vad/` ORT files."
6. **engineering.md, "Events"**: add `browser_model_loaded`, `browser_model_failed` (closed `reason` set), `browser_dismissed`, and the field `sources` (`pattern`, `model`).
7. **engineering.md, entity model paragraph (`:341-345`)**: replace `contents/models/` with `contents/data/entity-models/<modelId>/`; `contents/models/` is the LLM model config namespace. Name the shared tokenizer and decoder in `shared/guardrails/entityModel/`.
8. **engineering.md, "Performance budget"**: add rows for the browser model: no main-thread long task over 50 ms, keystroke-to-paint p95 under 50 ms on 4x CPU throttle, 2,000 characters analysed in under 400 ms.
9. **engineering.md, "Tests"**: add the fixture ONNX model, the Node vs browser parity test, and the sentinel privacy e2e.
10. **ui-design.md, step 5 "In the browser"**: add the hint when no server `entities` detector exists, and the model status card on the guardrails list page.
11. **ui-design.md, "Warning while typing"**: add "Checked on your device" in the tooltip and per-finding dismiss (if Q10 is yes).
12. **README.md, risk table row "The model in the browser made the chat slow on old laptops"**: add "device check skips weak devices; send never waits more than 500 ms".
