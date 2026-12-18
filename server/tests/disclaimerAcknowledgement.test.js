// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Disclaimer popup acceptance kept with the user: the user routes, the
 * repository methods, and that the AI-use acknowledgement's own removal leaves
 * it alone. The documents live in a real filesystem storage provider over a
 * scratch directory.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { jest, describe, test, expect, beforeEach, afterAll } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';

const store = { ui: {}, platform: {}, audits: [] };

jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getPlatform: () => store.platform,
    getUI: () => ({ data: store.ui }),
    get: () => null,
    setCacheEntry: () => undefined
  }
}));
jest.unstable_mockModule('../services/AuditLogService.js', () => ({
  logAudit: entry => store.audits.push(entry)
}));
jest.unstable_mockModule('../middleware/authRequired.js', () => ({
  authRequired: (req, res, next) => next()
}));

const storage = { current: null, providers: [] };
jest.unstable_mockModule('../storage/bootstrap.js', () => ({
  StorageBootstrapError: class StorageBootstrapError extends Error {},
  bootstrapStorage: async () => storage.current,
  getStorage: () => storage.current,
  requireStorage: () => storage.current,
  isStorageReady: () => storage.current !== null,
  shutdownStorageBootstrap: async () => undefined,
  readFacet: (provider, facet) => provider?.[facet] || null
}));

afterAll(async () => {
  for (const provider of storage.providers) await provider.shutdown().catch(() => {});
});

const { default: registerRoutes, currentDisclaimerVersion } =
  await import('../routes/disclaimerAcknowledgementRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { getAiAcknowledgementRepository } =
  await import('../services/aiAcknowledgement/AiAcknowledgementRepository.js');

const ME = '/api/disclaimer/acknowledgements/me';
const repo = () => getAiAcknowledgementRepository();

async function seed({ disclaimer = { text: { en: 'Be careful.' }, version: '1.0' } } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-disclaimer-ack-'));
  const provider = new FilesystemStorageProvider({ baseDir: dir, flushIntervalMs: 25 });
  await provider.initialize();
  storage.providers.push(provider);
  storage.current = provider;
  store.ui = disclaimer === undefined ? {} : { disclaimer };
  store.platform = {};
  store.audits = [];
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const raw = req.headers['x-user'];
    if (raw === 'guest') req.user = { id: 'anonymous', groups: ['anonymous'] };
    else if (raw) req.user = { id: raw, groups: ['users'] };
    next();
  });
  registerRoutes(app);
  app.use(errorHandler);
  return app;
}

describe('currentDisclaimerVersion', () => {
  test('the configured version, "true" without one, null when no popup is shown', () => {
    expect(currentDisclaimerVersion({ disclaimer: { version: ' 2.1 ' } })).toBe('2.1');
    expect(currentDisclaimerVersion({ disclaimer: { text: {} } })).toBe('true');
    expect(currentDisclaimerVersion({ disclaimer: { version: '3', enabled: false } })).toBeNull();
    expect(currentDisclaimerVersion({})).toBeNull();
  });
});

describe('disclaimer acknowledgement routes', () => {
  beforeEach(() => seed());

  test('a signed-in user who accepted is not asked again, in any browser', async () => {
    const app = buildApp();
    let res = await request(app).get(ME).set('x-user', 'alice');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      enabled: true,
      version: '1.0',
      stored: true,
      acknowledged: false
    });

    res = await request(app)
      .post(ME)
      .set('x-user', 'alice')
      .send({ version: '1.0', language: 'de' });
    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(ME);
    expect(res.body).toMatchObject({ version: '1.0', language: 'de' });
    expect(store.audits).toHaveLength(1);
    expect(store.audits[0]).toMatchObject({
      resource: 'disclaimerAcknowledgement',
      resourceId: 'alice',
      details: { version: '1.0', language: 'de' }
    });

    res = await request(app).get(ME).set('x-user', 'alice');
    expect(res.body).toMatchObject({ acknowledged: true, stored: true });
    expect(typeof res.body.acknowledgedAt).toBe('string');

    // Someone else is still asked.
    res = await request(app).get(ME).set('x-user', 'bob');
    expect(res.body.acknowledged).toBe(false);
  });

  test('accepting the same version again changes nothing and is not audited twice', async () => {
    const app = buildApp();
    await request(app).post(ME).set('x-user', 'alice').send({ version: '1.0' });
    const res = await request(app).post(ME).set('x-user', 'alice').send({ version: '1.0' });
    expect(res.status).toBe(200);
    expect(store.audits).toHaveLength(1);
  });

  test('a new disclaimer version asks again', async () => {
    const app = buildApp();
    await request(app).post(ME).set('x-user', 'alice').send({ version: '1.0' });
    store.ui.disclaimer.version = '1.1';
    let res = await request(app).get(ME).set('x-user', 'alice');
    expect(res.body).toMatchObject({ version: '1.1', acknowledged: false, acknowledgedAt: null });

    res = await request(app).post(ME).set('x-user', 'alice').send({ version: '1.0' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'CONFLICT', details: { version: '1.1' } });

    res = await request(app).post(ME).set('x-user', 'alice').send({ version: '1.1' });
    expect(res.status).toBe(201);
    expect((await repo().getDisclaimer('alice')).version).toBe('1.1');
  });

  test('anonymous visitors are not stored: their browser remembers it', async () => {
    const app = buildApp();
    let res = await request(app).get(ME).set('x-user', 'guest');
    expect(res.body).toMatchObject({ enabled: true, stored: false, acknowledged: false });
    res = await request(app).get(ME);
    expect(res.body.stored).toBe(false);
    res = await request(app).post(ME).set('x-user', 'guest').send({ version: '1.0' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('AUTH_REQUIRED');
  });

  test('without a disclaimer popup there is nothing to accept', async () => {
    await seed({ disclaimer: { version: '1.0', enabled: false } });
    const app = buildApp();
    let res = await request(app).get(ME).set('x-user', 'alice');
    expect(res.body).toMatchObject({ enabled: false, acknowledged: true });
    res = await request(app).post(ME).set('x-user', 'alice').send({ version: '1.0' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FEATURE_DISABLED');
  });

  test('a malformed body is refused', async () => {
    const app = buildApp();
    for (const body of [{}, { version: 1 }, { version: '1.0', extra: true }]) {
      const res = await request(app).post(ME).set('x-user', 'alice').send(body);
      expect(res.status).toBe(400);
    }
  });

  test('without storage the browser decides and nothing is written', async () => {
    storage.current = null;
    const app = buildApp();
    let res = await request(app).get(ME).set('x-user', 'alice');
    expect(res.body).toMatchObject({ stored: false, acknowledged: false });
    res = await request(app).post(ME).set('x-user', 'alice').send({ version: '1.0' });
    expect(res.status).toBe(503);
  });
});

describe('repository', () => {
  beforeEach(() => seed());

  test('removing the AI-use acknowledgements keeps the disclaimer acceptance', async () => {
    await repo().record('alice', {
      version: 1,
      textHash: 'sha256:aa',
      acknowledgedAt: new Date().toISOString()
    });
    await repo().recordDisclaimer('alice', {
      version: '1.0',
      acknowledgedAt: '2026-12-01T00:00:00Z'
    });
    await repo().clear('alice');
    const doc = await repo().get('alice');
    expect(doc.aiAcknowledgements).toEqual([]);
    expect(doc.disclaimer).toEqual({ version: '1.0', acknowledgedAt: '2026-12-01T00:00:00Z' });
  });

  test('deleting the user removes it', async () => {
    await repo().recordDisclaimer('alice', {
      version: '1.0',
      acknowledgedAt: '2026-12-01T00:00:00Z'
    });
    await repo().delete('alice');
    expect(await repo().getDisclaimer('alice')).toBeNull();
  });
});
