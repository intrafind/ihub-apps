// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads a text with a loaded entity model (a token classifier in ONNX
 * format): tokenizer, windows, labels and passages. Shared by the entity model
 * thread of the server (`runner.js`) and the background worker of the browser
 * (`piiModel.worker.js`, #4437), so both find the same passages with the same
 * model. The runtime and the tokenizer are passed in: this module loads
 * nothing.
 *
 * @module shared/guardrails/entities/classifier
 */
import { alignTokens, continuationFlags, markerStyle } from './align.js';
import { bestLabel, decodeEntities } from './decode.js';
import { dropCommonNouns } from './postprocess.js';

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
 * The detector of a loaded model.
 *
 * @param {Object} model
 * @param {Object} model.tokenizer - A `Tokenizer` of `@huggingface/tokenizers`
 * @param {Object} model.tokenizerJson - Contents of `tokenizer.json`
 * @param {Object} [model.tokenizerConfig] - Contents of `tokenizer_config.json`
 * @param {Object} model.config - Contents of `config.json`, with `id2label`
 * @param {Object} model.info - The model's settings: `kinds`, `minScore`, `maxTokens`
 * @param {Object} model.ort - The ONNX runtime (its `Tensor`)
 * @param {Object} model.session - The runtime's session of the model
 * @returns {(text: string) => Promise<Array<{start: number, end: number, kind: string, score: number}>>}
 */
export function createEntityDetector({
  tokenizer,
  tokenizerJson,
  tokenizerConfig = {},
  config,
  info,
  ort,
  session
}) {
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

  return detect;
}
