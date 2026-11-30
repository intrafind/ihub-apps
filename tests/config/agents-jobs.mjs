// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Jobs in a given state for the agents end-to-end suite (`POST /__seed-job` of
 * `agents-server.mjs`).
 *
 * A job record is sealed with a key derived from the installation's encryption
 * key, so it cannot be a static fixture: a hand-made record does not verify
 * and the server ends the job with `JOB_INTEGRITY`. The helper writes the job
 * through the server's own `JobStore`, over the suite's contents directory and
 * with the key the server uses, so the seal is valid.
 *
 * @module tests/config/agents-jobs
 */
import crypto from 'node:crypto';

/** The worker id a seeded claim carries: a process of no server start. */
export const SEED_WORKER_ID = `e2e-seed:0:${process.pid}`;

/** The states a seeded job can be in. */
export const SEED_STATES = Object.freeze([
  'queued',
  'running',
  'waiting',
  'done',
  'failed',
  'cancelled'
]);

/**
 * Open the job store over the contents directory the server uses. The server
 * modules are loaded here, after `CONTENTS_DIR` was set, because they read it
 * once.
 *
 * @returns {Promise<Object>} A `JobStore`
 */
export async function openSeedJobStore() {
  const [{ FilesystemDocumentStore }, { resolveFilesystemBaseDir }, { JobStore }, tokens] =
    await Promise.all([
      import('../../server/storage/providers/filesystem/FilesystemDocumentStore.js'),
      import('../../server/storage/providers/filesystem/FilesystemStorageProvider.js'),
      import('../../server/services/run/jobs/JobStore.js'),
      import('../../server/services/TokenStorageService.js')
    ]);
  // The server's key: from TOKEN_ENCRYPTION_KEY or contents/.encryption-key.
  await tokens.default.initializeEncryptionKey();
  return new JobStore({
    documents: new FilesystemDocumentStore({ baseDir: resolveFilesystemBaseDir({}) })
  });
}

/**
 * Write a job in the state a spec asks for.
 *
 * @param {Object} store - A `JobStore`
 * @param {Object} body
 * @param {string} [body.runId] - Default: a new id
 * @param {string} [body.kind='chat-turn']
 * @param {string} [body.origin='person']
 * @param {Object} body.recipe - Ids only (`JobStore.recipeOf`)
 * @param {Object} body.principal - `{ id, groups, authMode?, provider? }`
 * @param {string} [body.capturedAt] - When the groups were taken (default now)
 * @param {string} [body.state='queued'] - One of {@link SEED_STATES}
 * @param {Object} [body.waitingOn] - For `waiting`
 * @param {string} [body.endCode] - For a final state (default `SEEDED`)
 * @param {string} [body.workerId] - Who holds a running or waiting job
 * @returns {Promise<{runId: string, state: string, epoch: number}>}
 */
export async function seedJob(store, body = {}) {
  const state = body.state ?? 'queued';
  if (!SEED_STATES.includes(state)) throw new TypeError(`state must be one of ${SEED_STATES}`);
  const runId = body.runId ?? `seed-${crypto.randomUUID()}`;
  const { created } = await store.create({
    runId,
    kind: body.kind ?? 'chat-turn',
    origin: body.origin ?? 'person',
    recipe: body.recipe,
    principal: body.principal,
    capturedAt: body.capturedAt,
    limits: body.limits,
    resumable: body.resumable === true
  });
  if (!created) throw new TypeError(`A job ${runId} exists already`);
  if (state === 'queued') return { runId, state, epoch: 0 };

  const workerId = body.workerId ?? SEED_WORKER_ID;
  const outcome = ['done', 'failed', 'cancelled'].includes(state)
    ? await store.settle(runId, { workerId, state, endState: { code: body.endCode ?? 'SEEDED' } })
    : await store.claimNext(runId, {
        reason: 'start',
        workerId,
        state,
        ...(state === 'waiting' ? { waitingOn: body.waitingOn ?? { kind: 'interaction' } } : {})
      });
  if (!outcome.ok) throw new Error(`The job could not be put into ${state}: ${outcome.code}`);
  return { runId, state, epoch: outcome.handle.epoch };
}
