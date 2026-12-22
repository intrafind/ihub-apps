// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where the files of an entity model live, and what changes them.
 *
 * An entity model is a model of `modelType: "entities"` on Admin → Models
 * (`entityModels.js` lists them). The files of an `onnx` model are in
 * `contents/data/entity-models/<id>/`: installed from the catalogue
 * (`catalogue.js`), or placed by hand; the licence of a model placed by hand
 * is the installation's decision.
 *
 * This module is read in the entity model thread too, so it imports nothing
 * of the server's configuration.
 *
 * @module services/guardrails/detectors/entities/modelInfo
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { getContentsPath } from '../../../../utils/contentsPath.js';
import {
  ENTITY_MODEL_FILES,
  ENTITY_MODEL_ID
} from '../../../../../shared/guardrails/entityModels.js';

let modelsDirOverride = null;

/** Where an installation's entity model files live. */
export function entityModelsDir() {
  return modelsDirOverride ?? getContentsPath('data', 'entity-models');
}

/** For tests: read model files from another directory; `null` goes back to the default. */
export function _setEntityModelsDirForTests(dir) {
  modelsDirOverride = dir;
}

/** Every file the runner reads from a model directory. */
export const MODEL_FILES = ENTITY_MODEL_FILES;

/** The files a model directory must hold. */
export const REQUIRED_MODEL_FILES = Object.freeze(['config.json', 'tokenizer.json', 'model.onnx']);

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

/** An entity model's id: also the name of its folder. */
export const MODEL_ID = ENTITY_MODEL_ID;

/**
 * The kinds a model finds: its mapped kinds.
 *
 * @param {{kinds: Object<string, string>}} info
 * @returns {string[]}
 */
export function modelKinds(info) {
  return [...new Set(Object.values(info.kinds || {}))].sort((a, b) => a.localeCompare(b));
}
