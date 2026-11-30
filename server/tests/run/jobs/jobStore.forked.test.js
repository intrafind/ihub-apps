// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Two worker processes claim the same 50 jobs at the same moment, each through
 * its own job store over the shared filesystem store, the way two cluster
 * workers do: every job has exactly one winner and exactly one epoch
 * document. The create of the epoch decides, and nothing else.
 *
 * Run: node --test server/tests/run/jobs/jobStore.forked.test.js
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { scratchDocuments } from '../../helpers/testStorage.js';
import { JobStore, RUN_CLAIMS_NAMESPACE } from '../../../services/run/jobs/JobStore.js';
import { createJobSeal } from '../../../services/run/jobs/jobSeal.js';
import { byCodeUnit } from '../../golden/byCodeUnit.js';

const WORKER = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../helpers/job-claim-worker.js'
);
const KEY = 'ef'.repeat(32);
const JOBS = 50;

let scratch;

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-job-store-forked-' });
});

after(async () => {
  await scratch?.stop();
});

/** Fork one worker and wait until it is ready. */
function startWorker(workerId) {
  const child = fork(WORKER, [path.join(scratch.dir, 'data'), KEY, workerId], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc']
  });
  const ready = new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('error', reject);
  });
  return { child, ready };
}

/** Send the run ids to both workers at once and collect their answers. */
async function race(runIds, repeat = 1) {
  const workers = [startWorker('boot1:1:201'), startWorker('boot1:2:202')];
  await Promise.all(workers.map(worker => worker.ready));
  const results = workers.map(
    ({ child }) =>
      new Promise((resolve, reject) => {
        child.once('message', resolve);
        child.once('exit', code => code !== 0 && reject(new Error(`worker exited ${code}`)));
      })
  );
  for (const { child } of workers) child.send({ runIds, repeat });
  return Promise.all(results);
}

const lostTotal = results =>
  results.reduce((sum, result) => sum + Object.values(result.lost).reduce((a, b) => a + b, 0), 0);

describe('two forked workers', () => {
  it('x 50 claims of one job give exactly one winner and one epoch document', async () => {
    const store = new JobStore({
      documents: scratch.documents,
      seal: createJobSeal({ keySource: () => KEY })
    });
    await store.create({
      runId: 'forked-one',
      kind: 'scheduled',
      origin: 'schedule',
      recipe: { source: 'task', taskId: 'task-1' },
      principal: { id: 'ada', groups: ['users'], authMode: 'local' }
    });
    const results = await race(['forked-one'], 50);
    assert.deepEqual(
      results.flatMap(result => result.won),
      ['forked-one']
    );
    assert.equal(lostTotal(results), 99);
    const page = await scratch.documents.list(RUN_CLAIMS_NAMESPACE, { prefix: 'forked-one__' });
    assert.equal(page.items.length, 1);
  });

  it('give each of 50 jobs exactly one winner and one epoch document', async () => {
    const store = new JobStore({
      documents: scratch.documents,
      seal: createJobSeal({ keySource: () => KEY })
    });
    const runIds = Array.from({ length: JOBS }, (_, i) => `forked-${i}`);
    for (const runId of runIds) {
      await store.create({
        runId,
        kind: 'scheduled',
        origin: 'schedule',
        recipe: { source: 'task', taskId: 'task-1' },
        principal: { id: 'ada', groups: ['users'], authMode: 'local' }
      });
    }
    const [first, second] = await race(runIds);

    const won = [...first.won, ...second.won].sort(byCodeUnit);
    assert.deepEqual(won, [...runIds].sort(byCodeUnit), 'every job was won exactly once');
    assert.equal(new Set(won).size, JOBS);
    assert.equal(lostTotal([first, second]), JOBS);

    for (const runId of runIds) {
      const page = await scratch.documents.list(RUN_CLAIMS_NAMESPACE, { prefix: `${runId}__` });
      assert.equal(page.items.length, 1, runId);
      const holder = first.won.includes(runId) ? 'boot1:1:201' : 'boot1:2:202';
      assert.equal(page.items[0].data.workerId, holder, runId);
      assert.equal((await store.read(runId)).state, 'running');
    }
  });
});
