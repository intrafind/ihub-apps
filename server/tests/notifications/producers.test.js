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
import { markSourceSeen } from '../../services/notifications/notify.js';
import {
  AWAY_TURN_MS,
  newUnseenRuns,
  notifyChatTurnEnded,
  notifyNewTaskRuns,
  notifyNotice,
  notifyProjectDefaultAppChanged,
  notifyProjectDocumentsChanged,
  notifyProjectMembersAdded,
  notifyRoutingReviewDecided,
  notifyRoutingReviewRequested,
  notifyShareReceived,
  projectAudience,
  notifyTaskRunEnded,
  notifyWorkflowEnded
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
    assert.deepEqual(first.params, { taskName: 'Weekly report', taskId: 'st-1', chatId: 'c1' });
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

describe('chat turns', () => {
  const turn = fields => ({
    ownerId: 'ada',
    chatId: 'c9',
    appId: 'chat',
    runId: `run-${Math.random().toString(36).slice(2)}`,
    origin: 'person',
    status: 'completed',
    durationMs: 45_000,
    watched: false,
    ...fields
  });

  it('tells a person of an answer that came while the chat was closed', async () => {
    const res = await recordOf(await notifyChatTurnEnded(turn({ chatTitle: 'Q3 numbers' }), deps));
    assert.equal(res.kind, 'chat.answered');
    assert.deepEqual(res.params, { chatTitle: 'Q3 numbers' });
    assert.equal(res.fallback, '"Q3 numbers" has an answer');
    assert.equal(res.link, '/apps/chat/c/c9');
    assert.equal(res.groupKey, 'chat:c9');
  });

  it('leaves out a watched, short, stopped or paused turn', async () => {
    for (const fields of [
      { watched: true },
      { durationMs: AWAY_TURN_MS - 1 },
      { status: 'aborted' },
      { status: 'paused' },
      { origin: 'schedule' }
    ]) {
      const res = await notifyChatTurnEnded(turn(fields), deps);
      assert.equal(res.created, false, JSON.stringify(fields));
    }
    assert.equal((await store.list('ada')).items.length, 0);
  });

  it('tells of a follow-up turn whatever its length', async () => {
    const res = await recordOf(
      await notifyChatTurnEnded(turn({ origin: 'followup', durationMs: 2000 }), deps)
    );
    assert.equal(res.kind, 'followup.woke');
    assert.equal(res.fallback, 'A follow-up answered in your chat');
  });
});

describe('workflow runs', () => {
  it('tells the owner of a run nobody watched, and links to the run', async () => {
    const res = await recordOf(
      await notifyWorkflowEnded(
        { ownerId: 'ada', executionId: 'wf-exec-1', workflowName: 'Onboarding', failed: true },
        deps
      )
    );
    assert.equal(res.kind, 'workflow.failed');
    assert.equal(res.fallback, '"Onboarding" failed');
    assert.equal(res.link, '/workflows/runs/wf-exec-1');
    assert.deepEqual(res.source, { type: 'workflow-run', id: 'wf-exec-1' });
  });

  it('names a localized workflow, and tells each end of a restarted run', async () => {
    const base = {
      ownerId: 'ada',
      executionId: 'wf-exec-9',
      workflowName: { en: 'Approval', de: 'Freigabe' }
    };
    const first = await recordOf(
      await notifyWorkflowEnded(
        { ...base, failed: true, completedAt: '2026-12-19T08:00:00Z' },
        deps
      )
    );
    assert.equal(first.fallback, '"Approval" failed');
    const again = await notifyWorkflowEnded(
      { ...base, failed: false, completedAt: '2026-12-19T09:00:00Z' },
      deps
    );
    assert.equal(again.created, true);
    const retry = await notifyWorkflowEnded(
      { ...base, failed: false, completedAt: '2026-12-19T09:00:00Z' },
      deps
    );
    assert.equal(retry.created, false);
  });

  it('leaves out a watched run, one from a chat and one without an owner', async () => {
    const base = { ownerId: 'ada', executionId: 'wf-exec-2', failed: false };
    for (const params of [
      { ...base, watched: true },
      { ...base, fromChat: true },
      { ...base, ownerId: null }
    ]) {
      assert.equal((await notifyWorkflowEnded(params, deps)).created, false);
    }
  });

  it('leaves out a run whose own page streams it', async () => {
    const { actionTracker } = await import('../../actionTracker.js');
    const stop = actionTracker.watchRun('wf-exec-3');
    try {
      const params = { ownerId: 'ada', executionId: 'wf-exec-3', failed: false };
      assert.equal((await notifyWorkflowEnded(params, deps)).created, false);
    } finally {
      stop();
    }
  });
});

describe('shares', () => {
  it('tells each named recipient but the sharer, with the name only when shown', async () => {
    const share = {
      id: 'sh-1',
      mode: 'users',
      ownerId: 'bob',
      recipients: ['ada', 'bob', 'ada'],
      title: 'Budget',
      ownerName: 'Bob',
      showOwnerName: false
    };
    const results = await notifyShareReceived(share, deps);
    assert.equal(results.length, 1);
    const res = await recordOf(results[0]);
    assert.equal(res.kind, 'share.received');
    assert.deepEqual(res.params, { title: 'Budget' });
    assert.equal(res.fallback, '"Budget" was shared with you');
    assert.equal(res.link, '/share/sh-1');
    assert.equal((await store.list('bob')).items.length, 0);

    const named = await notifyShareReceived({ ...share, id: 'sh-2', showOwnerName: true }, deps);
    const withName = await recordOf(named[0]);
    assert.deepEqual(withName.params, { title: 'Budget', sharer: 'Bob' });
  });

  it('leaves out the sharer by user id when the chat owner is a pseudonym', async () => {
    const share = { id: 'sh-4', mode: 'users', ownerId: 'p-7f3a', recipients: ['cy', 'dan'] };
    const results = await notifyShareReceived(share, deps, { actorId: 'dan' });
    assert.equal(results.length, 1);
    assert.equal(results[0].created, true);
    assert.equal((await store.list('cy')).items.length, 1);
    assert.equal((await store.list('dan')).items.length, 0);
  });

  it('leaves out a public or signed-in share', async () => {
    assert.deepEqual(await notifyShareReceived({ id: 'sh-3', mode: 'public' }, deps), []);
  });
});

describe('projects', () => {
  const project = {
    id: 'up-1',
    name: 'Tender 2027',
    owner: { id: 'ada', name: 'Ada' },
    members: [
      { type: 'user', id: 'bob', role: 'editor' },
      { type: 'user', id: 'cy', role: 'user' },
      { type: 'group', id: 'sales', role: 'user' },
      { type: 'everyone', role: 'user' }
    ],
    updatedAt: '2026-12-19T10:00:00.000Z'
  };

  it('tells the owner and named members but the actor, once a day', async () => {
    assert.deepEqual(projectAudience(project, 'bob').sort(), ['ada', 'cy']);
    const now = Date.parse('2026-12-19T10:00:00.000Z');
    await notifyProjectDocumentsChanged(project, { id: 'bob' }, { now }, deps);
    await notifyProjectDocumentsChanged(project, { id: 'bob' }, { now: now + 3600_000 }, deps);
    const { items } = await store.list('ada');
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, 'project.documents_changed');
    assert.equal(items[0].link, '/projects/up-1');
    assert.equal((await store.list('cy')).items.length, 1);
    assert.equal((await store.list('bob')).items.length, 0);
    await notifyProjectDocumentsChanged(project, { id: 'bob' }, { now: now + 86_400_000 }, deps);
    assert.equal((await store.list('ada')).items.length, 2);
  });

  it('tells of a new default app', async () => {
    await notifyProjectDefaultAppChanged(project, { id: 'ada' }, deps);
    const { items } = await store.list('bob');
    assert.equal(items[0].kind, 'project.default_app_changed');
    assert.equal(items[0].fallback, 'The default app of "Tender 2027" changed');
  });

  it('tells people added to a project, not groups and not the actor', async () => {
    await notifyProjectMembersAdded(
      project,
      ['user:bob', 'group:sales', 'everyone', 'user:ada'],
      { id: 'ada' },
      {},
      deps
    );
    const { items } = await store.list('bob');
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, 'project.added');
    assert.equal((await store.list('ada')).items.length, 0);
  });

  it('words a role change as a change, not as new access', async () => {
    await notifyProjectMembersAdded(
      { ...project, updatedAt: '2026-12-19T10:00:00Z' },
      [],
      { id: 'ada' },
      { changedKeys: ['user:carl'] },
      deps
    );
    const { items } = await store.list('carl');
    assert.equal(items.length, 1);
    assert.equal(items[0].textKey, 'notifications.project.roleChanged');
    assert.equal(items[0].fallback, 'Your access to "Tender 2027" changed');
  });
});

describe('approval requests of model routing', () => {
  const REVIEW = {
    id: 'rrev_00000000000000000000000000000001',
    chatId: 'c7',
    appId: 'chat',
    modelId: 'gpt-x',
    status: 'approved',
    requester: { id: 'ada', name: 'Ada' },
    decidedAt: '2026-12-22T10:00:00.000Z'
  };

  it('tells reviewers of a new request, never the requester, with a link to it', async () => {
    const open = {
      ...REVIEW,
      status: 'open',
      decidedAt: null,
      createdAt: '2026-12-22T09:00:00.000Z'
    };
    const results = await notifyRoutingReviewRequested(
      open,
      ['ada', 'lena', 'lena'],
      { modelName: { en: 'GPT X' } },
      deps
    );
    assert.equal(results.length, 1, 'once per reviewer, and not the person who asked');
    assert.equal(results[0].created, true);
    const record = await store.findById('lena', results[0].id);
    assert.equal(record.kind, 'review.requested');
    assert.equal(record.textKey, 'notifications.review.requested');
    assert.deepEqual(record.params, { modelName: 'GPT X' });
    assert.equal(record.link, `/admin/routing-reviews/${REVIEW.id}`);
    assert.deepEqual(record.source, { type: 'routing-review', id: REVIEW.id });
    // Who asked and why stay in the audited request.
    assert.doesNotMatch(JSON.stringify(record), /Ada|reason/);
    assert.deepEqual(await notifyRoutingReviewRequested(REVIEW, ['lena'], {}, deps), []);
  });

  it('tells the requester an approval, with the model name and the chat link', async () => {
    const result = await notifyRoutingReviewDecided(
      REVIEW,
      { modelName: { en: 'GPT X', de: 'GPT X (de)' } },
      deps
    );
    const record = await recordOf(result);
    assert.equal(record.kind, 'review.approved');
    assert.equal(record.textKey, 'notifications.review.approved');
    assert.deepEqual(record.params, { modelName: 'GPT X' });
    assert.equal(record.link, '/apps/chat/c/c7');
    assert.deepEqual(record.source, { type: 'chat', id: 'c7' });
    assert.equal(record.fallback, 'GPT X was approved for your chat');
    // Neither the admin, the note nor the shared chat goes into it.
    assert.doesNotMatch(JSON.stringify(record), /Ada|note|rejectReason/);
  });

  it('tells a rejection, once per decision, by the model id without a name', async () => {
    const rejected = { ...REVIEW, status: 'rejected', rejectReason: 'other' };
    const record = await recordOf(await notifyRoutingReviewDecided(rejected, {}, deps));
    assert.equal(record.kind, 'review.rejected');
    assert.equal(record.fallback, 'gpt-x was not approved for your chat');
    const germanOnly = await notifyRoutingReviewDecided(
      { ...rejected, decidedAt: '2026-12-22T11:00:00.000Z' },
      { modelName: { de: 'Nur Deutsch' } },
      deps
    );
    assert.deepEqual((await recordOf(germanOnly)).params, { modelName: 'gpt-x' });
    const again = await notifyRoutingReviewDecided(rejected, {}, deps);
    assert.equal(again.created, false);
  });

  it('says nothing about an open or withdrawn request', async () => {
    for (const status of ['open', 'withdrawn']) {
      const result = await notifyRoutingReviewDecided({ ...REVIEW, status }, {}, deps);
      assert.deepEqual(result, { created: false, reason: 'ignored' });
    }
  });

  it('is read when the person opens the chat', async () => {
    await notifyRoutingReviewDecided(REVIEW, {}, deps);
    assert.equal(await markSourceSeen('ada', { type: 'chat', id: 'c7' }, deps), 1);
  });
});

describe('a pseudonymized owner', () => {
  it('tells the task owner by their user id, not the principal of their chats', async () => {
    const task = { ...TASK, ownerId: 'h-7f3a', owner: { userId: 'ada' } };
    await recordOf(await notifyTaskRunEnded(task, { id: 'r9', status: 'succeeded' }, deps));
    assert.equal((await store.list('h-7f3a')).items.length, 0);
  });
});

describe('opening what a notification is about', () => {
  it('marks the unread notifications of that source read', async () => {
    await notifyChatTurnEnded(
      {
        ownerId: 'ada',
        chatId: 'c1',
        runId: 'run-a',
        origin: 'person',
        status: 'completed',
        durationMs: 60_000,
        watched: false
      },
      deps
    );
    await notifyShareReceived(
      { id: 'sh-9', mode: 'users', ownerId: 'bob', recipients: ['ada'], title: 'X' },
      deps
    );
    assert.equal(await markSourceSeen('ada', { type: 'chat', id: 'c1' }, deps), 1);
    assert.equal(await markSourceSeen('ada', { type: 'chat', id: 'c1' }, deps), 0);
    const state = await store.getState('ada');
    const read = (await store.list('ada')).items.map(item => NotificationStore.isRead(item, state));
    assert.deepEqual(read.sort(), [false, true]);
    assert.equal(
      await markSourceSeen(
        'ada',
        { type: 'chat', id: 'c1' },
        { ...deps, features: { notifications: false } }
      ),
      0
    );
  });
});
