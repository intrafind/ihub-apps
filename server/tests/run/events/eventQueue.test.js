// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The events that wait for a chat (`services/run/events/EventQueue.js`):
 * created create-only and sealed, decided once by claim by create, deleted
 * event first and claim second.
 *
 * Run: node --test server/tests/run/events/eventQueue.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scratchDocuments } from '../../helpers/testStorage.js';
import { createFakeClock } from '../../helpers/fakeClock.js';
import { stalledWriter } from '../../helpers/stalledWriter.js';
import { createRecordSeal } from '../../../services/run/jobs/jobSeal.js';
import { EtagMismatchError } from '../../../storage/errors.js';
import {
  CHAT_EVENTS_NAMESPACE,
  CHAT_EVENT_CLAIMS_NAMESPACE,
  EVENT_INTEGRITY,
  EVENT_SEAL_INFO,
  EventQueue,
  EventQueueError,
  QUEUE_EVENT_TYPES,
  eventIdOfKey,
  eventKey,
  isQueueableChatId
} from '../../../services/run/events/EventQueue.js';

const KEY = 'ab'.repeat(32);

let scratch;
let documents;
let clock;
let chats = 0;

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-event-queue-' });
  documents = scratch.documents;
});

after(async () => {
  await scratch?.stop();
});

beforeEach(() => {
  clock = createFakeClock();
});

const seal = createRecordSeal({
  info: EVENT_SEAL_INFO,
  kinds: ['event', 'claim'],
  keySource: () => KEY
});

function queueOf({ pause, integrity } = {}) {
  return new EventQueue({
    documents,
    seal,
    now: () => clock.now(),
    pause,
    onIntegrity: report => integrity?.push(report)
  });
}

function nextChat() {
  chats += 1;
  return `chat-${chats}`;
}

const steerOf = (chatId, text = 'also check 2023', extra = {}) => ({
  chatId,
  ownerId: 'ada',
  type: 'steer',
  origin: 'person',
  by: 'ada',
  runId: 'chat-run-1',
  payload: { text, mode: 'steer' },
  ...extra
});

describe('an event', () => {
  it('is stored under the chat owner, sealed, with the origin inside the seal', async () => {
    const queue = queueOf();
    const chatId = nextChat();
    const event = await queue.create(steerOf(chatId));
    assert.equal(eventIdOfKey(chatId, event.key), event.id);
    const doc = await documents.get(CHAT_EVENTS_NAMESPACE, event.key);
    assert.equal(doc.ownerId, 'ada');
    assert.equal(doc.data.origin, 'person');
    assert.equal(doc.data.generation, 0);
    assert.equal(doc.data.taint, false);
    assert.match(doc.data.mac, /^[0-9a-f]{64}$/);
    const [entry] = await queue.entries(chatId);
    assert.equal(entry.state, 'pending');
    assert.equal(entry.event.payload.text, 'also check 2023');
  });

  it('is created once: the same id at the same time is refused', async () => {
    const queue = queueOf();
    const chatId = nextChat();
    await queue.create(steerOf(chatId, 'a', { id: 'e1' }));
    await assert.rejects(queue.create(steerOf(chatId, 'b', { id: 'e1' })), EtagMismatchError);
  });

  it('takes every type of the queue without a schema change', async () => {
    const queue = queueOf();
    const chatId = nextChat();
    for (const type of ['steer', 'delegate.report', 'trigger', 'handoff', 'followup']) {
      assert.ok(QUEUE_EVENT_TYPES.includes(type));
      clock.advance(1);
      await queue.create({
        chatId,
        ownerId: 'ada',
        type,
        origin:
          type === 'steer' ? 'person' : type === 'delegate.report' ? 'child_report' : 'followup',
        payload: { text: type }
      });
    }
    const entries = await queue.entries(chatId);
    assert.deepEqual(
      entries.map(entry => entry.event.type),
      ['steer', 'delegate.report', 'trigger', 'handoff', 'followup']
    );
    const report = entries.find(entry => entry.event.type === 'delegate.report').event;
    assert.equal(report.taint, true, 'a report carries untrusted content');
    assert.equal(report.generation, 1);
  });

  it('refuses an unknown type or origin, and a chat id it cannot key', async () => {
    const queue = queueOf();
    const chatId = nextChat();
    await assert.rejects(queue.create({ ...steerOf(chatId), type: 'message' }), EventQueueError);
    await assert.rejects(queue.create({ ...steerOf(chatId), origin: 'model' }), EventQueueError);
    await assert.rejects(queue.create({ ...steerOf('a__b') }), EventQueueError);
    assert.equal(isQueueableChatId('x'.repeat(90)), false);
  });

  it('is rejected when its origin was edited outside iHub', async () => {
    const integrity = [];
    const queue = queueOf({ integrity });
    const chatId = nextChat();
    const event = await queue.create({
      ...steerOf(chatId),
      type: 'delegate.report',
      origin: 'child_report'
    });
    const doc = await documents.get(CHAT_EVENTS_NAMESPACE, event.key);
    await documents.put(CHAT_EVENTS_NAMESPACE, event.key, { ...doc.data, origin: 'person' });
    assert.deepEqual(await queue.entries(chatId), []);
    assert.deepEqual(integrity, [{ code: EVENT_INTEGRITY, record: 'event', key: event.key }]);
  });

  it('copied under another key does not verify', async () => {
    const integrity = [];
    const queue = queueOf({ integrity });
    const chatId = nextChat();
    const event = await queue.create(steerOf(chatId));
    const doc = await documents.get(CHAT_EVENTS_NAMESPACE, event.key);
    const copy = eventKey(chatId, 'copied', clock.now() + 5);
    await documents.put(CHAT_EVENTS_NAMESPACE, copy, doc.data, { ownerId: 'ada' });
    assert.deepEqual(
      (await queue.entries(chatId)).map(entry => entry.event.key),
      [event.key]
    );
    assert.equal(integrity.length, 1);
  });
});

describe('what becomes of an event, decided once', () => {
  it('apply wins once; a cancel after it reads the apply', async () => {
    const queue = queueOf();
    const chatId = nextChat();
    const event = await queue.create(steerOf(chatId));
    const applied = await queue.claim(event, { outcome: 'apply', runId: 'chat-run-1' });
    assert.equal(applied.won, true);
    const cancel = await queue.claim(event, { outcome: 'cancel', by: 'ada' });
    assert.equal(cancel.won, false);
    assert.equal(cancel.claim.outcome, 'apply');
    assert.equal(cancel.claim.runId, 'chat-run-1');
    assert.equal((await queue.find(chatId, event.id)).state, 'claimed');
    await queue.markDone(applied.claim);
    assert.equal((await queue.find(chatId, event.id)).state, 'consumed');
  });

  it('a cancel that won is never followed by an apply', async () => {
    const queue = queueOf();
    const chatId = nextChat();
    const event = await queue.create(steerOf(chatId));
    assert.equal((await queue.claim(event, { outcome: 'cancel', by: 'ada' })).won, true);
    const apply = await queue.claim(event, { outcome: 'apply', runId: 'chat-run-1' });
    assert.equal(apply.won, false);
    assert.equal(apply.claim.outcome, 'cancel');
    assert.equal((await queue.find(chatId, event.id)).state, 'cancelled');
  });

  it('cancel against apply with a stalled canceller: the apply wins and the cancel reads it', async () => {
    const chatId = nextChat();
    const event = await queueOf().create(steerOf(chatId));
    const stall = stalledWriter({ at: 'eventClaim.beforeCreate', clock });
    const canceller = queueOf({ pause: stall.pause });
    const cancel = canceller.claim(event, { outcome: 'cancel', by: 'ada' });
    await stall.reached;
    // The run applies the steer while the canceller stands still.
    const applied = await queueOf().claim(event, { outcome: 'apply', runId: 'chat-run-1' });
    assert.equal(applied.won, true);
    stall.release();
    const result = await cancel;
    assert.equal(result.won, false);
    assert.equal(result.claim.outcome, 'apply');
  });

  it('apply against cancel with a stalled run: the cancel wins and the steer is never applied', async () => {
    const chatId = nextChat();
    const event = await queueOf().create(steerOf(chatId));
    const stall = stalledWriter({ at: 'eventClaim.beforeCreate', clock });
    const run = queueOf({ pause: stall.pause });
    const apply = run.claim(event, { outcome: 'apply', runId: 'chat-run-1' });
    await stall.reached;
    assert.equal((await queueOf().claim(event, { outcome: 'cancel', by: 'ada' })).won, true);
    stall.release();
    const result = await apply;
    assert.equal(result.won, false);
    assert.equal(result.claim.outcome, 'cancel');
  });

  it('a claim whose event was deleted while it was made is void', async () => {
    const chatId = nextChat();
    const event = await queueOf().create(steerOf(chatId));
    const stall = stalledWriter({ at: 'eventClaim.afterCreate', clock });
    const claim = queueOf({ pause: stall.pause }).claim(event, { outcome: 'apply', runId: 'r' });
    await stall.reached;
    await documents.delete(CHAT_EVENTS_NAMESPACE, event.key);
    stall.release();
    assert.deepEqual(await claim, { won: false, claim: null, void: true });
    assert.equal(await documents.get(CHAT_EVENT_CLAIMS_NAMESPACE, event.key), null);
  });

  it('a claim edited outside iHub leaves its event cancelled: it is never applied', async () => {
    const integrity = [];
    const queue = queueOf({ integrity });
    const chatId = nextChat();
    const event = await queue.create(steerOf(chatId));
    await queue.claim(event, { outcome: 'cancel', by: 'ada' });
    const doc = await documents.get(CHAT_EVENT_CLAIMS_NAMESPACE, event.key);
    await documents.put(CHAT_EVENT_CLAIMS_NAMESPACE, event.key, { ...doc.data, outcome: 'apply' });
    assert.equal((await queue.find(chatId, event.id)).state, 'cancelled');
    assert.equal(integrity[0].record, 'claim');
  });

  it('done is a plain mark outside the seal, written once', async () => {
    const queue = queueOf();
    const chatId = nextChat();
    const event = await queue.create(steerOf(chatId));
    const { claim } = await queue.claim(event, { outcome: 'apply', runId: 'r' });
    await queue.markDone(claim);
    const first = (await documents.get(CHAT_EVENT_CLAIMS_NAMESPACE, event.key)).data.done;
    clock.advance(1000);
    await queue.markDone(claim);
    assert.equal((await documents.get(CHAT_EVENT_CLAIMS_NAMESPACE, event.key)).data.done, first);
  });
});

describe('the events of a chat', () => {
  it('list by state, oldest first, in pages', async () => {
    const queue = queueOf();
    const chatId = nextChat();
    const made = [];
    for (const text of ['one', 'two', 'three']) {
      clock.advance(10);
      made.push(await queue.create(steerOf(chatId, text)));
    }
    await queue.claim(made[1], { outcome: 'cancel', by: 'ada' });
    const pending = await queue.page(chatId, { state: 'pending', limit: 1 });
    assert.deepEqual(
      pending.items.map(entry => entry.event.payload.text),
      ['one']
    );
    const next = await queue.page(chatId, {
      state: 'pending',
      limit: 1,
      cursor: pending.nextCursor
    });
    assert.deepEqual(
      next.items.map(entry => entry.event.payload.text),
      ['three']
    );
    assert.equal(next.nextCursor, null);
  });

  it('retention cancels the pending ones; a delete removes events first, then claims', async () => {
    const queue = queueOf();
    const chatId = nextChat();
    const done = await queue.create(steerOf(chatId, 'done'));
    clock.advance(10);
    await queue.create(steerOf(chatId, 'waiting'));
    await queue.claim(done, { outcome: 'apply', runId: 'r' });
    assert.equal(await queue.cancelPending(chatId, { by: 'chat-retention' }), 1);
    assert.deepEqual(
      (await queue.entries(chatId)).map(entry => entry.state),
      ['claimed', 'cancelled']
    );

    const order = [];
    const recording = new Proxy(documents, {
      get(target, prop) {
        if (prop === 'delete') {
          return (ns, key) => {
            order.push(ns);
            return target.delete(ns, key);
          };
        }
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      }
    });
    const deleting = new EventQueue({ documents: recording, seal, now: () => clock.now() });
    assert.deepEqual(await deleting.deleteChat(chatId), { events: 2, claims: 2 });
    assert.deepEqual(order, [
      CHAT_EVENTS_NAMESPACE,
      CHAT_EVENTS_NAMESPACE,
      CHAT_EVENT_CLAIMS_NAMESPACE,
      CHAT_EVENT_CLAIMS_NAMESPACE
    ]);
    assert.deepEqual(await queue.entries(chatId), []);
  });

  it('of another chat with a common prefix are not listed', async () => {
    const queue = queueOf();
    const chatId = nextChat();
    await queue.create(steerOf(`${chatId}0`));
    assert.deepEqual(await queue.entries(chatId), []);
  });
});
