// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { parentPort } from 'node:worker_threads';
import { loadEntityModel } from './runner.js';
import { modelVersion } from './modelInfo.js';

/**
 * Worker thread entry of the entity model thread (`entityPool.js`).
 *
 * `{ id, dir, text }` → `{ id, ok, found | error }`. A model is loaded on its
 * first job and kept; the thread keeps at most {@link MAX_LOADED} models, so
 * an evaluation that compares several models does not hold all of them.
 * A model whose files changed since it was loaded (an admin edited
 * `labels.json`, say `minScore`) is loaded again, so a run measures the
 * configuration it records. Texts are never logged or kept after the job.
 */
const MAX_LOADED = 2;
const models = new Map();
async function modelFor(dir) {
  const key = `${dir}\n${await modelVersion(dir)}`;
  for (const cached of models.keys()) {
    if (cached !== key && cached.startsWith(`${dir}\n`)) models.delete(cached);
  }
  let loading = models.get(key);
  if (loading) {
    // Most recently used last.
    models.delete(key);
    models.set(key, loading);
    return loading;
  }
  loading = loadEntityModel(dir);
  loading.catch(() => models.delete(key));
  models.set(key, loading);
  while (models.size > MAX_LOADED) models.delete(models.keys().next().value);
  return loading;
}

parentPort.on('message', async ({ id, dir, text }) => {
  try {
    const model = await modelFor(dir);
    const found = await model.detect(text);
    parentPort.postMessage({ id, ok: true, found });
  } catch (error) {
    const code = error?.name === 'ZodError' ? 'MODEL_INVALID' : error?.code || 'DETECT_FAILED';
    parentPort.postMessage({ id, ok: false, error: { code } });
  }
});
