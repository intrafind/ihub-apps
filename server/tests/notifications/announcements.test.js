// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Announcements: the admin API (create, change, delete, validation, counts
 * from 5 people up), what a reader sees (active, for their groups and the
 * groups they inherit), reading and hiding one, the unread count in the
 * summary, and the sweep of ended ones.
 *
 * Run: node --test server/tests/notifications/announcements.test.js
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import configCache from '../../configCache.js';
import errorHandler from '../../middleware/errorHandler.js';
import registerNotificationRoutes from '../../routes/notifications.js';
import registerAdminAnnouncementRoutes from '../../routes/admin/announcements.js';
import { NotificationStore } from '../../services/notifications/NotificationStore.js';
import {
  AnnouncementStore,
  MIN_COUNT_SHOWN
} from '../../services/notifications/AnnouncementStore.js';
import { scratchDocuments } from '../helpers/testStorage.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-19T09:00:00.000Z');

let clock = NOW;
let scratch;
let store;
let announcements;
let app;

const PEOPLE = {
  admin: { id: 'admin', groups: ['admins'], isAdmin: true },
  ada: { id: 'ada', groups: ['sales'] },
  bob: { id: 'bob', groups: ['users'] }
};

const as = who => {
  const call = method => url => request(app)[method](url).set('x-test-user', who);
  return {
    get: call('get'),
    post: call('post'),
    put: call('put'),
    patch: call('patch'),
    delete: call('delete')
  };
};

const iso = ms => new Date(ms).toISOString();

before(async () => {
  scratch = await scratchDocuments({ prefix: 'ihub-announcements-' });
  configCache.setCacheEntry('config/platform.json', {
    anonymousAuth: { enabled: false },
    auth: { mode: 'local' }
  });
  configCache.setCacheEntry('config/groups.json', {
    groups: {
      admins: { id: 'admins', inherits: ['users'] },
      users: { id: 'users', inherits: ['authenticated'] },
      sales: { id: 'sales', inherits: ['users'] },
      authenticated: { id: 'authenticated' }
    }
  });
  app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const who = req.headers['x-test-user'];
    req.user = PEOPLE[who] ? { ...PEOPLE[who] } : { id: 'anonymous', groups: ['anonymous'] };
    next();
  });
  const deps = {
    get store() {
      return store;
    },
    get announcements() {
      return announcements;
    },
    now: () => clock
  };
  registerNotificationRoutes(app, deps);
  registerAdminAnnouncementRoutes(app, {
    get store() {
      return announcements;
    }
  });
  app.use(errorHandler);
});

after(async () => {
  await scratch?.stop?.();
});

beforeEach(async () => {
  await scratch.reset();
  clock = NOW;
  store = new NotificationStore({ documents: scratch.documents, now: () => clock });
  announcements = new AnnouncementStore({ documents: scratch.documents, now: () => clock });
  configCache.setCacheEntry('config/features.json', { notifications: true });
});

async function create(body) {
  const res = await as('admin')
    .post('/api/admin/announcements')
    .send({ text: { en: 'Hello', de: 'Hallo' }, endsAt: iso(NOW + DAY_MS), ...body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

describe('admin API', () => {
  it('creates an announcement with a Location, active from now for everyone', async () => {
    const res = await as('admin')
      .post('/api/admin/announcements')
      .send({ text: { en: 'Upgrade on Friday' }, endsAt: iso(NOW + DAY_MS) });
    assert.equal(res.status, 201);
    assert.match(res.headers.location, /\/api\/admin\/announcements\/[0-9a-f-]{36}$/);
    assert.equal(res.body.level, 'info');
    assert.deepEqual(res.body.audience, { everyone: true });
    assert.equal(res.body.startsAt, iso(NOW));
    assert.equal(res.body.status, 'active');
    assert.equal(res.body.readCount, null);
    assert.equal(res.body.createdBy, undefined);
  });

  it('refuses a non-admin, and an invalid announcement', async () => {
    assert.equal((await as('ada').get('/api/admin/announcements')).status, 403);
    for (const body of [
      { text: {}, endsAt: iso(NOW + DAY_MS) },
      { text: { en: 'x' } },
      { text: { en: 'x' }, endsAt: iso(NOW - DAY_MS) },
      { text: { en: 'x' }, endsAt: iso(NOW + DAY_MS), level: 'urgent' },
      { text: { en: 'x' }, endsAt: iso(NOW + DAY_MS), audience: { groups: [] } },
      { text: { en: 'x' }, endsAt: iso(NOW + DAY_MS), link: { url: 'javascript:alert(1)' } },
      { text: { en: 'x' }, endsAt: iso(NOW + DAY_MS), link: { url: '//evil.example' } },
      { text: { en: 'x' }, endsAt: '2027-02-30T09:00:00Z' },
      { text: { en: 'x' }, endsAt: '2027-04-31T09:00:00.000Z' }
    ]) {
      const res = await as('admin').post('/api/admin/announcements').send(body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
  });

  it('names the field it refuses, so the form can mark it', async () => {
    const invalid = await as('admin')
      .post('/api/admin/announcements')
      .send({ text: { en: 'x' }, endsAt: iso(NOW + DAY_MS), audience: { groups: [] } });
    assert.equal(invalid.body.code, 'VALIDATION_FAILED');
    assert.ok(invalid.body.errors.some(entry => entry.pointer.startsWith('/audience')));
    const backwards = await as('admin')
      .post('/api/admin/announcements')
      .send({ text: { en: 'x' }, startsAt: iso(NOW + 2 * DAY_MS), endsAt: iso(NOW + DAY_MS) });
    assert.equal(backwards.status, 400);
    assert.deepEqual(
      backwards.body.errors.map(entry => entry.pointer),
      ['/endsAt']
    );
  });

  it('changes and deletes one, and answers 404 for an unknown id', async () => {
    const created = await create({});
    const patched = await as('admin')
      .patch(`/api/admin/announcements/${created.id}`)
      .send({ level: 'maintenance' });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.level, 'maintenance');
    assert.equal(patched.body.text.en, 'Hello');
    assert.equal(
      (await as('admin').patch('/api/admin/announcements/nope').send({ level: 'info' })).status,
      404
    );
    assert.equal((await as('admin').delete(`/api/admin/announcements/${created.id}`)).status, 204);
    assert.equal((await as('admin').delete(`/api/admin/announcements/${created.id}`)).status, 404);
  });

  it('counts readers from 5 people up, never who', async () => {
    const created = await create({});
    for (let i = 0; i < MIN_COUNT_SHOWN - 1; i += 1) {
      await store.updateState(`reader-${i}`, state => ({
        ...state,
        announcements: { [created.id]: i === 0 ? 'hidden' : 'read' }
      }));
    }
    let [item] = (await as('admin').get('/api/admin/announcements')).body.items;
    assert.equal(item.readCount, null);
    await store.updateState('reader-x', state => ({
      ...state,
      announcements: { [created.id]: 'read' }
    }));
    [item] = (await as('admin').get('/api/admin/announcements')).body.items;
    assert.equal(item.readCount, MIN_COUNT_SHOWN);
    assert.equal(item.hiddenCount, null);
    assert.equal(JSON.stringify(item).includes('reader-'), false);
  });
});

describe('readers', () => {
  it('see active announcements for everyone and their groups, inherited ones too', async () => {
    const everyone = await create({});
    const forUsers = await create({ audience: { groups: ['users'] } });
    const forSales = await create({ audience: { groups: ['sales'] } });
    await create({ startsAt: iso(NOW + DAY_MS), endsAt: iso(NOW + 2 * DAY_MS) });
    const ada = (await as('ada').get('/api/announcements')).body.items.map(item => item.id);
    assert.deepEqual(ada.sort(), [everyone.id, forUsers.id, forSales.id].sort());
    const bob = (await as('bob').get('/api/announcements')).body.items.map(item => item.id);
    assert.deepEqual(bob.sort(), [everyone.id, forUsers.id].sort());
  });

  it('read and hide one, and the summary counts unread ones', async () => {
    const info = await create({});
    const banner = await create({ level: 'maintenance' });
    assert.equal((await as('ada').get('/api/notifications/_summary')).body.unread, 2);
    assert.equal((await as('ada').post(`/api/announcements/${info.id}/_mark-read`)).status, 204);
    assert.equal((await as('ada').post(`/api/announcements/${banner.id}/_hide`)).status, 204);
    // Reading a hidden one again keeps it hidden.
    await as('ada').post(`/api/announcements/${banner.id}/_mark-read`);
    const items = (await as('ada').get('/api/announcements')).body.items;
    const byId = Object.fromEntries(items.map(item => [item.id, item]));
    assert.deepEqual([byId[info.id].read, byId[info.id].hidden], [true, false]);
    assert.deepEqual([byId[banner.id].read, byId[banner.id].hidden], [true, true]);
    assert.equal((await as('ada').get('/api/notifications/_summary')).body.unread, 0);
    assert.equal((await as('bob').get('/api/notifications/_summary')).body.unread, 2);
  });

  it('cannot mark one they are not shown', async () => {
    const forSales = await create({ audience: { groups: ['sales'] } });
    const res = await as('bob').post(`/api/announcements/${forSales.id}/_mark-read`);
    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'ANNOUNCEMENT_NOT_FOUND');
  });
});

describe('retention', () => {
  it('sweeps announcements 30 days after their end', async () => {
    const created = await create({});
    clock = NOW + 30 * DAY_MS;
    assert.equal(await announcements.sweepEnded(), 0);
    clock = NOW + 32 * DAY_MS;
    assert.equal(await announcements.sweepEnded(), 1);
    assert.equal(await announcements.get(created.id), null);
  });
});

describe('settings', () => {
  it('refuses a setting that is not true or false', async () => {
    const res = await as('admin')
      .put('/api/admin/announcement-settings')
      .send({ showIFinder: 'yes' });
    assert.equal(res.status, 400);
  });
});
