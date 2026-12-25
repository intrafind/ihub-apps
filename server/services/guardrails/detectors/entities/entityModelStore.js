// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The files of entity models (#4434 slice 4): install them from the
 * catalogue, say whether they are there, and remove them with their model.
 *
 * An install downloads the files of the model's catalogue entry
 * (`catalogue.js`, `entities.catalogueId` of the model) into a folder of its
 * own under `contents/data/entity-models/.installing/`, checks the size and
 * SHA-256 of each file, and then renames the folder to the model's id in one
 * step. A model folder is therefore either complete and checked, or not
 * there. Files placed by hand are used as they are.
 *
 * The state of a running install is kept in a small file next to the
 * download, so every worker of the installation shows the same state.
 *
 * @module services/guardrails/detectors/entities/entityModelStore
 */
import crypto from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { performance } from 'node:perf_hooks';
import logger from '../../../../utils/logger.js';
import { httpFetch } from '../../../../utils/httpConfig.js';
import { recordGuardrailEntityInstall } from '../../../../telemetry/metrics.js';
import { ServiceError } from '../../../../utils/ServiceError.js';
import { ENTITY_MODEL_CATALOGUE } from './catalogue.js';
import { MODEL_ID, entityModelsDir } from './modelInfo.js';
import { modelFiles } from './entityModels.js';
import { forgetEntityModels } from './entityDetection.js';

const COMPONENT = 'EntityModelStore';
const INSTALLING = '.installing';
/** A running install writes its state at least this often; an older state is a dead install. */
const HEARTBEAT_MS = 5_000;
const STALE_MS = 60_000;
/** One file may take this long to download. */
const FILE_TIMEOUT_MS = 30 * 60_000;

/** Installs this process runs: id → AbortController. */
const running = new Map();

/**
 * A path under the models folder. The id is checked against MODEL_ID before
 * it gets here; this also refuses anything that would leave the folder.
 */
function under(root, ...parts) {
  const base = path.resolve(root);
  const target = path.resolve(base, ...parts);
  if (!target.startsWith(base + path.sep)) {
    throw fail('WRITE_FAILED', 'Path outside the entity models folder');
  }
  return target;
}

const statusFile = (root, id) => under(root, INSTALLING, `${id}.json`);

async function readStatus(root, id) {
  try {
    return JSON.parse(await fs.readFile(statusFile(root, id), 'utf8'));
  } catch {
    return null;
  }
}

async function writeStatus(root, id, status) {
  const file = statusFile(root, id);
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(status));
  await fs.rename(tmp, file);
}

/** Whether a status says an install runs now (in this or another worker). */
function isRunning(status, now = Date.now()) {
  return status?.state === 'installing' && now - (status.updatedAt || 0) < STALE_MS;
}

const lockDir = (root, id) => under(root, INSTALLING, `${id}.lock`);

/**
 * Claim the install of a model for this process. Creating a folder is atomic,
 * so two workers that start the same install at once cannot both win. A
 * claim older than {@link STALE_MS} without a running install is taken over.
 *
 * @returns {Promise<boolean>}
 */
async function claim(root, id) {
  const lock = lockDir(root, id);
  await fs.mkdir(path.dirname(lock), { recursive: true });
  try {
    await fs.mkdir(lock);
    return true;
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
  }
  const stat = await fs.stat(lock).catch(() => null);
  if (stat && Date.now() - stat.mtimeMs < STALE_MS) return false;
  await fs.rm(lock, { recursive: true, force: true });
  try {
    await fs.mkdir(lock);
    return true;
  } catch {
    return false;
  }
}

const fail = (code, message) => Object.assign(new Error(message), { code });

/**
 * Download one file into `dir`, checking its size and SHA-256 on the way.
 *
 * @param {import('./catalogue.js').CatalogueFile} file
 * @param {string} dir
 * @param {{signal: AbortSignal, onBytes: (n: number) => void}} options
 */
async function downloadFile(file, dir, { signal, onBytes }) {
  let response;
  try {
    response = await httpFetch(file.url, {
      signal,
      timeout: FILE_TIMEOUT_MS,
      redirect: 'follow',
      dependency: 'guardrail'
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw fail('DOWNLOAD_FAILED', 'The model file could not be downloaded');
  }
  if (!response.ok || !response.body) {
    throw fail('DOWNLOAD_FAILED', `The model file answered ${response.status}`);
  }
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  const check = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > file.size) {
        callback(fail('SIZE_MISMATCH', 'The model file is larger than the catalogue says'));
        return;
      }
      hash.update(chunk);
      onBytes(chunk.length);
      callback(null, chunk);
    }
  });
  try {
    await pipeline(response.body, check, createWriteStream(path.join(dir, file.as)), { signal });
  } catch (error) {
    if (signal.aborted || error?.code === 'SIZE_MISMATCH') throw error;
    throw fail(
      error?.code === 'ENOSPC' || error?.code === 'EACCES' ? 'WRITE_FAILED' : 'DOWNLOAD_FAILED',
      'The model file could not be stored'
    );
  }
  if (bytes !== file.size) {
    throw fail('SIZE_MISMATCH', 'The model file is smaller than the catalogue says');
  }
  if (hash.digest('hex') !== file.sha256) {
    throw fail('CHECKSUM_MISMATCH', 'The model file is not the one the catalogue names');
  }
}

/**
 * Run one install to its end. Never rejects: the outcome is in the status file.
 *
 * @param {string} id - The model's id: its folder
 * @param {import('./catalogue.js').CatalogueEntry} entry
 * @param {string} root
 * @param {AbortSignal} signal
 */
async function runInstall(id, entry, root, signal) {
  const started = performance.now();
  const total = entry.files.reduce((sum, file) => sum + file.size, 0);
  const work = under(root, INSTALLING, `${id}-${crypto.randomUUID()}`);
  let done = 0;
  let lastWrite = 0;
  // State writes run one after the other, so a late progress write can never
  // overwrite the final state.
  let writes = Promise.resolve();
  const status = (state, extra = {}) => {
    const next = writes.then(() =>
      writeStatus(root, id, {
        state,
        bytes: done,
        totalBytes: total,
        startedAt: Date.now() - Math.round(performance.now() - started),
        updatedAt: Date.now(),
        ...extra
      })
    );
    writes = next.catch(() => {});
    return next;
  };
  const heartbeat = setInterval(() => {
    status('installing').catch(() => {});
    // Keeps the claim fresh, so no other worker takes it over.
    const now = new Date();
    fs.utimes(lockDir(root, id), now, now).catch(() => {});
  }, HEARTBEAT_MS);
  heartbeat.unref?.();
  try {
    await fs.mkdir(work, { recursive: true });
    for (const file of entry.files) {
      await downloadFile(file, work, {
        signal,
        onBytes: n => {
          done += n;
          const now = Date.now();
          if (now - lastWrite > 1000) {
            lastWrite = now;
            status('installing').catch(() => {});
          }
        }
      });
    }
    const target = under(root, id);
    // A model placed meanwhile by hand is kept: the install is refused.
    try {
      await fs.rename(work, target);
    } catch {
      throw fail('WRITE_FAILED', 'The model folder exists already');
    }
    clearInterval(heartbeat);
    await writes;
    await fs.rm(statusFile(root, id), { force: true });
    forgetEntityModels();
    recordGuardrailEntityInstall((performance.now() - started) / 1000);
    logger.info('Entity model installed', { component: COMPONENT, model: id });
  } catch (error) {
    clearInterval(heartbeat);
    const code = signal.aborted ? 'CANCELLED' : error?.code || 'DOWNLOAD_FAILED';
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    if (signal.aborted) {
      await writes;
      await fs.rm(statusFile(root, id), { force: true }).catch(() => {});
    } else {
      await status('failed', { error: code }).catch(() => {});
      recordGuardrailEntityInstall((performance.now() - started) / 1000, code);
    }
    logger.warn('Entity model install failed', {
      component: COMPONENT,
      model: id,
      error: code
    });
  } finally {
    running.delete(id);
    await fs.rm(lockDir(root, id), { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * The guardrails that read with a model.
 *
 * @param {Object[]} guardrails - Compiled guardrails, enabled or not
 * @param {string} id
 * @returns {string[]}
 */
export function guardrailsUsing(guardrails, id) {
  const ids = [];
  for (const guardrail of guardrails || []) {
    if ((guardrail.detectors || []).some(d => d.type === 'entities' && d.model === id)) {
      ids.push(guardrail.id);
    }
  }
  return ids;
}

/** The catalogue entry a model's files come from, or null. */
function entryOf(model, catalogue) {
  const id = model?.entities?.catalogueId;
  return (id && catalogue.find(entry => entry.id === id)) || null;
}

/**
 * Where a model's files stand.
 *
 * - `service`: an NER service; there are no files.
 * - `installed`: all files are there (`bytes`: the model file's size).
 * - `installing`: an install runs (`progress`).
 * - `failed`: the last install failed (`error`: its code).
 * - `incomplete`: the model's folder is there but lacks files. An install
 *   does not write over a folder, so it is not offered.
 * - `missing`: the files are not there; `installable` says whether the
 *   catalogue has them.
 *
 * @param {Object} model - Model config of `modelType: "entities"`
 * @param {{root?: string, catalogue?: Object[]}} [options] - Other than the defaults in tests
 * @returns {Promise<Object>}
 */
export async function modelFileState(
  model,
  { root = entityModelsDir(), catalogue = ENTITY_MODEL_CATALOGUE } = {}
) {
  if (model.provider === 'ner-service' || model.provider === 'presidio') {
    return { state: 'service' };
  }
  const entry = entryOf(model, catalogue);
  const installable = Boolean(entry);
  const totalBytes = entry ? entry.files.reduce((sum, file) => sum + file.size, 0) : null;
  const files = MODEL_ID.test(model.id) ? await modelFiles(model.id, root) : null;
  if (files) return { state: 'installed', bytes: files.bytes, installable };
  const status = MODEL_ID.test(model.id) ? await readStatus(root, model.id) : null;
  if (isRunning(status)) {
    return {
      state: 'installing',
      installable,
      progress: { bytes: status.bytes || 0, totalBytes: status.totalBytes || 0 }
    };
  }
  if (status?.state === 'failed') {
    return { state: 'failed', installable, error: status.error || 'DOWNLOAD_FAILED', totalBytes };
  }
  const folder =
    MODEL_ID.test(model.id) &&
    (await fs
      .stat(under(root, model.id))
      .then(stat => stat.isDirectory())
      .catch(() => false));
  if (folder) return { state: 'incomplete', installable: false };
  return { state: 'missing', installable, totalBytes };
}

/**
 * Start installing a model's files from its catalogue entry. Answers once
 * the install has started; `finished` settles when it ended (it never rejects).
 *
 * @param {Object} model - Model config of `modelType: "entities"`
 * @param {{root?: string, catalogue?: Object[]}} [options] - Other than the defaults in tests
 * @returns {Promise<{finished: Promise<void>}>}
 * @throws {ServiceError} `ENTITY_MODEL_NOT_INSTALLABLE`, `ENTITY_MODEL_EXISTS`, `ENTITY_MODEL_INSTALLING`
 */
export async function startInstall(
  model,
  { root = entityModelsDir(), catalogue = ENTITY_MODEL_CATALOGUE } = {}
) {
  const entry =
    model?.modelType === 'entities' &&
    model.provider === 'onnx' &&
    typeof model.id === 'string' &&
    MODEL_ID.test(model.id)
      ? entryOf(model, catalogue)
      : null;
  if (!entry) {
    throw new ServiceError(
      'ENTITY_MODEL_NOT_INSTALLABLE',
      'Only an entity model from the catalogue can be installed'
    );
  }
  const { id } = model;
  const exists = await fs
    .access(under(root, id))
    .then(() => true)
    .catch(() => false);
  if (exists) {
    throw new ServiceError('ENTITY_MODEL_EXISTS', 'The files of this model are there already', {
      details: { id }
    });
  }
  if (running.has(id) || isRunning(await readStatus(root, id)) || !(await claim(root, id))) {
    throw new ServiceError('ENTITY_MODEL_INSTALLING', 'This model is being installed', {
      details: { id }
    });
  }
  await removeLeftovers(root, id);
  const controller = new AbortController();
  running.set(id, controller);
  try {
    await writeStatus(root, id, {
      state: 'installing',
      bytes: 0,
      totalBytes: entry.files.reduce((sum, file) => sum + file.size, 0),
      startedAt: Date.now(),
      updatedAt: Date.now()
    });
  } catch (error) {
    running.delete(id);
    await fs.rm(lockDir(root, id), { recursive: true, force: true }).catch(() => {});
    logger.warn('Entity model install could not start', {
      component: COMPONENT,
      model: id,
      error: error?.code || error?.name
    });
    throw new ServiceError('INTERNAL_ERROR', 'The models folder cannot be written');
  }
  // Not awaited by the route: the admin follows the state on the model's page.
  return { finished: runInstall(id, entry, root, controller.signal) };
}

/**
 * Remove the download folders of installs of a model that a stop or crash
 * interrupted. Only called while this process holds the model's claim or no
 * install runs.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
/** `<id>-<uuid>`, so the folders of a model `foo-bar` are not those of `foo`. */
const isLeftoverOf = (id, name) =>
  name.startsWith(`${id}-`) && UUID.test(name.slice(id.length + 1));

async function removeLeftovers(root, id) {
  const dir = under(root, INSTALLING);
  const names = await fs.readdir(dir).catch(() => []);
  await Promise.all(
    names
      .filter(name => isLeftoverOf(id, name))
      .map(name => fs.rm(under(dir, name), { recursive: true, force: true }).catch(() => {}))
  );
}

/**
 * Remove a model's files, or a failed install's state: with the model.
 *
 * @param {string} id
 * @param {{root?: string}} [options]
 * @returns {Promise<void>}
 * @throws {ServiceError} `ENTITY_MODEL_INSTALLING`
 */
export async function removeModelFiles(id, { root = entityModelsDir() } = {}) {
  if (typeof id !== 'string' || !MODEL_ID.test(id)) return;
  if (running.has(id) || isRunning(await readStatus(root, id))) {
    throw new ServiceError('ENTITY_MODEL_INSTALLING', 'This model is being installed', {
      details: { id }
    });
  }
  await fs.rm(under(root, id), { recursive: true, force: true });
  await fs.rm(statusFile(root, id), { force: true });
  await removeLeftovers(root, id);
  forgetEntityModels();
}

/**
 * Refuse to remove a model guardrails read with.
 *
 * @param {string} id
 * @param {Object[]} guardrails - Compiled guardrails, enabled or not
 * @throws {ServiceError} `ENTITY_MODEL_IN_USE`
 */
export function assertModelUnused(id, guardrails) {
  const usedBy = guardrailsUsing(guardrails, id);
  if (usedBy.length > 0) {
    throw new ServiceError('ENTITY_MODEL_IN_USE', 'Guardrails read with this model', {
      details: { guardrailIds: usedBy }
    });
  }
}

/** For tests: stop the installs of this process. */
export function _cancelInstallsForTests() {
  for (const controller of running.values()) controller.abort();
  running.clear();
}
