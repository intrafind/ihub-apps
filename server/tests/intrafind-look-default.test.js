// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The IntraFind look is the standard since "iHub 6" (#4229): there is no
 * switch for it any more, `ui.json` `theme.look` alone decides (a missing look
 * means IntraFind), and `GET /api/configs/ui` sends the resolved look so every
 * client surface shows the same one.
 *
 * Native ESM, so `jest.unstable_mockModule` + dynamic imports.
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const realAuthRequired = await import('../middleware/authRequired.js');
const realCache = (await import('../configCache.js')).default;

const state = { ui: null };

jest.unstable_mockModule('../middleware/authRequired.js', () => ({
  ...realAuthRequired,
  authRequired: (req, res, next) => next()
}));
jest.unstable_mockModule('../configCache.js', () => ({
  default: Object.assign(Object.create(realCache), {
    getUI: () => state.ui,
    getPlatform: () => ({ defaultLanguage: 'en' }),
    getFeatures: () => ({})
  })
}));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));

const { featureRegistry } = await import('../featureRegistry.js');
const { default: registerDataRoutes } = await import('../routes/chat/dataRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const app = express();
registerDataRoutes(app);
app.use(errorHandler);

beforeEach(() => {
  state.ui = { data: { title: { en: 'iHub' }, theme: {} }, etag: '"ui-etag"' };
});

describe('the removed switch', () => {
  test('features.intrafindLook is no longer a feature', () => {
    expect(featureRegistry.find(feature => feature.id === 'intrafindLook')).toBeUndefined();
  });
});

describe('GET /api/configs/ui: the resolved look', () => {
  test('a missing theme.look means intrafind', async () => {
    const res = await request(app).get('/api/configs/ui').expect(200);
    expect(res.body.look).toBe('intrafind');
  });

  test('theme.look intrafind is intrafind', async () => {
    state.ui.data.theme = { look: 'intrafind' };
    const res = await request(app).get('/api/configs/ui').expect(200);
    expect(res.body.look).toBe('intrafind');
  });

  test('theme.look classic keeps classic', async () => {
    state.ui.data.theme = { look: 'classic' };
    const res = await request(app).get('/api/configs/ui').expect(200);
    expect(res.body.look).toBe('classic');
    expect(res.body.theme.look).toBe('classic');
  });

  test('an unknown theme.look means intrafind', async () => {
    state.ui.data.theme = { look: 'neon' };
    const res = await request(app).get('/api/configs/ui').expect(200);
    expect(res.body.look).toBe('intrafind');
  });

  test('the ETag follows ui.json, which holds the look', async () => {
    const before = await request(app).get('/api/configs/ui').expect(200);
    state.ui = { data: { ...state.ui.data, theme: { look: 'classic' } }, etag: '"ui-etag-2"' };
    const after = await request(app).get('/api/configs/ui').expect(200);
    expect(before.headers.etag).toBeTruthy();
    expect(after.headers.etag).not.toBe(before.headers.etag);
  });
});
