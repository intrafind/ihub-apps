// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The notification center's API (`server/routes/notifications.js`) over the
 * real store: the list and its unread filter, the summary, marking read by id
 * and "all up to", marking unread again (also under "all up to"), removing,
 * mutes, and who may call it (feature off, anonymous, another person's id).
 *
 * Run: node --test server/tests/notifications/notificationRoutes.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import configCache from '../../configCache.js';
import errorHandler from '../../middleware/errorHandler.js';
import registerNotificationRoutes from '../../routes/notifications.js';
import { NotificationStore } from '../../services/notifications/NotificationStore.js';
import { AnnouncementStore } from '../../services/notifications/AnnouncementStore.js';
import { scratchDocuments } from '../helpers/testStorage.js';

let clock = Date.parse('2026-12-19T09:00:00.000Z');
let n = 0;
let scratch;
let store;
let app;
let released = [];
/** Called on each release; a test that waits for releases sets it. */
let onRelease = () => {};

function add(ownerId = 'ada', fields = {}) {
  clock += 1000;
  n += 1;
  return store.create({
    ownerId,
    kind: 'run.finished',
    textKey: 'notifications.runFinished',
    params: { taskId: `task-${n}` },
    fallback: 'Your scheduled task finished',
    link: `/scheduled/task-${n}`,
    source: { type: 'task', id: `task-${n}` },
    dedupeKey: `run.finished:run-${n}`,
    ...fields
  });
}

const as = who => ({
  get: url => request(app).get(url).set('x-test-user', who),
  post: url => request(app).post(url).set('x-test-user', who),
  put: url => request(app).put(url).set('x-test-user', who),
  delete: url => request(app).delete(url).set('x-test-user', who)
});

function setFeature(on) {
  configCache.setCacheEntry('config/features.json', { notifications: on });
}

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-notification-routes-' });
  configCache.setCacheEntry('config/platform.json', {
    anonymousAuth: { enabled: false },
    auth: { mode: 'local' }
  });
  app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const who = req.headers['x-test-user'] || 'anonymous';
    req.user = { id: who, groups: who === 'anonymous' ? ['anonymous'] : ['users'] };
    next();
  });
  registerNotificationRoutes(app, {
    get store() {
      return store;
    },
    get announcements() {
      return new AnnouncementStore({ documents: scratch.documents, now: () => clock });
    },
    now: () => clock,
    markNoticesSeen: async (ownerId, { ids }) => {
      released.push({ ownerId, ids });
      onRelease();
      return ids.length;
    }
  });
  app.use(errorHandler);
});

after(async () => {
  await scratch?.stop?.();
});

beforeEach(async () => {
  await scratch.reset();
  store = new NotificationStore({ documents: scratch.documents, now: () => clock });
  released = [];
  onRelease = () => {};
  setFeature(true);
});

describe('who may call it', () => {
  it('answers FEATURE_DISABLED while the feature is off', async () => {
    setFeature(false);
    const res = await as('ada').get('/api/notifications');
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'FEATURE_DISABLED');
  });

  it('refuses an anonymous caller', async () => {
    const res = await as('anonymous').get('/api/notifications');
    assert.ok([401, 403].includes(res.status), `status ${res.status}`);
  });

  it("never shows, reads or removes another person's notification", async () => {
    const { record } = await add('bob');
    assert.equal((await as('ada').get('/api/notifications')).body.items.length, 0);
    const del = await as('ada').delete(`/api/notifications/${record.id}`);
    assert.equal(del.status, 404);
    assert.equal(del.body.code, 'NOTIFICATION_NOT_FOUND');
    const unread = await as('ada').post(`/api/notifications/${record.id}/_mark-unread`);
    assert.equal(unread.status, 404);
    assert.equal((await as('bob').get('/api/notifications')).body.items.length, 1);
  });
});

describe('list and summary', () => {
  it('lists newest first with read state, and pages with a cursor', async () => {
    await add();
    await add();
    const { record: newest } = await add();
    const first = await as('ada').get('/api/notifications?limit=2');
    assert.equal(first.status, 200);
    assert.equal(first.body.items.length, 2);
    assert.equal(first.body.items[0].id, newest.id);
    assert.deepEqual(Object.keys(first.body.items[0]).sort(), [
      'createdAt',
      'groupKey',
      'id',
      'kind',
      'link',
      'params',
      'read',
      'source',
      'text',
      'textKey'
    ]);
    assert.equal(first.body.items[0].read, false);
    assert.ok(first.body.nextCursor);
    const second = await as('ada').get(
      `/api/notifications?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`
    );
    assert.equal(second.body.items.length, 1);
    assert.equal(second.body.nextCursor, null);
  });

  it('filters unread ones and refuses another state', async () => {
    const { record: a } = await add();
    await add();
    await as('ada')
      .post('/api/notifications/_mark-read')
      .send({ ids: [a.id] });
    const res = await as('ada').get('/api/notifications?state=unread');
    assert.equal(res.body.items.length, 1);
    assert.notEqual(res.body.items[0].id, a.id);
    const bad = await as('ada').get('/api/notifications?state=read');
    assert.equal(bad.status, 400);
  });

  it('summarizes the unread count and the newest id', async () => {
    assert.deepEqual((await as('ada').get('/api/notifications/_summary')).body, {
      unread: 0,
      latestId: null
    });
    await add();
    const { record } = await add();
    assert.deepEqual((await as('ada').get('/api/notifications/_summary')).body, {
      unread: 2,
      latestId: record.id
    });
  });
});

describe('read, unread and remove', () => {
  it('marks all up to a time as read, and one of them unread again', async () => {
    const { record: older } = await add();
    const { record: newer } = await add();
    const marked = await as('ada')
      .post('/api/notifications/_mark-read')
      .send({ upTo: new Date(clock).toISOString() });
    assert.equal(marked.status, 204);
    assert.equal((await as('ada').get('/api/notifications/_summary')).body.unread, 0);

    const again = await as('ada').post(`/api/notifications/${older.id}/_mark-unread`);
    assert.equal(again.status, 204);
    const items = (await as('ada').get('/api/notifications')).body.items;
    assert.equal(items.find(item => item.id === older.id).read, false);
    assert.equal(items.find(item => item.id === newer.id).read, true);
  });

  it('past one page of 100, marks one unread and leaves every other read', async () => {
    const records = [];
    for (let i = 0; i < 150; i += 1) records.push((await add('bea')).record);
    await as('bea')
      .post('/api/notifications/_mark-read')
      .send({ upTo: new Date(clock).toISOString() });
    // The oldest is on the second page of the store.
    const oldest = records[0];
    assert.equal(
      (await as('bea').post(`/api/notifications/${oldest.id}/_mark-unread`)).status,
      204
    );
    assert.equal((await as('bea').get('/api/notifications/_summary')).body.unread, 1);

    // A notification that arrives and is marked read afterwards stays read.
    const { record: later } = await add('bea');
    await as('bea')
      .post('/api/notifications/_mark-read')
      .send({ ids: [later.id] });
    assert.equal((await as('bea').get('/api/notifications/_summary')).body.unread, 1);

    // Read by id again, it is no longer an exception.
    await as('bea')
      .post('/api/notifications/_mark-read')
      .send({ ids: [oldest.id] });
    assert.equal((await as('bea').get('/api/notifications/_summary')).body.unread, 0);
  });

  it("claims a notice's queue event when it is read or removed", async () => {
    const bothReleased = new Promise(resolve => {
      onRelease = () => released.length >= 2 && resolve();
    });
    const notice = fields =>
      add('ada', { kind: 'notice', textKey: 'notifications.notice', ...fields });
    const { record: one } = await notice({ params: { noticeId: 'ev-1' }, dedupeKey: 'n:1' });
    const { record: two } = await notice({ params: { noticeId: 'ev-2' }, dedupeKey: 'n:2' });
    await add();
    await as('ada')
      .post('/api/notifications/_mark-read')
      .send({ ids: [one.id] });
    await as('ada').delete(`/api/notifications/${two.id}`);
    // Not awaited by the routes: wait for both releases, at most 5 s.
    await Promise.race([
      bothReleased,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('the notices were not released')), 5000).unref()
      )
    ]);
    assert.deepEqual(released.map(entry => entry.ids).sort(), [['ev-1'], ['ev-2']]);
    assert.ok(released.every(entry => entry.ownerId === 'ada'));
  });

  it('releases a notice under the pseudonym the queue filed it under, and never shows it', async () => {
    const { record } = await add('ada', {
      kind: 'notice',
      textKey: 'notifications.notice',
      params: { noticeId: 'ev-9', queueOwnerId: 'pseudo-ada' },
      dedupeKey: 'n:9'
    });
    const listed = (await as('ada').get('/api/notifications')).body.items;
    const shown = listed.find(item => item.id === record.id);
    assert.equal(shown.params.noticeId, 'ev-9');
    assert.equal(shown.params.queueOwnerId, undefined);
    const releasedOnce = new Promise(resolve => {
      onRelease = resolve;
    });
    await as('ada')
      .post('/api/notifications/_mark-read')
      .send({ ids: [record.id] });
    await releasedOnce;
    assert.deepEqual(released, [{ ownerId: 'pseudo-ada', ids: ['ev-9'] }]);
  });

  it("keeps only the caller's own ids when marking read", async () => {
    const { record: theirs } = await add('bea');
    await as('ada')
      .post('/api/notifications/_mark-read')
      .send({ ids: [theirs.id] });
    assert.deepEqual((await store.getState('ada')).read, []);
    assert.equal((await as('bea').get('/api/notifications/_summary')).body.unread, 1);
  });

  it('marks unread exceptions read for a time before the mark of all', async () => {
    const { record: older } = await add();
    clock += 60_000;
    const before = new Date(clock).toISOString();
    clock += 60_000;
    await add();
    await as('ada')
      .post('/api/notifications/_mark-read')
      .send({ upTo: new Date(clock).toISOString() });
    await as('ada').post(`/api/notifications/${older.id}/_mark-unread`);
    assert.equal((await as('ada').get('/api/notifications/_summary')).body.unread, 1);
    await as('ada').post('/api/notifications/_mark-read').send({ upTo: before });
    assert.equal((await as('ada').get('/api/notifications/_summary')).body.unread, 0);
  });

  it('tells caches not to keep personal answers', async () => {
    for (const url of ['/api/notifications', '/api/notifications/_summary', '/api/announcements']) {
      assert.equal((await as('ada').get(url)).headers['cache-control'], 'private, no-store', url);
    }
  });

  it('refuses a mark-read without ids or a valid time', async () => {
    for (const body of [
      {},
      { ids: ['not-an-id'] },
      { upTo: 'yesterday' },
      { upTo: '2026-12-19' },
      { upTo: '2026-12-19T09:00Z' },
      { upTo: '2026-12-19T24:00:00Z' },
      { upTo: '2026-02-30T09:00:00Z' }
    ]) {
      const res = await as('ada').post('/api/notifications/_mark-read').send(body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
  });

  it('removes one from the list', async () => {
    const { record } = await add();
    await add();
    const res = await as('ada').delete(`/api/notifications/${record.id}`);
    assert.equal(res.status, 204);
    const items = (await as('ada').get('/api/notifications')).body.items;
    assert.equal(items.length, 1);
    assert.ok(items.every(item => item.id !== record.id));
  });
});

describe('mutes', () => {
  it('saves and removes a mute, and refuses a bad mode or source', async () => {
    const put = await as('ada').put('/api/notification-mutes/task/task-9').send({ mode: 'never' });
    assert.equal(put.status, 204);
    assert.equal((await store.getState('ada')).mutes['task:task-9'], 'never');
    const listed = await as('ada').get('/api/notification-mutes');
    assert.deepEqual(listed.body.items, [
      { sourceType: 'task', sourceId: 'task-9', mode: 'never' }
    ]);

    const all = await as('ada').put('/api/notification-mutes/task/task-9').send({ mode: 'all' });
    assert.equal(all.status, 204);
    assert.equal((await store.getState('ada')).mutes['task:task-9'], undefined);

    await as('ada').put('/api/notification-mutes/task/task-9').send({ mode: 'failures' });
    const del = await as('ada').delete('/api/notification-mutes/task/task-9');
    assert.equal(del.status, 204);
    assert.equal((await store.getState('ada')).mutes['task:task-9'], undefined);

    const badMode = await as('ada').put('/api/notification-mutes/task/task-9').send({ mode: 'x' });
    assert.equal(badMode.status, 400);
    const badSource = await as('ada')
      .put('/api/notification-mutes/Task!/x')
      .send({ mode: 'never' });
    assert.equal(badSource.status, 400);
  });
});
