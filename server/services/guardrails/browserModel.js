// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The entity model browsers run (#4437, level 2 of the browser check): one
 * installed entity model whose settings say it may be sent to browsers
 * (`entities.browser`), while the feature `guardrailBrowserModel` is on.
 *
 * The client config names it with the size and SHA-256 of each file; the
 * browser loads the files from this server only and checks them before it uses
 * them. Files that are not those the catalogue pins are not offered.
 *
 * @module services/guardrails/browserModel
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import configCache from '../../configCache.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import logger from '../../utils/logger.js';
import { logAudit } from '../AuditLogService.js';
import {
  ENTITY_MODEL_FILES,
  MAX_BROWSER_MODEL_BYTES
} from '../../../shared/guardrails/entityModels.js';
import { DEFAULT_BROWSER_ENTITY_KINDS } from '../../../shared/guardrails/kinds.js';
import { catalogueEntry } from './detectors/entities/catalogue.js';
import {
  entityModelConfigs,
  entityModelInfo,
  modelFiles
} from './detectors/entities/entityModels.js';
import { entityModelsDir, modelVersion } from './detectors/entities/modelInfo.js';

const COMPONENT = 'GuardrailBrowserModel';

/** model id → { version, reading: Promise<files|null> }: the files are read again only when they changed. */
const filesOf = new Map();

async function hashFile(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/** The files a browser needs with their hashes; `null` when they may not be sent. */
async function readFiles(model, dir) {
  const files = [];
  for (const name of ENTITY_MODEL_FILES) {
    const stat = await fs.stat(path.join(dir, name)).catch(() => null);
    // `tokenizer_config.json` is optional on the server too.
    if (stat) files.push({ name, size: stat.size });
  }
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  if (bytes > MAX_BROWSER_MODEL_BYTES) {
    logger.warn('Entity model is too large for browsers', {
      component: COMPONENT,
      modelId: model.id,
      bytes,
      maxBytes: MAX_BROWSER_MODEL_BYTES
    });
    return null;
  }
  const pinned = catalogueEntry(model.entities?.catalogueId)?.files || [];
  for (const file of files) {
    file.sha256 = await hashFile(path.join(dir, file.name));
    const expected = pinned.find(each => each.as === file.name);
    if (expected && expected.sha256 !== file.sha256) {
      logger.error('A file of the entity model differs from the catalogue; not sent to browsers', {
        component: COMPONENT,
        modelId: model.id,
        file: file.name
      });
      logAudit({
        action: 'verify',
        resource: 'entityModelFiles',
        resourceId: model.id,
        summary: `File ${file.name} differs from the catalogue; not sent to browsers`,
        result: 'failure',
        source: 'system',
        actor: { id: 'system', name: 'browser model', groups: [], authenticated: false }
      });
      return null;
    }
  }
  return files;
}

/** {@link readFiles}, once per state of the folder. */
async function currentFiles(model, dir) {
  const version = `${await modelVersion(dir)}|${model.entities?.catalogueId ?? ''}`;
  let entry = filesOf.get(model.id);
  if (entry?.version !== version) {
    entry = { version, reading: readFiles(model, dir) };
    filesOf.set(model.id, entry);
    entry.reading.catch(() => {
      if (filesOf.get(model.id) === entry) filesOf.delete(model.id);
    });
  }
  return entry.reading;
}

/**
 * The model browsers run now, or `null`: the feature is off, no entity model
 * is offered to browsers, or its files are not there. With several, the first
 * by id whose files may be sent.
 *
 * @param {{root?: string}} [options]
 * @returns {Promise<{id: string, dir: string, version: string, kinds: string[], settings: Object,
 *   files: Array<{name: string, size: number, sha256: string}>}|null>}
 */
export async function getBrowserModel({ root = entityModelsDir() } = {}) {
  if (!isFeatureEnabled('guardrailBrowserModel', configCache.getFeatures())) return null;
  const candidates = entityModelConfigs()
    .filter(model => model.provider === 'onnx' && model.entities?.browser === true)
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const model of candidates) {
    const info = entityModelInfo(model);
    // Names and addresses only (#4437): the other kinds were not measured in the browser.
    const labels = Object.entries(info.kinds).filter(([, kind]) =>
      DEFAULT_BROWSER_ENTITY_KINDS.includes(kind)
    );
    const kinds = [...new Set(labels.map(([, kind]) => kind))];
    if (kinds.length === 0) continue;
    try {
      const found = await modelFiles(model.id, root);
      const files = found && (await currentFiles(model, found.dir));
      if (!files) continue;
      const settings = {
        kinds: Object.fromEntries(labels),
        minScore: info.minScore ?? 0,
        ...(info.maxTokens !== undefined ? { maxTokens: info.maxTokens } : {})
      };
      const version = createHash('sha256')
        .update(JSON.stringify([files.map(file => file.sha256), settings]))
        .digest('hex')
        .slice(0, 16);
      return { id: model.id, dir: found.dir, version, kinds, settings, files };
    } catch (error) {
      logger.warn('Could not read the entity model for browsers', {
        component: COMPONENT,
        modelId: model.id,
        error: error?.code || 'READ_FAILED'
      });
    }
  }
  return null;
}

/** What the client config says about the model: never where it is stored. */
export function browserModelForClient(model) {
  const { id, version, settings, files } = model;
  return { id, version, settings, files };
}

/** For tests: forget the hashes read so far. */
export function _resetBrowserModelForTests() {
  filesOf.clear();
}
