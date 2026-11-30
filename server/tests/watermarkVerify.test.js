// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `POST /api/eu-ai-act/provenance/_verify` with watermark detection (#3331,
 * RAG-1183): hash first, then the model's detection endpoint (its if-vllm image,
 * or the iFinder Model Gateway its chat goes through) with the model's API key;
 * "too short to tell"; the multiplicity correction; a detector that is down never
 * turns the request into a 5xx. iHub sends only the text, never a key.
 */
import { describe, test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import express from 'express';
import request from 'supertest';

process.env.TOKEN_ENCRYPTION_KEY = 'b'.repeat(64);

const { default: configCache } = await import('../configCache.js');
const { startTestStorage } = await import('./helpers/testStorage.js');
const { startMockModelDetector } = await import('./helpers/mockModelDetector.js');
const { startMockModelGateway } = await import('./helpers/mockModelGateway.js');
const { default: registerProvenanceRoutes } = await import('../routes/provenanceRoutes.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { recordTextOutput } = await import('../services/provenance/turnProvenance.js');
const { evaluateChecks } = await import('../services/provenance/watermark/detect.js');

const MODEL_KEY = 'verify-model-key-123456';
let counter = 0;
// A fresh text per use: the record store keeps what an earlier test recorded.
let LONG;
let SHORT;

let storage;
let image;
let gateway;
let app;

const verify = body =>
  request(app).post('/api/eu-ai-act/provenance/_verify').set('x-test-user', 'u1').send(body);

const imageModel = (extra = {}) => ({
  id: 'vl',
  provider: 'local',
  modelId: 'm',
  url: image.chatUrl,
  apiKey: MODEL_KEY,
  contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel', ...extra } }
});
const gatewayModel = () => ({
  id: 'gw',
  provider: 'openai',
  modelId: 'gemma',
  url: gateway.proxyUrl,
  apiKey: MODEL_KEY,
  contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel' } }
});

function configure({ models = [imageModel()], platform = {} } = {}) {
  configCache.setCacheEntry('config/platform.json', {
    provenance: {
      verify: { access: 'public' },
      watermark: { detectorTimeoutMs: 1000 },
      ...platform
    },
    rateLimit: {}
  });
  configCache.setCacheEntry('config/models.json', models);
}

beforeAll(async () => {
  storage = await startTestStorage({ prefix: 'ihub-wm-verify-' });
  image = await startMockModelDetector({ apiKey: MODEL_KEY, keys: ['key-2026-11', 'key-2027-03'] });
  gateway = await startMockModelGateway({ apiKey: MODEL_KEY });
  app = express();
  app.use(express.json({ limit: '2mb' }));
  // The route is public here; a signed-in caller is marked by a header.
  app.use((req, _res, next) => {
    if (req.headers['x-test-user']) req.user = { id: 'u1' };
    next();
  });
  registerProvenanceRoutes(app);
  app.use(errorHandler);
});
afterAll(async () => {
  await image.close();
  await gateway.close();
  await storage.stop();
});
beforeEach(() => {
  counter += 1;
  LONG = Array.from({ length: 300 }, (_, i) => `word${i}x${counter}`).join(' ');
  SHORT = `just a few words here ${counter}`;
  for (const mock of [image, gateway]) {
    mock.calls.length = 0;
    mock.setMode('ok');
    mock.clearMarks();
  }
  configure();
});

describe('verify with the watermark detector', () => {
  test('a hash hit makes zero detector calls', async () => {
    await recordTextOutput({ text: LONG, model: { id: 'vl' }, modelConfig: {} });
    const res = await verify({ text: LONG });
    expect(res.body.found).toBe(true);
    expect(res.body.watermark).toBeUndefined();
    expect(image.calls).toHaveLength(0);
  });

  test('a miss asks the image with the model key and names the key file', async () => {
    image.markText(LONG, 'key-2027-03');
    const res = await verify({ text: LONG });
    expect(res.status).toBe(200);
    expect(res.body.found).toBe(false);
    expect(res.body.watermark).toMatchObject({
      status: 'detected',
      keyLabel: 'key-2027-03',
      scheme: 'vllm-gumbel',
      technique: 'gumbel-max',
      // 1e-9 x 4 checks (two keys, two algorithms each)
      pValue: 4e-9,
      checksMade: 4,
      detectorsChecked: 1,
      source: 'model'
    });
    expect(res.body.watermark.keyId).toBeUndefined();
    expect(image.calls).toHaveLength(1);
    expect(image.calls[0].headers.authorization).toBe(`Bearer ${MODEL_KEY}`);
    // Only the text, as given (not normalised).
    expect(image.calls[0].body).toEqual({ text: LONG });
    expect(JSON.stringify(res.body)).not.toContain(MODEL_KEY);
  });

  test('a gateway proxy model is verified at its gateway', async () => {
    configure({ models: [gatewayModel()] });
    gateway.markText(LONG, 'key-2026-11');
    const res = await verify({ text: LONG });
    expect(res.status).toBe(200);
    expect(res.body.watermark).toMatchObject({
      status: 'detected',
      keyLabel: 'key-2026-11',
      source: 'gateway',
      gateway: { verdict: 'DETECTED', gatewayVersion: '6.9.0' }
    });
    expect(gateway.calls.map(call => call.url)).toEqual(['/v1/gateway/detections/text']);
    expect(gateway.calls[0].headers.authorization).toBe(`Bearer ${MODEL_KEY}`);
    expect(image.calls).toHaveLength(0);
  });

  test('a short negative is "too short to tell"; a long one is "not detected"', async () => {
    expect((await verify({ text: SHORT })).body.watermark.status).toBe('too_short');
    expect((await verify({ text: LONG })).body.watermark.status).toBe('not_detected');
  });

  test('a short positive stays detected', async () => {
    image.markText(SHORT, 'key-2026-11');
    expect((await verify({ text: SHORT })).body.watermark).toMatchObject({ status: 'detected' });
  });

  test.each([['500'], ['401'], ['slow']])(
    'a detector that answers %s is "unavailable" with HTTP 200',
    async mode => {
      image.setMode(mode);
      const res = await verify({ text: LONG });
      expect(res.status).toBe(200);
      expect(res.body.found).toBe(false);
      expect(res.body.watermark).toEqual({ status: 'unavailable' });
    }
  );

  test('a gateway that is down is "unavailable" with HTTP 200', async () => {
    configure({ models: [gatewayModel()] });
    gateway.setMode('unavailable');
    const res = await verify({ text: LONG });
    expect(res.status).toBe(200);
    expect(res.body.watermark).toEqual({ status: 'unavailable' });
  });

  test('no model marked by iHub, or no derivable endpoint, is "not_configured"', async () => {
    configure({ models: [{ ...imageModel(), contentMarking: { text: { by: 'provider' } } }] });
    expect((await verify({ text: LONG })).body.watermark).toEqual({ status: 'not_configured' });
    configure({ models: [{ ...imageModel(), url: 'not a url' }] });
    expect((await verify({ text: LONG })).body.watermark).toEqual({ status: 'not_configured' });
    expect(image.calls).toHaveLength(0);
  });

  test('an anonymous caller gets the hash lookup only, and nothing reaches a detector', async () => {
    configure({ models: [imageModel(), gatewayModel()] });
    const res = await request(app).post('/api/eu-ai-act/provenance/_verify').send({ text: LONG });
    expect(res.body).toEqual({ found: false, normalization: 'nfc-trim' });
    expect(image.calls).toHaveLength(0);
    expect(gateway.calls).toHaveLength(0);
  });

  test('modelId narrows the detectors; a contentHash lookup never runs the detector', async () => {
    configure({ models: [imageModel(), gatewayModel()] });
    expect((await verify({ text: LONG, modelId: 'other' })).body.watermark.status).toBe(
      'not_configured'
    );
    expect((await verify({ text: LONG, modelId: 'gw' })).body.watermark.source).toBe('gateway');
    expect(image.calls).toHaveLength(0);
    const hash = 'a'.repeat(64);
    expect((await verify({ contentHash: hash })).body.watermark).toBeUndefined();
    expect(gateway.calls).toHaveLength(1);
  });
});

describe('evaluateChecks (multiplicity)', () => {
  const detector = { scheme: 'vllm-gumbel' };
  const outcome = pValue => ({
    detector,
    tokenizer: 't',
    checks: [
      { keyLabel: 'k1', algorithm: 'gumbel', parameters: {}, pValue, numScoredTokens: 300 },
      { keyLabel: 'k2', algorithm: 'gumbel', parameters: {}, pValue: 0.5, numScoredTokens: 300 }
    ]
  });
  const settings = { alpha: 1e-4, minScoredTokens: 200 };

  test('with two checks a p-value between alpha/2 and alpha is not detected', () => {
    expect(evaluateChecks([outcome(8e-5)], settings).status).toBe('not_detected');
    expect(evaluateChecks([outcome(4e-5)], settings)).toMatchObject({
      status: 'detected',
      keyLabel: 'k1',
      pValue: 8e-5
    });
  });
});
