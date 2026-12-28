// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An entity model a guardrail reads with cannot be turned into another type
 * or switched off, as it cannot be deleted: the guardrail would check
 * nothing from then on.
 *
 * Native ESM: run with `node --experimental-vm-modules` (the test scripts do).
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

/** In-memory `contents/`, keyed by relative path. */
const store = {};
const clone = value => JSON.parse(JSON.stringify(value));
const modelsInStore = () =>
  Object.entries(store)
    .filter(([key]) => key.startsWith('models/'))
    .map(([, value]) => clone(value));
const stored = id => store[`models/${id}.json`];
/** What the config cache shows while it lags behind the stored files; null = in step with them. */
let staleCache = null;

const chat = (id, extra = {}) => ({
  id,
  modelId: id,
  name: { en: id },
  description: { en: id },
  provider: 'mistral',
  url: 'https://api.mistral.ai/v1/chat/completions',
  enabled: true,
  ...extra
});
const entity = (id, extra = {}) => ({
  id,
  modelId: id,
  name: { en: id },
  description: { en: id },
  modelType: 'entities',
  provider: 'ner-service',
  url: 'http://ner:8000',
  enabled: true,
  entities: { kinds: { PER: 'name' } },
  ...extra
});

/** Guardrails as the guardrail config compiles them. */
let guardrails = [];
jest.unstable_mockModule('../services/guardrails/guardrailConfig.js', () => ({
  getCompiledGuardrails: () => guardrails,
  compileGuardrail: guardrail => guardrail,
  appliesTo: () => false,
  resolveApplicable: () => [],
  mayOverride: () => false
}));

jest.unstable_mockModule('../middleware/adminAuth.js', () => ({
  adminAuth: (req, res, next) => next()
}));

jest.unstable_mockModule('../configCache.js', () => ({
  resolveEnvVarsInObject: value => value,
  default: {
    getPlatform: () => ({ defaultLanguage: 'en' }),
    getModels: () => ({ data: staleCache ? clone(staleCache) : modelsInStore(), etag: 'm' }),
    getProviders: () => ({ data: [], etag: 'p' }),
    refreshModelsCache: async () => {},
    refreshProvidersCache: async () => {}
  }
}));

jest.unstable_mockModule('../services/config/ConfigStore.js', () => ({
  default: {
    readJson: async rel => (rel in store ? clone(store[rel]) : null),
    writeJson: async (rel, data) => {
      store[rel] = clone(data);
    },
    // Read, change, write; `undefined` from `mutate` leaves the file as it is.
    updateJson: async (rel, mutate) => {
      const next = await mutate(rel in store ? clone(store[rel]) : null);
      if (next !== undefined) store[rel] = clone(next);
      return { data: rel in store ? clone(store[rel]) : null, written: next !== undefined };
    },
    remove: async rel => {
      const existed = rel in store;
      delete store[rel];
      return existed;
    },
    resolveIdToPath: async (kind, id) => `${kind}/${id}.json`,
    // The stored files of a directory, as the real store lists them.
    listDocuments: async dir =>
      Object.entries(store)
        .filter(([key]) => key.startsWith(`${dir}/`))
        .map(([key, value]) => ({
          key: key.slice(dir.length + 1).replace(/\.json$/, ''),
          path: key,
          data: clone(value)
        }))
  }
}));

jest.unstable_mockModule('../services/AuditLogService.js', () => ({
  logAuditDurably: async () => {},
  logAudit: async () => {}
}));

jest.unstable_mockModule('../services/ChangeHistoryService.js', () => ({
  saveSnapshot: async () => {}
}));

const { default: registerAdminModelsRoutes } = await import('../routes/admin/models.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const app = express();
app.use(express.json());
registerAdminModelsRoutes(app);
app.use(errorHandler);

function seed(...models) {
  for (const key of Object.keys(store)) delete store[key];
  for (const model of models) store[`models/${model.id}.json`] = clone(model);
}

const usingNer = [{ id: 'names', detectors: [{ type: 'entities', model: 'ner' }] }];

describe('an entity model a guardrail reads with', () => {
  beforeEach(() => {
    guardrails = usingNer;
    seed(chat('small', { default: true }), entity('ner'));
  });

  test('cannot become a chat model', async () => {
    const { entities, ...rest } = entity('ner');
    void entities;
    const res = await request(app)
      .put('/api/admin/models/ner')
      .send({ ...rest, modelType: 'chat', provider: 'mistral', url: 'https://api.mistral.ai' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ENTITY_MODEL_IN_USE');
    expect(stored('ner').modelType).toBe('entities');
  });

  test('cannot be switched off in its form', async () => {
    const res = await request(app)
      .put('/api/admin/models/ner')
      .send(entity('ner', { enabled: false }));
    expect(res.status).toBe(409);
    expect(stored('ner').enabled).toBe(true);
  });

  test('cannot be switched off in the list, and nothing else is switched off', async () => {
    const res = await request(app)
      .post('/api/admin/models/small,ner/_toggle')
      .send({ enabled: false });
    expect(res.status).toBe(409);
    expect(stored('small').enabled).toBe(true);
    expect(stored('ner').enabled).toBe(true);
  });

  test('can still be changed in other ways', async () => {
    const res = await request(app)
      .put('/api/admin/models/ner')
      .send(entity('ner', { entities: { kinds: { PER: 'name' }, minScore: 0.7 } }));
    expect(res.status).toBe(200);
    expect(stored('ner').entities.minScore).toBe(0.7);
  });

  test('can be switched off once no guardrail reads with it', async () => {
    guardrails = [];
    const res = await request(app).post('/api/admin/models/ner/_toggle').send({ enabled: false });
    expect(res.status).toBe(200);
    expect(stored('ner').enabled).toBe(false);
  });
});

describe('saving entity settings', () => {
  beforeEach(() => {
    guardrails = [];
    seed(chat('small', { default: true }), entity('ner'));
  });

  test('a chat model keeps no entity settings', async () => {
    const res = await request(app)
      .put('/api/admin/models/small')
      .send({ ...chat('small', { default: true }), entities: { kinds: { PER: 'name' } } });
    expect(res.status).toBe(200);
    expect(stored('small').entities).toBeUndefined();
  });

  test('an entity model id must suit the models folder', async () => {
    const res = await request(app).post('/api/admin/models').send(entity('_pii'));
    expect(res.status).toBe(400);
    expect(stored('_pii')).toBeUndefined();
  });
});
