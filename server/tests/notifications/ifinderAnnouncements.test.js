// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Announcements from iFinder: which of iFinder's notifications are taken
 * (broadcast admin announcements only), the call as the person (URL, token,
 * language), the cache, a failure that leaves the list without them, read and
 * hide sent to iFinder, the switch, and the merge into `GET /api/announcements`.
 *
 * Run: node --test server/tests/notifications/ifinderAnnouncements.test.js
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
import {
  CACHE_MS,
  FAILURE_CACHE_MS,
  announcementOfIFinder,
  clearIFinderAnnouncementCache,
  ifinderAnnouncementsEnabled,
  ifinderAnnouncementsFor,
  markIFinderAnnouncement
} from '../../services/notifications/ifinderAnnouncements.js';
import { withIntegrationConfigs } from '../../services/integrations/ifinderConfig.js';
import { scratchDocuments } from '../helpers/testStorage.js';

const IFINDER = { ifinder: { enabled: true, baseUrl: 'https://if.example.com//', timeout: 5000 } };
const ADA = { id: 'ada', groups: ['users'] };

const announcement = (fields = {}) => ({
  id: 'n-1',
  type: 'ADMIN_ANNOUNCEMENT',
  scope: 'BROADCAST',
  title: 'Maintenance on Saturday',
  body: 'iFinder is down from 8 to 10.',
  created_at: '2026-12-18T08:00:00Z',
  active_from: '2026-12-18T08:00:00Z',
  // Far ahead: the tests that are not about the end run on the real clock.
  expires_at: '2099-12-25T10:00:00Z',
  read: false,
  dismissed: false,
  ...fields
});

/** A fetch that answers `answers` in turn and records each call. */
function fakeFetch(...answers) {
  const calls = [];
  const fetch = async (id, url, init) => {
    calls.push({ id, url, init });
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer instanceof Error) throw answer;
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => answer.body
    };
  };
  return { fetch, calls };
}

const authorize = async () => 'Bearer token-of-ada';
/** The groups grant iFinder: the real check reads groups.json, which a test run need not have. */
const granted = () => true;
const inIFinder = fn => withIntegrationConfigs(IFINDER, fn);

/** A gate a fake GET waits at; `entered` settles when the GET reached it. */
function gate() {
  let enter;
  let open;
  const entered = new Promise(resolve => {
    enter = resolve;
  });
  const opened = new Promise(resolve => {
    open = resolve;
  });
  return { entered, wait: () => (enter(), opened), open };
}

/** Wait until the GET is at the gate; fail when `pending` settles first. */
async function untilEntered(g, pending) {
  const early = pending.then(() => {
    throw new Error('the read ended before it asked iFinder');
  });
  await Promise.race([g.entered, early]);
  early.catch(() => {});
}

beforeEach(() => {
  clearIFinderAnnouncementCache();
  configCache.setCacheEntry('config/platform.json', {
    anonymousAuth: { enabled: false },
    auth: { mode: 'local' }
  });
});

describe('what is taken from iFinder', () => {
  it('maps a broadcast admin announcement, and leaves out everything else', () => {
    const view = announcementOfIFinder(announcement({ read: true }), 'de');
    assert.deepEqual(view, {
      id: 'ifinder:n-1',
      source: 'ifinder',
      level: 'info',
      title: { de: 'Maintenance on Saturday' },
      text: { de: 'iFinder is down from 8 to 10.' },
      link: null,
      startsAt: '2026-12-18T08:00:00Z',
      endsAt: '2099-12-25T10:00:00Z',
      read: true,
      hidden: false
    });
    assert.equal(announcementOfIFinder(announcement({ scope: 'TARGETED' }), 'en'), null);
    assert.equal(
      announcementOfIFinder(announcement({ type: 'IASSISTANT_TASK_MESSAGE' }), 'en'),
      null
    );
    assert.equal(announcementOfIFinder(announcement({ id: '../x' }), 'en'), null);
    assert.equal(
      announcementOfIFinder(announcement({ data: { level: 'maintenance' } }), 'en').level,
      'maintenance'
    );
  });

  it('is off without iFinder, and when the admin switched it off', async () => {
    assert.equal(ifinderAnnouncementsEnabled(), false);
    await inIFinder(async () => {
      assert.equal(ifinderAnnouncementsEnabled(), true);
      assert.equal(
        ifinderAnnouncementsEnabled({ notifications: { ifinderAnnouncements: false } }),
        false
      );
    });
  });
});

describe('reading iFinder', () => {
  it('asks as the person, in their language, and keeps the answer for 5 minutes', async () => {
    let clock = 1_000_000;
    const { fetch, calls } = fakeFetch({ status: 200, body: { notifications: [announcement()] } });
    const options = { language: 'de', fetch, authorize, mayUse: granted, now: () => clock };
    await inIFinder(async () => {
      const items = await ifinderAnnouncementsFor(ADA, options);
      assert.equal(items.length, 1);
      assert.equal(calls.length, 1);
      const { url, init } = calls[0];
      assert.equal(
        url,
        'https://if.example.com/public-api/notifications/api/v0/my-notifications' +
          '?include_read=true&include_dismissed=true&page_size=50'
      );
      assert.equal(init.headers.Authorization, 'Bearer token-of-ada');
      assert.equal(init.headers['Accept-Language'], 'de');
      await ifinderAnnouncementsFor(ADA, options);
      assert.equal(calls.length, 1);
      clock += CACHE_MS;
      await ifinderAnnouncementsFor(ADA, options);
      assert.equal(calls.length, 2);
    });
  });

  it('goes on without iFinder when it fails, and never asks for a guest', async () => {
    const { fetch } = fakeFetch({ status: 503, body: null }, new Error('connect ECONNREFUSED'), {
      status: 200,
      body: 'not json'
    });
    await inIFinder(async () => {
      assert.deepEqual(
        await ifinderAnnouncementsFor(ADA, { fetch, authorize, mayUse: granted }),
        []
      );
      assert.deepEqual(
        await ifinderAnnouncementsFor(ADA, { fetch, authorize, mayUse: granted, fresh: true }),
        []
      );
      assert.deepEqual(
        await ifinderAnnouncementsFor({ id: 'anonymous' }, { fetch, authorize, mayUse: granted }),
        []
      );
    });
  });

  it('asks iFinder for nothing when the groups do not grant it', async () => {
    const { fetch, calls } = fakeFetch({ status: 200, body: { notifications: [announcement()] } });
    const mayUse = () => false;
    await inIFinder(async () => {
      assert.deepEqual(await ifinderAnnouncementsFor(ADA, { fetch, authorize, mayUse }), []);
      assert.equal(
        await markIFinderAnnouncement(ADA, 'ifinder:n-1', 'read', { fetch, authorize, mayUse }),
        'not_found'
      );
      assert.equal(calls.length, 0);
    });
  });

  it('on a failure, shows the kept answer only while fresh, and never one iFinder refused', async () => {
    let clock = Date.parse('2026-12-24T09:00:00Z');
    const soon = announcement({ id: 'n-2', expires_at: '2026-12-24T09:02:00Z' });
    const { fetch } = fakeFetch(
      { status: 200, body: { notifications: [announcement(), soon] } },
      { status: 503, body: null },
      { status: 403, body: null },
      { status: 503, body: null }
    );
    const options = { fetch, authorize, mayUse: granted, now: () => clock };
    await inIFinder(async () => {
      assert.equal((await ifinderAnnouncementsFor(ADA, options)).length, 2);
      clock = Date.parse('2026-12-24T09:03:00Z'); // n-2 ended; the answer is still fresh
      const kept = await ifinderAnnouncementsFor(ADA, { ...options, fresh: true });
      assert.deepEqual(
        kept.map(item => item.id),
        ['ifinder:n-1']
      );
      // Refused: nothing kept is shown, and nothing is kept for the next failure.
      assert.deepEqual(await ifinderAnnouncementsFor(ADA, { ...options, fresh: true }), []);
      assert.deepEqual(await ifinderAnnouncementsFor(ADA, { ...options, fresh: true }), []);
    });
  });

  it('keeps a failure briefly, so polls do not each wait on iFinder', async () => {
    let clock = Date.parse('2026-12-24T09:00:00Z');
    const { fetch, calls } = fakeFetch(
      { status: 503, body: null },
      { status: 200, body: { notifications: [announcement()] } }
    );
    const options = { fetch, authorize, mayUse: granted, now: () => clock };
    await inIFinder(async () => {
      assert.deepEqual(await ifinderAnnouncementsFor(ADA, options), []);
      clock += FAILURE_CACHE_MS - 1;
      assert.deepEqual(await ifinderAnnouncementsFor(ADA, options), []);
      assert.equal(calls.length, 1);
      clock += 1;
      assert.equal((await ifinderAnnouncementsFor(ADA, options)).length, 1);
      assert.equal(calls.length, 2);
    });
  });

  it('drops an announcement that ended from a kept answer', async () => {
    let clock = Date.parse('2026-12-24T09:00:00Z');
    const soon = announcement({ id: 'n-2', expires_at: '2026-12-24T09:02:00Z' });
    const { fetch, calls } = fakeFetch({
      status: 200,
      body: { notifications: [announcement(), soon] }
    });
    const options = { fetch, authorize, mayUse: granted, now: () => clock };
    await inIFinder(async () => {
      assert.equal((await ifinderAnnouncementsFor(ADA, options)).length, 2);
      clock = Date.parse('2026-12-24T09:03:00Z');
      const kept = await ifinderAnnouncementsFor(ADA, options);
      assert.deepEqual(
        kept.map(item => item.id),
        ['ifinder:n-1']
      );
      assert.equal(calls.length, 1);
    });
  });

  it('on a failure, never stands in an answer of another language', async () => {
    const { fetch } = fakeFetch(
      { status: 200, body: { notifications: [announcement()] } },
      { status: 503, body: null }
    );
    const options = { fetch, authorize, mayUse: granted };
    await inIFinder(async () => {
      assert.equal((await ifinderAnnouncementsFor(ADA, { ...options, language: 'en' })).length, 1);
      assert.deepEqual(await ifinderAnnouncementsFor(ADA, { ...options, language: 'de' }), []);
    });
  });

  it('does not keep an answer that began before iFinder refused the person', async () => {
    const g = gate();
    let gets = 0;
    const fetch = async () => {
      gets += 1;
      if (gets === 1) {
        await g.wait();
        return { ok: true, status: 200, json: async () => ({ notifications: [announcement()] }) };
      }
      if (gets === 2) return { ok: false, status: 401, json: async () => null };
      return { ok: false, status: 503, json: async () => null };
    };
    const options = { fetch, authorize, mayUse: granted };
    await inIFinder(async () => {
      const pending = ifinderAnnouncementsFor(ADA, options);
      try {
        await untilEntered(g, pending);
        assert.deepEqual(await ifinderAnnouncementsFor(ADA, { ...options, fresh: true }), []);
      } finally {
        g.open();
      }
      await pending;
      // The older answer is neither shown nor kept, so a failure has nothing to show.
      assert.deepEqual(await pending, []);
      assert.deepEqual(await ifinderAnnouncementsFor(ADA, options), []);
    });
  });

  it('keeps a failure from making an old answer fresh again', async () => {
    let clock = Date.parse('2026-12-20T09:00:00Z');
    const { fetch, calls } = fakeFetch(
      { status: 200, body: { notifications: [announcement({ expires_at: null })] } },
      { status: 503, body: null }
    );
    const options = { fetch, authorize, mayUse: granted, now: () => clock };
    await inIFinder(async () => {
      assert.equal((await ifinderAnnouncementsFor(ADA, options)).length, 1);
      clock += CACHE_MS - 1000;
      // Fails just before the answer gets old: the kept one still stands in.
      assert.equal((await ifinderAnnouncementsFor(ADA, { ...options, fresh: true })).length, 1);
      clock += 2000;
      // The failure is still kept, but the answer behind it is old now.
      assert.deepEqual(await ifinderAnnouncementsFor(ADA, options), []);
      assert.equal(calls.length, 2);
    });
  });

  it('leaves out an announcement that already ended when iFinder answers', async () => {
    const ended = announcement({ id: 'n-2', expires_at: '2026-12-01T00:00:00Z' });
    const { fetch } = fakeFetch({
      status: 200,
      body: { notifications: [announcement({ expires_at: null }), ended] }
    });
    await inIFinder(async () => {
      const items = await ifinderAnnouncementsFor(ADA, { fetch, authorize, mayUse: granted });
      assert.deepEqual(
        items.map(item => item.id),
        ['ifinder:n-1']
      );
    });
  });

  it('does not keep an answer that began before a read', async () => {
    const g = gate();
    const calls = [];
    const fetch = async (id, url, init) => {
      calls.push(init.method);
      if (init.method === 'GET' && calls.length === 1) await g.wait();
      return { ok: true, status: 200, json: async () => ({ notifications: [announcement()] }) };
    };
    await inIFinder(async () => {
      const pending = ifinderAnnouncementsFor(ADA, { fetch, authorize, mayUse: granted });
      try {
        await untilEntered(g, pending);
        await markIFinderAnnouncement(ADA, 'ifinder:n-1', 'read', {
          fetch,
          authorize,
          mayUse: granted
        });
      } finally {
        g.open();
      }
      await pending;
      await ifinderAnnouncementsFor(ADA, { fetch, authorize, mayUse: granted });
      assert.deepEqual(calls, ['GET', 'POST', 'GET']);
    });
  });

  it('sends read and hide to iFinder', async () => {
    const { fetch, calls } = fakeFetch({ status: 200, body: {} }, { status: 404, body: {} });
    await inIFinder(async () => {
      assert.equal(
        await markIFinderAnnouncement(ADA, 'ifinder:n-1', 'hidden', {
          fetch,
          authorize,
          mayUse: granted
        }),
        'done'
      );
      assert.match(calls[0].url, /\/my-notifications\/n-1\/_dismiss$/);
      assert.equal(calls[0].init.method, 'POST');
      assert.equal(
        await markIFinderAnnouncement(ADA, 'ifinder:n-2', 'read', {
          fetch,
          authorize,
          mayUse: granted
        }),
        'not_found'
      );
      assert.match(calls[1].url, /\/my-notifications\/n-2\/_read$/);
      assert.equal(
        await markIFinderAnnouncement(ADA, 'ifinder:../x', 'read', {
          fetch,
          authorize,
          mayUse: granted
        }),
        'not_found'
      );
      assert.equal(calls.length, 2);
    });
  });
});

describe('GET /api/announcements', () => {
  let scratch;
  let app;
  let marked;

  before(async () => {
    scratch = await scratchDocuments({ prefix: 'ihub-ifinder-announcements-' });
    const store = new NotificationStore({ documents: scratch.documents });
    const announcements = new AnnouncementStore({ documents: scratch.documents });
    app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.user = { ...ADA };
      next();
    });
    registerNotificationRoutes(app, {
      store,
      announcements,
      ifinder: {
        list: async (user, { language }) => [
          announcementOfIFinder(announcement(), language),
          announcementOfIFinder(announcement({ id: 'n-2', read: true }), language)
        ],
        mark: async (user, id, mark) => {
          marked.push([id, mark]);
          return id === 'ifinder:n-1' ? 'done' : 'failed';
        }
      }
    });
    app.use(errorHandler);
  });

  after(async () => {
    await scratch?.stop?.();
  });

  beforeEach(() => {
    marked = [];
    configCache.setCacheEntry('config/features.json', { notifications: true });
  });

  it('lists iFinder announcements in the language asked for, and counts the unread one', async () => {
    const res = await request(app).get('/api/announcements').set('Accept-Language', 'de-DE,de');
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.items.map(item => [item.id, item.source, Object.keys(item.text)[0]]),
      [
        ['ifinder:n-1', 'ifinder', 'de'],
        ['ifinder:n-2', 'ifinder', 'de']
      ]
    );
    assert.equal((await request(app).get('/api/notifications/_summary')).body.unread, 1);
  });

  it('sends read and hide on, and answers 502 when iFinder refuses', async () => {
    assert.equal((await request(app).post('/api/announcements/ifinder:n-1/_hide')).status, 204);
    const failed = await request(app).post('/api/announcements/ifinder:n-9/_mark-read');
    assert.equal(failed.status, 502);
    assert.equal(failed.body.code, 'UPSTREAM_ERROR');
    assert.deepEqual(marked, [
      ['ifinder:n-1', 'hidden'],
      ['ifinder:n-9', 'read']
    ]);
  });
});
