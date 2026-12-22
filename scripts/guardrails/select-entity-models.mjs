#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Measures candidate entity models on the shipped evaluation sets and checks
 * them against the agreed pass criteria (#4433 slice 3, question Q1). Dev-only:
 * the product never runs this.
 *
 *   node scripts/guardrails/select-entity-models.mjs [--models <dir>] [--json <file>]
 *     [--engine auto|native|wasm] [--device cpu|gpu] [--threads <n>]
 *
 * `--models` is a directory of model directories as an installation places
 * them (`model.onnx`, `tokenizer.json`, `tokenizer_config.json`, `config.json`),
 * each with a `candidate.json`: the candidate's `name` and the settings an
 * entity model gets on Admin → Models (`kinds`, `minScore`, `licence`, …, see
 * `server/validators/entityModelSettingsSchema.js`). The default is
 * `contents/data/entity-models`. Each model runs with the same runner and the
 * same scoring as an evaluation in the product.
 *
 * Printed per model and language: recall of names and addresses, precision
 * over the entity kinds the model finds, and per model the time for 2,000
 * characters (p50 and p95 of 30 runs on one thread), the file size, the
 * memory after loading, the licences, and whether the server bar is met.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreRun } from '../../shared/guardrails/evaluation/score.js';
import { ENTITY_KINDS } from '../../shared/guardrails/kinds.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SETS_DIR = path.join(ROOT, 'server/defaults/guardrail-eval');

/** The server bar agreed for #4433 (Q1). */
export const SERVER_BAR = Object.freeze({
  recall: { name: 0.85, address: 0.75 },
  precision: 0.8,
  p95Ms: 50,
  bytes: 120 * 1000 * 1000
});

/** The browser bar: the same recall less 0.05, at most 15 MB to download. */
export const BROWSER_BAR = Object.freeze({
  recall: { name: 0.8, address: 0.7 },
  precision: 0.8,
  bytes: 15 * 1000 * 1000
});

const LATENCY_RUNS = 30;
const LATENCY_CHARS = 2000;

function parseArgs(argv) {
  const args = { models: path.join(ROOT, 'contents/data/entity-models'), json: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--models') args.models = path.resolve(argv[++i]);
    else if (argv[i] === '--json') args.json = path.resolve(argv[++i]);
    else if (argv[i] === '--engine') args.runtime = { ...args.runtime, engine: argv[++i] };
    else if (argv[i] === '--device') args.runtime = { ...args.runtime, device: argv[++i] };
    else if (argv[i] === '--threads')
      args.runtime = { ...args.runtime, threads: Number(argv[++i]) };
  }
  return args;
}

async function readSets() {
  const index = JSON.parse(await fs.readFile(path.join(SETS_DIR, 'index.json'), 'utf8'));
  const sets = [];
  for (const set of index.sets.filter(candidate => candidate.type === 'findings')) {
    const body = await fs.readFile(path.join(SETS_DIR, set.file), 'utf8');
    const entries = body
      .split('\n')
      .filter(line => line.trim())
      .map(line => JSON.parse(line))
      .map(entry => ({ ...entry, text: String(entry.text).normalize('NFC') }));
    sets.push({ id: set.id, language: set.language, entries });
  }
  return sets;
}

/** Texts of about 2,000 characters, built from the set texts. */
function latencyTexts(sets) {
  const all = sets.flatMap(set => set.entries.map(entry => entry.text));
  const texts = [];
  let current = '';
  for (let i = 0; texts.length < LATENCY_RUNS; i = (i + 1) % all.length) {
    current += (current ? ' ' : '') + all[i];
    if (current.length >= LATENCY_CHARS) {
      texts.push(current.slice(0, LATENCY_CHARS));
      current = '';
    }
  }
  return texts;
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

/**
 * Whether a measured model meets a bar. A kind the model does not find fails.
 *
 * @param {Object} result - As {@link measure} returns it
 * @param {Object} bar - {@link SERVER_BAR} or {@link BROWSER_BAR}
 * @returns {{passes: boolean, reasons: string[]}}
 */
export function checkBar(result, bar) {
  const reasons = [];
  for (const [language, scores] of Object.entries(result.languages)) {
    for (const [kind, minimum] of Object.entries(bar.recall)) {
      const recall = scores.recall[kind];
      if (recall == null) reasons.push(`${language}: does not find ${kind}`);
      else if (recall < minimum) reasons.push(`${language}: ${kind} recall ${fmt(recall)}`);
    }
    if (scores.precision == null || scores.precision < bar.precision) {
      reasons.push(`${language}: precision ${fmt(scores.precision)}`);
    }
  }
  if (bar.p95Ms != null && result.p95Ms > bar.p95Ms) {
    reasons.push(`p95 ${Math.round(result.p95Ms)} ms`);
  }
  if (result.bytes > bar.bytes) reasons.push(`${mb(result.bytes)} MB`);
  return { passes: reasons.length === 0, reasons };
}

/**
 * A candidate's name and settings, from its `candidate.json`.
 *
 * @param {string} dir
 * @returns {Promise<Object>}
 */
async function readCandidate(dir) {
  const { entityModelSettingsSchema } =
    await import('../../server/validators/entityModelSettingsSchema.js');
  const { name, ...settings } = JSON.parse(
    await fs.readFile(path.join(dir, 'candidate.json'), 'utf8')
  );
  return { name: String(name || path.basename(dir)), ...entityModelSettingsSchema.parse(settings) };
}

/**
 * Measure one model directory on the sets.
 *
 * @param {string} dir
 * @param {Array<Object>} sets
 * @param {Object} [runtime] - Replaces `runtime` of the candidate's settings
 * @returns {Promise<Object>}
 */
export async function measure(dir, sets, runtime) {
  const { loadEntityModel } =
    await import('../../server/services/guardrails/detectors/entities/runner.js');
  const { modelKinds } =
    await import('../../server/services/guardrails/detectors/entities/modelInfo.js');
  const info = await readCandidate(dir);
  const before = process.memoryUsage().rss;
  const model = await loadEntityModel(dir, info, { runtime });
  const loadedRss = process.memoryUsage().rss - before;
  const kinds = modelKinds(model.info).filter(kind => ENTITY_KINDS.includes(kind));
  const languages = {};
  for (const set of sets) {
    const items = [];
    for (const entry of set.entries) {
      const found = await model.detect(entry.text);
      items.push({ text: entry.text, language: set.language, expected: entry.expect, found });
    }
    const score = scoreRun(items, { kinds });
    const recall = {};
    for (const kind of ENTITY_KINDS) {
      const result = score.byKind[kind];
      recall[kind] = result && result.covered !== false ? result.recall : null;
    }
    languages[set.language] = { recall, precision: score.overall.precision, byKind: score.byKind };
  }
  const texts = latencyTexts(sets);
  for (const text of texts.slice(0, 3)) await model.detect(text);
  const times = [];
  for (const text of texts) {
    const started = performance.now();
    await model.detect(text);
    times.push(performance.now() - started);
  }
  const stat = await fs.stat(path.join(dir, 'model.onnx'));
  return {
    id: path.basename(dir),
    name: model.info.name,
    backend: model.backend,
    licence: model.info.licence ?? null,
    kinds,
    languages,
    p50Ms: percentile(times, 50),
    p95Ms: percentile(times, 95),
    bytes: stat.size,
    rssBytes: loadedRss
  };
}

function fmt(value) {
  return value == null ? 'n/a' : value.toFixed(2);
}

function mb(bytes) {
  return Math.round(bytes / 1e6);
}

function table(results) {
  const lines = [
    '| Model | Lang | Names recall | Addresses recall | Org. recall | Precision | Runtime | p50 / p95 ms (2,000 chars) | Size MB | Server bar |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  ];
  for (const result of results) {
    const verdict = checkBar(result, SERVER_BAR);
    for (const [language, scores] of Object.entries(result.languages)) {
      lines.push(
        `| ${result.name} | ${language} | ${fmt(scores.recall.name)} | ${fmt(scores.recall.address)} | ${fmt(scores.recall.organisation)} | ${fmt(scores.precision)} | ${result.backend} | ${Math.round(result.p50Ms)} / ${Math.round(result.p95Ms)} | ${mb(result.bytes)} | ${verdict.passes ? 'passes' : 'fails: ' + verdict.reasons.join('; ')} |`
      );
    }
  }
  lines.push('', '| Model | Licence of the model | Training data |', '| --- | --- | --- |');
  for (const result of results) {
    lines.push(
      `| ${result.name} | ${result.licence?.model ?? 'unknown'} | ${(result.licence?.trainingData ?? ['unknown']).join('; ')} |`
    );
  }
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sets = await readSets();
  const names = [];
  for (const name of await fs.readdir(args.models)) {
    // A model folder may be a link to one placed elsewhere.
    const stat = await fs.stat(path.join(args.models, name)).catch(() => null);
    if (stat?.isDirectory()) names.push(name);
  }
  names.sort((a, b) => a.localeCompare(b));
  const results = [];
  for (const name of names) {
    const dir = path.join(args.models, name);
    try {
      results.push(await measure(dir, sets, args.runtime));
      process.stderr.write(`measured ${name}\n`);
    } catch (error) {
      process.stderr.write(`skipped ${name}: ${error.message}\n`);
    }
  }
  console.log(table(results));
  if (args.json) await fs.writeFile(args.json, JSON.stringify(results, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
