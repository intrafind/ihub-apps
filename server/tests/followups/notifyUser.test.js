// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Notices from a run a follow-up woke (`followups/notifyUser.js`): who may
 * send one, the limits, and how the person sees and dismisses them.
 *
 * Run: node --test server/tests/followups/notifyUser.test.js
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scratchDocuments } from '../helpers/testStorage.js';
import { createRecordSeal } from '../../services/run/jobs/jobSeal.js';
import { EVENT_SEAL_INFO, EventQueue } from '../../services/run/events/EventQueue.js';
import { createRunContext } from '../../services/run/RunContext.js';
import {
  MAX_NOTICE_LENGTH,
  MAX_UNSEEN_NOTICES,
  fileWaitingNotices,
  markNoticesSeen,
  notifyUser
} from '../../services/followups/notifyUser.js';
import { eventView } from '../../services/chat/chatEvents.js';

const seal = createRecordSeal({
  info: EVENT_SEAL_INFO,
  kinds: ['event', 'claim'],
  keySource: () => 'ab'.repeat(32)
});

let clock = Date.parse('2026-12-14T10:00:00.000Z');
const ADA = Object.freeze({ id: 'ada', permissions: { scheduledTasks: true } });
let runCount = 0;

/** A run context as a follow-up's wake builds it. */
function wokenRun(fields = {}) {
  runCount += 1;
  return createRunContext({
    principal: ADA,
    origin: 'followup',
    generation: 1,
    runId: `woken-run-${runCount}`,
    ...fields
  });
}

let scratch;
let queue;
let chatCount = 0;
const chats = new Map();

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-notices-' });
  queue = new EventQueue({ documents: scratch.documents, seal, now: () => clock });
});

const extra = [];
after(async () => {
  await scratch?.stop();
  for (const own of extra) await own.stop();
});

/** A queue of its own, for counts across the user's chats. */
async function ownQueue(prefix) {
  const own = await scratchDocuments({ prefix });
  extra.push(own);
  return new EventQueue({ documents: own.documents, seal, now: () => clock });
}

/** The notices a user has not seen, newest first. */
const unseenNoticesOf = async (ownerId, { queue: own }) =>
  (await own.pendingOfOwner(ownerId, { type: 'notice' })).sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt))
  );

function chat(fields = {}) {
  chatCount += 1;
  const stored = { id: `chat-nu-${chatCount}`, ownerId: 'ada', appId: 'helper', ...fields };
  chats.set(stored.id, stored);
  return stored;
}

function deps(overrides = {}) {
  return {
    queue: overrides.queue || queue,
    chats: { getChat: async id => chats.get(id) || null },
    notificationDeps: overrides.notificationDeps || { features: { notifications: false } },
    configured: overrides.configured || (() => true)
  };
}

function notify(params = {}, overrides = {}) {
  clock += 1000;
  return notifyUser(
    {
      user: ADA,
      chatId: params.chatId ?? chat().id,
      run: params.run === undefined ? wokenRun() : params.run,
      message: params.message ?? 'The ticket was closed.'
    },
    deps(overrides)
  );
}

describe('notify_user', () => {
  it('stores a notice of the chat for its owner', async () => {
    const run = wokenRun({ taint: true });
    const stored = chat();
    const result = await notify({ chatId: stored.id, run, message: '  Done.\u0007 ' });
    assert.equal(result.notified, true);
    const [entry] = await queue.entries(stored.id, { type: 'notice' });
    assert.equal(entry.event.id, result.id);
    assert.equal(entry.event.origin, 'followup');
    assert.equal(entry.event.runId, run.runId);
    assert.equal(entry.event.taint, true);
    assert.deepEqual(entry.event.payload, { text: 'Done.', appId: 'helper' });
    const view = eventView(entry);
    assert.equal(view.actions, undefined, 'a notice offers nothing');
    assert.equal(view.type, 'notice');
    assert.equal(view.text, 'Done.');
    assert.equal(view.runId, run.runId);
  });

  for (const [name, params, code] of [
    [
      'a person in front of the answer',
      { run: createRunContext({ principal: ADA }) },
      'NOT_AVAILABLE'
    ],
    [
      'a scheduled run',
      {
        run: createRunContext({
          principal: ADA,
          origin: 'schedule',
          schedule: { taskId: 't', runId: 'r' },
          runId: 'x'
        })
      },
      'NOT_AVAILABLE'
    ],
    ['no run context', { run: null }, 'NOT_AVAILABLE'],
    ['a sub-agent', { run: wokenRun({ depth: 1 }) }, 'NOT_AVAILABLE'],
    ['an empty message', { message: '  ' }, 'INVALID_INPUT'],
    ['a message too long', { message: 'x'.repeat(MAX_NOTICE_LENGTH + 1) }, 'INVALID_INPUT']
  ]) {
    it(`is refused for ${name}`, async () => {
      const result = await notify(params);
      assert.equal(result.error, true);
      assert.equal(result.code, code);
    });
  }

  it("is refused in another user's chat, a temporary one and while follow-ups are off", async () => {
    assert.equal((await notify({ chatId: chat({ ownerId: 'bob' }).id })).code, 'NOT_AVAILABLE');
    assert.equal((await notify({ chatId: chat({ temporary: true }).id })).code, 'NOT_AVAILABLE');
    assert.equal((await notify({}, { configured: () => false })).code, 'NOT_AVAILABLE');
  });

  it('sends one notice per run', async () => {
    const run = wokenRun();
    const stored = chat();
    assert.equal((await notify({ chatId: stored.id, run })).notified, true);
    const again = await notify({ chatId: stored.id, run });
    assert.equal(again.code, 'FOLLOWUP_LIMIT_REACHED');
  });
});

describe('the notices a user has not seen', () => {
  it('are listed newest first and dropped once seen', async () => {
    const own = await ownQueue('ihub-notices-seen-');
    const first = await notify({ message: 'first' }, { queue: own });
    const second = await notify({ message: 'second' }, { queue: own });
    const listed = await unseenNoticesOf('ada', { queue: own });
    assert.deepEqual(
      listed.map(event => [event.id, event.payload.text, event.payload.appId]),
      [
        [second.id, 'second', 'helper'],
        [first.id, 'first', 'helper']
      ]
    );
    assert.equal(await markNoticesSeen('ada', { ids: [first.id] }, { queue: own }), 1);
    assert.deepEqual(
      (await unseenNoticesOf('ada', { queue: own })).map(item => item.id),
      [second.id]
    );
    assert.equal(await markNoticesSeen('ada', {}, { queue: own }), 1);
    assert.deepEqual(await unseenNoticesOf('ada', { queue: own }), []);
    assert.deepEqual(await unseenNoticesOf('bob', { queue: own }), []);
  });

  it(`are at most ${MAX_UNSEEN_NOTICES} per user`, async () => {
    const own = await ownQueue('ihub-notices-limit-');
    for (let i = 0; i < MAX_UNSEEN_NOTICES; i += 1) {
      assert.equal((await notify({}, { queue: own })).notified, true);
    }
    const over = await notify({}, { queue: own });
    assert.equal(over.code, 'FOLLOWUP_LIMIT_REACHED');
    await markNoticesSeen('ada', {}, { queue: own });
    assert.equal((await notify({}, { queue: own })).notified, true);
  });
});

describe('notices from before the bell', () => {
  const ON = { notifications: true };
  const center = () => {
    const records = new Map();
    let mutes = {};
    return {
      records,
      mute: value => (mutes = value),
      notificationDeps: {
        features: ON,
        store: {
          getState: async () => ({ mutes }),
          create: async fields => {
            if (records.has(fields.dedupeKey)) return { created: false, reason: 'duplicate' };
            records.set(fields.dedupeKey, fields);
            return { created: true, id: fields.dedupeKey };
          }
        }
      }
    };
  };

  it('are filed once, on the first look', async () => {
    const own = await ownQueue('ihub-notices-waiting-');
    const run = wokenRun();
    // Sent while the bell was off: only the queue has it.
    const sent = await notify(
      { run, message: 'The price dropped.' },
      { queue: own, notificationDeps: { features: { notifications: false } } }
    );
    const { records, notificationDeps } = center();
    const filedOwners = new Set();
    await fileWaitingNotices('ada', { queue: own, notificationDeps, filedOwners });
    const [record] = [...records.values()];
    assert.equal(records.size, 1);
    assert.equal(record.modelText, 'The price dropped.');
    assert.equal(record.params.noticeId, sent.id);
    assert.equal(record.dedupeKey, `notice:${run.runId}`);
    // Another process looks too: still one notification.
    await fileWaitingNotices('ada', { queue: own, notificationDeps, filedOwners: new Set() });
    assert.equal(records.size, 1);
    // It still counts as unseen until the person reads the notification.
    assert.equal((await unseenNoticesOf('ada', { queue: own })).length, 1);
  });

  it('of a muted chat do not use up the allowance', async () => {
    const own = await ownQueue('ihub-notices-muted-');
    const { records, mute, notificationDeps } = center();
    const stored = chat();
    mute({ [`chat:${stored.id}`]: 'never' });
    assert.equal(
      (await notify({ chatId: stored.id }, { queue: own, notificationDeps })).notified,
      true
    );
    assert.equal(records.size, 0);
    assert.deepEqual(await unseenNoticesOf('ada', { queue: own }), []);
  });
});
