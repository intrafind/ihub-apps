// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Messages sent into a running chat answer survive a restart and a takeover
 * (`loop/steerQueue.js` on `run/events/EventQueue.js`): a stored message is
 * read once, a removal and a read decide once, and a next turn made of the
 * leftover takes only the messages still its own.
 *
 * Run: node --test server/tests/loop/steerQueue.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scratchDocuments } from '../helpers/testStorage.js';
import { createRecordSeal } from '../../services/run/jobs/jobSeal.js';
import {
  EVENT_SEAL_INFO,
  EventQueue,
  setEventQueueForTests
} from '../../services/run/events/EventQueue.js';
import {
  cancelSteer,
  enqueueSteer,
  resetSteersForTests,
  takeSteersDurably
} from '../../services/loop/steering.js';
import {
  claimSteerEvent,
  markSteerDone,
  recordSteerEvent
} from '../../services/loop/steerQueue.js';
import { createLeftover, chatPendingView } from '../../services/chat/chatSteering.js';
import { observeEmittedEnvelopes } from '../../services/loop/RunStream.js';
import { SSE_V2_EVENTS } from '../../../shared/runEvents.js';

const seal = createRecordSeal({
  info: EVENT_SEAL_INFO,
  kinds: ['event', 'claim'],
  keySource: () => 'ab'.repeat(32)
});

let scratch;
let queue;
let chats = 0;

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-steer-queue-' });
  queue = new EventQueue({ documents: scratch.documents, seal });
  setEventQueueForTests(queue);
});

after(async () => {
  setEventQueueForTests(null);
  await scratch?.stop();
});

beforeEach(() => resetSteersForTests());

/** A stored chat, its running answer's run, and a message sent into it. */
async function sent(text = 'also check 2023', { mode = 'steer', inMemory = true } = {}) {
  chats += 1;
  const chat = { id: `chat-sq-${chats}`, ownerId: 'ada' };
  const runId = `chat-run-sq-${chats}`;
  const id = `steer-${chats}`;
  const event = await recordSteerEvent({ chat, id, mode, message: text, by: 'ada', runId });
  assert.ok(event, 'stored');
  if (inMemory) {
    assert.equal(
      enqueueSteer(runId, {
        id,
        mode,
        message: text,
        by: 'ada',
        chatId: chat.id,
        origin: 'person',
        durable: true
      }),
      true
    );
  }
  return { chat, runId, id };
}

const none = async () => new Set();

describe('a stored message', () => {
  it('is read once after a restart that lost the queue in memory', async () => {
    const { chat, runId, id } = await sent();
    resetSteersForTests(); // the restart
    const first = await takeSteersDurably(runId, { chatId: chat.id, readIds: none });
    assert.deepEqual(
      first.map(steer => [steer.id, steer.message]),
      [[id, 'also check 2023']]
    );
    await markSteerDone(first[0].claim);
    assert.deepEqual(await takeSteersDurably(runId, { chatId: chat.id, readIds: none }), []);
    resetSteersForTests(); // and another one
    assert.deepEqual(await takeSteersDurably(runId, { chatId: chat.id, readIds: none }), []);
    assert.equal((await queue.find(chat.id, id)).state, 'consumed');
  });

  it('whose claim failed is tried again at the next step, not lost', async () => {
    const { chat, runId, id } = await sent('claim fails once');
    const claim = queue.claim;
    queue.claim = async () => {
      throw Object.assign(new Error('disk full'), { code: 'EIO' });
    };
    try {
      assert.deepEqual(await takeSteersDurably(runId, { chatId: chat.id, readIds: none }), []);
    } finally {
      queue.claim = claim;
    }
    const next = await takeSteersDurably(runId, { chatId: chat.id, readIds: none });
    assert.deepEqual(
      next.map(steer => steer.id),
      [id]
    );
    assert.equal(next[0].claim.outcome, 'apply');
  });

  it('is read by the worker that runs the answer although it was sent to another one', async () => {
    const { chat, runId, id } = await sent('from the other worker', { inMemory: false });
    const read = await takeSteersDurably(runId, { chatId: chat.id, readIds: none });
    assert.deepEqual(
      read.map(steer => steer.id),
      [id]
    );
  });

  it('claimed by a holder that ended before its read reached the ledger is read by the next one', async () => {
    const { chat, runId, id } = await sent();
    // Holder 1 claims it and ends before the message is on the ledger.
    const [claimed] = await takeSteersDurably(runId, { chatId: chat.id, readIds: none });
    assert.equal(claimed.id, id);
    resetSteersForTests();
    // Holder 2 (a later epoch) finds the claim of its run without `done`.
    const again = await takeSteersDurably(runId, { chatId: chat.id, readIds: none });
    assert.deepEqual(
      again.map(steer => steer.id),
      [id]
    );
  });

  it('that two holders of one run claimed is read once: the ledger has it', async () => {
    const { chat, runId, id } = await sent();
    await takeSteersDurably(runId, { chatId: chat.id, readIds: none });
    // Holder 1 put it on the ledger, then lost the run before it marked it consumed.
    resetSteersForTests();
    const ledger = async () => new Set([id]);
    assert.deepEqual(await takeSteersDurably(runId, { chatId: chat.id, readIds: ledger }), []);
    assert.equal((await queue.find(chat.id, id)).state, 'consumed');
  });

  it('removed before its read is never read, whichever worker held it', async () => {
    const { chat, runId, id } = await sent();
    // The removal reaches the store; the worker holding it in memory is not told.
    const removed = await claimSteerEvent(chat.id, id, { outcome: 'cancel', by: 'ada' });
    assert.equal(removed.won, true);
    assert.deepEqual(await takeSteersDurably(runId, { chatId: chat.id, readIds: none }), []);
  });

  it('read before its removal: the removal answers applied', async () => {
    const { chat, runId, id } = await sent();
    await takeSteersDurably(runId, { chatId: chat.id, readIds: none });
    assert.equal(await cancelSteer(runId, id, { by: 'ada', chatId: chat.id }), 'applied');
  });

  it('removed: the stream is told, a second removal answers the same, another sender is unknown', async () => {
    const { chat, runId, id } = await sent();
    const frames = [];
    const stop = observeEmittedEnvelopes(envelope => frames.push(envelope));
    try {
      assert.equal(await cancelSteer(runId, id, { by: 'bob', chatId: chat.id }), 'unknown');
      assert.equal(await cancelSteer(runId, id, { by: 'ada', chatId: chat.id }), 'removed');
      assert.equal(await cancelSteer(runId, id, { by: 'ada', chatId: chat.id }), 'removed');
    } finally {
      stop();
    }
    const dropped = frames.filter(f => f.type === SSE_V2_EVENTS.STEER_DROPPED);
    assert.equal(dropped.length, 1);
    assert.equal(dropped[0].data.reason, 'removed');
    assert.deepEqual(await takeSteersDurably(runId, { chatId: chat.id, readIds: none }), []);
  });

  it('removed after a restart is told by the removal itself', async () => {
    const { chat, runId, id } = await sent();
    resetSteersForTests();
    const frames = [];
    const stop = observeEmittedEnvelopes(envelope => frames.push(envelope));
    try {
      assert.equal(await cancelSteer(runId, id, { by: 'ada', chatId: chat.id }), 'removed');
    } finally {
      stop();
    }
    assert.equal(frames.filter(f => f.type === SSE_V2_EVENTS.STEER_DROPPED).length, 1);
  });

  it('is listed as pending from the store after a restart', async () => {
    const { chat, runId, id } = await sent('later please', { mode: 'afterwards' });
    resetSteersForTests();
    const view = await chatPendingView(
      { ...chat, status: 'running', activeRunId: runId },
      { owner: true, features: { steering: true } }
    );
    assert.deepEqual(
      view.pending.map(item => [item.id, item.runId, item.kind, item.text]),
      [[id, runId, 'send_after', 'later please']]
    );
  });
});

describe('the leftover of an answer', () => {
  it('fires the stored messages of the next turn once; one removed first is left out', async () => {
    const one = await sent('first');
    const chatId = one.chat.id;
    const runId = one.runId;
    // A second message of the same chat and run, then removed in the store.
    const twoId = 'steer-two';
    await recordSteerEvent({
      chat: one.chat,
      id: twoId,
      mode: 'steer',
      message: 'second',
      by: 'ada',
      runId
    });
    enqueueSteer(runId, {
      id: twoId,
      mode: 'steer',
      message: 'second',
      by: 'ada',
      chatId,
      origin: 'person',
      durable: true
    });
    await claimSteerEvent(chatId, twoId, { outcome: 'cancel', by: 'ada' });

    const leftover = createLeftover({ runId, startsNextTurn: true });
    const patch = leftover.takerFor('completed')({ id: chatId });
    assert.ok(patch.activeRunId);
    const next = await leftover.finish('superseded');
    assert.deepEqual(
      next.first.map(entry => entry.id),
      [one.id]
    );
    assert.equal(next.text, 'first');
    const fired = await queue.find(chatId, one.id);
    assert.equal(fired.claim.outcome, 'fire');
    assert.equal(fired.claim.runId, next.runId);
    assert.equal(fired.state, 'consumed');
  });

  it('of a turn put back for the next server process stays pending for the run that continues', async () => {
    const { chat, runId, id } = await sent('later please', { mode: 'afterwards' });
    const leftover = createLeftover({ runId, startsNextTurn: true });
    assert.equal(await leftover.finish('released'), null);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal((await queue.find(chat.id, id)).state, 'pending');
    resetSteersForTests(); // the next process
    const continued = `${runId}-continued`;
    await takeSteersDurably(continued, { chatId: chat.id, readIds: none });
    const next = createLeftover({ runId: continued, startsNextTurn: true });
    next.takerFor('completed')({ id: chat.id });
    const turn = await next.finish('superseded');
    assert.equal(turn.text, 'later please');
    assert.equal((await queue.find(chat.id, id)).claim.outcome, 'fire');
  });

  it('dropped when the answer was stopped: the store says so', async () => {
    const { chat, runId, id } = await sent('never mind');
    const leftover = createLeftover({ runId, startsNextTurn: true });
    leftover.takerFor('aborted')({ id: chat.id });
    assert.equal(await leftover.finish('superseded'), null);
    // The drop is written without the caller waiting on it.
    for (let i = 0; i < 50 && (await queue.find(chat.id, id)).state === 'pending'; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const found = await queue.find(chat.id, id);
    assert.equal(found.state, 'cancelled');
    assert.equal(found.claim.outcome, 'drop');
  });
});
