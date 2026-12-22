// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The notification repositories: which one the settings choose, how an iHub
 * record becomes an iFinder Notification Center document and back, and the
 * notification API over the OpenSearch repository.
 *
 * The API cases need an OpenSearch; they run when
 * `NOTIFICATIONS_OPENSEARCH_TEST_URL` is set (e.g. http://localhost:9200) and
 * are skipped otherwise. They use their own indexes, created with the copy of
 * iFinder's mapping, and delete them afterwards. The check against iFinder's
 * own library is `scripts/notifications-opensearch/check.mjs`.
 *
 * Run: NOTIFICATIONS_OPENSEARCH_TEST_URL=http://localhost:9200 node --test server/tests/notifications/openSearchRepository.test.js
 */
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import configCache from '../../configCache.js';
import errorHandler from '../../middleware/errorHandler.js';
import registerNotificationRoutes from '../../routes/notifications.js';
import {
  NotificationStore,
  getNotificationStore,
  setNotificationStore
} from '../../services/notifications/NotificationStore.js';
import { AnnouncementStore } from '../../services/notifications/AnnouncementStore.js';
import { buildNotificationFields, notify } from '../../services/notifications/notify.js';
import {
  createNotificationRepository,
  notificationStorageConfig,
  notificationStorageSignature
} from '../../services/notifications/repositories/index.js';
import { createOpenSearchClient } from '../../services/notifications/repositories/openSearchClient.js';
import { OpenSearchNotificationRepository } from '../../services/notifications/repositories/OpenSearchNotificationRepository.js';
import {
  IFINDER_NOTIFICATIONS_MAPPING,
  IFINDER_STATES_MAPPING,
  fromIFinderDocument,
  notificationIdOf,
  statesFromDocument,
  statesToDocument,
  titlesOf,
  toIFinderDocument
} from '../../services/notifications/repositories/ifinderDocuments.js';
import { scratchDocuments } from '../helpers/testStorage.js';

const record = {
  ownerId: 'ada',
  kind: 'run.finished',
  textKey: 'notifications.taskRun.finished',
  params: { taskName: 'Weekly report' },
  fallback: '"Weekly report" finished',
  link: '/tasks/t1',
  source: { type: 'task', id: 't1' },
  groupKey: null,
  dedupeKey: 'run.finished:r1',
  v: 1,
  id: notificationIdOf('ada', 'run.finished:r1'),
  createdAt: '2026-12-19T09:00:00.000Z',
  expiresAt: '2027-01-18T09:00:00.000Z'
};

describe('choosing the repository', () => {
  it('keeps notifications locally by default', () => {
    const local = new NotificationStore();
    const config = notificationStorageConfig({}, {});
    assert.equal(config.type, 'local');
    assert.equal(createNotificationRepository(config, { local }), local);
  });

  it('takes the shared connection and the indexes from platform.json, the environment over them', () => {
    const platform = {
      opensearch: { url: 'https://os:9200', username: 'ihub', password: 'pw' },
      notifications: {
        storage: { type: 'opensearch', opensearch: { notificationsIndex: 'ihub-notifications' } }
      }
    };
    const config = notificationStorageConfig(platform, {
      IHUB_OPENSEARCH_URL: 'https://other:9200'
    });
    assert.deepEqual(config, {
      type: 'opensearch',
      opensearch: {
        url: 'https://other:9200',
        username: 'ihub',
        password: 'pw',
        notificationsIndex: 'ihub-notifications'
      }
    });
    const repository = createNotificationRepository(config, { local: new NotificationStore() });
    assert.ok(repository instanceof OpenSearchNotificationRepository);
  });

  it('keeps notifications locally when OpenSearch has no URL', () => {
    const local = new NotificationStore();
    const config = notificationStorageConfig(
      { notifications: { storage: { type: 'opensearch' } } },
      {}
    );
    assert.equal(createNotificationRepository(config, { local }), local);
  });

  it('changes the signature when a setting changes, without holding the secret', () => {
    const base = { type: 'opensearch', opensearch: { url: 'https://os:9200', password: 'pw' } };
    const signature = notificationStorageSignature(base);
    assert.equal(notificationStorageSignature(structuredClone(base)), signature);
    assert.notEqual(
      notificationStorageSignature({
        ...base,
        opensearch: { ...base.opensearch, password: 'new' }
      }),
      signature
    );
    assert.equal(signature.includes('pw'), false);
    assert.equal(notificationStorageSignature({ type: 'local', opensearch: {} }), 'local');
  });

  it('rebuilds the process-wide store when the storage settings change, without a restart', t => {
    let platform = {};
    t.mock.method(configCache, 'getPlatform', () => platform);
    setNotificationStore(null);
    try {
      const first = getNotificationStore();
      assert.ok(first instanceof NotificationStore);
      assert.equal(getNotificationStore(), first);
      platform = {
        opensearch: { url: 'https://os:9200' },
        notifications: { storage: { type: 'opensearch' } }
      };
      assert.ok(getNotificationStore() instanceof OpenSearchNotificationRepository);
      platform = {};
      assert.ok(getNotificationStore() instanceof NotificationStore);
    } finally {
      setNotificationStore(null);
    }
  });

  it('falls back to local storage for the iFinder API, which cannot publish yet', () => {
    const local = new NotificationStore();
    assert.equal(createNotificationRepository({ type: 'ifinder' }, { local }), local);
  });
});

describe('iFinder documents', () => {
  it('derives one UUID-shaped id per person and event', () => {
    assert.match(record.id, /^[0-9a-f-]{36}$/);
    assert.equal(notificationIdOf('ada', 'run.finished:r1'), record.id);
    assert.notEqual(notificationIdOf('bob', 'run.finished:r1'), record.id);
    assert.notEqual(notificationIdOf('ada', 'run.finished:r2'), record.id);
  });

  it('writes the fields iFinder reads, and keeps the rest under data.ihub', () => {
    const doc = toIFinderDocument(record);
    assert.equal(doc.scope, 'TARGETED');
    assert.equal(doc.type, 'IHUB_RUN_FINISHED');
    assert.equal(doc.context, 'ihub:task:t1');
    assert.deepEqual(doc.recipientUserIds, ['ada']);
    assert.equal(doc.activeFrom, doc.createdAt);
    assert.deepEqual(
      Object.keys(doc).sort(),
      Object.keys(IFINDER_NOTIFICATIONS_MAPPING.properties).sort()
    );
    assert.equal(doc.data.ihub.textKey, record.textKey);
    const back = fromIFinderDocument(doc, 'ada');
    for (const field of [
      'id',
      'kind',
      'textKey',
      'params',
      'fallback',
      'link',
      'source',
      'createdAt'
    ]) {
      assert.deepEqual(back[field], record[field], field);
    }
  });

  it('renders the title in English and German, since iFinder cannot translate iHub keys', () => {
    const titles = titlesOf(record);
    assert.match(titles.en, /Weekly report/);
    assert.match(titles.de, /Weekly report.*ist fertig/);
    assert.deepEqual(titlesOf({ ...record, textKey: 'notifications.nope' }), {
      en: record.fallback
    });
  });

  it("reads none of iFinder's own notifications, nor anyone else's", () => {
    const doc = toIFinderDocument(record);
    assert.equal(fromIFinderDocument({ ...doc, type: 'ADMIN_ANNOUNCEMENT' }, 'ada'), null);
    assert.equal(fromIFinderDocument({ ...doc, data: null }, 'ada'), null);
    assert.equal(fromIFinderDocument(doc, 'bob'), null);
  });

  it('writes the state document as iFinder does: id lists plus unindexed times', () => {
    const states = new Map([
      ['a', { readAt: '2026-12-19T09:00:00.000Z', dismissedAt: null }],
      ['b', { readAt: null, dismissedAt: '2026-12-19T09:01:00.000Z' }]
    ]);
    const doc = statesToDocument('ada', states);
    assert.deepEqual(doc.read, ['a']);
    assert.deepEqual(doc.dismissed, ['b']);
    assert.deepEqual(
      Object.keys(doc).sort(),
      Object.keys(IFINDER_STATES_MAPPING.properties).sort()
    );
    assert.deepEqual(statesFromDocument(doc), states);
  });
});

const url = process.env.NOTIFICATIONS_OPENSEARCH_TEST_URL;

describe(
  'the notification API over OpenSearch',
  { skip: !url && 'NOTIFICATIONS_OPENSEARCH_TEST_URL is not set' },
  () => {
    const suffix = randomUUID().slice(0, 8);
    const notificationsIndex = `ihub-test-notifications-${suffix}`;
    const statesIndex = `ihub-test-notification-states-${suffix}`;
    let client;
    let scratch;
    let store;
    let app;
    let clock = Date.parse('2026-12-19T09:00:00.000Z');
    let n = 0;
    const features = { notifications: true };

    const as = who => ({
      get: path => request(app).get(path).set('x-test-user', who),
      post: path => request(app).post(path).set('x-test-user', who),
      delete: path => request(app).delete(path).set('x-test-user', who)
    });

    async function add(ownerId = 'ada') {
      clock += 1000;
      n += 1;
      return notify(
        {
          ownerId,
          kind: 'run.finished',
          textKey: 'notifications.taskRun.finished',
          params: { taskName: `Task ${n}` },
          fallback: `Task ${n} finished`,
          source: { type: 'task', id: `t${n}` },
          dedupeKey: `run.finished:${suffix}-${n}`
        },
        { store, features }
      );
    }

    before(async () => {
      client = createOpenSearchClient({
        url,
        fetch: (target, { timeout: _timeout, dependency: _dependency, ...options }) =>
          fetch(target, options)
      });
      for (const [index, mappings] of [
        [notificationsIndex, IFINDER_NOTIFICATIONS_MAPPING],
        [statesIndex, IFINDER_STATES_MAPPING]
      ]) {
        await client.request('PUT', `/${index}`, {
          body: { settings: { number_of_shards: 1, number_of_replicas: 0 }, mappings }
        });
      }
      scratch = await scratchDocuments({ prefix: 'ihub-notifications-opensearch-' });
      configCache.setCacheEntry('config/platform.json', {
        anonymousAuth: { enabled: false },
        auth: { mode: 'local' }
      });
      configCache.setCacheEntry('config/features.json', features);
      app = express();
      app.use(express.json());
      app.use((req, res, next) => {
        const who = req.headers['x-test-user'] || 'anonymous';
        req.user = { id: who, groups: ['users'] };
        next();
      });
      registerNotificationRoutes(app, {
        get store() {
          return store;
        },
        get announcements() {
          return new AnnouncementStore({ documents: scratch.documents, now: () => clock });
        },
        ifinder: { list: async () => [], mark: async () => {} },
        now: () => clock,
        markNoticesSeen: async (ownerId, { ids }) => ids.length
      });
      app.use(errorHandler);
    });

    after(async () => {
      for (const index of [notificationsIndex, statesIndex]) {
        await client?.request('DELETE', `/${index}`, { accept: [200, 404] }).catch(() => {});
      }
      await scratch?.stop?.();
    });

    beforeEach(async () => {
      await scratch.reset();
      for (const index of [notificationsIndex, statesIndex]) {
        await client.request('POST', `/${index}/_delete_by_query`, {
          query: { refresh: 'true', conflicts: 'proceed' },
          body: { query: { match_all: {} } }
        });
      }
      store = new OpenSearchNotificationRepository({
        client,
        local: new NotificationStore({ documents: scratch.documents, now: () => clock }),
        notificationsIndex,
        statesIndex,
        now: () => clock
      });
    });

    it('lists newest first, pages with a cursor, and stores an event once', async () => {
      const first = await add();
      await add();
      const newest = await add();
      assert.equal(first.created, true);
      const page1 = await as('ada').get('/api/notifications?limit=2');
      assert.equal(page1.status, 200);
      assert.deepEqual(
        page1.body.items.map(item => item.id),
        [newest.id, page1.body.items[1].id]
      );
      const page2 = await as('ada').get(
        `/api/notifications?limit=2&cursor=${page1.body.nextCursor}`
      );
      assert.deepEqual(
        page2.body.items.map(item => item.id),
        [first.id]
      );
      assert.equal(page2.body.nextCursor, null);
      n -= 1;
      const again = await add();
      assert.deepEqual(again, { created: false, reason: 'duplicate' });
      assert.equal((await as('bob').get('/api/notifications')).body.items.length, 0);
    });

    it('marks read by id and all up to a time, and unread again', async () => {
      const a = await add();
      const b = await add();
      await as('ada')
        .post('/api/notifications/_mark-read')
        .send({ ids: [a.id] })
        .expect(204);
      let summary = await as('ada').get('/api/notifications/_summary');
      assert.equal(summary.body.unread, 1);
      assert.equal(summary.body.latestId, b.id);
      await as('ada')
        .post('/api/notifications/_mark-read')
        .send({ upTo: new Date(clock).toISOString() })
        .expect(204);
      summary = await as('ada').get('/api/notifications/_summary');
      assert.equal(summary.body.unread, 0);
      await as('ada').post(`/api/notifications/${a.id}/_mark-unread`).expect(204);
      const list = await as('ada').get('/api/notifications?state=unread');
      assert.deepEqual(
        list.body.items.map(item => item.id),
        [a.id]
      );
    });

    it('removes one, which deletes it as its only recipient dismissed it', async () => {
      const a = await add();
      await as('bob').delete(`/api/notifications/${a.id}`).expect(404);
      await as('ada').delete(`/api/notifications/${a.id}`).expect(204);
      assert.equal((await as('ada').get('/api/notifications')).body.items.length, 0);
      assert.equal(await store.getNotification(a.id), null);
    });

    it('keeps mutes locally and honours them', async () => {
      await request(app)
        .put('/api/notification-mutes/task/t99')
        .set('x-test-user', 'ada')
        .send({ mode: 'never' })
        .expect(204);
      const mutes = await as('ada').get('/api/notification-mutes');
      assert.deepEqual(mutes.body.items, [{ sourceType: 'task', sourceId: 't99', mode: 'never' }]);
      n = 98;
      const muted = await add();
      assert.deepEqual(muted, { created: false, reason: 'muted' });
      const remote = await store.getRemoteState('ada');
      assert.equal(remote.version, null, 'a mute writes no iFinder state');
    });

    it('refuses a cursor it did not write with 400', async () => {
      const response = await as('ada').get('/api/notifications?cursor=garbage');
      assert.equal(response.status, 400);
      assert.equal(response.body.code, 'VALIDATION_FAILED');
    });

    it('keeps both of two announcement marks written at the same time', async () => {
      const mark = id => state => ({
        ...state,
        announcements: { ...state.announcements, [id]: 'read' }
      });
      await Promise.all([
        store.updateState('ada', mark('a1')),
        store.updateState('ada', mark('a2'))
      ]);
      const state = await store.getState('ada');
      assert.deepEqual(Object.keys(state.announcements).sort(), ['a1', 'a2']);
    });

    it("forgets a person's iHub marks and keeps their marks on iFinder's own notifications", async () => {
      const ihub = await add();
      await as('ada')
        .post('/api/notifications/_mark-read')
        .send({ ids: [ihub.id] });
      const ifinderId = randomUUID();
      const { body } = await client.request('GET', `/${statesIndex}/_doc/ada`);
      const states = statesFromDocument(body._source);
      states.set(ifinderId, { readAt: '2026-12-01T00:00:00.000Z', dismissedAt: null });
      await client.request('PUT', `/${statesIndex}/_doc/ada`, {
        query: { refresh: 'true' },
        body: statesToDocument('ada', states)
      });

      await store.forgetOwner('ada');
      const after = await client.request('GET', `/${statesIndex}/_doc/ada`, { accept: [200, 404] });
      assert.equal(after.status, 200);
      assert.deepEqual([...statesFromDocument(after.body._source).keys()], [ifinderId]);
    });

    it('releases the notices it trims or sweeps, as the local store does', async () => {
      const released = [];
      const notices = new OpenSearchNotificationRepository({
        client,
        local: new NotificationStore({ documents: scratch.documents, now: () => clock }),
        notificationsIndex,
        statesIndex,
        maxPerOwner: 1,
        now: () => clock,
        noticeDeps: {
          markNoticesSeen: async (ownerId, { ids }) => {
            released.push(...ids.map(id => `${ownerId}:${id}`));
            return ids.length;
          }
        }
      });
      const notice = n =>
        buildNotificationFields({
          ownerId: 'ada',
          kind: 'notice',
          textKey: 'notifications.notice',
          params: { noticeId: `notice-${n}` },
          fallback: `Notice ${n}`,
          source: { type: 'task', id: 't1' },
          dedupeKey: `notice:${n}`
        });
      clock += 1000;
      await notices.create(notice(1));
      clock += 1000;
      await notices.create(notice(2));
      assert.deepEqual(released, ['ada:notice-1'], 'the trimmed notice is released');
      clock += 31 * 24 * 60 * 60 * 1000;
      const swept = await notices.sweepExpired();
      assert.equal(swept.deleted, 1);
      assert.deepEqual(released, ['ada:notice-1', 'ada:notice-2']);
    });
  }
);
