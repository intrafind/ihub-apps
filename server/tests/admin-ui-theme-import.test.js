// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `ui.json` `theme.imported` (#4222): a full UI save accepts an imported
 * iFinder theme whose tokens pass the shared validator, and refuses one that
 * does not with 400 VALIDATION_FAILED and one `errors` entry per token.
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

const configWithImport = imported => ({
  title: { en: 'iHub' },
  header: {},
  footer: {},
  theme: { imported }
});

const save = imported =>
  request(app)
    .post('/api/admin/ui/config')
    .send({ config: configWithImport(imported) });

beforeEach(() => {
  state.stored = null;
});

describe('POST /api/admin/ui/config: theme.imported', () => {
  test('stores a valid import', async () => {
    const imported = {
      source: 'ifinder-file',
      importedAt: '2026-12-11T10:00:00.000Z',
      tokens: { '--if-primary': 'hsla(205, 100%, 30%, 1)', '--if-font-sans': 'Lato, sans-serif' }
    };
    await save(imported).expect(204);
    expect(state.stored.theme.imported).toEqual(imported);
  });

  test('refuses invalid tokens, one error per token', async () => {
    const res = await save({
      source: 'ifinder-file',
      tokens: {
        '--if-primary': 'url(https://evil.example/x)',
        '--if-unknown': 'red',
        '--if-link': '#0052cc'
      }
    }).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors).toEqual([
      expect.objectContaining({
        pointer: '/theme/imported/tokens/--if-primary',
        code: 'forbidden'
      }),
      expect.objectContaining({
        pointer: '/theme/imported/tokens/--if-unknown',
        code: 'unknown-key'
      })
    ]);
    expect(state.stored).toBeNull();
  });

  test.each([
    ['not an object', 'ifinder'],
    ['an unknown source', { source: 'somewhere', tokens: {} }],
    ['a bad date', { source: 'ifinder-file', importedAt: 'yesterday', tokens: {} }]
  ])('refuses %s', async (_label, imported) => {
    const res = await save(imported).expect(400);
    expect(res.body.code).toBe('BAD_REQUEST');
    expect(state.stored).toBeNull();
  });

  test('refuses tokens below AA, as the editor would have dropped them', async () => {
    const res = await save({
      source: 'ifinder-file',
      tokens: { '--if-primary': '#ffe066', '--if-fg': '#bbbbbb', '--if-link': '#0052cc' }
    }).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors.map(error => [error.pointer, error.code])).toEqual([
      ['/theme/imported/tokens/--if-fg', 'contrast'],
      ['/theme/imported/tokens/--if-primary', 'contrast']
    ]);
    expect(state.stored).toBeNull();
  });

  test('refuses unknown keys in theme.imported', async () => {
    const res = await save({ source: 'ifinder-file', tokens: {}, css: 'body{}' }).expect(400);
    expect(res.body.code).toBe('BAD_REQUEST');
    expect(res.body.detail).toContain('css');
  });

  test('refuses missing tokens', async () => {
    const res = await save({ source: 'ifinder-file' }).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });
});
