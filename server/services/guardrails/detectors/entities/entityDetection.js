// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Entity models in the guardrail chain (#4434 slice 4): reads texts with an
 * installed model, keeps what it found, and runs a synchronous check with it.
 *
 * - A model is named by its id on Admin → Models (`modelType: "entities"`).
 *   It is a model file (read in the entity model thread, `entityPool.js`) or
 *   an NER service the installation runs (`nerService.js`).
 * - What a model found in a text is kept for 30 minutes, by a hash of the
 *   text, the model's settings and its files: the history of a chat is read
 *   once, not with every message. Only offsets, kinds and scores are kept, never a text.
 * - A long text is read in pieces of at most {@link MAX_PIECE_CHARS}.
 * - The detector's time limit (`timeoutMs`) holds for each piece of a text;
 *   the texts of one check share the sum of their limits. A text that runs
 *   out counts as the detector timing out, which the guardrail's `onError`
 *   decides.
 *
 * {@link withEntities} runs a synchronous check (the chain, the masking) with
 * an {@link EntityLookup}: first with what is known, then again after the
 * model read the texts the check asked for.
 *
 * @module services/guardrails/detectors/entities/entityDetection
 */
import crypto from 'node:crypto';
import logger from '../../../../utils/logger.js';
import { recordGuardrailEntityDetection } from '../../../../telemetry/metrics.js';
import { detectEntities, warmUpEntityModel } from './entityPool.js';
import { MODEL_ID, modelVersion } from './modelInfo.js';
import { entityModelsTag, listEntityModels, serviceApiKey } from './entityModels.js';
import { detectWithService, pieces } from './nerService.js';
import { ENTITIES_PENDING, EntityLookup, entityKey, usesEntities } from './entityLookup.js';

/** The time limit of one text, unless the detector sets its own. */
export const ENTITY_TIMEOUT_MS = Object.freeze({ default: 5000, min: 200, max: 30_000 });

/** The longest piece of text handed to the model thread at once. */
export const MAX_PIECE_CHARS = 20_000;

/** How often a check runs again for texts it asked for: masking can ask a second time. */
const MAX_ROUNDS = 4;

const CACHE_TTL_MS = 30 * 60_000;
const CACHE_MAX = 5000;
/** How long the list of installed models is trusted before it is read again. */
const MODELS_TTL_MS = 10_000;

/** key → { until, spans } */
const found = new Map();
/** key → Promise of spans: the same text asked for twice at once is read once. */
const reading = new Map();
let models = null;

const failure = code => Object.assign(new Error('Entity model could not read the text'), { code });

/** Forget what models found, and the list of models (tests, a model installed or removed). */
export function resetEntityDetection() {
  found.clear();
  reading.clear();
  models = null;
}

/** Forget the list of installed models, so the next check reads it again. */
export function forgetEntityModels() {
  models = null;
}

async function installedModels(now = Date.now()) {
  // A model changed on the Models page is read again at once; files placed
  // by hand within the next seconds.
  const tag = entityModelsTag();
  if (!models || models.until <= now || models.tag !== tag) {
    models = { until: now + MODELS_TTL_MS, tag, list: listEntityModels() };
  }
  try {
    return await models.list;
  } catch {
    models = null;
    return [];
  }
}

const settingsHash = info =>
  crypto.createHash('sha256').update(JSON.stringify(info)).digest('hex').slice(0, 32);

/**
 * The model with this id that can read a text now, or null. `version` names
 * its settings and files (what a text found is kept under); `fileVersion`
 * pins its files in the model thread.
 *
 * @param {string} id
 * @returns {Promise<{id: string, dir: string|null, info: Object, config: Object, version: string, fileVersion: string|null}|null>}
 */
export async function resolveEntityModel(id) {
  if (typeof id !== 'string' || !MODEL_ID.test(id)) return null;
  const model = (await installedModels()).find(candidate => candidate.id === id);
  if (!model) return null;
  const fileVersion = model.info.service ? null : await modelVersion(model.dir);
  const version = model.info.service
    ? `service:${settingsHash(model.info)}`
    : `${settingsHash(model.info)}:${fileVersion}`;
  return { ...model, version, fileVersion };
}

function remember(key, spans, now = Date.now()) {
  found.delete(key);
  found.set(key, { until: now + CACHE_TTL_MS, spans });
  while (found.size > CACHE_MAX) found.delete(found.keys().next().value);
}

function kept(key, now = Date.now()) {
  const entry = found.get(key);
  if (!entry) return null;
  if (entry.until <= now) {
    found.delete(key);
    return null;
  }
  return entry.spans;
}

async function read(model, text, { signal, priority }) {
  if (model.info.service) {
    return detectWithService(model.info, text, { signal, apiKey: serviceApiKey(model) });
  }
  const spans = [];
  for (const piece of pieces(text, MAX_PIECE_CHARS)) {
    const { found: inPiece } = await detectEntities(model, piece.text, {
      version: model.fileVersion,
      priority,
      signal
    });
    for (const span of inPiece) {
      spans.push({ ...span, start: span.start + piece.start, end: span.end + piece.start });
    }
  }
  return spans;
}

/**
 * The time a text may take: the detector's limit for each piece of
 * {@link MAX_PIECE_CHARS} characters, so a long attachment is not cut off by
 * the limit a chat message needs.
 *
 * @param {number} timeoutMs - The detector's limit
 * @param {number} length - Characters of the text
 * @returns {number}
 */
export function timeLimitFor(timeoutMs, length) {
  const each = Math.min(
    Math.max(Number(timeoutMs) || ENTITY_TIMEOUT_MS.default, ENTITY_TIMEOUT_MS.min),
    ENTITY_TIMEOUT_MS.max
  );
  return each * Math.max(1, Math.ceil(length / MAX_PIECE_CHARS));
}

/**
 * What a model finds in a text: offsets, kinds and scores.
 *
 * @param {string} modelId
 * @param {string} text
 * @param {Object} [options]
 * @param {AbortSignal} [options.signal]
 * @param {number|null} [options.timeoutMs] - The limit per piece ({@link timeLimitFor});
 *   null: no limit of its own (the caller's signal ends the wait)
 * @param {'interactive'|'batch'} [options.priority='interactive']
 * @returns {Promise<Array<{start: number, end: number, kind: string, score: number}>>}
 * @throws {Error} `code` `ENTITY_MODEL_UNAVAILABLE` (no such model), `GUARDRAIL_TIMEOUT`, a code
 *   of the model thread or the NER service; the caller's abort reason when it gave up
 */
export async function findEntities(
  modelId,
  text,
  { signal, timeoutMs = ENTITY_TIMEOUT_MS.default, priority = 'interactive' } = {}
) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const model = await resolveEntityModel(modelId);
  if (!model) {
    recordGuardrailEntityDetection('unavailable');
    throw failure('ENTITY_MODEL_UNAVAILABLE');
  }
  const key = entityKey(`${model.id}\u0000${model.version}`, text);
  const known = kept(key);
  if (known) {
    recordGuardrailEntityDetection('cached');
    return known;
  }
  let pending = reading.get(key);
  if (!pending) {
    // The read goes on for the others when this caller gives up: only the
    // wait below ends with the caller's signal or time limit. What it finds
    // is kept for the next check.
    pending = read(model, text, { priority })
      .then(spans => {
        remember(key, spans);
        return spans;
      })
      .finally(() => reading.delete(key));
    reading.set(key, pending);
  }
  const limitMs = timeoutMs == null ? null : timeLimitFor(timeoutMs, text.length);
  return waitFor(pending, { signal, limitMs });
}

/**
 * Wait for a read. Each wait is counted once in `ihub.guardrail.entities.detections`
 * by how it ended for this caller, so a read that outlived a timeout is not
 * counted again as `ok`.
 */
function waitFor(pending, { signal, limitMs }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? failure('ABORTED'));
      return;
    }
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      done();
      if (signal.reason?.code === 'GUARDRAIL_TIMEOUT') recordGuardrailEntityDetection('timeout');
      reject(signal.reason ?? failure('ABORTED'));
    };
    if (limitMs != null) {
      timer = setTimeout(() => {
        done();
        recordGuardrailEntityDetection('timeout');
        reject(failure('GUARDRAIL_TIMEOUT'));
      }, limitMs);
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.then(
      spans => {
        done();
        recordGuardrailEntityDetection('ok');
        resolve(spans);
      },
      error => {
        done();
        recordGuardrailEntityDetection(error?.code === 'GUARDRAIL_TIMEOUT' ? 'timeout' : 'error');
        reject(error);
      }
    );
  });
}

/** The time limit of each model: the longest of the detectors that read with it. */
function limitsByModel(guardrails) {
  const limits = new Map();
  for (const guardrail of guardrails) {
    for (const detector of guardrail.detectors || []) {
      if (detector.type !== 'entities') continue;
      const limit = detector.timeoutMs ?? ENTITY_TIMEOUT_MS.default;
      limits.set(detector.model, Math.max(limits.get(detector.model) || 0, limit));
    }
  }
  return limits;
}

/** How many texts of one check wait for the model thread at once. */
export const FILL_CONCURRENCY = 16;

/**
 * Have the models read the texts a check asked for, into the lookup's table.
 * A text a model cannot read is put there with its failure.
 *
 * The thread reads one text after another, so the texts of one check share
 * one deadline: the sum of their limits ({@link timeLimitFor}). A check hands
 * the thread at most {@link FILL_CONCURRENCY} texts at a time, so one long
 * chat does not fill the queue for everyone.
 */
async function fill(table, missing, { signal, limits }) {
  const todo = missing.filter(({ model, text }) => !table.has(entityKey(model, text)));
  if (todo.length === 0) return;
  const budget = todo.reduce(
    (sum, { model, text }) =>
      sum + timeLimitFor(limits.get(model) ?? ENTITY_TIMEOUT_MS.default, text.length),
    0
  );
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(failure('GUARDRAIL_TIMEOUT')), budget);
  const both = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const { model, text } = todo[next++];
      const key = entityKey(model, text);
      if (table.has(key)) continue;
      if (signal?.aborted) throw signal.reason;
      // Past the deadline: hand the model thread nothing more to read.
      if (both.aborted) {
        table.set(key, { error: 'GUARDRAIL_TIMEOUT' });
        continue;
      }
      try {
        const spans = await findEntities(model, text, { signal: both, timeoutMs: null });
        table.set(key, { spans });
      } catch (error) {
        if (signal?.aborted) throw error;
        const code = typeof error?.code === 'string' ? error.code : 'DETECT_FAILED';
        if (code !== 'GUARDRAIL_TIMEOUT' && code !== 'ENTITY_MODEL_UNAVAILABLE') {
          logger.warn('Entity model could not read a text for a guardrail', {
            component: 'EntityDetection',
            code
          });
        }
        table.set(key, { error: code });
      }
    }
  };
  try {
    await Promise.all(
      Array.from({ length: Math.min(FILL_CONCURRENCY, todo.length) }, () => worker())
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run a synchronous check with what entity models find.
 *
 * `run` gets an {@link EntityLookup} (or null when no guardrail reads with an
 * entity model) and returns the check's result. It may return a promise (the
 * check thread); a result with `entityMissing` names texts the thread asked
 * for. A check that asked for texts the model had not read yet is run again
 * once they are read; its first result is thrown away.
 *
 * @template T
 * @param {Object[]} guardrails - The guardrails the check runs
 * @param {(lookup: EntityLookup|null) => T|Promise<T>} run
 * @param {{signal?: AbortSignal}} [options]
 * @returns {Promise<T>}
 */
export async function withEntities(guardrails, run, { signal } = {}) {
  if (!guardrails?.some(guardrail => usesEntities(guardrail))) return run(null);
  const table = new Map();
  const limits = limitsByModel(guardrails);
  for (let round = 0; ; round++) {
    const lookup = new EntityLookup(table);
    const result = await run(lookup);
    for (const entry of result?.entityMissing || []) {
      lookup.missing.set(entityKey(entry.model, entry.text), entry);
    }
    if (lookup.missing.size === 0) return result;
    const missing = [...lookup.missing.values()];
    if (round + 1 >= MAX_ROUNDS) {
      // Texts still asked for after the last round count as failed reads.
      for (const { model, text } of missing) {
        table.set(entityKey(model, text), { error: 'DETECT_FAILED' });
      }
      return run(new EntityLookup(table));
    }
    await fill(table, missing, { signal, limits });
  }
}

/**
 * Load the models enabled guardrails read with, behind every other text, so
 * the first message does not wait for a model to load.
 *
 * @param {Object[]} guardrails - Compiled, enabled
 * @returns {Promise<void>}
 */
export async function warmUpEntityModels(guardrails) {
  const ids = new Set();
  for (const guardrail of guardrails || []) {
    if (guardrail.enabled === false) continue;
    for (const detector of guardrail.detectors || []) {
      if (detector.type === 'entities') ids.add(detector.model);
    }
  }
  for (const id of ids) {
    try {
      const model = await resolveEntityModel(id);
      if (model && !model.info.service) await warmUpEntityModel(model);
    } catch (error) {
      // The first text reports it again, as the guardrail's failure.
      logger.warn('Entity model could not be loaded ahead of use', {
        component: 'EntityDetection',
        error: error?.code || error?.name
      });
    }
  }
}

export { ENTITIES_PENDING };
