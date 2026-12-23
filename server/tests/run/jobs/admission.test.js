// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Run admission (`services/run/jobs/admission.js`): the quota record of a
 * principal and the slot record of a pool are chains of versions, and every
 * change creates the next version create-only. Two processes enforce one
 * count; a writer that stalled between its read and its write overwrites
 * nothing; a waiting run holds no slot; the unattended pool and the
 * interactive pool are counted apart.
 *
 * Run: node --test server/tests/run/jobs/admission.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fsCallbacks from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { scratchDocuments } from '../../helpers/testStorage.js';
import { stalledWriter } from '../../helpers/stalledWriter.js';
import { byCodeUnit } from '../../golden/byCodeUnit.js';
import { KEY_PREFIX_SEGMENTS } from '../../../storage/namespaces.js';
import { prefixPartition } from '../../../storage/providers/filesystem/paths.js';
import {
  Admission,
  AdmissionStore,
  CLAIM_REFUSALS,
  POOL_NAMESPACE,
  QUOTA_NAMESPACE,
  RUN_QUEUE_FULL,
  quotaScope,
  versionKey
} from '../../../services/run/jobs/admission.js';
import { waitStartOf } from '../../../services/run/jobs/RunExecutor.js';

const WORKER = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../helpers/admission-worker.js'
);

let scratch;

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-admission-' });
});

after(async () => {
  await scratch?.stop();
});

beforeEach(async () => {
  await scratch.reset();
});

const admissionOf = (options = {}) =>
  new Admission({ store: new AdmissionStore({ documents: scratch.documents, ...options }) });

const run = (runId, extra = {}) => ({
  runId,
  kind: 'scheduled',
  origin: 'schedule',
  pool: 'unattended',
  model: 'gpt',
  ...extra
});

/** The versions a record has in storage. */
async function versionsOf(namespace, scope) {
  const page = await scratch.documents.list(namespace, { prefix: `${scope}__`, limit: 100 });
  return page.items.map(item => item.key).sort(byCodeUnit);
}

describe('reading a record', () => {
  it('a quota record is listed by its scope: the key prefix index has a partition for it', () => {
    const scope = quotaScope('ada');
    assert.equal(
      prefixPartition(versionKey(scope, 1), KEY_PREFIX_SEGMENTS[QUOTA_NAMESPACE]),
      scope
    );
  });

  it("reads one principal's record without listing the records of the others", async () => {
    const admission = admissionOf();
    for (const principal of ['ada', 'bob', 'cy']) {
      await admission.reserve(principal, run(`r-${principal}`), { maxQueued: 5 });
    }
    const original = fsCallbacks.promises.readdir;
    const seen = [];
    fsCallbacks.promises.readdir = function spy(dir, ...rest) {
      seen.push(String(dir));
      return original.call(this, dir, ...rest);
    };
    let record;
    try {
      record = await admission.store.read(QUOTA_NAMESPACE, quotaScope('ada'));
    } finally {
      fsCallbacks.promises.readdir = original;
    }
    assert.equal(record.data.principalId, 'ada');
    assert.ok(seen.length > 0, 'the listing read a directory');
    assert.deepEqual(
      seen.filter(dir => path.basename(dir) === QUOTA_NAMESPACE),
      [],
      'the namespace directory with every principal is not read'
    );
  });
});

describe('the quota of a principal', () => {
  it('admits up to maxQueuedPerUser runs and refuses the next with RUN_QUEUE_FULL', async () => {
    const admission = admissionOf();
    assert.deepEqual(await admission.reserve('ada', run('r1'), { maxQueued: 2 }), {
      ok: true,
      existing: false
    });
    assert.equal((await admission.markQueued('ada', 'r1')).ok, true);
    assert.equal((await admission.reserve('ada', run('r2'), { maxQueued: 2 })).ok, true);
    assert.deepEqual(await admission.reserve('ada', run('r3'), { maxQueued: 2 }), {
      ok: false,
      code: RUN_QUEUE_FULL
    });
    // Another principal has a quota of its own.
    assert.equal((await admission.reserve('bob', run('b1'), { maxQueued: 2 })).ok, true);
    const record = await admission.quotaOf('ada');
    assert.deepEqual(
      record.entries.map(entry => [entry.runId, entry.state]),
      [
        ['r1', 'queued'],
        ['r2', 'reserved']
      ]
    );
  });

  it('a submit made twice keeps one entry', async () => {
    const admission = admissionOf();
    await admission.reserve('ada', run('r1'), { maxQueued: 1 });
    assert.deepEqual(await admission.reserve('ada', run('r1'), { maxQueued: 1 }), {
      ok: true,
      existing: true
    });
    assert.equal((await admission.quotaOf('ada')).entries.length, 1);
  });

  it('keeps a record as two small documents: older versions are pruned', async () => {
    const admission = admissionOf();
    for (let i = 0; i < 6; i += 1) {
      await admission.reserve('ada', run(`r${i}`));
      await admission.markQueued('ada', `r${i}`);
    }
    const versions = await versionsOf(QUOTA_NAMESPACE, quotaScope('ada'));
    assert.equal(versions.length, 2);
    assert.equal(versions.at(-1), versionKey(quotaScope('ada'), 12));
  });

  it('a waiting run holds no slot and counts against maxWaitingPerUser, not the queue', async () => {
    const admission = admissionOf();
    await admission.reserve('ada', run('w1'), { maxQueued: 1 });
    await admission.markQueued('ada', 'w1');
    const claimed = await admission.startClaim('ada', 'w1', { epoch: 1, claimBy: 'b:0:1' });
    assert.equal(claimed.ok, true);
    assert.deepEqual(
      await admission.takeSlot(
        'unattended',
        { runId: 'w1', epoch: 1, model: 'gpt' },
        {
          maxConcurrent: 1
        }
      ),
      { ok: true }
    );
    // It starts to wait: its slot goes back and its entry waits.
    assert.equal(await admission.releaseSlot('unattended', 'w1', 1), true);
    assert.deepEqual(await admission.toWaiting('ada', 'w1', { maxWaiting: 1 }), { ok: true });
    assert.equal((await admission.poolOf('unattended')).slots.length, 0);
    // The queue has room again, the waiting list does not.
    assert.equal((await admission.reserve('ada', run('w2'), { maxQueued: 1 })).ok, true);
    await admission.markQueued('ada', 'w2');
    await admission.startClaim('ada', 'w2', { epoch: 1, claimBy: 'b:0:1' });
    assert.deepEqual(await admission.toWaiting('ada', 'w2', { maxWaiting: 1 }), {
      ok: false,
      code: RUN_QUEUE_FULL
    });
    // A wake puts it back in the queue.
    assert.equal(await admission.wake('ada', 'w1'), true);
    const entry = (await admission.quotaOf('ada')).entries.find(item => item.runId === 'w1');
    assert.equal(entry.state, 'queued');
  });

  it('a run that waits for its model is never refused and takes no place of an approval', async () => {
    const admission = admissionOf();
    for (const id of ['m1', 'm2', 'a1']) {
      await admission.reserve('ada', run(id));
      await admission.markQueued('ada', id);
    }
    const wait = (id, extra) => admission.toWaiting('ada', id, { maxWaiting: 1, ...extra });
    assert.deepEqual(await wait('m1', { forModel: true }), { ok: true });
    assert.deepEqual(await wait('m2', { forModel: true }), { ok: true });
    assert.deepEqual(await wait('a1'), { ok: true });
    // Awake again, it is an ordinary run: its next wait may be for an approval.
    await admission.wake('ada', 'm1');
    assert.equal((await wait('m1')).code, RUN_QUEUE_FULL);
  });

  it('a claim names its epoch; another claim of the same run is refused', async () => {
    const admission = admissionOf();
    await admission.reserve('ada', run('c1'));
    await admission.markQueued('ada', 'c1');
    assert.equal(
      (await admission.startClaim('ada', 'c1', { epoch: 3, claimBy: 'b:0:1' })).ok,
      true
    );
    assert.deepEqual(await admission.startClaim('ada', 'c1', { epoch: 3, claimBy: 'b:1:2' }), {
      ok: false,
      code: CLAIM_REFUSALS.BUSY
    });
    assert.deepEqual(await admission.startClaim('ada', 'missing', { epoch: 1, claimBy: 'b:0:1' }), {
      ok: false,
      code: CLAIM_REFUSALS.NOT_ADMITTED
    });
    // Back to queued only while the entry still names that epoch.
    assert.equal(await admission.backToQueued('ada', 'c1', 2), false);
    assert.equal(await admission.backToQueued('ada', 'c1', 3), true);
  });

  it('a run put back or woken waits from then on (waitSince); its place in the order stays', async () => {
    let now = Date.parse('2026-11-01T10:00:00.000Z');
    const clock = () => now;
    const admission = new Admission({
      store: new AdmissionStore({ documents: scratch.documents, now: clock }),
      now: clock
    });
    await admission.reserve('ada', run('q1'));
    await admission.markQueued('ada', 'q1');
    const entryOf = async () =>
      (await admission.quotaOf('ada')).entries.find(item => item.runId === 'q1');
    const submitted = await entryOf();
    assert.equal(
      waitStartOf(submitted),
      Date.parse(submitted.queuedAt),
      'a new run waits from its submit'
    );
    await admission.startClaim('ada', 'q1', { epoch: 1, claimBy: 'b:0:1' });
    // It ran for 20 minutes, and was put back (a shutdown).
    now += 20 * 60_000;
    assert.equal(await admission.backToQueued('ada', 'q1', 1), true);
    const back = await entryOf();
    assert.equal(back.queuedAt, submitted.queuedAt, 'the order is kept');
    assert.equal(waitStartOf(back), now, 'its wait starts now, not at its submit');
    // Waiting for an approval, then woken.
    await admission.startClaim('ada', 'q1', { epoch: 2, claimBy: 'b:0:1' });
    await admission.toWaiting('ada', 'q1');
    now += 60_000;
    assert.equal(await admission.wake('ada', 'q1'), true);
    assert.equal(waitStartOf(await entryOf()), now);
  });

  it('a holder that starts to wait leaves an entry a takeover moved to its own epoch', async () => {
    const admission = admissionOf();
    await admission.reserve('ada', run('m1'));
    await admission.markQueued('ada', 'm1');
    await admission.startClaim('ada', 'm1', { epoch: 1, claimBy: 'b:0:1' });
    assert.equal(
      (await admission.moveClaim('ada', 'm1', { from: 1, to: 2, claimBy: 'b:1:2' })).ok,
      true
    );
    assert.deepEqual(await admission.toWaiting('ada', 'm1', { epoch: 1 }), {
      ok: false,
      code: CLAIM_REFUSALS.BUSY,
      moved: true
    });
    const entry = (await admission.quotaOf('ada')).entries.find(item => item.runId === 'm1');
    assert.deepEqual([entry.state, entry.claimEpoch], ['running', 2]);
    // The new holder's own epoch moves it.
    assert.deepEqual(await admission.toWaiting('ada', 'm1', { epoch: 2 }), { ok: true });
  });

  it('the per-user cap counts running runs of the same pool only', async () => {
    const admission = admissionOf();
    for (const id of ['u1', 'u2']) {
      await admission.reserve('ada', run(id));
      await admission.markQueued('ada', id);
    }
    await admission.reserve('ada', run('i1', { origin: 'person', pool: 'interactive' }));
    await admission.markQueued('ada', 'i1');
    const cap = { maxConcurrentPerUser: 1 };
    assert.equal(
      (await admission.startClaim('ada', 'u1', { epoch: 1, claimBy: 'w', ...cap })).ok,
      true
    );
    assert.deepEqual(await admission.startClaim('ada', 'u2', { epoch: 1, claimBy: 'w', ...cap }), {
      ok: false,
      code: CLAIM_REFUSALS.USER_FULL
    });
    assert.equal(
      (await admission.startClaim('ada', 'i1', { epoch: 1, claimBy: 'w', ...cap })).ok,
      true
    );
  });

  it('100 concurrent submits in one process with one free place admit exactly one', async () => {
    const admission = admissionOf();
    const outcomes = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        admission.reserve('ada', run(`p${i}`), { maxQueued: 1 })
      )
    );
    assert.equal(outcomes.filter(outcome => outcome.ok).length, 1);
    assert.equal(outcomes.filter(outcome => outcome.code === RUN_QUEUE_FULL).length, 99);
    assert.equal((await admission.quotaOf('ada')).entries.length, 1);
  });
});

describe('the pools', () => {
  it('with the unattended pool full, an interactive run on the same model still gets a slot', async () => {
    const admission = admissionOf();
    const caps = { maxConcurrent: 1 };
    assert.deepEqual(
      await admission.takeSlot('unattended', { runId: 'u1', epoch: 1, model: 'gpt' }, caps),
      { ok: true }
    );
    assert.deepEqual(
      await admission.takeSlot('unattended', { runId: 'u2', epoch: 1, model: 'gpt' }, caps),
      { ok: false, code: CLAIM_REFUSALS.POOL_FULL }
    );
    assert.deepEqual(
      await admission.takeSlot('interactive', { runId: 'i1', epoch: 1, model: 'gpt' }, caps),
      { ok: true }
    );
  });

  it('a pool counts its share per model', async () => {
    const admission = admissionOf();
    const caps = { maxConcurrent: 3, maxPerModel: 1 };
    assert.equal(
      (await admission.takeSlot('unattended', { runId: 'a', epoch: 1, model: 'gpt' }, caps)).ok,
      true
    );
    assert.equal(
      (await admission.takeSlot('unattended', { runId: 'b', epoch: 1, model: 'gpt' }, caps)).ok,
      false
    );
    assert.equal(
      (await admission.takeSlot('unattended', { runId: 'c', epoch: 1, model: 'claude' }, caps)).ok,
      true
    );
  });

  it('a slot belongs to one claim: freeing epoch 1 does not free epoch 2 of the same run', async () => {
    const admission = admissionOf();
    await admission.takeSlot('unattended', { runId: 'x', epoch: 2, model: 'gpt' });
    assert.equal(await admission.releaseSlot('unattended', 'x', 1), false);
    assert.equal((await admission.poolOf('unattended')).slots.length, 1);
    assert.equal(await admission.releaseSlot('unattended', 'x', 2), true);
  });
});

describe('a writer that stalled between its read and its write', () => {
  it('overwrites nothing: the other worker admits in the pause, the stalled one refuses', async () => {
    const stall = stalledWriter({
      at: 'admission.beforeCreate',
      match: info => info.runId === 'a1'
    });
    const workerA = admissionOf({ pause: stall.pause });
    const workerB = admissionOf();
    const a = workerA.reserve('ada', run('a1'), { maxQueued: 1 });
    await stall.reached;
    // B admits while A stands still between its read of version n and its create.
    assert.equal((await workerB.reserve('ada', run('b1'), { maxQueued: 1 })).ok, true);
    stall.release();
    // A's create of n+1 fails (B created it), A reads again and refuses.
    assert.deepEqual(await a, { ok: false, code: RUN_QUEUE_FULL });
    const record = await workerB.quotaOf('ada');
    assert.deepEqual(
      record.entries.map(entry => entry.runId),
      ['b1']
    );
  });

  it('refuses all the same when its version number was pruned in the pause', async () => {
    const stall = stalledWriter({
      at: 'admission.beforeCreate',
      match: info => info.runId === 'a1'
    });
    const workerA = admissionOf({ pause: stall.pause });
    const workerB = admissionOf();
    const scope = quotaScope('ada');
    const a = workerA.reserve('ada', run('a1'), { maxQueued: 1 });
    const { seq } = await stall.reached;
    assert.equal(seq, 0);
    // B moves the record on far enough that version seq+1 is pruned again.
    await workerB.reserve('ada', run('b1'), { maxQueued: 1 });
    await workerB.markQueued('ada', 'b1');
    await workerB.startClaim('ada', 'b1', { epoch: 1, claimBy: 'b:0:1' });
    const before = await versionsOf(QUOTA_NAMESPACE, scope);
    assert.ok(!before.includes(versionKey(scope, seq + 1)), 'the key A will create was pruned');
    stall.release();
    // A's create succeeds (the key was free again), its second listing shows a
    // higher version, it reads again and refuses.
    assert.deepEqual(await a, { ok: false, code: RUN_QUEUE_FULL });
    const record = await workerB.quotaOf('ada');
    assert.deepEqual(
      record.entries.map(entry => [entry.runId, entry.state]),
      [['b1', 'running']]
    );
  });
});

describe('two forked workers', () => {
  function startWorker() {
    const child = fork(WORKER, [path.join(scratch.dir, 'data')], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    });
    const ready = new Promise((resolve, reject) => {
      child.once('message', resolve);
      child.once('error', reject);
    });
    return { child, ready };
  }

  async function race(message) {
    const workers = [startWorker(), startWorker()];
    await Promise.all(workers.map(worker => worker.ready));
    const results = workers.map(
      ({ child }, index) =>
        new Promise((resolve, reject) => {
          child.once('message', resolve);
          child.once('exit', code => code !== 0 && reject(new Error(`worker exited ${code}`)));
          child.send({
            ...message,
            runIds: Array.from({ length: 20 }, (_, i) => `w${index}-${i}`)
          });
        })
    );
    return Promise.all(results);
  }

  it('20 submits each for one principal with one free place: one is admitted, 39 refused', async () => {
    const results = await race({ op: 'reserve', principalId: 'ada', maxQueued: 1 });
    const admitted = results.flatMap(result => result.admitted);
    const refused = results.reduce((sum, result) => sum + (result.refused[RUN_QUEUE_FULL] || 0), 0);
    assert.equal(admitted.length, 1);
    assert.equal(refused, 39);
    const record = await admissionOf().quotaOf('ada');
    assert.deepEqual(
      record.entries.map(entry => entry.runId),
      admitted
    );
  });

  it('20 claims each for the last slot of a pool: one takes it', async () => {
    const results = await race({ op: 'slot', pool: 'unattended', maxConcurrent: 1 });
    const admitted = results.flatMap(result => result.admitted);
    assert.equal(admitted.length, 1);
    const pool = await admissionOf().poolOf('unattended');
    assert.deepEqual(
      pool.slots.map(slot => slot.runId),
      admitted
    );
    assert.ok((await versionsOf(POOL_NAMESPACE, 'p_unattended')).length <= 2);
  });
});
