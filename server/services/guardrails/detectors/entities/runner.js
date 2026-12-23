// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Runs an entity model (a token classifier in ONNX format) on a text and
 * returns the passages it found (#4433 slice 3).
 *
 * The model runs on the native ONNX runtime when it loads (glibc systems,
 * optionally on a GPU) and on WebAssembly otherwise; `runtime.js` picks it.
 * The tokenizer is read from the
 * model's own `tokenizer.json`; nothing is fetched from the network.
 *
 * A model directory holds `model.onnx`, `tokenizer.json`,
 * `tokenizer_config.json` and `config.json` (with `id2label`). Which of the
 * model's entity types is which iHub kind comes from the model's settings on
 * Admin → Models (`entityModels.js`). Long texts are read in overlapping
 * windows; a token takes the label of the window it sits most in the middle of.
 *
 * This module runs inside the entity worker thread (`entityWorker.js`),
 * never on the event loop of the server.
 *
 * @module services/guardrails/detectors/entities/runner
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { Tokenizer } from '@huggingface/tokenizers';
import { createEntityDetector } from '../../../../../shared/guardrails/entities/classifier.js';
import { createSession } from './runtime.js';

/**
 * Load a model directory.
 *
 * @param {string} dir - Absolute path of the model directory
 * @param {Object} info - The model's settings (`entityModelInfo`): `kinds`, `minScore`, `maxTokens`, `runtime`
 * @param {{runtime?: Object}} [overrides] - Replaces `runtime` of the settings (the selection script)
 * @returns {Promise<{detect: (text: string) => Promise<Array<Object>>, info: Object, backend: string, release: () => Promise<void>}>}
 */
export async function loadEntityModel(dir, info, overrides = {}) {
  if (!info || typeof info.kinds !== 'object' || info.kinds === null) {
    throw Object.assign(new Error('The model has no entity settings'), { code: 'MODEL_INVALID' });
  }
  const [tokenizerJson, tokenizerConfig, config, modelBytes] = await Promise.all([
    fs.readFile(path.join(dir, 'tokenizer.json'), 'utf8').then(JSON.parse),
    fs
      .readFile(path.join(dir, 'tokenizer_config.json'), 'utf8')
      .then(JSON.parse)
      .catch(() => ({})),
    fs.readFile(path.join(dir, 'config.json'), 'utf8').then(JSON.parse),
    fs.readFile(path.join(dir, 'model.onnx'))
  ]);
  const tokenizer = new Tokenizer(tokenizerJson, tokenizerConfig);
  const { ort, session, backend } = await createSession(
    modelBytes,
    overrides.runtime ?? info.runtime
  );
  const detect = createEntityDetector({
    tokenizer,
    tokenizerJson,
    tokenizerConfig,
    config,
    info,
    ort,
    session
  });

  /** Free the session's memory; the model cannot be used afterwards. */
  const release = () => session.release?.();

  return { detect, info, backend, release };
}
