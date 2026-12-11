// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The IntraFind look behind the internal switch `features.intrafindLook`
 * (#4220, #4221): the switch is a preview feature that is off by default (the
 * nightly, demo and test builds switch it on with IHUB_FEATURES__INTRAFIND_LOOK,
 * see config-cache-env-overrides.test.js), and `GET /api/configs/ui` sends the
 * resolved look so every client surface shows the same one.
 *
 * Native ESM, so `jest.unstable_mockModule` + dynamic imports.
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const realAuthRequired = await import('../middleware/authRequired.js');
const realCache = (await import('../configCache.js')).default;

const state = { ui: null, features: {} };

jest.unstable_mockModule('../middleware/authRequired.js', () => ({
  ...realAuthRequired,
  authRequired: (req, res, next) => next()
}));
jest.unstable_mockModule('../configCache.js', () => ({
  default: Object.assign(Object.create(realCache), {
    getUI: () => state.ui,
    getPlatform: () => ({ defaultLanguage: 'en' }),
    getFeatures: () => state.features
  })
}));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));

const { featureRegistry, isFeatureEnabled } = await import('../featureRegistry.js');
const { default: registerDataRoutes } = await import('../routes/chat/dataRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const app = express();
registerDataRoutes(app);
app.use(errorHandler);

beforeEach(() => {
  state.ui = { data: { title: { en: 'iHub' }, theme: {} }, etag: '"ui-etag"' };
  state.features = {};
});

describe('features.intrafindLook', () => {
  test('is a preview feature that is off by default', () => {
    const entry = featureRegistry.find(feature => feature.id === 'intrafindLook');
    expect(entry).toMatchObject({ category: 'preview', default: false, preview: true });
    expect(entry.name.en).toBeTruthy();
    expect(entry.name.de).toBeTruthy();
    expect(isFeatureEnabled('intrafindLook', {})).toBe(false);
  });
});

describe('GET /api/configs/ui: the resolved look', () => {
  test('switch off: classic, whatever theme.look says', async () => {
    state.ui.data.theme = { look: 'intrafind' };
    const res = await request(app).get('/api/configs/ui').expect(200);
    expect(res.body.look).toBe('classic');
    expect(res.body.theme.look).toBe('intrafind');
  });

  test('switch on: a missing theme.look means intrafind', async () => {
    state.features = { intrafindLook: true };
    const res = await request(app).get('/api/configs/ui').expect(200);
    expect(res.body.look).toBe('intrafind');
  });

  test('switch on: theme.look classic keeps classic', async () => {
    state.features = { intrafindLook: true };
    state.ui.data.theme = { look: 'classic' };
    const res = await request(app).get('/api/configs/ui').expect(200);
    expect(res.body.look).toBe('classic');
  });

  test('the ETag changes with the look, so a cached response is not reused', async () => {
    const off = await request(app).get('/api/configs/ui').expect(200);
    state.features = { intrafindLook: true };
    const on = await request(app).get('/api/configs/ui').expect(200);
    expect(off.headers.etag).toBeTruthy();
    expect(on.headers.etag).not.toBe(off.headers.etag);
  });
});
