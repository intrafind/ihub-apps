// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The admin Features page reports a feature that an IHUB_FEATURES__<ID>
 * variable forces with its effective value and `envForced: true`, after a
 * save too, and refuses unknown ids such as the removed `intrafindLook`
 * switch (iHub 5.8). Only boolean words count as such a variable. A variable for
 * an unknown feature is logged once, by name only.
 *
 * Native ESM, so `jest.unstable_mockModule` + dynamic imports.
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const state = { saved: {} };

jest.unstable_mockModule('../middleware/adminAuth.js', () => ({
  adminAuth: (req, res, next) => next()
}));
jest.unstable_mockModule('../services/config/ConfigStore.js', () => ({
  default: {
    updateJson: async (_path, mutate) => {
      state.saved = await mutate(structuredClone(state.saved));
      return { data: state.saved, written: true };
    }
  }
}));
// The cache applies the environment overrides, as configCache._resolveEntry does.
jest.unstable_mockModule('../configCache.js', () => ({
  default: {
    getFeatures: () => ({ ...state.saved, ...state.forced }),
    refreshCacheEntry: async () => {}
  }
}));
jest.unstable_mockModule('../services/AuditLogService.js', () => ({ logAudit: async () => {} }));
const warn = jest.fn();
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn, error: () => {}, debug: () => {} }
}));

const { default: registerAdminFeaturesRoutes } = await import('../routes/admin/features.js');
const { applyIhubEnvOverrides, featureEnvOverrides, parseBooleanEnv, warnUnknownFeatureVariable } =
  await import('../utils/configOverrides.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const app = express();
app.use(express.json());
registerAdminFeaturesRoutes(app);
app.use(errorHandler);

const ENV = 'IHUB_FEATURES__TOOLS';

beforeEach(() => {
  state.saved = {};
  state.forced = {};
  delete process.env[ENV];
});
afterAll(() => delete process.env[ENV]);

describe('admin features: the removed IntraFind look switch', () => {
  test('intrafindLook is not listed', async () => {
    const res = await request(app).get('/api/admin/features').expect(200);
    expect(res.body.items.map(f => f.id)).not.toContain('intrafindLook');
  });

  test('intrafindLook cannot be saved', async () => {
    const res = await request(app)
      .put('/api/admin/features')
      .send({ intrafindLook: true })
      .expect(400);
    expect(res.body.detail).toBe('Unknown feature ID: intrafindLook');
  });
});

describe('admin features: environment overrides', () => {
  test('a forced feature reports its effective value and envForced, also after a save', async () => {
    process.env[ENV] = 'off';
    state.forced = { tools: false };
    const listed = await request(app).get('/api/admin/features').expect(200);
    expect(listed.body.items.find(f => f.id === 'tools')).toMatchObject({
      enabled: false,
      envForced: true
    });
    const saved = await request(app).put('/api/admin/features').send({ tools: true }).expect(200);
    expect(saved.body.items.find(f => f.id === 'tools')).toMatchObject({
      enabled: false,
      envForced: true
    });
  });

  test.each([
    ['TRUE', true],
    ['1', true],
    ['On', true],
    ['yes', true],
    ['false', false],
    ['0', false],
    ['OFF', false],
    [' no ', false],
    ['maybe', null],
    ['', null]
  ])('%p is %p', (raw, expected) => {
    expect(parseBooleanEnv(raw)).toBe(expected);
  });

  test('only boolean words count as an override', () => {
    expect(
      featureEnvOverrides({
        IHUB_FEATURES__STEERING: 'yes',
        IHUB_FEATURES__TOOLS: 'enabled',
        IHUB_UI__X: 'true'
      })
    ).toEqual({ steering: true });
  });
});

describe('admin features: a variable for an unknown feature', () => {
  const OLD = 'IHUB_FEATURES__INTRAFIND_LOOK';
  afterEach(() => delete process.env[OLD]);

  test('logs one warning with the variable name and no value', () => {
    process.env[OLD] = 'false';
    process.env[ENV] = 'true';
    warn.mockClear();
    applyIhubEnvOverrides('config/features.json', {});
    applyIhubEnvOverrides('config/features.json', {});
    const lines = warn.mock.calls.map(([line]) => line);
    expect(lines).toEqual([`Unknown feature in ${OLD}: the variable has no effect`]);
    expect(lines[0]).not.toMatch(/false/);
  });

  test('is reported by the first worker only', () => {
    const OTHER = 'IHUB_FEATURES__NO_SUCH_FEATURE';
    const saved = process.env.WORKER_INDEX;
    try {
      process.env.WORKER_INDEX = '2';
      expect(warnUnknownFeatureVariable(OTHER, 'noSuchFeature')).toBe(false);
      expect(warnUnknownFeatureVariable('IHUB_FEATURES__TOOLS', 'tools')).toBe(false);
      process.env.WORKER_INDEX = '0';
      expect(warnUnknownFeatureVariable(OTHER, 'noSuchFeature')).toBe(true);
      expect(warnUnknownFeatureVariable(OTHER, 'noSuchFeature')).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.WORKER_INDEX;
      else process.env.WORKER_INDEX = saved;
    }
  });
});
