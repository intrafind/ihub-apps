// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One run per chat: the chat run claim (`services/chat/chatRunClaim.js`,
 * #3777), claim by create (section 2.8 of the implementation plan).
 *
 * - Posts at the same moment, in one process and through two forked workers,
 *   produce one claim and one job; every other post is `CHAT_BUSY`.
 * - A post that stalls between its listing and its create (`stalledWriter`,
 *   20 s on a fake clock: longer than the lease of the chat lock) never acts:
 *   its create fails, or (its key pruned meanwhile) the second listing shows a
 *   higher claim and it removes its own document.
 * - A claim without a job ends only on the ground `exited` of its creator,
 *   never for its age; a claim with a job ends with the job.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { scratchDocuments } from './helpers/testStorage.js';
import { stalledWriter } from './helpers/stalledWriter.js';
import { createFakeClock } from './helpers/fakeClock.js';
import {
  CHAT_BUSY,
  CHAT_RUN_CLAIMS_NAMESPACE,
  ChatRunClaims,
  claimKey,
  isClaimableChatId,
  seqOfKey
} from '../services/chat/chatRunClaim.js';
import { JobStore, RUN_JOBS_NAMESPACE } from '../services/run/jobs/JobStore.js';
import { createJobSeal } from '../services/run/jobs/jobSeal.js';

const WORKER = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'helpers/chat-claim-worker.js'
);
const KEY = '7c'.repeat(32);
const A = 'bootc:0:7101';
const B = 'bootc:1:7102';
const CHAT = '3f1c2a52-6a4e-4a43-9b1e-6c1f3c0a1b2c';

let scratch;
let jobs;

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-chat-claims-' });
});

after(async () => {
  await scratch?.stop();
});

beforeEach(async () => {
  await scratch.reset();
  jobs = new JobStore({
    documents: scratch.documents,
    seal: createJobSeal({ keySource: () => KEY }),
    onIntegrity: () => {}
  });
});

/** The claims of one worker. */
function claimsOf(workerId, options = {}) {
  return new ChatRunClaims({
    documents: scratch.documents,
    workerId,
    readJob: runId => jobs.read(runId),
    groundOf: async () => null,
    ...options
  });
}

async function storedClaims(chatId = CHAT) {
  const page = await scratch.documents.list(CHAT_RUN_CLAIMS_NAMESPACE, {
    prefix: `${chatId}__`,
    limit: 1000
  });
  return page.items.map(item => ({ seq: seqOfKey(chatId, item.key), ...item.data }));
}

const byName = (a, b) => a.localeCompare(b);

const post = (claims, runId, extra = {}) =>
  claims.claim({ chatId: CHAT, runId, ownerId: 'ada', ...extra });

describe('the claim of a chat', () => {
  it('claims, is busy, ends, and keeps two documents', async () => {
    const a = claimsOf(A);
    const first = await post(a, 'run-1');
    assert.deepEqual(first, {
      ok: true,
      claim: { chatId: CHAT, seq: 1, runId: 'run-1', key: claimKey(CHAT, 1) }
    });
    const busy = await post(a, 'run-2');
    assert.equal(busy.ok, false);
    assert.equal(busy.code, CHAT_BUSY);
    // `at`: when the holder claimed, so a supersede sent before it never stops it.
    const { at, ...holder } = busy.holder;
    assert.deepEqual(holder, { seq: 1, runId: 'run-1', inMemory: false, ownerId: 'ada' });
    assert.equal(at, (await storedClaims())[0].at);
    assert.equal(await a.end(CHAT, 'run-1'), true);
    for (let n = 2; n <= 5; n += 1) {
      assert.equal((await post(a, `run-${n}`, { inMemory: true })).ok, true);
      await a.end(CHAT, `run-${n}`);
    }
    const stored = await storedClaims();
    assert.deepEqual(
      stored.map(claim => [claim.seq, claim.runId, Boolean(claim.ended)]),
      [
        [4, 'run-4', true],
        [5, 'run-5', true]
      ]
    );
    // Ids only: nothing of a message.
    assert.deepEqual(Object.keys(stored[1]).sort(byName), [
      'at',
      'chatId',
      'ended',
      'inMemory',
      'origin',
      'runId',
      'seq',
      'v',
      'workerId'
    ]);
    assert.equal((await a.state(CHAT)).busy, false);
    assert.equal(await a.deleteAll(CHAT), 2);
    assert.deepEqual(await storedClaims(), []);
  });

  it('20 posts at the same moment in one process: one run, 19 CHAT_BUSY', async () => {
    const a = claimsOf(A);
    const outcomes = await Promise.all(Array.from({ length: 20 }, (_, i) => post(a, `run-${i}`)));
    assert.equal(outcomes.filter(outcome => outcome.ok).length, 1);
    assert.equal(outcomes.filter(outcome => outcome.code === CHAT_BUSY).length, 19);
    assert.equal((await storedClaims()).length, 1);
  });
});

describe('two forked workers', () => {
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

  it('20 posts at the same moment: one run and one job, 19 CHAT_BUSY', async () => {
    const workers = [startWorker(A), startWorker(B)];
    await Promise.all(workers.map(worker => worker.ready));
    const results = await Promise.all(
      workers.map(
        ({ child }, index) =>
          new Promise((resolve, reject) => {
            child.once('message', resolve);
            child.once('exit', code => code !== 0 && reject(new Error(`worker exited ${code}`)));
            child.send({
              chatId: CHAT,
              runIds: Array.from({ length: 10 }, (_, i) => `w${index}-run-${i}`)
            });
          })
      )
    );
    const won = results.flatMap(result => result.won);
    const busy = results.reduce((sum, result) => sum + result.busy, 0);
    assert.equal(won.length, 1);
    assert.equal(busy, 19);
    const claims = await storedClaims();
    assert.deepEqual(
      claims.map(claim => claim.runId),
      won
    );
    const page = await scratch.documents.list(RUN_JOBS_NAMESPACE, { limit: 1000 });
    assert.deepEqual(
      page.items.map(item => item.key),
      won
    );
  });
});

describe('a claimable chat id', () => {
  it('is one whose claim keys the store accepts', async () => {
    assert.equal(isClaimableChatId('a:b'), false);
    assert.equal(isClaimableChatId('a__b'), false);
    assert.equal(isClaimableChatId('x'.repeat(91)), false);
    assert.equal(isClaimableChatId('x'.repeat(90)), true);
    const longest = 'x'.repeat(90);
    const claimed = await claimsOf(A).claim({ chatId: longest, runId: 'run-1', ownerId: 'ada' });
    assert.equal(claimed.ok, true);
    assert.equal(claimed.claim.key, claimKey(longest, 1));
  });
});

describe('a post that stalls between its listing and its create', () => {
  it('answers CHAT_BUSY when another post took the chat in the pause', async () => {
    const clock = createFakeClock();
    const stall = stalledWriter({ at: 'chatClaim.afterList', clock });
    const stalled = claimsOf(A, { pause: stall.pause, now: clock.now });
    const other = claimsOf(B, { now: clock.now });
    const pending = post(stalled, 'late');
    await stall.reached;
    assert.equal((await post(other, 'first')).ok, true);
    stall.release();
    const outcome = await pending;
    assert.equal(outcome.code, CHAT_BUSY);
    assert.deepEqual(
      (await storedClaims()).map(claim => claim.runId),
      ['first']
    );
  });

  it('answers CHAT_BUSY when a run ended and a third began in the pause', async () => {
    const clock = createFakeClock();
    const stall = stalledWriter({ at: 'chatClaim.afterList', clock });
    const stalled = claimsOf(A, { pause: stall.pause, now: clock.now });
    const other = claimsOf(B, { now: clock.now });
    const pending = post(stalled, 'late');
    await stall.reached;
    assert.equal((await post(other, 'second')).ok, true);
    await other.end(CHAT, 'second');
    assert.equal((await post(other, 'third')).ok, true);
    stall.release();
    assert.equal((await pending).code, CHAT_BUSY);
    assert.deepEqual(
      (await storedClaims()).map(claim => claim.runId),
      ['second', 'third']
    );
  });

  it('removes its own document when its key was pruned in the pause, and answers CHAT_BUSY', async () => {
    const clock = createFakeClock();
    const other = claimsOf(B, { now: clock.now });
    // Claim 1 ended: the stalled post plans claim 2.
    assert.equal((await post(other, 'zero')).ok, true);
    await other.end(CHAT, 'zero');
    const stall = stalledWriter({ at: 'chatClaim.afterList', clock });
    const stalled = claimsOf(A, { pause: stall.pause, now: clock.now });
    const pending = post(stalled, 'late');
    const planned = await stall.reached;
    assert.equal(planned.seq, 2);
    // Three runs in the pause: claim 4 prunes claim 2, so its key is free again.
    for (const runId of ['one', 'two', 'three']) {
      assert.equal((await post(other, runId)).ok, true);
      await other.end(CHAT, runId);
    }
    assert.deepEqual(
      (await storedClaims()).map(claim => claim.seq),
      [3, 4]
    );
    stall.release();
    assert.equal((await pending).code, CHAT_BUSY);
    const stored = await storedClaims();
    assert.deepEqual(
      stored.map(claim => claim.runId),
      ['two', 'three']
    );
  });
});

describe('a claim without a job', () => {
  it('ends on the ground exited of its creator: the next post gets its run', async () => {
    const creator = claimsOf(A);
    assert.equal((await post(creator, 'killed')).ok, true);
    const next = claimsOf(B, { groundOf: async workerId => (workerId === A ? 'exited' : null) });
    const outcome = await post(next, 'next');
    assert.equal(outcome.ok, true);
    const stored = await storedClaims();
    assert.deepEqual(
      stored.map(claim => [claim.runId, claim.ended?.reason ?? null]),
      [
        ['killed', 'exited'],
        ['next', null]
      ]
    );
  });

  it('keeps the chat busy whatever its age while its creator is alive; the creator goes on', async () => {
    const clock = createFakeClock();
    const creator = claimsOf(A, { now: clock.now });
    assert.equal((await post(creator, 'paused')).ok, true);
    clock.advance(7 * 24 * 60 * 60 * 1000);
    const next = claimsOf(B, { now: clock.now });
    const outcome = await post(next, 'next');
    assert.equal(outcome.code, CHAT_BUSY);
    assert.equal(outcome.holder.runId, 'paused');
    // The paused post continues: its claim is still the highest and has not ended.
    const state = await creator.state(CHAT);
    assert.equal(state.busy, true);
    assert.equal(state.claim.data.runId, 'paused');
    assert.equal(state.claim.data.workerId, A);
  });
});

describe('a claim its creator let go of', () => {
  it('has ended when the write of its mark failed: the next post of the process gets its run', async () => {
    const a = claimsOf(A);
    assert.equal((await post(a, 'unmarked')).ok, true);
    // The mark cannot be written (a storage error that is not an Etag mismatch).
    const put = scratch.documents.put.bind(scratch.documents);
    scratch.documents.put = async () => {
      throw new Error('disk full');
    };
    try {
      await assert.rejects(a.end(CHAT, 'unmarked'), /disk full/);
    } finally {
      scratch.documents.put = put;
    }
    assert.equal((await storedClaims())[0].ended, undefined);
    // This process let go of it: it has ended, and the reader writes the mark.
    assert.equal((await a.state(CHAT)).busy, false);
    assert.equal((await storedClaims())[0].ended.reason, 'settled');
    assert.equal((await post(a, 'next')).ok, true);
  });

  it('a claim of this worker that this process never created has ended (an earlier life)', async () => {
    await scratch.documents.put(
      CHAT_RUN_CLAIMS_NAMESPACE,
      claimKey(CHAT, 1),
      { v: 1, chatId: CHAT, seq: 1, runId: 'lost', workerId: A, origin: 'person', at: 'x' },
      { etag: null, ownerId: 'ada' }
    );
    const a = claimsOf(A);
    assert.equal((await post(a, 'next')).ok, true);
  });

  it('a claim this process holds is busy for its own process until it is ended', async () => {
    const a = claimsOf(A);
    assert.equal((await post(a, 'held')).ok, true);
    assert.equal((await post(a, 'second')).code, CHAT_BUSY);
    assert.equal((await a.state(CHAT)).busy, true);
  });
});

describe('retarget', () => {
  it('names the run a turn continues; a busy answer names it, and ending it ends the claim', async () => {
    const a = claimsOf(A);
    const claimed = await post(a, 'drawn', { inMemory: true });
    assert.equal(await a.retarget(claimed.claim, 'paused-run'), true);
    assert.equal(claimed.claim.runId, 'paused-run');
    const busy = await post(claimsOf(B), 'other');
    assert.equal(busy.holder.runId, 'paused-run');
    // Still live for its own process under the new id.
    assert.equal((await a.state(CHAT)).busy, true);
    assert.equal(await a.end(CHAT, 'paused-run'), true);
    assert.equal((await a.state(CHAT)).busy, false);
  });

  it('retarget to a paused stored job stays busy', async () => {
    const a = claimsOf(A);
    assert.equal((await post(a, 'job-p')).ok, true);
    await jobs.create({
      runId: 'job-p',
      kind: 'chat',
      origin: 'person',
      recipe: { source: 'app', appId: 'desk', chatId: CHAT },
      principal: { id: 'ada', groups: ['users'], authMode: 'local' },
      chatId: CHAT
    });
    const claimed = await jobs.claimNext('job-p', { reason: 'start', workerId: A });
    assert.equal(claimed.ok, true);
    // The stored job pauses: its head is final ('done', PAUSED).
    await jobs.transition(claimed.handle, 'finish', {
      state: 'done',
      endState: { code: 'PAUSED' }
    });
    await a.end(CHAT, 'job-p');
    // The answer continues the paused run in memory, under the job's run id.
    const answer = await post(a, 'drawn', { inMemory: true });
    assert.equal(answer.ok, true);
    assert.equal(await a.retarget(answer.claim, 'job-p'), true);
    assert.equal((await a.state(CHAT)).busy, true);
    assert.equal((await post(claimsOf(B), 'other')).code, CHAT_BUSY);
    await a.end(CHAT, 'job-p');
    assert.equal((await a.state(CHAT)).busy, false);
    assert.equal((await post(claimsOf(B), 'other')).ok, true);
  });
});

describe('a claim with a job', () => {
  const spec = runId => ({
    runId,
    kind: 'chat',
    origin: 'person',
    recipe: { source: 'app', appId: 'desk', chatId: CHAT },
    principal: { id: 'ada', groups: ['users'], authMode: 'local' },
    chatId: CHAT
  });

  it('is busy while the job runs, and ends when a reader finds the job final', async () => {
    const a = claimsOf(A);
    assert.equal((await post(a, 'job-1')).ok, true);
    await jobs.create(spec('job-1'));
    const claimed = await jobs.claimNext('job-1', { reason: 'start', workerId: A });
    assert.equal(claimed.ok, true);
    // Another worker that is told the creator ended still waits for the job.
    const b = claimsOf(B, { groundOf: async () => 'exited' });
    assert.equal((await post(b, 'job-2')).code, CHAT_BUSY);
    await jobs.transition(claimed.handle, 'finish', { state: 'done', endState: { code: 'DONE' } });
    assert.equal((await post(b, 'job-2')).ok, true);
    const stored = await storedClaims();
    assert.equal(stored[0].ended.reason, 'job-final');
  });
});
