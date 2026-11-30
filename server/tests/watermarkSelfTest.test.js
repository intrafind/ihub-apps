// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The watermark detector test and self-test (#3331, RAG-1183): iHub holds no
 * key, so the ping sends a fixed sentence to the model's detection endpoint (its
 * if-vllm image, or the iFinder Model Gateway its chat goes through) with the
 * model's API key, and the self-test generates at temperature 1 and asks that
 * endpoint whether it finds the watermark. The admin routes expose both and
 * record the route a self-test ran against. No key reaches a log line.
 */
import { jest, describe, test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import express from 'express';
import request from 'supertest';

process.env.TOKEN_ENCRYPTION_KEY = 'd'.repeat(64);

const { ServiceError } = await import('../utils/ServiceError.js');
jest.unstable_mockModule('../middleware/adminAuth.js', () => ({
  adminAuth: (req, res, next) =>
    req.headers['x-role'] === 'admin'
      ? ((req.user = { id: 'admin' }), next())
      : next(new ServiceError('AUTH_REQUIRED', 'no'))
}));
const audits = [];
jest.unstable_mockModule('../services/AuditLogService.js', () => ({
  logAudit: entry => {
    audits.push(JSON.parse(JSON.stringify({ ...entry, req: undefined })));
    return { id: 'x' };
  }
}));
const fake = { complete: jest.fn() };
jest.unstable_mockModule('../services/loop/LLMClient.js', () => ({ default: fake }));
const lines = [];
const capture = level => (message, meta) => lines.push(JSON.stringify({ level, message, meta }));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: capture('i'), warn: capture('w'), error: capture('e'), debug: capture('d') }
}));

const { default: configCache } = await import('../configCache.js');
const { startTestStorage } = await import('./helpers/testStorage.js');
const { startMockModelDetector } = await import('./helpers/mockModelDetector.js');
const { startMockModelGateway } = await import('./helpers/mockModelGateway.js');
const { default: configStore } = await import('../services/config/ConfigStore.js');
const { readSelfTests, SELF_TESTS_FILE } = await import('../services/euAiAct/selfTestStore.js');
const { runSelfTest, pingDetector, SELF_TEST_DIAGNOSIS, SELF_TEST_MAX_TOKENS } =
  await import('../services/provenance/watermark/selfTest.js');
const { GATEWAY_MIN_TIMEOUT_MS } = await import('../services/provenance/watermark/detect.js');
const { default: registerRoutes } = await import('../routes/admin/watermarkDetectors.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const MODEL_KEY = 'selftest-model-key-123456';
const ANSWER = Array.from({ length: 300 }, (_, i) => `tok${i}`).join(' ');
const SHORT = 'a short answer';
const DETECTOR_TIMEOUT_MS = 2000;
let storage;
let image;
let gateway;
let model;
let gatewayModel;
let app;

const BASE = '/api/admin/eu-ai-act/watermark-detectors';
const admin = r => r.set('x-role', 'admin');

function setModels(models) {
  configCache.setCacheEntry('config/models.json', models);
}
const defaultModels = () => [
  model,
  gatewayModel,
  { id: 'plain', provider: 'local', url: 'http://vllm/v1' }
];

/** A Model Gateway answer as `callGatewayDetector` returns it. */
const gatewayAnswer = (verdict, { reasons = [], result } = {}) => ({
  verdict,
  alpha: 0.001,
  textSha256: 'a'.repeat(64),
  detectedAt: '2026-11-23T10:00:00Z',
  gatewayVersion: '6.9.0',
  latencyMs: 7,
  schemes: [
    {
      scheme: 'vllm',
      verdict,
      unclearReasons: reasons,
      tests: 2,
      ...(result ? { strongestResult: result } : {})
    }
  ]
});

beforeAll(async () => {
  storage = await startTestStorage({ prefix: 'ihub-wm-self-' });
  image = await startMockModelDetector({ apiKey: MODEL_KEY });
  gateway = await startMockModelGateway({ apiKey: MODEL_KEY });
  model = {
    id: 'vl',
    provider: 'local',
    modelId: 'm',
    url: image.chatUrl,
    apiKey: MODEL_KEY,
    sampling: { temperature: 0 },
    contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel' } }
  };
  gatewayModel = {
    id: 'gw',
    provider: 'openai',
    modelId: 'gemma',
    url: gateway.proxyUrl,
    apiKey: MODEL_KEY,
    contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel' } }
  };
  app = express();
  app.use(express.json());
  registerRoutes(app);
  app.use(errorHandler);
});
afterAll(async () => {
  await image.close();
  await gateway.close();
  await storage.stop();
});
beforeEach(async () => {
  for (const mock of [image, gateway]) {
    mock.calls.length = 0;
    mock.setMode('ok');
    mock.clearMarks();
  }
  audits.length = 0;
  lines.length = 0;
  configCache.setCacheEntry('config/platform.json', {
    provenance: { watermark: { detectorTimeoutMs: DETECTOR_TIMEOUT_MS } }
  });
  setModels(defaultModels());
  await configStore.writeJson(SELF_TESTS_FILE, {});
  fake.complete.mockReset();
  fake.complete.mockResolvedValue({
    content: ANSWER,
    marking: { text: { by: 'ihub', scheme: 'vllm-gumbel', applied: true } }
  });
});

describe('pingDetector', () => {
  test('a model without an API key sends none, and says so', async () => {
    const keyless = { ...model, apiKey: undefined };
    setModels([keyless, gatewayModel]);
    image.setMode('401');
    expect(await pingDetector(keyless)).toMatchObject({
      reachable: true,
      authenticated: false,
      keySent: false
    });
    expect(image.calls[0].headers.authorization).toBeUndefined();
  });

  test('sends the fixed sentence only, with the model key, to the image', async () => {
    const result = await pingDetector(model);
    expect(result).toMatchObject({ reachable: true, authenticated: true, contractValid: true });
    expect(typeof result.latencyMs).toBe('number');
    expect(result.error).toBeUndefined();
    expect(image.calls).toHaveLength(1);
    expect(image.calls[0].url).toBe('/watermark/v1/detect');
    expect(image.calls[0].headers.authorization).toBe(`Bearer ${MODEL_KEY}`);
    expect(Object.keys(image.calls[0].body)).toEqual(['text']);
  });

  test('a gateway model is pinged at its gateway', async () => {
    expect(await pingDetector(gatewayModel)).toMatchObject({
      reachable: true,
      contractValid: true
    });
    expect(gateway.calls.map(call => call.url)).toEqual(['/v1/gateway/detections/text']);
    expect(gateway.calls[0].headers.authorization).toBe(`Bearer ${MODEL_KEY}`);
    expect(image.calls).toHaveLength(0);
  });

  test('an unauthorised, broken or down detector is a result, not an error', async () => {
    image.setMode('401');
    expect(await pingDetector(model)).toEqual(
      expect.objectContaining({
        reachable: true,
        authenticated: false,
        contractValid: false,
        keySent: true,
        error: 'unauthorized'
      })
    );
    image.setMode('badContract');
    expect(await pingDetector(model)).toMatchObject({
      reachable: true,
      authenticated: true,
      contractValid: false,
      error: 'bad_response'
    });
    image.setMode('500');
    expect(await pingDetector(model)).toMatchObject({
      reachable: true,
      authenticated: true,
      contractValid: false,
      error: 'http_error'
    });
    image.setMode('oversize');
    expect(await pingDetector(model)).toMatchObject({ reachable: true, error: 'too_large' });
    image.setMode('slow');
    expect(await pingDetector(model, { timeoutMs: 200 })).toMatchObject({
      reachable: false,
      authenticated: false,
      contractValid: false,
      error: 'timeout'
    });
  });

  test('a refused detector URL is reported, and nothing is sent', async () => {
    const refused = {
      ...model,
      contentMarking: {
        text: {
          by: 'ihub',
          scheme: 'vllm-gumbel',
          detectorUrl: 'http://169.254.169.254/watermark/v1/detect'
        }
      }
    };
    expect(await pingDetector(refused)).toMatchObject({
      reachable: false,
      error: 'url_refused'
    });
  });

  test('the image gets detectorTimeoutMs, a gateway at least the gateway floor', async () => {
    const callModel = jest.fn(async () => ({ latencyMs: 3, checks: [] }));
    const callGateway = jest.fn(async () => gatewayAnswer('NOT_DETECTED'));
    expect(await pingDetector(model, { callModel, callGateway })).toMatchObject({
      reachable: true,
      latencyMs: 3
    });
    expect(callModel).toHaveBeenCalledWith(
      expect.objectContaining({
        url: image.detectUrl,
        apiKey: MODEL_KEY,
        timeoutMs: DETECTOR_TIMEOUT_MS
      })
    );
    await pingDetector(gatewayModel, { callModel, callGateway });
    expect(callGateway).toHaveBeenCalledWith(
      expect.objectContaining({
        url: gateway.url,
        apiKey: MODEL_KEY,
        timeoutMs: GATEWAY_MIN_TIMEOUT_MS
      })
    );
    expect(callModel).toHaveBeenCalledTimes(1);
  });

  test('an explicit timeout (the status probe) applies to both routes', async () => {
    const callModel = jest.fn(async () => ({ latencyMs: 1, checks: [] }));
    const callGateway = jest.fn(async () => gatewayAnswer('NOT_DETECTED'));
    await pingDetector(model, { callModel, callGateway, timeoutMs: 3000 });
    await pingDetector(gatewayModel, { callModel, callGateway, timeoutMs: 3000 });
    expect(callModel.mock.calls[0][0].timeoutMs).toBe(3000);
    expect(callGateway.mock.calls[0][0].timeoutMs).toBe(3000);
  });

  test('a model not marked by iHub, or without a derivable endpoint, is not configured', async () => {
    const provider = { ...model, contentMarking: { text: { by: 'provider' } } };
    await expect(pingDetector(provider)).rejects.toMatchObject({
      code: 'WATERMARK_DETECTOR_NOT_CONFIGURED'
    });
    await expect(pingDetector({ ...model, url: 'not a url' })).rejects.toMatchObject({
      code: 'WATERMARK_DETECTOR_NOT_CONFIGURED'
    });
    const callModel = jest.fn(async () => {
      throw new ServiceError('WATERMARK_DETECTOR_NOT_CONFIGURED', 'No detector URL');
    });
    await expect(pingDetector(model, { callModel })).rejects.toMatchObject({
      code: 'WATERMARK_DETECTOR_NOT_CONFIGURED'
    });
  });
});

describe('runSelfTest', () => {
  test('samples at temperature 1 whatever the model sets and finds the watermark', async () => {
    image.markText(ANSWER, 'key-2026-11');
    const result = await runSelfTest(model, { llmClient: fake, user: { id: 'admin' } });
    const [call] = fake.complete.mock.calls[0];
    expect(call.model.sampling).toEqual({ temperature: 1 });
    expect(call.options).toEqual({ maxTokens: SELF_TEST_MAX_TOKENS });
    expect(call.retries).toBe(0);
    expect(call.telemetry).toEqual({
      kind: 'diagnostic',
      purpose: 'watermark-self-test',
      user: { id: 'admin' }
    });
    expect(model.sampling).toEqual({ temperature: 0 }); // the stored model is untouched
    expect(result).toEqual({
      ok: true,
      diagnosis: SELF_TEST_DIAGNOSIS.WATERMARK_FOUND,
      status: 'detected',
      matchedKeyLabel: 'key-2026-11',
      // 1e-9 x 2 checks (gumbel and dual_key_gumbel of the one key)
      pValue: 2e-9,
      scoredTokens: 390
    });
    // The raw answer goes to the detector.
    expect(image.calls[0].body).toEqual({ text: ANSWER });
  });

  test('no_watermark_found, too_short and detector_unreachable at the image', async () => {
    expect(await runSelfTest(model, { llmClient: fake })).toMatchObject({
      ok: false,
      diagnosis: 'no_watermark_found',
      status: 'not_detected'
    });
    fake.complete.mockResolvedValue({ content: SHORT, marking: { text: { applied: true } } });
    expect(await runSelfTest(model, { llmClient: fake })).toMatchObject({
      ok: false,
      diagnosis: 'too_short',
      status: 'too_short'
    });
    fake.complete.mockResolvedValue({ content: ANSWER, marking: { text: { applied: true } } });
    for (const mode of ['500', '401', 'empty']) {
      image.setMode(mode);
      expect(await runSelfTest(model, { llmClient: fake })).toEqual({
        ok: false,
        scoredTokens: 0,
        status: 'unavailable',
        diagnosis: 'detector_unreachable'
      });
    }
  });

  test('not_applied when the model did not watermark; the detector is not asked', async () => {
    fake.complete.mockResolvedValue({
      content: ANSWER,
      marking: { text: { by: 'ihub', applied: false, reason: 'greedy' } }
    });
    expect(await runSelfTest(model, { llmClient: fake })).toEqual({
      ok: false,
      scoredTokens: 0,
      status: 'not_configured',
      diagnosis: 'not_applied',
      reason: 'greedy'
    });
    fake.complete.mockResolvedValue({ content: ANSWER });
    expect((await runSelfTest(model, { llmClient: fake })).diagnosis).toBe('not_applied');
    expect(image.calls).toHaveLength(0);
  });

  test('through the gateway: its verdict decides, with the gateway timeout', async () => {
    const callGateway = jest.fn(async () =>
      gatewayAnswer('DETECTED', {
        result: {
          detector: 'gemma',
          keyLabel: 'key-2027-03',
          reportedBy: [{ detector: 'gemma', keyLabel: 'key-2027-03' }],
          algorithm: 'gumbel',
          pValue: 3e-9,
          numScoredTokens: 390
        }
      })
    );
    expect(await runSelfTest(gatewayModel, { llmClient: fake, callGateway })).toEqual({
      ok: true,
      diagnosis: 'watermark_found',
      status: 'detected',
      matchedKeyLabel: 'key-2027-03',
      pValue: 3e-9,
      scoredTokens: 390
    });
    expect(callGateway).toHaveBeenCalledWith(
      expect.objectContaining({
        url: gateway.url,
        apiKey: MODEL_KEY,
        text: ANSWER,
        timeoutMs: GATEWAY_MIN_TIMEOUT_MS
      })
    );
  });

  test('through the gateway: UNCLEAR and a failed call', async () => {
    const unclear = reasons => jest.fn(async () => gatewayAnswer('UNCLEAR', { reasons }));
    expect(
      (
        await runSelfTest(gatewayModel, {
          llmClient: fake,
          callGateway: unclear(['TOO_FEW_SCORED_TOKENS'])
        })
      ).diagnosis
    ).toBe('too_short');
    expect(
      (
        await runSelfTest(gatewayModel, {
          llmClient: fake,
          callGateway: unclear(['DETECTOR_UNAVAILABLE'])
        })
      ).diagnosis
    ).toBe('detector_unreachable');
    expect(
      (
        await runSelfTest(gatewayModel, {
          llmClient: fake,
          callGateway: jest.fn(async () => gatewayAnswer('NOT_DETECTED'))
        })
      ).diagnosis
    ).toBe('no_watermark_found');
    const down = jest.fn(async () => {
      throw new ServiceError('WATERMARK_DETECTOR_UNREACHABLE', 'down');
    });
    expect(await runSelfTest(gatewayModel, { llmClient: fake, callGateway: down })).toMatchObject({
      ok: false,
      diagnosis: 'detector_unreachable',
      status: 'unavailable'
    });
    const misconfigured = jest.fn(async () => {
      throw new ServiceError('WATERMARK_DETECTOR_NOT_CONFIGURED', 'no url');
    });
    await expect(
      runSelfTest(gatewayModel, { llmClient: fake, callGateway: misconfigured })
    ).rejects.toMatchObject({ code: 'WATERMARK_DETECTOR_NOT_CONFIGURED' });
  });

  test('through the real gateway mock: watermark_found with the key file', async () => {
    gateway.markText(ANSWER, 'key-2026-11');
    expect(await runSelfTest(gatewayModel, { llmClient: fake })).toMatchObject({
      ok: true,
      diagnosis: 'watermark_found',
      matchedKeyLabel: 'key-2026-11'
    });
    expect(image.calls).toHaveLength(0);
  });

  test('a model without a detection endpoint does not generate at all', async () => {
    await expect(
      runSelfTest({ ...model, url: 'not a url' }, { llmClient: fake })
    ).rejects.toMatchObject({ code: 'WATERMARK_DETECTOR_NOT_CONFIGURED' });
    expect(fake.complete).not.toHaveBeenCalled();
  });
});

describe('admin routes', () => {
  test('need an admin', async () => {
    expect((await request(app).get(BASE)).status).toBe(401);
    expect((await request(app).post(`${BASE}/vl/_test`)).status).toBe(401);
    expect((await request(app).post(`${BASE}/vl/_self-test`)).status).toBe(401);
  });

  test('list shows the static route of every iHub model, with no network call', async () => {
    setModels([
      ...defaultModels(),
      { ...model, id: 'off', enabled: false },
      { ...model, id: 'nourl', url: 'not a url' },
      {
        ...model,
        id: 'refused',
        contentMarking: {
          text: {
            by: 'ihub',
            scheme: 'vllm-gumbel',
            detectorUrl: 'http://169.254.169.254/watermark/v1/detect'
          }
        }
      }
    ]);
    const res = await admin(request(app).get(BASE));
    expect(res.status).toBe(200);
    expect(res.body.nextCursor).toBeNull();
    const byId = Object.fromEntries(res.body.items.map(item => [item.modelId, item]));
    expect(Object.keys(byId).sort()).toEqual(['gw', 'nourl', 'off', 'refused', 'vl']);
    expect(byId.vl).toEqual({
      modelId: 'vl',
      detectorApi: 'model',
      detectorUrl: image.detectUrl,
      sendsModelKey: true,
      urlPolicyOk: true
    });
    expect(byId.gw).toEqual({
      modelId: 'gw',
      detectorApi: 'gateway',
      detectorUrl: gateway.url,
      sendsModelKey: true,
      urlPolicyOk: true
    });
    expect(byId.nourl).toEqual({
      modelId: 'nourl',
      detectorApi: 'model',
      detectorUrl: null,
      sendsModelKey: false,
      urlPolicyOk: false,
      urlPolicyProblem: 'No detector URL is configured'
    });
    expect(byId.refused).toMatchObject({ urlPolicyOk: false, sendsModelKey: false });
    expect(byId.refused.urlPolicyProblem).toMatch(/link-local|metadata/);
    expect(image.calls).toHaveLength(0);
    expect(gateway.calls).toHaveLength(0);
    // No key and no setting of iHub's former detector contract.
    expect(JSON.stringify(res.body)).not.toMatch(/apiKey|credentialRef|hasActiveKey|tokenizer/);
    expect(JSON.stringify(res.body)).not.toContain(MODEL_KEY);
  });

  test('_test answers 200 with the result; an unmarked model is 404; no endpoint is 409', async () => {
    const ok = await admin(request(app).post(`${BASE}/vl/_test`));
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ reachable: true, authenticated: true, contractValid: true });
    image.setMode('500');
    const down = await admin(request(app).post(`${BASE}/vl/_test`));
    expect(down.status).toBe(200);
    expect(down.body).toMatchObject({ contractValid: false, error: 'http_error' });
    expect((await admin(request(app).post(`${BASE}/plain/_test`))).status).toBe(404);
    expect((await admin(request(app).post(`${BASE}/nope/_test`))).status).toBe(404);
    setModels([{ ...model, url: 'not a url' }]);
    const none = await admin(request(app).post(`${BASE}/vl/_test`));
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('WATERMARK_DETECTOR_NOT_CONFIGURED');
  });

  test('_self-test is audited as execute, records the route, and logs no key', async () => {
    image.markText(ANSWER, 'key-2026-11');
    const res = await admin(request(app).post(`${BASE}/vl/_self-test`));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      diagnosis: 'watermark_found',
      matchedKeyLabel: 'key-2026-11'
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: 'execute',
      resource: 'watermarkDetector',
      resourceId: 'vl',
      details: { diagnosis: 'watermark_found', matchedKeyLabel: 'key-2026-11' }
    });
    const stored = (await readSelfTests()).vl;
    expect(stored).toMatchObject({
      diagnosis: 'watermark_found',
      state: 'passed',
      detector: { api: 'model', url: image.detectUrl }
    });
    const everything = JSON.stringify([audits, lines, res.body, stored]);
    expect(everything).not.toContain(MODEL_KEY);
    expect(everything).not.toContain(ANSWER);
  });

  test('a gateway self-test records the gateway route', async () => {
    gateway.markText(ANSWER, 'key-2026-11');
    const res = await admin(request(app).post(`${BASE}/gw/_self-test`));
    expect(res.body.diagnosis).toBe('watermark_found');
    expect((await readSelfTests()).gw.detector).toEqual({ api: 'gateway', url: gateway.url });
  });

  test('_self-test of a model without an endpoint is 409 and records nothing', async () => {
    setModels([{ ...model, url: 'not a url' }]);
    const res = await admin(request(app).post(`${BASE}/vl/_self-test`));
    expect(res.status).toBe(409);
    expect(await readSelfTests()).toEqual({});
    expect(audits).toHaveLength(0);
  });
});
