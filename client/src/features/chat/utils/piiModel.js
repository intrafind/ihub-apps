// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import createPiiModelWorker, { hasPiiModelWorker } from '../workers/createPiiModelWorker';
import { textPieces } from './textPieces';

/**
 * The entity model of the browser check (#4437): a small model that finds
 * names and addresses in the composer. One per page, shared by its composers.
 *
 * It loads in the background once a person starts to write, from this server,
 * and each file is checked against the SHA-256 the client config names. Then
 * a worker reads the text piece by piece; what was read before is remembered,
 * so only the piece being typed is read again. The text never leaves the page
 * and its worker.
 *
 * Without the model (a weak device, no HTTPS, a failed download) the patterns
 * still run, and the server checks every message anyway.
 */

/** Longest text the model reads: about ten seconds on a slow laptop. */
export const MAX_MODEL_CHARS = 20_000;
/** Pieces whose finds are remembered. */
const MAX_REMEMBERED = 300;
/** The model leaves the memory this long after the last composer that uses it closed. */
export const RELEASE_AFTER_MS = 60_000;

const loadApi = () => import('../../../api/endpoints/guardrails');

/** `{ version, state, worker, known, waiting, users, … }` of the page's model, or null. */
let current = null;
/** What was reported on this page, so a reload of the model counts once. */
const reported = new Set();

function report(version, model) {
  const key = `${version}|${model.outcome}|${model.reason ?? ''}`;
  if (reported.has(key)) return;
  reported.add(key);
  sendReport(model);
}

function sendReport(model) {
  loadApi()
    .then(api => api.reportGuardrailBrowserModel(model))
    .catch(() => {});
}

/**
 * Why this browser should not run the model, or `null`.
 *
 * @param {Object} [page] - For tests
 * @returns {'unsupported'|'device'|'save_data'|null}
 */
export function modelObstacle(page = window) {
  const { navigator = {}, location } = page;
  if (
    // The npm package has no worker: say so before the files are downloaded.
    !hasPiiModelWorker ||
    typeof page.Worker === 'undefined' ||
    typeof page.WebAssembly === 'undefined' ||
    // Only on HTTPS and localhost; the files could not be checked without it.
    !page.crypto?.subtle ||
    // The browser extension's own pages may not run WebAssembly.
    !/^https?:$/.test(location?.protocol || '')
  ) {
    return 'unsupported';
  }
  if (navigator.connection?.saveData) return 'save_data';
  if (navigator.deviceMemory < 4 || navigator.hardwareConcurrency < 4) return 'device';
  return null;
}

async function sha256(buffer) {
  const digest = await window.crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

const fail = reason => Object.assign(new Error('The model did not load'), { reason });

/** A file whose content is the one the client config names. */
async function loadFile(api, file, signal) {
  // Kept for good under its address: a wrong copy in the browser's cache would
  // stay, so a second try goes past the cache.
  for (const reload of [false, true]) {
    let buffer;
    try {
      buffer = await api.fetchGuardrailModelFile(file, signal, { reload });
    } catch {
      throw fail('network');
    }
    if ((await sha256(buffer)) === file.sha256) return buffer;
  }
  throw fail('integrity');
}

async function loadFiles(model, signal) {
  const api = await loadApi();
  const files = {};
  await Promise.all(
    model.files.map(async file => {
      files[file.name] = await loadFile(api, file, signal);
    })
  );
  return files;
}

function startWorker(entry, files, settings) {
  const created = createPiiModelWorker();
  if (!created) return Promise.reject(fail('unsupported'));
  const { worker, runtime } = created;
  entry.worker = worker;
  return new Promise((resolve, reject) => {
    entry.cancelStart = () => reject(fail('stopped'));
    worker.onmessage = ({ data }) => {
      if (data?.type === 'ready') resolve();
      else if (data?.type === 'failed') reject(fail('runtime'));
      else if (data?.type === 'result') {
        const settle = entry.waiting.get(data.id);
        entry.waiting.delete(data.id);
        settle?.(data.found);
      }
    };
    worker.onerror = () => {
      reject(fail('runtime'));
      if (entry.state === 'ready') stop(entry, 'failed');
    };
    // Handed over, not copied.
    worker.postMessage({ type: 'load', files, settings, runtime }, Object.values(files));
  });
}

function stop(entry, state = 'stopped') {
  entry.state = state;
  entry.abort.abort();
  entry.worker?.terminate();
  entry.worker = null;
  entry.cancelStart?.();
  for (const settle of entry.waiting.values()) settle(null);
  entry.waiting.clear();
  entry.known.clear();
  if (current === entry && state === 'stopped') current = null;
}

/**
 * Keep the model for a composer until the returned function is called. This
 * loads nothing yet: {@link loadPiiModel} does.
 *
 * @param {{id: string, version: string, files: Object[], settings: Object}} model - `browserModel` of the client config
 * @returns {() => void}
 */
export function retainPiiModel(model) {
  if (current && current.version !== model.version) stop(current);
  if (!current) {
    current = {
      version: model.version,
      model,
      state: 'idle',
      users: 0,
      worker: null,
      abort: new AbortController(),
      known: new Map(),
      waiting: new Map(),
      nextId: 0,
      timer: null
    };
  }
  const entry = current;
  clearTimeout(entry.timer);
  entry.users += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.users -= 1;
    if (entry.users === 0) entry.timer = setTimeout(() => stop(entry), RELEASE_AFTER_MS);
  };
}

/**
 * Stop the model now, with its download, unless a composer still uses it: the
 * client config names none any more.
 */
export function dropUnusedPiiModel() {
  if (!current || current.users > 0) return;
  clearTimeout(current.timer);
  stop(current);
}

/**
 * Load the retained model, once. Settles when it is ready or will not be.
 *
 * @returns {Promise<void>}
 */
export function loadPiiModel() {
  const entry = current;
  if (!entry) return Promise.resolve();
  if (entry.state !== 'idle') return entry.loading || Promise.resolve();
  const obstacle = modelObstacle();
  if (obstacle) {
    entry.state = 'failed';
    report(entry.version, { outcome: 'skipped', reason: obstacle });
    return Promise.resolve();
  }
  entry.state = 'loading';
  const started = performance.now();
  entry.loading = loadFiles(entry.model, entry.abort.signal)
    .then(files => {
      if (entry.state !== 'loading') throw fail('stopped');
      return startWorker(entry, files, entry.model.settings);
    })
    .then(() => {
      if (entry.state !== 'loading') return;
      entry.state = 'ready';
      report(entry.version, {
        outcome: 'loaded',
        durationMs: Math.min(600_000, Math.round(performance.now() - started))
      });
    })
    .catch(error => {
      if (entry.state !== 'loading') return;
      stop(entry, 'failed');
      report(entry.version, { outcome: 'failed', reason: error?.reason || 'runtime' });
    });
  return entry.loading;
}

/** What the model finds in one piece; `null` when it stopped or failed. */
function readPiece(entry, text) {
  let found = entry.known.get(text);
  if (found) {
    // Most recently used last.
    entry.known.delete(text);
  } else {
    found = new Promise(resolve => {
      const id = (entry.nextId += 1);
      entry.waiting.set(id, resolve);
      entry.worker.postMessage({ type: 'analyze', id, text });
    });
    found.then(result => {
      if (result === null && entry.known.get(text) === found) entry.known.delete(text);
    });
  }
  entry.known.set(text, found);
  while (entry.known.size > MAX_REMEMBERED) entry.known.delete(entry.known.keys().next().value);
  return found;
}

/**
 * What the model finds in a text, within a time limit.
 *
 * @param {string} text
 * @param {Object} [options]
 * @param {number} [options.waitMs=Infinity] - Then it answers with what it has read so far
 * @param {AbortSignal} [options.signal] - Stops reading: the text changed
 * @returns {Promise<{found: Array<{kind: string, start: number, end: number, score: number}>, complete: boolean, unread: boolean}>}
 *   `complete` is false when the model had not read the text in time. What comes after
 *   `MAX_MODEL_CHARS` is never read, so it does not count as missing. `unread` is true when a
 *   model that runs here has not read all of the text, for whichever reason.
 */
export async function findEntities(text, { waitMs = Infinity, signal } = {}) {
  const entry = current;
  const found = [];
  if (!entry || entry.state !== 'ready') {
    // A model that cannot run here leaves the patterns alone, for good.
    return { found, complete: false, unread: Boolean(entry) && entry.state !== 'failed' };
  }
  const tooLong = text.length > MAX_MODEL_CHARS;
  const read = (async () => {
    // The end of a text is what the person works on; it is read last anyway.
    for (const piece of textPieces(text.slice(0, MAX_MODEL_CHARS))) {
      if (signal?.aborted || entry.state !== 'ready') return false;
      const spans = await readPiece(entry, piece.text);
      if (spans === null) return false;
      for (const span of spans) {
        found.push({ ...span, start: span.start + piece.start, end: span.end + piece.start });
      }
    }
    return true;
  })();
  if (waitMs === Infinity) {
    const complete = await read;
    return { found, complete, unread: tooLong || !complete };
  }
  let timer;
  const late = new Promise(resolve => {
    timer = setTimeout(() => resolve(false), waitMs);
  });
  const complete = await Promise.race([read, late]);
  clearTimeout(timer);
  return { found: [...found], complete, unread: tooLong || !complete };
}

/** Count a message that was sent before the model had read all of it. */
export function reportLateModel() {
  // A browser that cannot run the model said so once.
  if (current && ['loading', 'ready'].includes(current.state)) sendReport({ outcome: 'late' });
}

/** For tests: forget the page's model. */
export function _resetPiiModelForTests() {
  if (current) {
    clearTimeout(current.timer);
    stop(current);
  }
  reported.clear();
}
