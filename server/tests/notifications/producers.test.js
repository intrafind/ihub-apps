// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What scheduled runs and `notify_user` write into the notification center:
 * which run ends count, their text, link and source, one notification per run
 * end, and the notice with the model's text kept apart.
 *
 * Run: node --test server/tests/notifications/producers.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scratchDocuments } from '../helpers/testStorage.js';
import { NotificationStore } from '../../services/notifications/NotificationStore.js';
import {
  newUnseenRuns,
  notifyNewTaskRuns,
  notifyNotice,
  notifyTaskRunEnded
} from '../../services/notifications/producers.js';

const TASK = { id: 'st-1', ownerId: 'ada', name: 'Weekly report', appId: 'chat', unseenRuns: [] };

let scratch;
let store;
let deps;

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-notification-producers-' });
});

after(async () => {
  await scratch?.stop?.();
});

/** The stored record of a notification `notify()` created. */
async function recordOf(result) {
  assert.equal(result.created, true, JSON.stringify(result));
  return store.findById('ada', result.id);
}

beforeEach(async () => {
  await scratch.reset();
  store = new NotificationStore({ documents: scratch.documents });
  deps = { store, features: { notifications: true } };
});

describe('scheduled runs', () => {
  it('finds the runs a write added, by id and status', () => {
    const before = {
      unseenRuns: [
        { id: 'r1', status: 'awaiting_approval' },
        { id: 'r0', status: 'failed' }
      ]
    };
    const after = {
      unseenRuns: [
        { id: 'r2', status: 'succeeded' },
        { id: 'r1', status: 'succeeded' },
        { id: 'r0', status: 'failed' }
      ]
    };
    assert.deepEqual(
      newUnseenRuns(before, after).map(run => run.id),
      ['r2', 'r1']
    );
    assert.deepEqual(newUnseenRuns(null, null), []);
  });

  it('writes a finished run with a link to its chat, once', async () => {
    const run = { id: 'r1', status: 'succeeded', chatId: 'c1' };
    const first = await recordOf(await notifyTaskRunEnded(TASK, run, deps));
    assert.equal(first.kind, 'run.finished');
    assert.equal(first.textKey, 'notifications.taskRun.finished');
    assert.deepEqual(first.params, { taskName: 'Weekly report', taskId: 'st-1' });
    assert.equal(first.fallback, '"Weekly report" finished');
    assert.equal(first.link, '/apps/chat/c/c1');
    assert.deepEqual(first.source, { type: 'task', id: 'st-1' });
    const again = await notifyTaskRunEnded(TASK, run, deps);
    assert.equal(again.created, false);
    assert.equal(again.reason, 'duplicate');
  });

  it('links a failed run without a chat to its task', async () => {
    const res = await recordOf(
      await notifyTaskRunEnded(TASK, { id: 'r2', status: 'failed', chatId: null }, deps)
    );
    assert.equal(res.kind, 'run.failed');
    assert.equal(res.link, '/scheduled/st-1');
  });

  it('leaves out a run that waits for an approval', async () => {
    const res = await notifyTaskRunEnded(TASK, { id: 'r3', status: 'awaiting_approval' }, deps);
    assert.equal(res.created, false);
    assert.equal((await store.list('ada')).items.length, 0);
  });

  it('writes one notification per new unseen run of a task write', async () => {
    const after = {
      ...TASK,
      unseenRuns: [
        { id: 'r5', status: 'failed', chatId: 'c5' },
        { id: 'r4', status: 'succeeded', chatId: 'c4' }
      ]
    };
    await notifyNewTaskRuns({ ...TASK, unseenRuns: [after.unseenRuns[1]] }, after, deps);
    const { items } = await store.list('ada');
    assert.deepEqual(
      items.map(item => item.kind),
      ['run.failed']
    );
  });

  it('writes nothing while the feature is off', async () => {
    const res = await notifyTaskRunEnded(
      TASK,
      { id: 'r6', status: 'succeeded' },
      { store, features: { notifications: false } }
    );
    assert.equal(res.created, false);
    assert.equal(res.reason, 'disabled');
  });
});

describe('notify_user', () => {
  it('keeps the model text apart and links to the chat', async () => {
    const res = await recordOf(
      await notifyNotice(
        { ownerId: 'ada', chatId: 'c7', appId: 'chat', runId: 'run-7', text: 'Price dropped' },
        deps
      )
    );
    assert.equal(res.kind, 'notice');
    assert.equal(res.modelText, 'Price dropped');
    assert.equal(res.fallback, 'A task sent you a message');
    assert.equal(res.link, '/apps/chat/c/c7');
    assert.deepEqual(res.source, { type: 'chat', id: 'c7' });
  });
});
