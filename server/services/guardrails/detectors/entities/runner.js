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
import {
  alignTokens,
  continuationFlags,
  markerStyle
} from '../../../../../shared/guardrails/entities/align.js';
import { bestLabel, decodeEntities } from '../../../../../shared/guardrails/entities/decode.js';
import { dropCommonNouns } from '../../../../../shared/guardrails/entities/postprocess.js';
import { createSession } from './runtime.js';

/** Tokens two windows share, so an entity at a window's edge is seen whole once. */
const WINDOW_OVERLAP = 64;
/** The most tokens a window holds, whatever the model allows. */
const MAX_WINDOW = 512;

/**
 * The ids the tokenizer puts before and after a text.
 *
 * @param {Tokenizer} tokenizer
 * @returns {{prefix: number[], suffix: number[]}}
 */
function specialIds(tokenizer) {
  const plain = tokenizer.encode('a', { add_special_tokens: false }).ids;
  const full = tokenizer.encode('a', { add_special_tokens: true }).ids;
  const at = full.indexOf(plain[0]);
  if (at < 0) return { prefix: [], suffix: [] };
  return { prefix: full.slice(0, at), suffix: full.slice(at + plain.length) };
}

function int64(values) {
  return BigInt64Array.from(values, value => BigInt(value));
}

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
  const id2label = config.id2label || {};
  const labelCount = Object.keys(id2label).length;
  const style = markerStyle(tokenizerJson);
  const unknownToken = tokenizerJson?.model?.unk_token || tokenizerConfig.unk_token || '[UNK]';
  const { prefix, suffix } = specialIds(tokenizer);
  const configured = Number(tokenizerConfig.model_max_length);
  const maxTokens = Math.min(
    MAX_WINDOW,
    Number.isFinite(configured) && configured > 0 ? configured : MAX_WINDOW,
    info.maxTokens || MAX_WINDOW
  );
  const window = maxTokens - prefix.length - suffix.length;
  // A small window overlaps by at most a quarter, or a text needs one
  // inference per token.
  const overlapTokens = Math.min(WINDOW_OVERLAP, Math.floor(window / 4));
  const step = Math.max(1, window - overlapTokens);
  const wantsTypes = session.inputNames.includes('token_type_ids');

  async function classify(ids) {
    const all = [...prefix, ...ids, ...suffix];
    const feeds = {
      input_ids: new ort.Tensor('int64', int64(all), [1, all.length]),
      attention_mask: new ort.Tensor('int64', int64(all.map(() => 1)), [1, all.length])
    };
    if (wantsTypes) {
      feeds.token_type_ids = new ort.Tensor('int64', int64(all.map(() => 0)), [1, all.length]);
    }
    const output = await session.run(feeds);
    const logits = output[session.outputNames[0]].data;
    return ids.map((_, k) => bestLabel(logits, (k + prefix.length) * labelCount, labelCount));
  }

  /**
   * @param {string} text
   * @returns {Promise<Array<{start: number, end: number, kind: string, score: number}>>}
   */
  async function detect(text) {
    if (!text) return [];
    const encoded = tokenizer.encode(text, { add_special_tokens: false });
    const { ids, tokens } = encoded;
    if (ids.length === 0) return [];
    const labels = new Array(ids.length);
    const centrality = new Array(ids.length).fill(-1);
    for (let start = 0; start < ids.length; start += step) {
      const end = Math.min(ids.length, start + window);
      const predicted = await classify(ids.slice(start, end));
      for (let k = 0; k < predicted.length; k++) {
        const index = start + k;
        const centre = Math.min(k, predicted.length - 1 - k);
        if (centre > centrality[index]) {
          centrality[index] = centre;
          labels[index] = predicted[k];
        }
      }
      if (end === ids.length) break;
    }
    const ranges = alignTokens(text, tokens, { unknownToken, style });
    const labelled = [];
    const continues = continuationFlags(tokens, style);
    for (let k = 0; k < tokens.length; k++) {
      // A lone word marker is no token of its own.
      if (continues[k] === null) continue;
      labelled.push({
        start: ranges[k].start,
        end: ranges[k].end,
        label: id2label[labels[k].index] ?? 'O',
        score: labels[k].score,
        continuation: continues[k]
      });
    }
    // Common German words that are also surnames count only after a title.
    return dropCommonNouns(
      text,
      decodeEntities(labelled, info.kinds, { minScore: info.minScore ?? 0, text })
    );
  }

  /** Free the session's memory; the model cannot be used afterwards. */
  const release = () => session.release?.();

  return { detect, info, backend, release };
}
