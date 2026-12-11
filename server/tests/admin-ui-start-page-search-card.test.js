// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `ui.json` `startPage.searchCard` (#4231): the optional "Search with iFinder"
 * card of the home page. A full UI save accepts no card or a card with an
 * absolute http(s) URL and an optional localized description, and refuses
 * anything else with BAD_REQUEST.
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

const configWithStartPage = startPage => ({
  title: { en: 'iHub' },
  header: {},
  footer: {},
  startPage
});

beforeEach(() => {
  state.stored = null;
});

describe('POST /api/admin/ui/config: startPage.searchCard', () => {
  test('accepts no card', async () => {
    await request(app)
      .post('/api/admin/ui/config')
      .send({ config: configWithStartPage({ showDefaultApp: true }) })
      .expect(204);
    expect(state.stored.startPage.searchCard).toBeUndefined();
  });

  test('accepts a card with a URL and a description', async () => {
    const searchCard = {
      url: 'https://search.example.com/ifinder/',
      description: { en: 'Find documents', de: 'Dokumente finden' }
    };
    await request(app)
      .post('/api/admin/ui/config')
      .send({ config: configWithStartPage({ searchCard }) })
      .expect(204);
    expect(state.stored.startPage.searchCard).toEqual(searchCard);
  });

  test.each([
    [{ url: 'javascript:alert(1)' }],
    [{ url: '/relative/path' }],
    [{}],
    [{ url: 42 }],
    ['https://search.example.com'],
    [[{ url: 'https://search.example.com' }]]
  ])('refuses %p', async searchCard => {
    const res = await request(app)
      .post('/api/admin/ui/config')
      .send({ config: configWithStartPage({ searchCard }) })
      .expect(400);
    expect(res.body.code).toBe('BAD_REQUEST');
    expect(state.stored).toBeNull();
  });

  test('refuses a description that is not a localized object', async () => {
    const res = await request(app)
      .post('/api/admin/ui/config')
      .send({
        config: configWithStartPage({
          searchCard: { url: 'https://search.example.com', description: 'Find' }
        })
      })
      .expect(400);
    expect(res.body.detail).toBe('startPage.searchCard.description must be a localized object');
  });
});
