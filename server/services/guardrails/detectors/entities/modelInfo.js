// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The entity models an installation has (#4433 slice 3).
 *
 * The Docker image holds no entity model. An admin installs one from the
 * catalogue (`catalogue.js`, Admin → Guardrails → Entity models), or places a
 * model directory under `contents/data/entity-models/<id>/` by hand; the
 * licence of a model placed by hand is the installation's decision. A directory can also name an NER service the
 * installation runs (`service` in `labels.json`, the `/pooling` contract of
 * the vLLM NER plugin) instead of holding a model file. Each directory needs iHub's `labels.json`
 * next to the model files; it says which of the model's entity types are
 * which iHub kind, and records the licence of the model and of its training
 * data, so the evaluation page and the selection script can show them.
 *
 * @module services/guardrails/detectors/entities/modelInfo
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { EVAL_KINDS } from '../../../../../shared/guardrails/kinds.js';
import { getContentsPath } from '../../../../utils/contentsPath.js';

let modelsDirOverride = null;

/** Where an installation's entity models live. */
export function entityModelsDir() {
  return modelsDirOverride ?? getContentsPath('data', 'entity-models');
}

/** For tests: read models from another directory; `null` goes back to the default. */
export function _setEntityModelsDirForTests(dir) {
  modelsDirOverride = dir;
}

/** Every file the runner reads from a model directory. */
const MODEL_FILES = [
  'labels.json',
  'config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'model.onnx'
];

/**
 * The sizes and change times of a model directory's files: a new value means
 * the model has to be loaded again.
 *
 * @param {string} dir
 * @returns {Promise<string>}
 */
export async function modelVersion(dir) {
  const stats = await Promise.all(
    MODEL_FILES.map(name => fs.stat(path.join(dir, name)).catch(() => null))
  );
  return stats.map(stat => (stat ? `${stat.size}:${stat.mtimeMs}` : '-')).join('|');
}

/** A model directory's name: also its id in a run request. */
export const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

const KIND = z.string().refine(kind => EVAL_KINDS.includes(kind) || kind.startsWith('custom:'), {
  message: 'Unknown kind'
});

/** `labels.json` of a model directory. */
export const modelInfoSchema = z.object({
  name: z.string().min(1).max(200),
  source: z.string().max(500).optional(),
  languages: z
    .array(z.string().regex(/^[a-z]{2}$/u))
    .max(50)
    .optional(),
  kinds: z.record(z.string().min(1).max(100), KIND),
  minScore: z.number().min(0).max(1).optional(),
  maxTokens: z.number().int().min(16).max(4096).optional(),
  /** Where the model runs; see `runtime.js`. */
  runtime: z
    .object({
      engine: z.enum(['auto', 'native', 'wasm']).optional(),
      device: z.enum(['cpu', 'gpu']).optional(),
      threads: z.number().int().min(1).max(64).optional()
    })
    .strict()
    .optional(),
  /** An NER service the installation runs, instead of a model file. */
  service: z
    .object({
      url: z.string().url().max(2000),
      model: z.string().min(1).max(200),
      maxChars: z.number().int().min(200).max(100_000).optional()
    })
    .strict()
    .optional(),
  licence: z
    .object({
      model: z.string().max(200),
      trainingData: z.array(z.string().max(300)).max(20).optional(),
      note: z.string().max(1000).optional()
    })
    .optional()
});

/**
 * Read and check a model directory's `labels.json`.
 *
 * @param {string} dir
 * @returns {Promise<z.infer<typeof modelInfoSchema>>}
 * @throws {Error} When the file is missing or invalid
 */
export async function readModelInfo(dir) {
  const raw = JSON.parse(await fs.readFile(path.join(dir, 'labels.json'), 'utf8'));
  return modelInfoSchema.parse(raw);
}

/**
 * The kinds a model finds that the evaluation scores: its mapped kinds.
 *
 * @param {Object} info
 * @returns {string[]}
 */
export function modelKinds(info) {
  return [...new Set(Object.values(info.kinds))].sort((a, b) => a.localeCompare(b));
}

/**
 * The entity models placed in this installation, with what the evaluation
 * shows about them. A directory without valid files is left out.
 *
 * @param {string} [root]
 * @returns {Promise<Array<{id: string, dir: string, info: Object, bytes: number}>>}
 */
export async function listEntityModels(root = entityModelsDir()) {
  let names;
  try {
    names = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const models = [];
  for (const entry of names) {
    if (!entry.isDirectory() || !MODEL_ID.test(entry.name)) continue;
    const dir = path.join(root, entry.name);
    try {
      const info = await readModelInfo(dir);
      if (info.service) {
        models.push({ id: entry.name, dir, info, bytes: null });
        continue;
      }
      const [stat] = await Promise.all([
        fs.stat(path.join(dir, 'model.onnx')),
        fs.access(path.join(dir, 'tokenizer.json')),
        fs.access(path.join(dir, 'config.json'))
      ]);
      models.push({ id: entry.name, dir, info, bytes: stat.size });
    } catch {
      // Not a complete model directory: not offered.
    }
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}
