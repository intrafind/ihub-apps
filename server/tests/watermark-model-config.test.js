// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `contentMarking.text` for iHub's own text watermark (#3331): which providers
 * may use `by: "ihub"`, that only `detectorUrl` is left of the detector fields
 * (the removed ones are unknown keys), and that the public model routes never
 * expose the detector address.
 */
import { jest, describe, test, expect } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const state = { models: { data: [] } };
const realCache = (await import('../configCache.js')).default;
jest.unstable_mockModule('../configCache.js', async () => ({
  default: Object.assign(Object.create(realCache), {
    getPlatform: () => ({ defaultLanguage: 'en' }),
    getModels: () => state.models,
    getModelsForUser: async () => ({ ...state.models, etag: 'e' })
  })
}));
const real0 = await import('../middleware/authRequired.js');
jest.unstable_mockModule('../middleware/authRequired.js', async () => ({
  ...real0,
  authRequired: (req, res, next) => next(),
  appAccessRequired: (req, res, next) => next()
}));

const { modelConfigSchema } = await import('../validators/modelConfigSchema.js');
const { default: registerModelRoutes } = await import('../routes/modelRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const base = {
  id: 'm',
  modelId: 'm',
  name: { en: 'M' },
  description: { en: 'M' },
  url: 'http://localhost/v1',
  provider: 'local',
  contextWindow: 1000,
  maxOutputTokens: 100
};
const text = extra => ({
  contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel', ...extra } }
});
const ok = model => modelConfigSchema.safeParse(model).success;

describe('contentMarking by "ihub"', () => {
  test('is valid for local and openai (vLLM), with and without a detectorUrl', () => {
    const detector = { detectorUrl: 'https://detector.internal:8443/watermark/v1/detect' };
    expect(ok({ ...base, ...text() })).toBe(true);
    expect(ok({ ...base, ...text(detector) })).toBe(true);
    expect(ok({ ...base, provider: 'openai', ...text(detector) })).toBe(true);
    expect(ok({ ...base, ...text({ statementRef: 'doc-1' }) })).toBe(true);
  });

  test.each(['anthropic', 'google', 'mistral', 'bedrock'])('is rejected for %s', provider => {
    const result = modelConfigSchema.safeParse({ ...base, provider, ...text() });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error.issues)).toContain('vLLM');
  });

  test('rejects keyId, another scheme, a bad detectorUrl', () => {
    const keyId = modelConfigSchema.safeParse({ ...base, ...text({ keyId: 'wm-2026-1' }) });
    expect(keyId.success).toBe(false);
    expect(keyId.error.issues.map(issue => issue.path.join('.'))).toContain(
      'contentMarking.text.keyId'
    );
    expect(
      modelConfigSchema.safeParse({
        ...base,
        contentMarking: { text: { by: 'ihub', scheme: 'synthid' } }
      }).success
    ).toBe(false);
    expect(ok({ ...base, ...text({ detectorUrl: 'ftp://x/detect' }) })).toBe(false);
    expect(ok({ ...base, ...text({ detectorUrl: 'not a url' }) })).toBe(false);
    expect(ok({ ...base, ...text({ detectorUrl: `https://d.example/${'a'.repeat(500)}` }) })).toBe(
      false
    );
  });

  // iHub holds no key and speaks no detector contract of its own any more (V270
  // strips these fields from existing model files).
  test.each([
    ['keyHolder', 'model'],
    ['keyHolder', 'ihub'],
    ['detectorCredentialRef', 'wm-detector'],
    ['tokenizer', 'org/tok'],
    ['algorithm', 'gumbel'],
    ['prf', 'philox'],
    ['contextWidth', 4]
  ])('rejects the removed field %s as an unknown key', (field, value) => {
    const result = modelConfigSchema.safeParse({ ...base, ...text({ [field]: value }) });
    expect(result.success).toBe(false);
    const issue = result.error.issues.find(item => item.code === 'unrecognized_keys');
    expect(issue).toBeDefined();
    expect(issue.keys).toContain(field);
  });

  test('keyId stays valid for a provider marking', () => {
    expect(
      ok({
        ...base,
        contentMarking: { text: { by: 'provider', keyId: 'provider-key', statementRef: 's' } }
      })
    ).toBe(true);
  });

  test.each(['provider', 'none'])('detectorUrl belongs to by "ihub" only (not %s)', by => {
    const result = modelConfigSchema.safeParse({
      ...base,
      contentMarking: { text: { by, detectorUrl: 'https://d.example/detect' } }
    });
    expect(result.success).toBe(false);
    expect(result.error.issues.map(issue => issue.path.join('.'))).toContain(
      'contentMarking.text.detectorUrl'
    );
  });
});

describe('public model routes', () => {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { id: 'u', permissions: { apps: new Set(['*']), models: new Set(['*']) } };
    next();
  });
  registerModelRoutes(app, { getLocalizedError: async () => 'Not found' });
  app.use(errorHandler);

  test('the list and a single model hide the detector address and the statement', async () => {
    state.models = {
      data: [
        {
          ...base,
          ...text({
            detectorUrl: 'https://detector.internal:8443/watermark/v1/detect',
            statementRef: 'internal-doc'
          })
        }
      ]
    };
    for (const url of ['/api/models', '/api/models/m']) {
      const res = await request(app).get(url);
      expect(res.status).toBe(200);
      const body = JSON.stringify(res.body);
      for (const secret of ['detector.internal', 'detectorUrl', 'internal-doc']) {
        expect(body).not.toContain(secret);
      }
      expect(body).toContain('"by":"ihub"');
      expect(body).toContain('vllm-gumbel');
    }
  });

  test('the list and a single model keep the clearance level, not who approved it', async () => {
    state.models = {
      data: [
        {
          ...base,
          dataHandling: {
            maxSensitivity: 'confidential',
            approvedBy: 'Data protection officer',
            approvedAt: '2026-12-01',
            reference: 'DPIA 2026-17'
          }
        }
      ]
    };
    for (const url of ['/api/models', '/api/models/m']) {
      const res = await request(app).get(url);
      expect(res.status).toBe(200);
      const body = JSON.stringify(res.body);
      for (const secret of ['Data protection officer', 'DPIA 2026-17', 'approvedAt']) {
        expect(body).not.toContain(secret);
      }
      expect(body).toContain('"maxSensitivity":"confidential"');
    }
  });
});
