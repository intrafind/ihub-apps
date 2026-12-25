// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The entity models of an installation (#4434): the models of
 * `modelType: "entities"` on Admin → Models.
 *
 * - `provider: "onnx"`: the model's files are in
 *   `contents/data/entity-models/<id>/` and it runs in iHub's entity model
 *   thread. A model whose files are not all there yet is not offered.
 * - `provider: "ner-service"`: an NER service the installation runs, at the
 *   model's `url`; `modelId` is the model the service is asked for. Its API
 *   key is the model's own, or the environment variable of the model.
 * - `provider: "presidio"`: a Presidio analyzer the installation runs, at the
 *   model's `url` (its `/analyze` endpoint). It is asked in the first three
 *   of the model's `languages` (English when none is set), for the mapped
 *   entity types only.
 *
 * The model's `entities` settings say which of its entity types is which
 * iHub kind, and record its licence, so guardrails, the evaluation page and
 * the selection script read them from one place.
 *
 * @module services/guardrails/detectors/entities/entityModels
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import configCache from '../../../../configCache.js';
import { getLocalizedContent } from '../../../../../shared/localize.js';
import { inspectModelApiKey } from '../../../../utils.js';
import { MODEL_ID, REQUIRED_MODEL_FILES, entityModelsDir } from './modelInfo.js';

let configsOverride = null;

/** For tests: these model configs instead of the configured ones; `null` goes back. */
export function _setEntityModelConfigsForTests(models) {
  configsOverride = models;
}

/** Changes whenever the configured models change. */
export function entityModelsTag() {
  return configsOverride ?? configCache.getModels(true)?.etag ?? null;
}

/**
 * The configured entity models.
 *
 * @param {{includeDisabled?: boolean}} [options]
 * @returns {Object[]} Model configs
 */
export function entityModelConfigs({ includeDisabled = false } = {}) {
  const list = configsOverride ?? configCache.getModels(true)?.data ?? [];
  return list.filter(
    model =>
      model?.modelType === 'entities' &&
      typeof model.id === 'string' &&
      MODEL_ID.test(model.id) &&
      (includeDisabled || model.enabled !== false)
  );
}

/**
 * What the runner, the service client and the evaluation read about a model.
 *
 * @param {Object} model - Model config
 * @returns {{name: string, source?: string, languages: string[], kinds: Object<string, string>,
 *   minScore?: number, maxTokens?: number, runtime?: Object, licence?: Object,
 *   service?: {url: string, model: string, maxChars?: number}}}
 */
export function entityModelInfo(model) {
  const settings = model.entities || {};
  const language = configCache.getPlatform?.()?.defaultLanguage || 'en';
  const info = {
    name: getLocalizedContent(model.name, language) || model.id,
    ...(settings.source ? { source: settings.source } : {}),
    languages: settings.languages || [],
    kinds: settings.kinds || {},
    ...(settings.minScore !== undefined ? { minScore: settings.minScore } : {}),
    ...(settings.maxTokens !== undefined ? { maxTokens: settings.maxTokens } : {}),
    ...(settings.runtime ? { runtime: settings.runtime } : {}),
    ...(settings.licence ? { licence: settings.licence } : {})
  };
  if (model.provider === 'ner-service' || model.provider === 'presidio') {
    info.service = {
      // Only an analyzer says so: an NER service's settings (and their hash) stay as they were.
      ...(model.provider === 'presidio' ? { protocol: 'presidio' } : {}),
      url: model.url,
      model: model.modelId,
      ...(settings.maxChars !== undefined ? { maxChars: settings.maxChars } : {})
    };
  }
  return info;
}

/**
 * Where a model's files are and how big the model file is, or null while
 * one of the files it needs is not there.
 *
 * @param {string} id
 * @param {string} [root]
 * @returns {Promise<{dir: string, bytes: number}|null>}
 */
export async function modelFiles(id, root = entityModelsDir()) {
  if (!MODEL_ID.test(id)) return null;
  const dir = path.join(root, id);
  try {
    const [stat] = await Promise.all([
      fs.stat(path.join(dir, 'model.onnx')),
      ...REQUIRED_MODEL_FILES.filter(name => name !== 'model.onnx').map(name =>
        fs.access(path.join(dir, name))
      )
    ]);
    return { dir, bytes: stat.size };
  } catch {
    return null;
  }
}

/**
 * The entity models that can read a text now: enabled, with their files (or
 * a service) and at least one mapped kind.
 *
 * @param {{root?: string}} [options]
 * @returns {Promise<Array<{id: string, dir: string|null, info: Object, bytes: number|null, config: Object}>>}
 */
export async function listEntityModels({ root = entityModelsDir() } = {}) {
  const models = [];
  for (const config of entityModelConfigs()) {
    const info = entityModelInfo(config);
    if (Object.keys(info.kinds).length === 0) continue;
    if (info.service) {
      if (info.service.url && (info.service.model || info.service.protocol === 'presidio')) {
        models.push({ id: config.id, dir: null, info, bytes: null, config });
      }
      continue;
    }
    const files = await modelFiles(config.id, root);
    if (files) models.push({ id: config.id, dir: files.dir, info, bytes: files.bytes, config });
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * The API key an NER service is called with: the model's own, or the
 * environment variable of the model. Null when there is none.
 *
 * @param {{config: Object}} model - From {@link listEntityModels}
 * @returns {string|null}
 */
export function serviceApiKey(model) {
  if (!model?.config) return null;
  return inspectModelApiKey(model.config, { quiet: true }).apiKey || null;
}
