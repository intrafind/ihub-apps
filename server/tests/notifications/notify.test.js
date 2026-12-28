// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The notification center's store and `notify()`: one notification per
 * event, mutes, read state, retention, the cap, and the cleanup of a deleted
 * user.
 *
 * Run: node --test server/tests/notifications/notify.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scratchDocuments } from '../helpers/testStorage.js';
import {
  MAX_PER_OWNER,
  NOTIFICATIONS_NAMESPACE,
  NOTIFICATION_DEDUPE_NAMESPACE,
  NotificationStore,
  ORPHAN_MARKER_MS,
  RETENTION_DAYS,
  dedupeMarkerKey,
  notificationKey
} from '../../services/notifications/NotificationStore.js';
import { buildNotificationFields, notify } from '../../services/notifications/notify.js';
import { NOTIFICATION_KINDS } from '../../../shared/notifications/kinds.js';

const ON = { notifications: true };
const DAY_MS = 24 * 60 * 60 * 1000;

let clock = Date.parse('2026-12-19T09:00:00.000Z');
let ids = 0;
let scratch;
let store;

function finished(fields = {}) {
  return {
    ownerId: 'ada',
    kind: 'run.finished',
    textKey: 'notifications.runFinished',
    params: { taskId: 'task-1' },
    fallback: 'Your scheduled task finished',
    link: '/scheduled/task-1',
    source: { type: 'task', id: 'task-1' },
    groupKey: 'task:task-1:2026-12-19',
    dedupeKey: `run.finished:run-${(ids += 1)}`,
    ...fields
  };
}

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-notifications-' });
});

after(async () => {
  await scratch?.stop?.();
});

beforeEach(async () => {
  await scratch.reset();
  store = new NotificationStore({ documents: scratch.documents, now: () => clock });
});

describe('notify()', () => {
  it('stores a notification and lists it newest first', async () => {
    const first = await notify(finished(), { store, features: ON });
    clock += 1000;
    const second = await notify(finished({ kind: 'run.failed' }), { store, features: ON });
    assert.equal(first.created, true);
    assert.equal(second.created, true);
    const { items } = await store.list('ada');
    assert.deepEqual(
      items.map(item => item.id),
      [second.id, first.id]
    );
    assert.equal(items[0].kind, 'run.failed');
    assert.equal(items[0].link, '/scheduled/task-1');
    assert.equal(
      Date.parse(items[0].expiresAt) - Date.parse(items[0].createdAt),
      RETENTION_DAYS * DAY_MS
    );
  });

  it('writes one notification per event, also when two callers race', async () => {
    const event = finished({ dedupeKey: 'run.finished:run-same' });
    const results = await Promise.all([
      notify(event, { store, features: ON }),
      notify(event, { store, features: ON })
    ]);
    assert.deepEqual(results.map(r => r.created).sort(), [false, true]);
    assert.equal(results.find(r => !r.created).reason, 'duplicate');
    assert.equal((await store.list('ada')).items.length, 1);
  });

  it('takes over a marker left without its record, once it is old enough', async () => {
    const event = finished({ dedupeKey: 'run.finished:run-orphan' });
    // A marker whose record write and rollback both failed.
    await scratch.documents.put(
      NOTIFICATION_DEDUPE_NAMESPACE,
      dedupeMarkerKey('ada', event.dedupeKey),
      {
        v: 1,
        notificationKey: notificationKey('lost', clock),
        createdAt: new Date(clock).toISOString()
      },
      { ownerId: 'ada', etag: null }
    );
    assert.equal((await notify(event, { store, features: ON })).reason, 'duplicate');
    clock += ORPHAN_MARKER_MS + 1000;
    assert.equal((await notify(event, { store, features: ON })).created, true);
    assert.equal((await notify(event, { store, features: ON })).reason, 'duplicate');
    assert.equal((await store.list('ada')).items.length, 1);
  });

  it('drops its record when another creation took its marker over meanwhile', async () => {
    const event = finished({ dedupeKey: 'run.finished:run-stalled' });
    const marker = dedupeMarkerKey('ada', event.dedupeKey);
    // The record write stalls past the takeover age; another creation takes the marker.
    const documents = Object.create(scratch.documents);
    documents.put = async (namespace, key, data, options) => {
      if (namespace === NOTIFICATIONS_NAMESPACE) {
        await scratch.documents.put(
          NOTIFICATION_DEDUPE_NAMESPACE,
          marker,
          { v: 1, notificationKey: notificationKey('other', clock), createdAt: '' },
          { ownerId: 'ada' }
        );
      }
      return scratch.documents.put(namespace, key, data, options);
    };
    const stalled = new NotificationStore({ documents, now: () => clock });
    const result = await notify(event, { store: stalled, features: ON });
    assert.equal(result.reason, 'duplicate');
    assert.equal((await store.list('ada')).items.length, 0);
    const held = await scratch.documents.get(NOTIFICATION_DEDUPE_NAMESPACE, marker);
    assert.equal(held.data.notificationKey, notificationKey('other', clock));
  });

  it('writes nothing while the feature is off', async () => {
    const result = await notify(finished(), { store, features: { notifications: false } });
    assert.deepEqual(result, { created: false, reason: 'disabled' });
    assert.equal((await store.list('ada')).items.length, 0);
  });

  it('refuses a malformed notification without throwing', async () => {
    for (const bad of [
      finished({ kind: 'job.progress' }),
      finished({ ownerId: 'anonymous' }),
      finished({ link: 'https://evil.example/' }),
      finished({ link: '//evil.example/' }),
      finished({ params: { title: { nested: true } } }),
      finished({ dedupeKey: '' })
    ]) {
      assert.deepEqual(await notify(bad, { store, features: ON }), {
        created: false,
        reason: 'invalid'
      });
    }
    assert.equal((await store.list('ada')).items.length, 0);
  });

  it('never fails its caller when storage fails', async () => {
    const broken = {
      getState: async () => ({ mutes: {} }),
      create: async () => {
        throw new Error('disk full');
      }
    };
    assert.deepEqual(await notify(finished(), { store: broken, features: ON }), {
      created: false,
      reason: 'error'
    });
  });

  it('keeps model text plain and capped', () => {
    const fields = buildNotificationFields(
      finished({ kind: 'notice', modelText: `\u0007Price dropped ${'x'.repeat(400)}` })
    );
    assert.equal(fields.modelText.length, 300);
    assert.ok(fields.modelText.startsWith('Price dropped'));
  });

  it('honours a mute of the source', async () => {
    await store.updateState('ada', state => ({
      ...state,
      mutes: { 'task:task-1': 'failures' }
    }));
    assert.equal((await notify(finished(), { store, features: ON })).reason, 'muted');
    assert.equal(
      (await notify(finished({ kind: 'run.failed' }), { store, features: ON })).created,
      true
    );
    await store.updateState('ada', state => ({ ...state, mutes: { 'task:task-1': 'never' } }));
    assert.equal(
      (await notify(finished({ kind: 'run.failed' }), { store, features: ON })).reason,
      'muted'
    );
  });

  it('knows every kind the client renders', () => {
    for (const kind of NOTIFICATION_KINDS) {
      assert.doesNotThrow(() => buildNotificationFields(finished({ kind })));
    }
  });
});

describe('NotificationStore', () => {
  it("lists only the owner's notifications", async () => {
    await notify(finished(), { store, features: ON });
    await notify(finished({ ownerId: 'bob' }), { store, features: ON });
    assert.equal((await store.list('ada')).items.length, 1);
    assert.equal((await store.list('bob')).items[0].ownerId, 'bob');
  });

  it('marks read one by one and all at once', async () => {
    const a = await notify(finished(), { store, features: ON });
    clock += 1000;
    const b = await notify(finished(), { store, features: ON });
    const [recordB, recordA] = (await store.list('ada')).items;
    let state = await store.updateState('ada', s => ({ ...s, read: [...s.read, b.id] }));
    assert.equal(NotificationStore.isRead(recordB, state), true);
    assert.equal(NotificationStore.isRead(recordA, state), false);
    state = await store.updateState('ada', s => ({ ...s, readUpTo: recordA.createdAt }));
    assert.equal(NotificationStore.isRead(recordA, state), true);
    assert.equal(a.created, true);
  });

  it('hides removed and expired notifications', async () => {
    const removed = await notify(finished(), { store, features: ON });
    await notify(finished(), { store, features: ON });
    await store.updateState('ada', s => ({ ...s, removed: [removed.id] }));
    assert.equal((await store.list('ada')).items.length, 1);
    clock += (RETENTION_DAYS + 1) * DAY_MS;
    assert.equal((await store.list('ada')).items.length, 0);
    const swept = await store.sweepExpired();
    assert.equal(swept.deleted, 2);
    const markers = await scratch.documents.list(NOTIFICATION_DEDUPE_NAMESPACE, {});
    assert.equal(markers.items.length, 0);
  });

  it(`keeps at most ${MAX_PER_OWNER} per person, the newest`, async () => {
    for (let i = 0; i < MAX_PER_OWNER + 3; i += 1) {
      clock += 1000;
      await notify(finished(), { store, features: ON });
    }
    const all = await scratch.documents.list(NOTIFICATIONS_NAMESPACE, {
      ownerId: 'ada',
      limit: 1000,
      includeData: false
    });
    assert.equal(all.items.length, MAX_PER_OWNER);
    assert.equal(all.items[0].key, notificationKey(all.items[0].key.slice(10), clock));
  });

  it('releases the queue event of a notice that expires or is trimmed away', async () => {
    const seen = [];
    const releasing = new NotificationStore({
      documents: scratch.documents,
      now: () => clock,
      noticeDeps: { markNoticesSeen: async (ownerId, { ids }) => seen.push(...ids) }
    });
    const notice = n =>
      finished({
        kind: 'notice',
        textKey: 'notifications.notice',
        params: { noticeId: `notice-${n}` }
      });
    for (let i = 0; i < MAX_PER_OWNER + 1; i += 1) {
      clock += 1000;
      await notify(notice(i), { store: releasing, features: ON });
    }
    assert.deepEqual(seen, ['notice-0']);
    // A marker that cannot go does not keep the notice from being released.
    const markerFails = Object.create(scratch.documents);
    markerFails.delete = (namespace, key) =>
      namespace === NOTIFICATION_DEDUPE_NAMESPACE
        ? Promise.reject(new Error('disk'))
        : scratch.documents.delete(namespace, key);
    releasing.injected = markerFails;
    clock += (RETENTION_DAYS + 1) * DAY_MS;
    await releasing.sweepExpired();
    assert.equal(seen.length, MAX_PER_OWNER + 1);
  });

  it('forgets everything of a deleted user and nothing of others', async () => {
    await notify(finished(), { store, features: ON });
    await notify(finished({ ownerId: 'bob' }), { store, features: ON });
    await store.updateState('ada', s => ({ ...s, mutes: { 'task:task-1': 'never' } }));
    const { removed } = await store.forgetOwner('ada');
    assert.equal(removed, 3);
    assert.equal((await store.list('ada')).items.length, 0);
    assert.deepEqual((await store.getState('ada')).mutes, {});
    assert.equal((await store.list('bob')).items.length, 1);
  });

  it('finds one notification by id for its owner only', async () => {
    const { id } = await notify(finished(), { store, features: ON });
    assert.equal((await store.findById('ada', id)).id, id);
    assert.equal(await store.findById('bob', id), null);
  });
});
