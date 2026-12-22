// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Install and remove entity models (#4434 slice 4): Admin → Guardrails →
 * Entity models.
 *
 * An install downloads the files of a catalogue entry (`catalogue.js`) into a
 * folder of its own under `contents/data/entity-models/.installing/`, checks
 * the size and SHA-256 of each file, writes `labels.json`, and then renames
 * the folder to the model's id in one step. A model folder is therefore
 * either complete and checked, or not there. A model an admin placed by hand
 * is listed as well; it can be removed, not installed.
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
import { MODEL_ID, entityModelsDir, listEntityModels, modelKinds } from './modelInfo.js';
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

const statusFile = (root, id) => path.join(root, INSTALLING, `${id}.json`);

async function readStatus(root, id) {
  try {
    return JSON.parse(await fs.readFile(statusFile(root, id), 'utf8'));
  } catch {
    return null;
  }
}

async function writeStatus(root, id, status) {
  const file = statusFile(root, id);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(status));
  await fs.rename(tmp, file);
}

/** Whether a status says an install runs now (in this or another worker). */
function isRunning(status, now = Date.now()) {
  return status?.state === 'installing' && now - (status.updatedAt || 0) < STALE_MS;
}

const lockDir = (root, id) => path.join(root, INSTALLING, `${id}.lock`);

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
 * @param {import('./catalogue.js').CatalogueEntry} entry
 * @param {string} root
 * @param {AbortSignal} signal
 */
async function runInstall(entry, root, signal) {
  const started = performance.now();
  const total = entry.files.reduce((sum, file) => sum + file.size, 0);
  const work = path.join(root, INSTALLING, `${entry.id}-${crypto.randomUUID()}`);
  let done = 0;
  let lastWrite = 0;
  const status = (state, extra = {}) =>
    writeStatus(root, entry.id, {
      state,
      bytes: done,
      totalBytes: total,
      startedAt: Date.now() - Math.round(performance.now() - started),
      updatedAt: Date.now(),
      ...extra
    });
  const heartbeat = setInterval(() => {
    status('installing').catch(() => {});
    // Keeps the claim fresh, so no other worker takes it over.
    const now = new Date();
    fs.utimes(lockDir(root, entry.id), now, now).catch(() => {});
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
    await fs.writeFile(path.join(work, 'labels.json'), JSON.stringify(entry.labels, null, 2));
    const target = path.join(root, entry.id);
    // A model placed meanwhile by hand is kept: the install is refused.
    try {
      await fs.rename(work, target);
    } catch {
      throw fail('WRITE_FAILED', 'The model folder exists already');
    }
    clearInterval(heartbeat);
    await fs.rm(statusFile(root, entry.id), { force: true });
    forgetEntityModels();
    recordGuardrailEntityInstall((performance.now() - started) / 1000);
    logger.info('Entity model installed', { component: COMPONENT, model: entry.id });
  } catch (error) {
    clearInterval(heartbeat);
    const code = signal.aborted ? 'CANCELLED' : error?.code || 'DOWNLOAD_FAILED';
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    if (signal.aborted) {
      await fs.rm(statusFile(root, entry.id), { force: true }).catch(() => {});
    } else {
      await status('failed', { error: code }).catch(() => {});
      recordGuardrailEntityInstall((performance.now() - started) / 1000, code);
    }
    logger.warn('Entity model install failed', {
      component: COMPONENT,
      model: entry.id,
      error: code
    });
  } finally {
    running.delete(entry.id);
    await fs.rm(lockDir(root, entry.id), { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Which guardrails read with each model id.
 *
 * @param {Object[]} guardrails - Compiled guardrails, enabled or not
 * @returns {Map<string, string[]>}
 */
function usersOf(guardrails) {
  const users = new Map();
  for (const guardrail of guardrails || []) {
    for (const detector of guardrail.detectors || []) {
      if (detector.type !== 'entities') continue;
      if (!users.has(detector.model)) users.set(detector.model, []);
      users.get(detector.model).push(guardrail.id);
    }
  }
  return users;
}

/**
 * The catalogue's models and the ones placed by hand, with their state.
 *
 * @param {Object[]} guardrails - Compiled guardrails, to say which use a model
 * @param {{root?: string, catalogue?: Object[]}} [options] - Other than the defaults in tests
 * @returns {Promise<Object[]>}
 */
export async function listModelStates(
  guardrails,
  { root = entityModelsDir(), catalogue = ENTITY_MODEL_CATALOGUE } = {}
) {
  const installed = new Map((await listEntityModels(root)).map(model => [model.id, model]));
  const users = usersOf(guardrails);
  const items = [];
  const describe = (id, info) => ({
    id,
    name: info.name,
    ...(info.source ? { source: info.source } : {}),
    languages: info.languages || [],
    kinds: modelKinds(info),
    licence: info.licence || null,
    usedBy: users.get(id) || []
  });
  for (const entry of catalogue) {
    const model = installed.get(entry.id);
    const status = model ? null : await readStatus(root, entry.id);
    const state = model
      ? 'installed'
      : isRunning(status)
        ? 'installing'
        : status?.state === 'failed'
          ? 'failed'
          : 'available';
    items.push({
      ...describe(entry.id, model?.info || entry.labels),
      origin: 'catalogue',
      state,
      bytes: model?.bytes ?? entry.files.reduce((sum, file) => sum + file.size, 0),
      ...(state === 'installing'
        ? { progress: { bytes: status.bytes || 0, totalBytes: status.totalBytes || 0 } }
        : {}),
      ...(state === 'failed' ? { error: status.error || 'DOWNLOAD_FAILED' } : {})
    });
  }
  for (const model of installed.values()) {
    if (catalogue.some(entry => entry.id === model.id)) continue;
    items.push({
      ...describe(model.id, model.info),
      origin: model.info.service ? 'service' : 'placed',
      state: 'installed',
      bytes: model.bytes
    });
  }
  // A model a guardrail names that is not there: the admin sees why it fails.
  for (const [id, ids] of users) {
    if (items.some(item => item.id === id)) continue;
    items.push({
      id,
      name: id,
      languages: [],
      kinds: [],
      licence: null,
      usedBy: ids,
      origin: 'missing',
      state: 'missing',
      bytes: null
    });
  }
  return items;
}

/**
 * Start installing a catalogue model. Answers once the install has started;
 * `finished` settles when it ended (it never rejects).
 *
 * @param {string} id
 * @param {{root?: string, catalogue?: Object[]}} [options] - Other than the defaults in tests
 * @returns {Promise<{finished: Promise<void>}>}
 * @throws {ServiceError} `ENTITY_MODEL_NOT_FOUND`, `ENTITY_MODEL_EXISTS`, `ENTITY_MODEL_INSTALLING`
 */
export async function startInstall(
  id,
  { root = entityModelsDir(), catalogue = ENTITY_MODEL_CATALOGUE } = {}
) {
  const entry =
    typeof id === 'string' && MODEL_ID.test(id)
      ? catalogue.find(candidate => candidate.id === id) || null
      : null;
  if (!entry) {
    throw new ServiceError('ENTITY_MODEL_NOT_FOUND', 'No catalogue model with this id', {
      details: { id: typeof id === 'string' ? id.slice(0, 64) : null }
    });
  }
  const exists = await fs
    .access(path.join(root, entry.id))
    .then(() => true)
    .catch(() => false);
  if (exists) {
    throw new ServiceError('ENTITY_MODEL_EXISTS', 'This model is installed already', {
      details: { id: entry.id }
    });
  }
  if (
    running.has(entry.id) ||
    isRunning(await readStatus(root, entry.id)) ||
    !(await claim(root, entry.id))
  ) {
    throw new ServiceError('ENTITY_MODEL_INSTALLING', 'This model is being installed', {
      details: { id: entry.id }
    });
  }
  const controller = new AbortController();
  running.set(entry.id, controller);
  await writeStatus(root, entry.id, {
    state: 'installing',
    bytes: 0,
    totalBytes: entry.files.reduce((sum, file) => sum + file.size, 0),
    startedAt: Date.now(),
    updatedAt: Date.now()
  });
  // Not awaited by the route: the admin follows the state on the models page.
  return { finished: runInstall(entry, root, controller.signal) };
}

/**
 * Remove an installed model, or forget a failed install.
 *
 * @param {string} id
 * @param {Object[]} guardrails - Compiled guardrails: a model one of them reads with stays
 * @param {{root?: string}} [options]
 * @returns {Promise<void>}
 * @throws {ServiceError} `ENTITY_MODEL_NOT_FOUND`, `ENTITY_MODEL_IN_USE`, `ENTITY_MODEL_INSTALLING`
 */
export async function removeModel(id, guardrails, { root = entityModelsDir() } = {}) {
  if (typeof id !== 'string' || !MODEL_ID.test(id)) {
    throw new ServiceError('ENTITY_MODEL_NOT_FOUND', 'No entity model with this id');
  }
  const usedBy = usersOf(guardrails).get(id) || [];
  if (usedBy.length > 0) {
    throw new ServiceError('ENTITY_MODEL_IN_USE', 'Guardrails read with this model', {
      details: { guardrailIds: usedBy }
    });
  }
  const status = await readStatus(root, id);
  if (running.has(id) || isRunning(status)) {
    throw new ServiceError('ENTITY_MODEL_INSTALLING', 'This model is being installed', {
      details: { id }
    });
  }
  const dir = path.join(root, id);
  const exists = await fs
    .access(dir)
    .then(() => true)
    .catch(() => false);
  if (!exists && !status) {
    throw new ServiceError('ENTITY_MODEL_NOT_FOUND', 'No entity model with this id', {
      details: { id }
    });
  }
  await fs.rm(dir, { recursive: true, force: true });
  await fs.rm(statusFile(root, id), { force: true });
  forgetEntityModels();
}

/** For tests: stop the installs of this process. */
export function _cancelInstallsForTests() {
  for (const controller of running.values()) controller.abort();
  running.clear();
}
