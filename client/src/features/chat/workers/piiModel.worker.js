// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// An alias of `onnxruntime-web/wasm` (vite.config.js).
import * as ort from 'ort-wasm-separate-files';
import { Tokenizer } from '@huggingface/tokenizers';
import { createEntityDetector } from '../../../../../shared/guardrails/entities/classifier.js';

/**
 * Runs the entity model of the browser check (#4437) off the page's thread,
 * so typing never waits for it. It gets the model's files from the page
 * (`utils/piiModel.js`), which checked them, and fetches only the WebAssembly
 * runtime from this server. It keeps no text and sends none anywhere.
 *
 * `{ type: 'load', files, settings, runtime }` → `{ type: 'ready' }` or
 * `{ type: 'failed' }`; `{ type: 'analyze', id, text }` →
 * `{ type: 'result', id, found }`, `found` null when it failed.
 */
let detect = null;

const json = bytes => JSON.parse(new TextDecoder().decode(bytes));

async function load({ files, settings, runtime }) {
  // One thread: more need a cross-origin isolated page.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = runtime;
  ort.env.logLevel = 'error';
  const tokenizerJson = json(files['tokenizer.json']);
  const tokenizerConfig = files['tokenizer_config.json']
    ? json(files['tokenizer_config.json'])
    : {};
  const session = await ort.InferenceSession.create(new Uint8Array(files['model.onnx']), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all'
  });
  detect = createEntityDetector({
    tokenizer: new Tokenizer(tokenizerJson, tokenizerConfig),
    tokenizerJson,
    tokenizerConfig,
    config: json(files['config.json']),
    info: settings,
    ort,
    session
  });
}

/** One text at a time: the runtime runs one inference per session. */
let queue = Promise.resolve();

self.onmessage = ({ data }) => {
  if (data?.type === 'load') {
    queue = load(data).then(
      () => self.postMessage({ type: 'ready' }),
      () => self.postMessage({ type: 'failed' })
    );
    return;
  }
  if (data?.type !== 'analyze') return;
  queue = queue.then(async () => {
    let found = null;
    try {
      found = await detect(data.text);
    } catch {
      // Told as `null`: an error could quote the text.
    }
    self.postMessage({ type: 'result', id: data.id, found });
  });
};
