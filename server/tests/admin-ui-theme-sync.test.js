// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The admin routes of the iFinder theme sync (#4233):
 *
 * - `GET /api/admin/ui/theme/ifinder-sync` and
 *   `POST /api/admin/ui/theme/_sync-from-ifinder`: admins only,
 *   errors as problem+json with registry codes;
 * - the full UI save: a sync that ran after the form loaded does not make its
 *   save fail (412), and the save keeps what the sync stored; a save with the
 *   sync off forgets the identity the daily run signs in as.
 *
 * Native ESM, so `jest.unstable_mockModule` + dynamic imports.
 */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const state = { stored: null, features: { intrafindLook: true }, configured: true };

jest.unstable_mockModule('../middleware/authRequired.js', () => ({
  authRequired: (req, res, next) => next()
}));
jest.unstable_mockModule('../services/config/ConfigStore.js', () => ({
  default: {
    readJson: async () => structuredClone(state.stored),
    exists: async () => state.stored !== null,
    writeJson: async (_path, data) => {
      state.stored = structuredClone(data);
    },
    updateJson: async (_path, mutate) => {
      const next = await mutate(structuredClone(state.stored));
      if (next === undefined) return { data: state.stored, written: false };
      state.stored = structuredClone(next);
      return { data: next, written: true };
    }
  }
}));
jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getUI: () => ({ data: state.stored || {} }),
    getFeatures: () => state.features,
    getPlatform: () => ({}),
    refreshCacheEntry: async () => {}
  }
}));
jest.unstable_mockModule('../services/AuditLogService.js', () => ({ logAudit: () => {} }));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));
jest.unstable_mockModule('../services/integrations/ifinderConfig.js', () => ({
  isIFinderConfigured: () => state.configured
}));
const syncThemeFromIfinder = jest.fn();
const describeThemeSync = jest.fn(async () => ({
  available: state.configured,
  enabled: true,
  lastSyncedAt: null,
  lastAttemptAt: null,
  lastStatus: null,
  lastReason: null,
  nextSyncAt: null,
  runAsName: null
}));
const forgetThemeSyncIdentity = jest.fn(async () => true);
jest.unstable_mockModule('../services/theme/ifinderThemeSync.js', () => ({
  syncThemeFromIfinder,
  describeThemeSync,
  forgetThemeSyncIdentity
}));

const { default: registerAdminUIRoutes, uiRevisionOf } = await import('../routes/admin/ui.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const app = express();
app.use(express.json());
// The principal of a request, as `enhanceUserWithPermissions` leaves it.
app.use((req, res, next) => {
  const who = req.get('x-test-user');
  if (who === 'admin') req.user = { id: 'admin', name: 'Ada Admin', isAdmin: true };
  else if (who === 'user') req.user = { id: 'bob', name: 'Bob', isAdmin: false };
  else req.user = { id: 'anonymous', isAdmin: false };
  next();
});
registerAdminUIRoutes(app);
app.use(errorHandler);

const SYNC = '/api/admin/ui/theme/_sync-from-ifinder';
const STATE = '/api/admin/ui/theme/ifinder-sync';

const synced = {
  source: 'ifinder-sync',
  importedAt: '2026-12-11T08:00:00.000Z',
  tokens: { '--if-primary': 'hsla(205, 100%, 30%, 1)' }
};

beforeEach(() => {
  state.stored = { title: { en: 'iHub' }, header: {}, footer: {}, theme: {} };
  state.features = { intrafindLook: true };
  state.configured = true;
  syncThemeFromIfinder.mockReset();
  describeThemeSync.mockClear();
  forgetThemeSyncIdentity.mockClear();
});

describe('POST /api/admin/ui/theme/_sync-from-ifinder', () => {
  test.each([
    ['a user', 'user'],
    ['an anonymous visitor', undefined]
  ])('refuses %s with 403 FORBIDDEN, and syncs nothing', async (_label, who) => {
    const call = request(app).post(SYNC);
    if (who) call.set('x-test-user', who);
    const res = await call.expect(403);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(syncThemeFromIfinder).not.toHaveBeenCalled();
  });

  test('without an iFinder integration: 409 THEME_SYNC_NOT_CONFIGURED', async () => {
    state.configured = false;
    const res = await request(app).post(SYNC).set('x-test-user', 'admin').expect(409);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body).toMatchObject({ code: 'THEME_SYNC_NOT_CONFIGURED', status: 409 });
    expect(syncThemeFromIfinder).not.toHaveBeenCalled();
  });

  test('synced: 200 with what was stored; signs in as the admin who asked', async () => {
    const sync = { enabled: true, lastStatus: 'synced', lastSyncedAt: synced.importedAt };
    syncThemeFromIfinder.mockResolvedValue({
      outcome: 'synced',
      accepted: 1,
      rejected: 2,
      fallbacks: 0,
      theme: { imported: synced, sync, primaryColor: '#000000' }
    });
    const res = await request(app).post(SYNC).set('x-test-user', 'admin').expect(200);
    expect(syncThemeFromIfinder).toHaveBeenCalledWith({
      trigger: 'manual',
      user: expect.objectContaining({ id: 'admin' })
    });
    expect(res.body).toMatchObject({
      outcome: 'synced',
      accepted: 1,
      rejected: 2,
      theme: { imported: synced, sync },
      state: { available: true }
    });
    // Only the parts the sync owns, not the rest of the theme.
    expect(Object.keys(res.body.theme).sort()).toEqual(['imported', 'sync']);
    expect(res.body.success).toBeUndefined();
  });

  test('a running daily run that found the sync off: 200 with outcome disabled', async () => {
    syncThemeFromIfinder.mockResolvedValue({ outcome: 'disabled', theme: null });
    const res = await request(app).post(SYNC).set('x-test-user', 'admin').expect(200);
    expect(res.body).toMatchObject({
      outcome: 'disabled',
      theme: { imported: null, sync: null }
    });
  });

  test.each([
    ['failed', 'unauthorized'],
    ['invalid', 'no_tokens'],
    ['invalid', 'too_many']
  ])('%s (%s): 502 THEME_SYNC_FAILED with the status and reason', async (status, reason) => {
    syncThemeFromIfinder.mockResolvedValue({ outcome: status, reason, theme: {} });
    const res = await request(app).post(SYNC).set('x-test-user', 'admin').expect(502);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body).toMatchObject({
      code: 'THEME_SYNC_FAILED',
      status: 502,
      details: { status, reason }
    });
  });
});

describe('GET /api/admin/ui/theme/ifinder-sync', () => {
  test('admins read the state', async () => {
    const res = await request(app).get(STATE).set('x-test-user', 'admin').expect(200);
    expect(res.body).toMatchObject({ available: true, enabled: true });
  });

  test('others are refused', async () => {
    const res = await request(app).get(STATE).set('x-test-user', 'user').expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(describeThemeSync).not.toHaveBeenCalled();
  });
});

describe('POST /api/admin/ui/config with the sync', () => {
  const save = (config, etag) => {
    const call = request(app).post('/api/admin/ui/config').set('x-test-user', 'admin');
    if (etag) call.set('If-Match', etag);
    return call.send({ config });
  };

  test('a sync after the form loaded neither fails its save nor is undone by it', async () => {
    state.stored.theme = { sync: { enabled: true } };
    const loaded = await request(app)
      .get('/api/admin/ui/config')
      .set('x-test-user', 'admin')
      .expect(200);
    const etag = loaded.headers.etag;
    const revisionBefore = uiRevisionOf(state.stored);

    // The daily sync writes meanwhile.
    state.stored.theme = {
      sync: {
        enabled: true,
        lastStatus: 'synced',
        lastSyncedAt: synced.importedAt,
        lastAttemptAt: synced.importedAt
      },
      imported: synced
    };
    expect(uiRevisionOf(state.stored)).toBe(revisionBefore);

    // The form saves what it loaded, with an older synced import and a status it made up.
    const form = structuredClone(loaded.body);
    form.title = { en: 'Renamed' };
    form.theme = {
      sync: { enabled: true, lastStatus: 'failed' },
      imported: { ...synced, tokens: { '--if-primary': '#ff0000' } }
    };
    await save(form, etag).expect(204);

    expect(state.stored.title).toEqual({ en: 'Renamed' });
    expect(state.stored.theme.imported).toEqual(synced);
    expect(state.stored.theme.sync).toEqual({
      enabled: true,
      lastStatus: 'synced',
      lastSyncedAt: synced.importedAt,
      lastAttemptAt: synced.importedAt
    });
  });

  test('the admin switches the sync off and imports a file: both are taken', async () => {
    state.stored.theme = { sync: { enabled: true, lastStatus: 'synced' }, imported: synced };
    const file = { source: 'ifinder-file', tokens: { '--if-primary': '#0060a0' } };
    await save({ ...state.stored, theme: { sync: { enabled: false }, imported: file } }).expect(
      204
    );
    expect(state.stored.theme).toEqual({
      sync: { enabled: false, lastStatus: 'synced' },
      imported: file
    });
  });

  test('a save with the sync off forgets the stored identity; with it on, keeps it', async () => {
    await save({ ...state.stored, theme: { sync: { enabled: false } } }).expect(204);
    expect(forgetThemeSyncIdentity).toHaveBeenCalledTimes(1);
    forgetThemeSyncIdentity.mockClear();
    await save({ ...state.stored, theme: { sync: { enabled: true } } }).expect(204);
    expect(forgetThemeSyncIdentity).not.toHaveBeenCalled();
  });

  test('a stale form without an import keeps colours synced after it loaded (review P2)', async () => {
    // Sync off, no import stored; admin A opens UI Customization.
    state.stored.theme = { sync: { enabled: false } };
    const loaded = await request(app)
      .get('/api/admin/ui/config')
      .set('x-test-user', 'admin')
      .expect(200);
    expect(loaded.body.theme.imported).toBeUndefined();

    // Admin B clicks "Sync now" meanwhile.
    state.stored.theme = {
      sync: { enabled: false, lastStatus: 'synced', lastSyncedAt: synced.importedAt },
      imported: synced
    };

    // A changes the title and saves the form as loaded: no import in it.
    const form = structuredClone(loaded.body);
    form.title = { en: 'Renamed' };
    await save(form, loaded.headers.etag).expect(204);

    expect(state.stored.title).toEqual({ en: 'Renamed' });
    expect(state.stored.theme.imported).toEqual(synced);
  });

  test('"Remove synced colours" sends theme.imported null: the synced import goes', async () => {
    state.stored.theme = { sync: { enabled: false, lastStatus: 'synced' }, imported: synced };
    const loaded = await request(app)
      .get('/api/admin/ui/config')
      .set('x-test-user', 'admin')
      .expect(200);
    const form = structuredClone(loaded.body);
    form.theme.imported = null;
    await save(form, loaded.headers.etag).expect(204);
    expect(state.stored.theme).toEqual({ sync: { enabled: false, lastStatus: 'synced' } });
    expect(Object.hasOwn(state.stored.theme, 'imported')).toBe(false);
  });

  test('theme.imported null removes a file import, and a stale form still gets 412', async () => {
    const file = { source: 'ifinder-file', tokens: { '--if-primary': '#0060a0' } };
    const loaded = await request(app)
      .get('/api/admin/ui/config')
      .set('x-test-user', 'admin')
      .expect(200);
    // Another admin imports a file meanwhile: the form is stale.
    state.stored.theme = { imported: file };
    const form = structuredClone(loaded.body);
    form.theme = { imported: null };
    const res = await save(form, loaded.headers.etag).expect(412);
    expect(res.body.code).toBe('PRECONDITION_FAILED');
    expect(state.stored.theme.imported).toEqual(file);

    // A form that loaded the file import removes it.
    const fresh = await request(app)
      .get('/api/admin/ui/config')
      .set('x-test-user', 'admin')
      .expect(200);
    await save({ ...fresh.body, theme: { imported: null } }, fresh.headers.etag).expect(204);
    expect(Object.hasOwn(state.stored.theme, 'imported')).toBe(false);
  });

  test('a synced import the file does not have is not created by a form', async () => {
    await save({ ...state.stored, theme: { imported: synced } }).expect(204);
    expect(state.stored.theme.imported).toBeUndefined();
  });

  test.each([
    ['not an object', true],
    ['a non-boolean switch', { enabled: 'yes' }]
  ])('refuses theme.sync that is %s', async (_label, sync) => {
    const res = await save({ ...state.stored, theme: { sync } }).expect(400);
    expect(res.body.code).toBe('BAD_REQUEST');
  });
});
