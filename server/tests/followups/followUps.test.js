// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Scheduling and cancelling follow-ups (`followups/followUps.js`): who may,
 * in which chat, the limits, the taint they carry, and cancel against fire.
 *
 * Run: node --test server/tests/followups/followUps.test.js
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scratchDocuments } from '../helpers/testStorage.js';
import { createRecordSeal } from '../../services/run/jobs/jobSeal.js';
import { EVENT_SEAL_INFO, EventQueue } from '../../services/run/events/EventQueue.js';
import { createRunContext } from '../../services/run/RunContext.js';
import { eventView } from '../../services/chat/chatEvents.js';
import {
  cancelFollowUp,
  cancelOnUserMessage,
  scheduleFollowUp
} from '../../services/followups/followUps.js';

const seal = createRecordSeal({
  info: EVENT_SEAL_INFO,
  kinds: ['event', 'claim'],
  keySource: () => 'cd'.repeat(32)
});

const NOW = Date.parse('2026-12-14T10:00:00.000Z');
const ADA = Object.freeze({ id: 'ada', permissions: { scheduledTasks: true } });
/** A run context as the run service builds it; `taint` starts it tainted. */
function runOf({ origin = 'person', ...fields } = {}) {
  return createRunContext({
    principal: ADA,
    origin,
    runId: 'chat-run-1',
    ...(origin === 'schedule' ? { schedule: { taskId: 't', runId: 'r' } } : {}),
    ...fields
  });
}
const PERSON_RUN = runOf();

let scratch;
let queue;
let chatCount = 0;
const chats = new Map();

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-followups-' });
  queue = new EventQueue({ documents: scratch.documents, seal, now: () => NOW });
});

after(async () => {
  await scratch?.stop();
});

/** A stored chat of a user. */
function chat(fields = {}) {
  chatCount += 1;
  const stored = { id: `chat-fu-${chatCount}`, ownerId: 'ada', ...fields };
  chats.set(stored.id, stored);
  return stored;
}

function deps(overrides = {}) {
  return {
    queue,
    chats: { getChat: async id => chats.get(id) || null },
    platform: overrides.platform || {},
    features: {},
    configured: overrides.configured || (() => true),
    now: () => NOW
  };
}

function schedule(params = {}, overrides = {}) {
  return scheduleFollowUp(
    {
      user: ADA,
      chatId: params.chatId ?? chat().id,
      run: PERSON_RUN,
      at: 'tomorrow 09:00',
      prompt: 'Check whether ticket IT-4711 was closed.',
      timezone: 'Europe/Berlin',
      ...params
    },
    deps(overrides)
  );
}

describe('scheduling a follow-up', () => {
  it('stores a pending follow-up event in the chat', async () => {
    const { id: chatId } = chat();
    const result = await schedule({ chatId, cancelOn: ['user_message'] });
    assert.equal(result.error, undefined, JSON.stringify(result));
    assert.equal(result.dueAt, '2026-12-15T08:00:00.000Z');
    assert.equal(result.dueAtLocal, '2026-12-15T09:00:00+01:00');
    assert.deepEqual(result.cancelOn, ['user_message']);
    assert.equal(result.tainted, false);

    const [entry] = await queue.entries(chatId);
    assert.equal(entry.state, 'pending');
    assert.equal(entry.event.id, result.id);
    assert.equal(entry.event.type, 'followup');
    assert.equal(entry.event.origin, 'followup');
    assert.equal(entry.event.by, 'ada');
    assert.equal(entry.event.generation, 1);
    assert.equal(entry.event.taint, false);
    assert.equal(entry.event.cancelOn, 'user_message');
    assert.equal(entry.event.payload.text, 'Check whether ticket IT-4711 was closed.');
    assert.equal(entry.event.payload.fields.scheduledByRun, 'chat-run-1');
    // Only the chat's owner is offered the cancel, and only while it waits.
    assert.deepEqual(eventView(entry, { owner: true }).actions, ['cancel']);
    assert.deepEqual(eventView(entry).actions, []);
    assert.deepEqual(eventView({ ...entry, state: 'cancelled' }, { owner: true }).actions, []);
  });

  it('stores a follow-up of a tainted run tainted', async () => {
    const result = await schedule({ run: runOf({ taint: true }) });
    assert.equal(result.tainted, true);
  });

  it('counts the generation up from the run that schedules it', async () => {
    const result = await schedule({ run: runOf({ origin: 'followup', generation: 2 }) });
    assert.equal(result.error, undefined);
    const [entry] = await queue.entries(chats.get([...chats.keys()].at(-1)).id);
    assert.equal(entry.event.generation, 3);
  });

  it('refuses a chain longer than maxChainLength', async () => {
    const result = await schedule({ run: runOf({ origin: 'followup', generation: 3 }) });
    assert.equal(result.code, 'FOLLOWUP_LIMIT_REACHED');
  });

  it('refuses a chain longer than maxChainLength when it is set lower', async () => {
    const result = await schedule(
      { run: runOf({ origin: 'followup', generation: 1 }) },
      { platform: { followUps: { maxChainLength: 1 } } }
    );
    assert.equal(result.code, 'FOLLOWUP_LIMIT_REACHED');
  });

  it('passes on the refusal of a time', async () => {
    assert.equal((await schedule({ at: 'soon' })).code, 'FOLLOWUP_TIME_INVALID');
    assert.equal((await schedule({ at: '+2m' })).code, 'FOLLOWUP_TOO_FAR');
    assert.equal((await schedule({ at: '+40d' })).code, 'FOLLOWUP_TOO_FAR');
  });

  it('refuses an empty or too long prompt, and an unknown cancelOn', async () => {
    assert.equal((await schedule({ prompt: '  ' })).code, 'INVALID_INPUT');
    assert.equal((await schedule({ prompt: 'x'.repeat(2001) })).code, 'INVALID_INPUT');
    assert.equal((await schedule({ cancelOn: ['chat_read'] })).code, 'INVALID_INPUT');
  });

  describe('who may', () => {
    const refusals = [
      ['when follow-ups are off', {}, { configured: () => false }, 'NOT_AVAILABLE'],
      [
        'an anonymous user or guest',
        { user: { id: 'anonymous', anonymous: true } },
        {},
        'PERMISSION_DENIED'
      ],
      [
        'a user without unattended work',
        { user: { id: 'ada', permissions: {} } },
        {},
        'PERMISSION_DENIED'
      ],
      ['an OAuth client', { user: { ...ADA, isOAuthClient: true } }, {}, 'PERMISSION_DENIED'],
      ['a scheduled run', { user: { ...ADA, scheduledRun: { taskId: 't' } } }, {}, 'NOT_AVAILABLE'],
      ['a sub-agent', { run: runOf({ depth: 1 }) }, {}, 'NOT_AVAILABLE'],
      // Runs switched off (`chatOnRunService: false`): no context, no taint rules.
      ['a call without a run context', { run: null }, {}, 'NOT_AVAILABLE'],
      ['a plain object as the run', { run: { origin: 'person', depth: 0 } }, {}, 'NOT_AVAILABLE'],
      ['a run of a scheduled task', { run: runOf({ origin: 'schedule' }) }, {}, 'NOT_AVAILABLE']
    ];
    for (const [name, params, overrides, code] of refusals) {
      it(`refuses ${name}`, async () => {
        assert.equal((await schedule(params, overrides)).code, code);
      });
    }

    for (const [name, fields] of [
      ['a temporary chat', { temporary: true }],
      ["another user's chat", { ownerId: 'bob' }],
      ["a sub-agent's chat", { kind: 'delegate', parentChatId: 'chat-x' }]
    ]) {
      it(`refuses ${name}`, async () => {
        const result = await schedule({ chatId: chat(fields).id });
        assert.equal(result.code, 'NOT_AVAILABLE');
      });
    }

    it('refuses a chat that does not exist', async () => {
      assert.equal((await schedule({ chatId: 'chat-none' })).code, 'NOT_AVAILABLE');
    });
  });
});

describe('the pending follow-ups of a user', () => {
  it('refuses one more than maxPendingPerUser, across chats, and counts only pending ones', async () => {
    const platform = { followUps: { maxPendingPerUser: 1 } };
    const user = { id: 'cleo', permissions: { scheduledTasks: true } };
    const first = await schedule({ user, chatId: chat({ ownerId: 'cleo' }).id }, { platform });
    assert.equal(first.error, undefined);
    const otherChat = chat({ ownerId: 'cleo' }).id;
    const second = await schedule({ user, chatId: otherChat }, { platform });
    assert.equal(second.code, 'FOLLOWUP_LIMIT_REACHED');

    const firstChat = [...chats.values()].find(c => c.ownerId === 'cleo').id;
    assert.deepEqual(
      await cancelFollowUp({ run: PERSON_RUN, user, chatId: firstChat, id: first.id }, deps()),
      {
        id: first.id,
        cancelled: true
      }
    );
    const third = await schedule({ user, chatId: otherChat }, { platform });
    assert.equal(third.error, undefined, 'a cancelled follow-up no longer counts');
  });
});

describe('cancelling a follow-up', () => {
  it('cancels a pending one once', async () => {
    const { id: chatId } = chat();
    const { id } = await schedule({ chatId });
    assert.deepEqual(await cancelFollowUp({ run: PERSON_RUN, user: ADA, chatId, id }, deps()), {
      id,
      cancelled: true
    });
    assert.equal((await queue.find(chatId, id)).state, 'cancelled');
    const again = await cancelFollowUp({ run: PERSON_RUN, user: ADA, chatId, id }, deps());
    assert.equal(again.code, 'FOLLOWUP_NOT_PENDING');
  });

  it('loses against a fire that claimed it first: the follow-up runs', async () => {
    const { id: chatId } = chat();
    const { id } = await schedule({ chatId });
    const { event } = await queue.find(chatId, id);
    assert.equal((await queue.claim(event, { outcome: 'fire', runId: 'r-fire' })).won, true);
    const result = await cancelFollowUp({ run: PERSON_RUN, user: ADA, chatId, id }, deps());
    assert.equal(result.code, 'FOLLOWUP_NOT_PENDING');
    assert.equal((await queue.find(chatId, id)).claim.outcome, 'fire');
  });

  it('finds only follow-ups of this chat', async () => {
    const { id: chatId } = chat();
    const { id } = await schedule({ chatId });
    const elsewhere = chat().id;
    assert.equal(
      (await cancelFollowUp({ run: PERSON_RUN, user: ADA, chatId: elsewhere, id }, deps())).code,
      'FOLLOWUP_NOT_FOUND'
    );
    assert.equal(
      (await cancelFollowUp({ run: PERSON_RUN, user: ADA, chatId, id: 'nope' }, deps())).code,
      'FOLLOWUP_NOT_FOUND'
    );
  });

  it('does not cancel another event type by its id', async () => {
    const { id: chatId } = chat();
    const steer = await queue.create({
      chatId,
      ownerId: 'ada',
      type: 'steer',
      origin: 'person',
      payload: { text: 'hi' }
    });
    const result = await cancelFollowUp(
      { run: PERSON_RUN, user: ADA, chatId, id: steer.id },
      deps()
    );
    assert.equal(result.code, 'FOLLOWUP_NOT_FOUND');
  });
});

describe('a message of the person cancels the follow-ups that asked for it', () => {
  it('cancels the pending ones with cancelOn user_message and leaves the rest', async () => {
    const { id: chatId } = chat();
    const cancels = await schedule({ chatId, cancelOn: ['user_message'] });
    const stays = await schedule({ chatId });
    const fired = await schedule({ chatId, cancelOn: ['user_message'] });
    const { event } = await queue.find(chatId, fired.id);
    await queue.claim(event, { outcome: 'fire', runId: 'r-fired' });

    assert.equal(await cancelOnUserMessage({ chatId, by: 'ada' }, { queue }), 1);
    assert.equal((await queue.find(chatId, cancels.id)).state, 'cancelled');
    assert.equal((await queue.find(chatId, stays.id)).state, 'pending');
    assert.equal((await queue.find(chatId, fired.id)).claim.outcome, 'fire');
  });
});
