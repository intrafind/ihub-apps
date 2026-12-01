// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The job store (`services/run/jobs/JobStore.js`) over a real filesystem
 * document store: create-only heads, a claim decided by the create of the next
 * epoch alone, the stalled claimer and the stalled holder, grounds, the
 * sweep's fence, the seal, and what a stored record may hold.
 *
 * Run: node --test server/tests/run/jobs/jobStore.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { scratchDocuments } from '../../helpers/testStorage.js';
import { createFakeClock } from '../../helpers/fakeClock.js';
import { stalledWriter, DEFAULT_STALL_MS } from '../../helpers/stalledWriter.js';
import {
  JobGoneError,
  JobStore,
  JobRecordError,
  RUN_CLAIMS_NAMESPACE,
  RUN_JOBS_NAMESPACE,
  isWorkerId,
  workerIdOf
} from '../../../services/run/jobs/JobStore.js';
import { BOOT_ID } from '../../../utils/processRestart.js';
import {
  createJobSeal,
  JobIntegrityError,
  JOB_INTEGRITY
} from '../../../services/run/jobs/jobSeal.js';
import { REFUSALS, epochKey, stopKey } from '../../../services/run/jobs/lease.js';
import { byCodeUnit } from '../../golden/byCodeUnit.js';

const KEY = 'ab'.repeat(32);
const OTHER_KEY = 'cd'.repeat(32);
const TAKEOVER_MS = 180_000;
const A = 'boot1:0:101';
const B = 'boot1:1:102';
const C = 'boot1:2:103';

let scratch;
let documents;
let clock;
let runs = 0;

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-job-store-' });
  documents = scratch.documents;
});

after(async () => {
  await scratch?.stop();
});

beforeEach(() => {
  clock = createFakeClock();
});

const seal = createJobSeal({ keySource: () => KEY });

/** A store as one worker has it; integrity reports are collected, not audited. */
function storeOf({ pause, keySource, integrity } = {}) {
  return new JobStore({
    documents,
    seal: keySource ? createJobSeal({ keySource }) : seal,
    now: () => clock.now(),
    pause,
    onIntegrity: event => integrity?.push(event)
  });
}

const principal = {
  id: 'ada',
  groups: ['users', 'authenticated'],
  authMode: 'oidc',
  provider: 'corp'
};

/** A queued job of `ada`, under a fresh run id. */
async function queuedJob(store = storeOf(), overrides = {}) {
  runs += 1;
  const runId = `run-${runs}`;
  const { created, head } = await store.create({
    runId,
    kind: 'scheduled',
    origin: 'schedule',
    recipe: { source: 'task', taskId: 'task-1', chatId: 'chat-1', appId: 'desk' },
    principal,
    capturedAt: new Date(clock.now()).toISOString(),
    limits: { maxWallClockMinutes: 30, maxToolRounds: 10 },
    resumable: true,
    ...overrides
  });
  assert.equal(created, true);
  return { runId, head };
}

/** The epoch documents of a job as stored, by epoch. */
async function storedEpochs(runId) {
  const page = await documents.list(RUN_CLAIMS_NAMESPACE, { prefix: `${runId}__`, limit: 1000 });
  return page.items.filter(doc => doc.key !== stopKey(runId)).map(doc => doc.data);
}

describe('create', () => {
  it('stores a sealed head of ids, filed under the principal, and nothing it was not given', async () => {
    const { runId, head } = await queuedJob();
    const doc = await documents.get(RUN_JOBS_NAMESPACE, runId);
    assert.equal(doc.ownerId, 'ada');
    assert.deepEqual(doc.data, head);
    assert.deepEqual(Object.keys(head).sort(byCodeUnit), [
      'createdAt',
      'formatVersion',
      'kind',
      'limits',
      'mac',
      'origin',
      'principalRef',
      'recipe',
      'resumable',
      'runId',
      'v'
    ]);
    assert.deepEqual(head.principalRef, {
      type: 'user',
      id: 'ada',
      authMode: 'oidc',
      provider: 'corp',
      groups: ['users', 'authenticated'],
      capturedAt: new Date(clock.now()).toISOString()
    });
    assert.ok(seal.verify('head', head));
  });

  it('is create-only: a second submit of the run id is the same job', async () => {
    const store = storeOf();
    const { runId, head } = await queuedJob(store);
    const again = await store.create({
      runId,
      kind: 'scheduled',
      origin: 'schedule',
      recipe: { source: 'task', taskId: 'task-2' },
      principal: { id: 'bob', groups: [] }
    });
    assert.deepEqual(again, { created: false, head });
  });

  it('refuses a recipe field it does not know, and values that are not ids', async () => {
    const store = storeOf();
    const base = { runId: 'run-bad', kind: 'chat-turn', origin: 'person', principal };
    await assert.rejects(
      store.create({ ...base, recipe: { source: 'chat', messages: [] } }),
      JobRecordError
    );
    await assert.rejects(
      store.create({ ...base, recipe: { source: 'chat', chatId: 'a chat with spaces' } }),
      JobRecordError
    );
    await assert.rejects(
      store.create({ ...base, runId: 'run__two', recipe: { source: 'chat' } }),
      JobRecordError
    );
    assert.equal(await documents.get(RUN_JOBS_NAMESPACE, 'run-bad'), null);
  });

  it('refuses a job that runs as a service account without naming its agent profile', async () => {
    const store = storeOf();
    const base = {
      kind: 'agent',
      origin: 'schedule',
      principalRef: {
        type: 'service',
        id: 'agent:reporter',
        groups: ['agents'],
        capturedAt: new Date(clock.now()).toISOString()
      }
    };
    await assert.rejects(
      store.create({ ...base, runId: 'svc-bare', recipe: { source: 'agent' } }),
      JobRecordError
    );
    const { head } = await store.create({
      ...base,
      runId: 'svc-named',
      recipe: { source: 'agent', agentProfileId: 'reporter' }
    });
    assert.equal(head.recipe.agentProfileId, 'reporter');
  });
});

describe('the worker id', () => {
  it('carries the boot id of this server start (IHUB_BOOT_ID) by default', () => {
    assert.ok(BOOT_ID, 'processRestart sets IHUB_BOOT_ID');
    assert.equal(BOOT_ID, process.env.IHUB_BOOT_ID);
    const workerId = workerIdOf({ workerIndex: 0, pid: 4242 });
    assert.ok(isWorkerId(workerId));
    assert.equal(workerId, `${BOOT_ID}:0:4242`);
  });

  it('carries the boot record id (BOOT_ID) when the primary handed it over', () => {
    const saved = process.env.BOOT_ID;
    process.env.BOOT_ID = 'a1b2c3d4e5f6';
    try {
      // The primary names its workers `${BOOT_ID}:<index>:<pid>` (startup/primary.js)
      // and the takeover looks the start up by it (processRegister.earlierWorkerState).
      assert.equal(workerIdOf({ workerIndex: 2, pid: 4242 }), 'a1b2c3d4e5f6:2:4242');
    } finally {
      if (saved === undefined) delete process.env.BOOT_ID;
      else process.env.BOOT_ID = saved;
    }
  });

  it('differs for a restarted process that comes back with the same pid', () => {
    const before = workerIdOf({ bootId: 'start-1', workerIndex: 0, pid: 7 });
    const after = workerIdOf({ bootId: 'start-2', workerIndex: 0, pid: 7 });
    assert.notEqual(before, after);
  });
});

describe('claim by create', () => {
  it('gives exactly one of 100 concurrent claims the job, and stores one epoch', async () => {
    const { runId } = await queuedJob();
    const stores = Array.from({ length: 100 }, () => storeOf());
    const outcomes = await Promise.all(
      stores.map((store, index) =>
        store.claimNext(runId, { reason: 'start', workerId: `boot1:${index}:${1000 + index}` })
      )
    );
    const winners = outcomes.filter(outcome => outcome.ok);
    assert.equal(winners.length, 1);
    // A loser either lost the create or saw the winner's epoch at its listing.
    for (const outcome of outcomes.filter(o => !o.ok)) {
      assert.ok([REFUSALS.LOST, REFUSALS.HELD].includes(outcome.code), outcome.code);
    }
    const epochs = await storedEpochs(runId);
    assert.equal(epochs.length, 1);
    assert.equal(epochs[0].workerId, winners[0].handle.workerId);
    assert.equal(epochs[0].epoch, 1);
    assert.equal((await storeOf().read(runId)).state, 'running');
  });

  it('stalled claimer: the other worker claims in the pause, the stalled create fails, it starts nothing', async () => {
    const { runId } = await queuedJob();
    const stall = stalledWriter({ at: 'claim.beforeCreate', clock });
    const stalled = storeOf({ pause: stall.pause });
    const claim = stalled.claimNext(runId, { reason: 'start', workerId: A });
    const planned = await stall.reached;
    assert.equal(planned.epoch, 1);

    const started = clock.now();
    const other = await storeOf().claimNext(runId, { reason: 'start', workerId: B });
    assert.equal(other.ok, true);
    stall.release();
    assert.equal(clock.now() - started, DEFAULT_STALL_MS);
    assert.ok(DEFAULT_STALL_MS > 15_000, 'longer than the takeover of a file lease');

    assert.deepEqual(await claim, { ok: false, code: REFUSALS.LOST });
    const epochs = await storedEpochs(runId);
    assert.deepEqual(
      epochs.map(e => [e.epoch, e.workerId, e.state]),
      [[1, B, 'running']]
    );
  });

  it('stalled holder: epoch 1 writes its heartbeat and done into its own document, the job reads as epoch 2', async () => {
    const { runId } = await queuedJob();
    const stall = stalledWriter({ at: 'holder.beforeWrite', clock });
    const holder = storeOf({ pause: stall.pause });
    const first = await holder.claimNext(runId, { reason: 'start', workerId: A });
    assert.equal(first.ok, true);

    const beat = holder.heartbeat(first.handle, { cursor: { step: 3 } });
    await stall.reached;
    // A's process is gone as far as B can prove (the ground of the executor).
    const second = await storeOf().claimNext(runId, {
      reason: 'takeover',
      workerId: B,
      ground: 'exited'
    });
    assert.equal(second.ok, true);
    assert.equal(second.handle.epoch, 2);
    assert.equal(second.handle.record.attempt, 2);
    stall.release();
    await beat;
    await holder.transition(first.handle, 'finish', { state: 'done', endState: { code: 'DONE' } });

    const epochs = await storedEpochs(runId);
    assert.deepEqual(
      epochs.map(e => [e.epoch, e.workerId, e.state, e.heartbeatSeq]),
      [
        [1, A, 'done', 2],
        [2, B, 'running', 0]
      ]
    );
    const job = await storeOf().read(runId);
    assert.equal(job.state, 'running');
    assert.equal(job.latest.workerId, B);
  });

  it('refuses a settle, pickup or takeover of another worker running epoch without a ground, however old its heartbeat; silent or exited allow it', async () => {
    for (const reason of ['settle', 'pickup', 'takeover']) {
      const { runId } = await queuedJob();
      const first = await storeOf().claimNext(runId, { reason: 'start', workerId: A });
      assert.equal(first.ok, true);
      clock.advance(TAKEOVER_MS * 10);
      const extra =
        reason === 'settle' ? { state: 'failed', endState: { code: 'INTERRUPTED' } } : {};
      assert.deepEqual(
        await storeOf().claimNext(runId, { reason, workerId: B, ...extra }),
        { ok: false, code: REFUSALS.HELD },
        reason
      );
      assert.deepEqual(
        await storeOf().claimNext(runId, { reason, workerId: B, ground: 'made-up', ...extra }),
        { ok: false, code: REFUSALS.GROUND_NOT_ACCEPTED },
        reason
      );
      const grounded = await storeOf().claimNext(runId, {
        reason,
        workerId: B,
        ground: reason === 'takeover' ? 'silent' : 'exited',
        ...extra
      });
      assert.equal(grounded.ok, true, reason);
      assert.equal(grounded.handle.epoch, 2);
      assert.equal(grounded.handle.record.reason, reason);
    }
  });

  it('a claim created after the head was deleted is void: its document goes and nothing starts', async () => {
    const { runId } = await queuedJob();
    const stall = stalledWriter({ at: 'claim.beforeCreate', clock });
    const claim = storeOf({ pause: stall.pause }).claimNext(runId, {
      reason: 'start',
      workerId: A
    });
    await stall.reached;
    await storeOf().delete(runId);
    stall.release();
    assert.deepEqual(await claim, { ok: false, code: REFUSALS.HEAD_MISSING });
    assert.deepEqual(await storedEpochs(runId), []);
    assert.equal(await storeOf().read(runId), null);
  });

  it('a final job cannot be claimed, by any reason', async () => {
    const { runId } = await queuedJob();
    const store = storeOf();
    const claimed = await store.claimNext(runId, { reason: 'start', workerId: A });
    await store.transition(claimed.handle, 'finish', { state: 'done', endState: { code: 'DONE' } });
    for (const reason of ['start', 'wake', 'pickup', 'takeover', 'settle', 'recovered']) {
      assert.deepEqual(
        await storeOf().claimNext(runId, {
          reason,
          workerId: B,
          ground: 'exited',
          state: reason === 'settle' ? 'failed' : undefined,
          endState: { code: 'X' }
        }),
        { ok: false, code: REFUSALS.FINAL },
        reason
      );
    }
    await assert.rejects(
      store.heartbeat(claimed.handle),
      error => error instanceof JobRecordError && error.code === REFUSALS.FINAL
    );
  });

  it('the sweep fence under the planned key makes that claim fail; the next claim takes the following epoch with the same attempt', async () => {
    const { runId } = await queuedJob();
    const stall = stalledWriter({ at: 'claim.beforeCreate', clock });
    const claim = storeOf({ pause: stall.pause }).claimNext(runId, {
      reason: 'start',
      workerId: A
    });
    const planned = await stall.reached;

    const fence = await storeOf().recover(runId, planned.epoch, { workerId: C });
    assert.equal(fence.ok, true);
    assert.equal(fence.handle.record.state, 'released');
    assert.equal(fence.handle.record.reason, 'recovered');
    stall.release();
    assert.deepEqual(await claim, { ok: false, code: REFUSALS.LOST });
    assert.equal((await storeOf().read(runId)).state, 'queued');

    const next = await storeOf().claimNext(runId, { reason: 'start', workerId: B });
    assert.equal(next.ok, true);
    assert.equal(next.handle.epoch, 2);
    assert.equal(next.handle.record.attempt, 1);
    // A fence over a key that is taken changes nothing.
    assert.deepEqual(await storeOf().recover(runId, 2, { workerId: C }), {
      ok: false,
      code: REFUSALS.HELD
    });
  });

  it('a claimer whose epoch was claimed over gives up', async () => {
    const { runId } = await queuedJob();
    const stall = stalledWriter({ at: 'claim.afterCreate', clock });
    const claim = storeOf({ pause: stall.pause }).claimNext(runId, {
      reason: 'start',
      workerId: A
    });
    await stall.reached;
    const over = await storeOf().claimNext(runId, {
      reason: 'takeover',
      workerId: B,
      ground: 'exited'
    });
    assert.equal(over.ok, true);
    stall.release();
    assert.deepEqual(await claim, { ok: false, code: REFUSALS.SUPERSEDED });
    assert.equal((await storeOf().read(runId)).latest.workerId, B);
  });

  it('when the epoch claimed over ended meanwhile, the claimer copies the end and does nothing else', async () => {
    const { runId } = await queuedJob();
    const holder = storeOf();
    const first = await holder.claimNext(runId, { reason: 'start', workerId: A });
    const stall = stalledWriter({ at: 'claim.beforeCreate', clock });
    const takeover = storeOf({ pause: stall.pause }).claimNext(runId, {
      reason: 'takeover',
      workerId: B,
      ground: 'exited'
    });
    await stall.reached;
    await holder.transition(first.handle, 'finish', { state: 'done', endState: { code: 'DONE' } });
    stall.release();
    assert.deepEqual(await takeover, { ok: false, code: REFUSALS.ENDED_MEANWHILE });
    const job = await storeOf().read(runId);
    assert.equal(job.state, 'done');
    assert.equal(job.latest.workerId, B);
    assert.equal(job.latest.endState.code, 'DONE');
  });

  it('a waiting job is woken by a new epoch; its waiting holder writes nothing more', async () => {
    const { runId } = await queuedJob();
    const store = storeOf();
    const first = await store.claimNext(runId, { reason: 'start', workerId: A });
    await store.transition(first.handle, 'wait', {
      waitingOn: { kind: 'interaction', id: 'int-1' },
      needs: [{ kind: 'interaction', id: 'int-1' }]
    });
    assert.equal((await store.read(runId)).state, 'waiting');
    await assert.rejects(store.heartbeat(first.handle), { code: REFUSALS.NOT_RUNNING });
    const woken = await storeOf().claimNext(runId, { reason: 'wake', workerId: B });
    assert.equal(woken.ok, true);
    assert.equal(woken.handle.record.attempt, 1, 'a wake is an epoch, not an attempt');
  });

  it('settles a queued job without a ground, and a stop is a create-only marker beside the epochs', async () => {
    const { runId } = await queuedJob();
    const store = storeOf();
    assert.equal(await store.isStopRequested(runId), false);
    assert.equal(await store.requestStop(runId, { by: 'owner' }), true);
    assert.equal(await store.requestStop(runId, { by: 'admin' }), false);
    assert.equal(await store.isStopRequested(runId), true);
    assert.equal(await store.highestEpoch(runId), 0, 'the marker is not an epoch');
    const settled = await store.settle(runId, {
      workerId: C,
      state: 'cancelled',
      endState: { code: 'STOPPED' }
    });
    assert.equal(settled.ok, true);
    assert.equal((await store.read(runId)).state, 'cancelled');
  });

  it('deletes the head before the epochs and the stop marker', async () => {
    const { runId } = await queuedJob();
    await storeOf().claimNext(runId, { reason: 'start', workerId: A });
    await storeOf().requestStop(runId);
    const order = [];
    const recording = new Proxy(documents, {
      get(target, prop) {
        if (prop === 'delete') {
          return (ns, key) => {
            order.push(`${ns}/${key}`);
            return target.delete(ns, key);
          };
        }
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
    const store = new JobStore({ documents: recording, seal, now: () => clock.now() });
    assert.deepEqual(await store.delete(runId), { head: true, claims: 2 });
    assert.deepEqual(order, [
      `${RUN_JOBS_NAMESPACE}/${runId}`,
      `${RUN_CLAIMS_NAMESPACE}/${epochKey(runId, 1)}`,
      `${RUN_CLAIMS_NAMESPACE}/${stopKey(runId)}`
    ]);
  });
});

describe('a job that goes while it is held', () => {
  /** A document facet that records the writes and deletes, in order. */
  function recordingOf(order, { beforePut } = {}) {
    return new Proxy(documents, {
      get(target, prop) {
        if (prop === 'put') {
          return async (ns, key, data, options) => {
            if (beforePut) await beforePut(ns, key);
            order.push(`put ${ns}/${key}${data?.state ? ` ${data.state}` : ''}`);
            return target.put(ns, key, data, options);
          };
        }
        if (prop === 'delete') {
          return (ns, key) => {
            order.push(`delete ${ns}/${key}`);
            return target.delete(ns, key);
          };
        }
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
  }

  const filedUnderAda = async runId =>
    (await documents.list(RUN_CLAIMS_NAMESPACE, { ownerId: 'ada', prefix: `${runId}__` })).items;

  it('a holder that writes after the delete writes nothing back and is told to stop', async () => {
    const { runId } = await queuedJob();
    const store = storeOf();
    const { handle } = await store.claimNext(runId, { reason: 'start', workerId: A });
    assert.deepEqual(await storeOf().delete(runId), { head: true, claims: 1 });
    assert.equal(await store.isStopRequested(runId), true, 'a job without its head stops');
    await assert.rejects(store.heartbeat(handle), JobGoneError);
    await assert.rejects(
      store.transition(handle, 'finish', { state: 'done', endState: { code: 'DONE' } }),
      { code: REFUSALS.HEAD_MISSING }
    );
    assert.deepEqual(await filedUnderAda(runId), []);
    assert.equal(await storeOf().read(runId), null);
  });

  it('a holder write that lands after the head went removes itself', async () => {
    const { runId } = await queuedJob();
    const { handle } = await storeOf().claimNext(runId, { reason: 'start', workerId: A });
    // The delete runs between the holder's check of the head and its write.
    const order = [];
    const racing = new JobStore({
      documents: recordingOf(order, {
        beforePut: async ns => {
          if (ns === RUN_CLAIMS_NAMESPACE) await storeOf().delete(runId);
        }
      }),
      seal,
      now: () => clock.now()
    });
    await assert.rejects(racing.heartbeat(handle), JobGoneError);
    assert.deepEqual(order, [
      `put ${RUN_CLAIMS_NAMESPACE}/${epochKey(runId, 1)} running`,
      `delete ${RUN_CLAIMS_NAMESPACE}/${epochKey(runId, 1)}`
    ]);
    assert.deepEqual(await filedUnderAda(runId), []);
    assert.equal(await storeOf().read(runId), null);
  });

  it('cancelAndDelete asks a running holder to stop and settles a waiting job before they go', async () => {
    const running = (await queuedJob()).runId;
    const holder = storeOf();
    const { handle } = await holder.claimNext(running, { reason: 'start', workerId: A });
    const waiting = (await queuedJob()).runId;
    await storeOf().claimNext(waiting, {
      reason: 'start',
      workerId: B,
      state: 'waiting',
      waitingOn: { kind: 'interaction' }
    });

    const order = [];
    const store = new JobStore({ documents: recordingOf(order), seal, now: () => clock.now() });
    assert.deepEqual(await store.cancelAndDelete(running, { workerId: C }), {
      head: true,
      claims: 2
    });
    assert.deepEqual(order, [
      `put ${RUN_CLAIMS_NAMESPACE}/${stopKey(running)}`,
      `delete ${RUN_JOBS_NAMESPACE}/${running}`,
      `delete ${RUN_CLAIMS_NAMESPACE}/${epochKey(running, 1)}`,
      `delete ${RUN_CLAIMS_NAMESPACE}/${stopKey(running)}`
    ]);
    assert.equal(await holder.isStopRequested(running), true);
    await assert.rejects(holder.heartbeat(handle), JobGoneError);
    assert.deepEqual(await filedUnderAda(running), []);

    order.length = 0;
    await store.cancelAndDelete(waiting, { workerId: C });
    assert.deepEqual(order.slice(0, 2), [
      `put ${RUN_CLAIMS_NAMESPACE}/${stopKey(waiting)}`,
      `put ${RUN_CLAIMS_NAMESPACE}/${epochKey(waiting, 2)} cancelled`
    ]);
    assert.equal(order[2], `delete ${RUN_JOBS_NAMESPACE}/${waiting}`);
    assert.deepEqual(await filedUnderAda(waiting), []);
  });

  it('cancelAndDelete removes a job whose records do not verify', async () => {
    const { runId } = await queuedJob();
    const doc = await documents.get(RUN_JOBS_NAMESPACE, runId);
    await documents.put(RUN_JOBS_NAMESPACE, runId, { ...doc.data, kind: 'edited' });
    assert.deepEqual(await storeOf().cancelAndDelete(runId, { workerId: C }), {
      head: true,
      claims: 0
    });
    assert.equal(await storeOf().read(runId), null);
  });
});

describe('the seal', () => {
  /** Change the stored head the way an edit of the file would (an unconditional write). */
  async function editHead(runId, edit) {
    const doc = await documents.get(RUN_JOBS_NAMESPACE, runId);
    await documents.put(RUN_JOBS_NAMESPACE, runId, edit(structuredClone(doc.data)));
  }

  for (const [label, edit] of [
    [
      'an edited principalRef',
      head => ({ ...head, principalRef: { ...head.principalRef, groups: ['admins'] } })
    ],
    [
      'an edited recipe.chatId',
      head => ({ ...head, recipe: { ...head.recipe, chatId: 'chat-of-bob' } })
    ],
    ['another owner id', head => ({ ...head, principalRef: { ...head.principalRef, id: 'bob' } })]
  ]) {
    it(`refuses ${label}: the job ends as failed with JOB_INTEGRITY, reported, never retried`, async () => {
      const { runId } = await queuedJob();
      await editHead(runId, edit);
      const integrity = [];
      const store = storeOf({ integrity });
      await assert.rejects(store.readHead(runId), JobIntegrityError);
      await assert.rejects(
        store.planClaim(runId, { reason: 'start', workerId: A }),
        error => error instanceof JobIntegrityError && error.code === JOB_INTEGRITY
      );
      const ended = await store.failIntegrity(runId, { workerId: A, record: 'head' });
      assert.equal(ended.ok, true);
      assert.deepEqual(integrity, [{ runId, record: 'head', epoch: 1 }]);
      const job = await store.read(runId);
      assert.equal(job.state, 'failed');
      assert.equal(job.latest.endState.code, JOB_INTEGRITY);
      assert.deepEqual(await store.claimNext(runId, { reason: 'start', workerId: B }), {
        ok: false,
        code: REFUSALS.FINAL
      });
    });
  }

  it('does not settle over a running holder of another worker: it asks that holder to stop', async () => {
    const { runId } = await queuedJob();
    const holder = storeOf();
    const { handle } = await holder.claimNext(runId, { reason: 'start', workerId: A });
    await editHead(runId, head => ({ ...head, recipe: { ...head.recipe, chatId: 'chat-of-bob' } }));
    const integrity = [];
    const ended = await storeOf({ integrity }).failIntegrity(runId, {
      workerId: B,
      record: 'head'
    });
    assert.deepEqual(ended, { ok: false, stopRequested: true });
    assert.deepEqual(integrity, [{ runId, record: 'head', epoch: null }]);
    assert.equal(await storeOf().highestEpoch(runId), 1, 'no epoch over the holder');
    assert.equal(await holder.isStopRequested(runId), true);
    // The holder ends the job itself.
    await holder.transition(handle, 'finish', {
      state: 'failed',
      endState: { code: JOB_INTEGRITY }
    });
    assert.equal((await storeOf().read(runId)).latest.endState.code, JOB_INTEGRITY);
  });

  it('refuses an edited epoch (a running job made to look released)', async () => {
    const { runId } = await queuedJob();
    await storeOf().claimNext(runId, { reason: 'start', workerId: A });
    const key = epochKey(runId, 1);
    const doc = await documents.get(RUN_CLAIMS_NAMESPACE, key);
    await documents.put(RUN_CLAIMS_NAMESPACE, key, { ...doc.data, state: 'released' });
    await assert.rejects(
      storeOf().planClaim(runId, { reason: 'start', workerId: B }),
      error => error instanceof JobIntegrityError && error.record === 'epoch'
    );
  });

  it('refuses a record copied under another run id', async () => {
    const first = await queuedJob();
    const second = await queuedJob();
    const copy = (await documents.get(RUN_JOBS_NAMESPACE, first.runId)).data;
    await documents.put(RUN_JOBS_NAMESPACE, second.runId, copy);
    await assert.rejects(storeOf().readHead(second.runId), JobIntegrityError);
  });

  it('refuses every record once the key was replaced', async () => {
    const { runId } = await queuedJob();
    const replaced = storeOf({ keySource: () => OTHER_KEY });
    assert.equal((await replaced.read(runId)).integrity, 'head');
    await assert.rejects(
      replaced.planClaim(runId, { reason: 'start', workerId: A }),
      JobIntegrityError
    );
  });
});

describe('what a stored job holds', () => {
  /** Every file the store wrote, as text. */
  async function storedText() {
    const out = [];
    const walk = async dir => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else out.push(`${entry.name}\n${await fs.readFile(full, 'utf8').catch(() => '')}`);
      }
    };
    await walk(scratch.dir);
    return out.join('\n');
  }

  it('holds no string of the request body and no API key, for any request', async () => {
    const secrets = [];
    const secret = label => {
      const value = `${label} ${crypto.randomBytes(12).toString('hex')}`;
      secrets.push(value);
      return value;
    };
    for (let i = 0; i < 40; i += 1) {
      const body = {
        messages: [{ role: 'user', content: secret('Please summarise the contract of') }],
        apiKey: secret('sk-live'),
        variables: { customer: secret('Customer') },
        authorization: secret('Bearer')
      };
      const user = {
        ...principal,
        name: secret('Ada Lovelace'),
        email: `${crypto.randomBytes(6).toString('hex')}@example.com`,
        accessToken: secret('token'),
        apiKey: body.apiKey,
        permissions: { apps: new Set(['*']) }
      };
      secrets.push(user.email);
      const store = storeOf();
      const runId = `prop-${i}`;
      // A request body handed over as a recipe is refused, and nothing is stored.
      await assert.rejects(
        store.create({
          runId,
          kind: 'chat-turn',
          origin: 'person',
          principal: user,
          recipe: { source: 'chat', ...body }
        }),
        JobRecordError
      );
      await store.create({
        runId,
        kind: 'chat-turn',
        origin: 'person',
        principal: user,
        recipe: { source: 'chat', chatId: `chat-${i}`, messageId: `msg-${i}`, appId: 'desk' },
        limits: { maxToolRounds: 10, note: body.messages[0].content, modelId: body.apiKey }
      });
      const claimed = await store.claimNext(runId, { reason: 'start', workerId: A });
      // Text in a cursor, a need or a wait is refused as well.
      await assert.rejects(
        store.heartbeat(claimed.handle, { cursor: { note: body.authorization } }),
        JobRecordError
      );
      await assert.rejects(
        store.transition(claimed.handle, 'wait', {
          waitingOn: { kind: 'interaction', id: body.apiKey }
        }),
        JobRecordError
      );
      await assert.rejects(
        store.transition(claimed.handle, 'wait', {
          needs: [{ kind: 'argument', id: body.variables.customer }]
        }),
        JobRecordError
      );
      await store.heartbeat(claimed.handle, { cursor: { step: 2, toolCallId: `call-${i}` } });
      await store.requestStop(runId);
    }
    const text = await storedText();
    assert.ok(text.includes('prop-39'), 'the scan reads what the store wrote');
    for (const value of secrets) assert.equal(text.includes(value), false, value);
    for (const value of secrets) {
      const hex = value.split(' ').pop();
      assert.equal(text.includes(hex), false, hex);
    }
  });
});
