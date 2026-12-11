// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `ui.json` `theme.look` (#4221): a full UI save accepts `intrafind`, `classic`
 * or no value, and refuses anything else with BAD_REQUEST.
 *
 * Native ESM, so `jest.unstable_mockModule` + dynamic imports.
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const state = { stored: null };

jest.unstable_mockModule('../middleware/adminAuth.js', () => ({
  adminAuth: (req, res, next) => next()
}));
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
  default: { getUI: () => ({ data: {} }), refreshCacheEntry: async () => {} }
}));
jest.unstable_mockModule('../services/AuditLogService.js', () => ({ logAudit: () => {} }));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));

const { default: registerAdminUIRoutes } = await import('../routes/admin/ui.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const app = express();
app.use(express.json());
registerAdminUIRoutes(app);
app.use(errorHandler);

const configWithTheme = theme => ({ title: { en: 'iHub' }, header: {}, footer: {}, theme });

beforeEach(() => {
  state.stored = null;
});

describe('POST /api/admin/ui/config: theme.look', () => {
  test.each([['intrafind'], ['classic'], [undefined]])('accepts %p', async look => {
    const theme = look === undefined ? {} : { look };
    await request(app)
      .post('/api/admin/ui/config')
      .send({ config: configWithTheme(theme) })
      .expect(204);
    expect(state.stored.theme.look).toBe(look);
  });

  test.each([['iFinder'], ['Classic'], [42], [null]])('refuses %p', async look => {
    const res = await request(app)
      .post('/api/admin/ui/config')
      .send({ config: configWithTheme({ look }) })
      .expect(400);
    expect(res.body.code).toBe('BAD_REQUEST');
    expect(res.body.detail).toBe('theme.look must be one of: intrafind, classic');
    expect(state.stored).toBeNull();
  });

  test('refuses a theme that is not an object', async () => {
    const res = await request(app)
      .post('/api/admin/ui/config')
      .send({ config: configWithTheme('green') })
      .expect(400);
    expect(res.body.detail).toBe('theme section must be an object');
  });
});
