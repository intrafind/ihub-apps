// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createHash } from 'node:crypto';
import { parentPort } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import { loadEntityModel } from './runner.js';
import { modelVersion } from './modelInfo.js';

/**
 * Worker thread entry of the entity model thread (`entityPool.js`).
 *
 * `{ id, dir, info, text, version }` → `{ id, ok, found | error }`. A model
 * is loaded on its first job and kept; the thread keeps at most
 * {@link MAX_LOADED} models, so an evaluation that compares several models
 * does not hold all of them. A model whose files or settings changed since
 * it was loaded (an admin changed `minScore` on the Models page, say) is
 * loaded again, so a run measures the configuration it records. A model that leaves the cache is released once
 * its last job ends. Texts are never logged or kept after the job.
 */
const MAX_LOADED = 2;
/** key (directory, file versions and settings) → { loading, users, evicted } */
const models = new Map();

/**
 * Free a model's session once no job uses it. onnxruntime keeps sessions
 * itself (WebAssembly heap, native memory), so garbage collection never
 * frees a model that left the cache.
 */
async function releaseWhenIdle(entry) {
  if (!entry.evicted || entry.users > 0 || entry.released) return;
  entry.released = true;
  try {
    const model = await entry.loading;
    await model.release();
  } catch {
    // A model that failed to load holds nothing.
  }
}

function evict(key) {
  const entry = models.get(key);
  if (!entry) return;
  models.delete(key);
  entry.evicted = true;
  void releaseWhenIdle(entry);
}

const settingsHash = info =>
  createHash('sha256')
    .update(JSON.stringify(info ?? null))
    .digest('hex');

async function acquire(dir, info, expected) {
  const version = await modelVersion(dir);
  if (expected && version !== expected) {
    throw Object.assign(new Error('The model files changed'), { code: 'MODEL_CHANGED' });
  }
  const key = `${dir}\n${version}\n${settingsHash(info)}`;
  for (const cached of [...models.keys()]) {
    if (cached !== key && cached.startsWith(`${dir}\n`)) evict(cached);
  }
  let entry = models.get(key);
  if (entry) {
    // Most recently used last.
    models.delete(key);
    models.set(key, entry);
  } else {
    entry = {
      loading: loadEntityModel(dir, info),
      users: 0,
      evicted: false,
      released: false,
      // The job that loads the model reports how long the load took.
      startedAt: performance.now(),
      timed: false
    };
    entry.loading.catch(() => {
      if (models.get(key) === entry) models.delete(key);
    });
    models.set(key, entry);
    while (models.size > MAX_LOADED) evict(models.keys().next().value);
  }
  entry.users += 1;
  return entry;
}

/** How long the load took, once, for the job that started it. */
function loadTime(entry) {
  if (!entry || entry.timed) return undefined;
  entry.timed = true;
  return performance.now() - entry.startedAt;
}

parentPort.on('message', async ({ id, dir, info, text, version }) => {
  let entry = null;
  let loadMs;
  try {
    entry = await acquire(dir, info, version);
    let model;
    try {
      model = await entry.loading;
    } finally {
      loadMs = loadTime(entry);
    }
    // The files may have changed while the model loaded.
    if (version && (await modelVersion(dir)) !== version) {
      evict(`${dir}\n${version}\n${settingsHash(info)}`);
      throw Object.assign(new Error('The model files changed'), { code: 'MODEL_CHANGED' });
    }
    const found = await model.detect(text);
    parentPort.postMessage({ id, ok: true, found, backend: model.backend, loadMs });
  } catch (error) {
    const code = error?.name === 'ZodError' ? 'MODEL_INVALID' : error?.code || 'DETECT_FAILED';
    parentPort.postMessage({ id, ok: false, error: { code }, loadMs });
  } finally {
    if (entry) {
      entry.users -= 1;
      void releaseWhenIdle(entry);
    }
  }
});
