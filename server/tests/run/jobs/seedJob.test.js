// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `POST /__seed-job` of the agents end-to-end helper (`tests/config/agents-jobs.mjs`):
 * a job in each state a spec can ask for, written through the job store, so the
 * records verify.
 *
 * Run: node --test server/tests/run/jobs/seedJob.test.js
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { scratchDocuments } from '../../helpers/testStorage.js';
import { JobStore, JobRecordError } from '../../../services/run/jobs/JobStore.js';
import { createJobSeal } from '../../../services/run/jobs/jobSeal.js';
import { SEED_STATES, seedJob } from '../../../../tests/config/agents-jobs.mjs';

let scratch;
let store;

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-seed-job-' });
  store = new JobStore({
    documents: scratch.documents,
    seal: createJobSeal({ keySource: () => '34'.repeat(32) })
  });
});

after(async () => {
  await scratch?.stop();
});

const body = state => ({
  state,
  recipe: { source: 'chat', chatId: 'chat-1', appId: 'e2e-tools' },
  principal: { id: 'e2e-user', groups: ['users'], authMode: 'local' }
});

describe('seedJob', () => {
  for (const state of SEED_STATES) {
    it(`puts a job into ${state}, with records that verify`, async () => {
      const seeded = await seedJob(store, body(state));
      assert.equal(seeded.state, state);
      const job = await store.read(seeded.runId);
      assert.equal(job.integrity, null);
      assert.equal(job.state, state);
      assert.equal(job.latestEpoch, seeded.epoch);
    });
  }

  it('refuses a state it does not know, a recipe with text, and a run id twice', async () => {
    await assert.rejects(seedJob(store, body('paused')), TypeError);
    await assert.rejects(
      seedJob(store, { ...body('queued'), recipe: { source: 'chat', content: 'hello there' } }),
      JobRecordError
    );
    await seedJob(store, { ...body('queued'), runId: 'seed-twice' });
    await assert.rejects(seedJob(store, { ...body('queued'), runId: 'seed-twice' }), TypeError);
  });
});
