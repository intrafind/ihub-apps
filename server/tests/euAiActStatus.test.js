// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The status of the EU AI Act overview page (#3329): the pure checks (table
 * driven), the status document against a mock if-vllm image and a mock Model
 * Gateway (up, wrong key, down), the probe cache, no secret anywhere in the
 * answer, auth on the route, and the stored self-test result (outdated once the
 * detection route changed). iHub holds no watermark key, so there is no key row.
 * The SSL whitelist of the detector call itself is covered by
 * `detectorClient.ssl-whitelist.test.js`; the probe only reuses that call, and a
 * source check below keeps a bare `fetch` out of this feature.
 */
import { jest, describe, test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.TOKEN_ENCRYPTION_KEY = 'e'.repeat(64);

const { ServiceError } = await import('../utils/ServiceError.js');
jest.unstable_mockModule('../middleware/adminAuth.js', () => ({
  adminAuth: (req, res, next) =>
    req.headers['x-role'] === 'admin'
      ? ((req.user = { id: 'admin' }), next())
      : next(new ServiceError(req.headers['x-role'] ? 'FORBIDDEN' : 'AUTH_REQUIRED', 'no'))
}));
jest.unstable_mockModule('../services/AuditLogService.js', () => ({
  logAudit: () => ({ id: 'x' })
}));
jest.unstable_mockModule('../services/loop/LLMClient.js', () => ({
  default: { complete: jest.fn() }
}));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info() {}, warn() {}, error() {}, debug() {} }
}));

const { default: configCache } = await import('../configCache.js');
const { startTestStorage } = await import('./helpers/testStorage.js');
const { startMockModelDetector } = await import('./helpers/mockModelDetector.js');
const { startMockModelGateway } = await import('./helpers/mockModelGateway.js');
const { default: configStore } = await import('../services/config/ConfigStore.js');
const { LEVEL, modelChecks, platformChecks, worstLevel } =
  await import('../services/euAiAct/checks.js');
const { clearProbeCache, probeDetector, probeDetectors, PROBE_TIMEOUT_MS } =
  await import('../services/euAiAct/detectorProbe.js');
const { recordSelfTest, selfTestSummary, stateOfDiagnosis, readSelfTests, SELF_TESTS_FILE } =
  await import('../services/euAiAct/selfTestStore.js');
const { buildStatus } = await import('../services/euAiAct/statusService.js');
const { default: registerRoutes } = await import('../routes/admin/euAiAct.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const MODEL_KEY = 'status-model-key-98765432';
let storage;
let image;
let gateway;
let app;

const ihubModel = (extra = {}, overrides = {}) => ({
  id: 'vl',
  enabled: true,
  provider: 'local',
  modelId: 'm',
  name: { en: 'Llama' },
  url: image?.chatUrl || 'http://127.0.0.1:1/v1/chat/completions',
  apiKey: MODEL_KEY,
  contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel', ...extra } },
  ...overrides
});
const gatewayModel = (overrides = {}) =>
  ihubModel({}, { id: 'gw', provider: 'openai', url: gateway.proxyUrl, ...overrides });

beforeAll(async () => {
  storage = await startTestStorage({ prefix: 'ihub-euaiact-' });
  image = await startMockModelDetector({ apiKey: MODEL_KEY });
  gateway = await startMockModelGateway({ apiKey: MODEL_KEY });
  app = express();
  app.use(express.json());
  registerRoutes(app);
  app.use(errorHandler);
});
afterAll(async () => {
  await image.close();
  await gateway.close();
  await storage.stop();
  configCache.setCacheEntry('config/platform.json', {});
});
beforeEach(async () => {
  for (const mock of [image, gateway]) {
    mock.calls.length = 0;
    mock.setMode('ok');
  }
  clearProbeCache();
  await configStore.writeJson(SELF_TESTS_FILE, {});
  configCache.setCacheEntry('config/platform.json', {});
  configCache.setCacheEntry('config/models.json', [ihubModel()]);
});

const ok = { enabled: true, enforce: true, requiredVersion: 3 };
const prov = { storeRecords: true, retentionDays: 365 };
const find = (checks, id) => checks.find(c => c.id === id);

describe('platform checks', () => {
  test.each([
    [
      'defaults',
      {},
      ok,
      prov,
      { 'notice.enabled': 'ok', 'ack.enforcement': 'ok', 'provenance.records': 'ok' }
    ],
    [
      'notice off',
      { aiDisclosure: { firstTurnNotice: { enabled: false } } },
      ok,
      prov,
      { 'notice.enabled': 'warn' }
    ],
    ['ack off', {}, { ...ok, enabled: false }, prov, { 'ack.enabled': 'warn' }],
    ['not enforced', {}, { ...ok, enforce: false }, prov, { 'ack.enforcement': 'warn' }],
    [
      'records not stored',
      {},
      ok,
      { ...prov, storeRecords: false },
      { 'provenance.records': 'warn' }
    ],
    [
      'retention 0 is forever, not a warning',
      {},
      ok,
      { ...prov, retentionDays: 0 },
      { 'provenance.records': 'ok' }
    ]
  ])('%s', (_name, platform, acknowledgements, provenance, expected) => {
    const checks = platformChecks({ platform, acknowledgements, provenance });
    for (const [id, level] of Object.entries(expected)) expect(find(checks, id).level).toBe(level);
    expect(find(checks, 'guardrail.active').level).toBe('ok');
  });

  test('a disabled acknowledgement has no enforcement row', () => {
    const checks = platformChecks({
      platform: {},
      acknowledgements: { ...ok, enabled: false },
      provenance: prov
    });
    expect(find(checks, 'ack.enforcement')).toBeUndefined();
  });
});

describe('model checks', () => {
  const context = (extra = {}) => ({
    probe: { reachable: true, authenticated: true, contractValid: true, latencyMs: 12 },
    urlPolicy: { ok: true },
    selfTest: { state: 'passed' },
    ...extra
  });
  const level = (checks, id) => find(checks, id).level;

  test('marking hints are warnings, never errors', () => {
    const none = modelChecks({ id: 'a', provider: 'openai' }, context());
    expect(level(none, 'model.marking.text')).toBe('warn');
    const noStatement = modelChecks(
      { id: 'b', contentMarking: { text: { by: 'provider', scheme: 'synthid' } } },
      context()
    );
    expect(level(noStatement, 'model.marking.text')).toBe('warn');
    expect(find(noStatement, 'model.marking.text').fix.href).toBe('/admin/models/b');
    const withStatement = modelChecks(
      { id: 'c', contentMarking: { text: { by: 'provider', statementRef: 'doc' } } },
      context()
    );
    expect(level(withStatement, 'model.marking.text')).toBe('ok');
    expect(worstLevel(none.map(c => c.level))).toBe('warn');
  });

  test('a model whose provider declares a mark points at the Sync button of the model', () => {
    const model = { id: 'g', provider: 'google', modelId: 'gemini-3.1-pro' };
    const offered = modelChecks(model, context({ providerDeclares: ['text'] }));
    expect(find(offered, 'model.marking.text').messageKey).toBe(
      'admin.euAiAct.checks.model.markingAvailable'
    );
    expect(level(offered, 'model.marking.text')).toBe('warn');
    expect(find(offered, 'model.marking.text').fix.href).toBe('/admin/models/g?sync=1');
    // Nothing declared (Mistral): the plain hint, no Sync link.
    const plain = modelChecks({ id: 'm', provider: 'mistral' }, context({ providerDeclares: [] }));
    expect(find(plain, 'model.marking.text').messageKey).toBe(
      'admin.euAiAct.checks.model.notMarked'
    );
    expect(find(plain, 'model.marking.text').fix.href).toBe('/admin/models/m');
  });

  test('image marking is checked where the model produces it; read-aloud audio is not marked', () => {
    const image = modelChecks({ id: 'i', supportsImageGeneration: true }, context());
    expect(level(image, 'model.marking.image')).toBe('warn');
    const tts = modelChecks(
      {
        id: 't',
        modelType: 'tts',
        contentMarking: { audio: { by: 'provider', statementRef: 's' } }
      },
      context()
    );
    expect(tts).toEqual([]);
    expect(modelChecks({ id: 's', modelType: 'transcription' }, context())).toEqual([]);
    // An entity model only finds passages for guardrails: it writes nothing.
    expect(modelChecks({ id: 'e', modelType: 'entities' }, context())).toEqual([]);
    // Only models marked "ihub" get the watermark chain.
    expect(find(image, 'model.watermark.detector')).toBeUndefined();
    expect(find(image, 'model.watermark.selftest')).toBeUndefined();
  });

  test('the watermark chain has no key row: the vLLM server holds the key', () => {
    for (const model of [
      ihubModel(),
      ihubModel({}, { url: 'https://gw.example/v1/gateway/proxy/openai/v1/chat/completions' })
    ]) {
      const checks = modelChecks(model, context());
      expect(checks.map(c => c.id)).toEqual([
        'model.marking.text',
        'model.watermark.detector',
        'model.watermark.selftest'
      ]);
      expect(find(checks, 'model.watermark.detector')).toMatchObject({
        level: 'ok',
        messageKey: 'admin.euAiAct.checks.watermark.detectorOk',
        params: { latencyMs: 12 },
        fix: null
      });
      expect(find(checks, 'model.watermark.selftest')).toMatchObject({
        level: 'ok',
        messageKey: 'admin.euAiAct.checks.watermark.selfTestPassed',
        message: '{{model}}: the self-test found the watermark.'
      });
    }
  });

  test('the detector row: refused, not checked, unreachable, unauthorized, bad contract', () => {
    const run = ctx => find(modelChecks(ihubModel(), context(ctx)), 'model.watermark.detector');
    const cases = [
      [{ urlPolicy: { ok: false, reason: 'no http' } }, 'error', 'detectorUrlRefused'],
      [{ probe: undefined }, 'warn', 'detectorNotChecked'],
      [{ probe: { reachable: false, error: 'not_configured' } }, 'warn', 'detectorNotChecked'],
      [{ probe: { reachable: false, error: 'network' } }, 'error', 'detectorUnreachable'],
      // The page's probe waits 3 s; a slower detector is not shown as dead.
      [{ probe: { reachable: false, error: 'timeout' } }, 'warn', 'detectorSlow'],
      [
        { probe: { reachable: true, authenticated: false, keySent: true } },
        'error',
        'detectorUnauthorized'
      ],
      // Same host, but the model has no API key: none was sent, so none was rejected.
      [
        { probe: { reachable: true, authenticated: false, keySent: false } },
        'error',
        'detectorUnauthorizedNoModelKey'
      ],
      [
        { probe: { reachable: true, authenticated: true, contractValid: false } },
        'error',
        'detectorContract'
      ]
    ];
    for (const [ctx, level, key] of cases) {
      expect(run(ctx)).toMatchObject({
        level,
        messageKey: `admin.euAiAct.checks.watermark.${key}`
      });
    }
    expect(run({ urlPolicy: { ok: false, reason: 'no http' } }).params.reason).toBe('no http');
    expect(
      run({ probe: { reachable: false, error: 'refused', checkedAt: 't' } }).params
    ).toMatchObject({ reason: 'refused', checkedAt: 't' });
    // An unreachable detector without a reason is a network problem.
    expect(run({ probe: { reachable: false } }).params.reason).toBe('network');
    expect(
      run({ probe: { reachable: true, authenticated: false, keySent: true } }).message
    ).toContain("model's API key");
    // A detector on another host gets no key: it cannot have rejected one.
    const elsewhere = ihubModel({ detectorUrl: 'https://detector.elsewhere.example/detect' });
    expect(
      find(
        modelChecks(elsewhere, context({ probe: { reachable: true, authenticated: false } })),
        'model.watermark.detector'
      )
    ).toMatchObject({
      level: 'error',
      messageKey: 'admin.euAiAct.checks.watermark.detectorUnauthorizedNoKey'
    });
  });

  test('a failed self-test names what failed', () => {
    const run = diagnosis =>
      find(
        modelChecks(ihubModel(), context({ selfTest: { state: 'failed', diagnosis } })),
        'model.watermark.selftest'
      );
    expect(run('no_watermark_found').messageKey).toBe(
      'admin.euAiAct.checks.watermark.selfTestFailed'
    );
    expect(run('detector_unreachable').messageKey).toBe(
      'admin.euAiAct.checks.watermark.selfTestUnreachable'
    );
    expect(run('not_applied').messageKey).toBe('admin.euAiAct.checks.watermark.selfTestNotApplied');
    for (const diagnosis of ['no_watermark_found', 'detector_unreachable', 'not_applied']) {
      expect(run(diagnosis).level).toBe('error');
    }
  });

  test('without a detection endpoint: a hint, and only a recorded failure is reported', () => {
    // The output is still watermarked; without an endpoint there is no self-test to report.
    const noEndpoint = ihubModel({}, { url: 'not a url' });
    const checks = modelChecks(noEndpoint, context());
    expect(find(checks, 'model.watermark.detector')).toMatchObject({
      level: 'warn',
      messageKey: 'admin.euAiAct.checks.watermark.detectorNotSet'
    });
    expect(find(checks, 'model.watermark.selftest')).toBeUndefined();
    const failedBefore = modelChecks(noEndpoint, context({ selfTest: { state: 'failed' } }));
    expect(find(failedBefore, 'model.watermark.detector').level).toBe('warn');
    expect(find(failedBefore, 'model.watermark.selftest')).toMatchObject({
      level: 'error',
      messageKey: 'admin.euAiAct.checks.watermark.selfTestFailed'
    });
    // A detectorUrl gives a model without a usable URL an endpoint again.
    const withUrl = ihubModel(
      { detectorUrl: 'https://detector.example/watermark/v1/detect' },
      { url: 'not a url' }
    );
    expect(find(modelChecks(withUrl, context()), 'model.watermark.detector').level).toBe('ok');
  });

  test('self-test states map to levels', () => {
    const run = ctx => find(modelChecks(ihubModel(), context(ctx)), 'model.watermark.selftest');
    for (const [state, level, key] of [
      ['passed', 'ok', 'selfTestPassed'],
      ['failed', 'error', 'selfTestFailed'],
      ['inconclusive', 'warn', 'selfTestInconclusive'],
      ['stale', 'warn', 'selfTestStale'],
      ['never', 'warn', 'selfTestNever']
    ]) {
      expect(run({ selfTest: { state } })).toMatchObject({
        level,
        messageKey: `admin.euAiAct.checks.watermark.${key}`
      });
    }
    expect(run({ selfTest: undefined }).messageKey).toBe(
      'admin.euAiAct.checks.watermark.selfTestNever'
    );
    expect(run({ selfTest: { state: 'failed' } }).message).toBe(
      '{{model}}: the last self-test failed: the watermark was not found in the sample text.'
    );
    expect(run({ selfTest: { state: 'stale' } }).message).toContain('detection route changed');
    expect(run({ selfTest: { state: 'never' } }).fix.href).toBe('/admin/eu-ai-act#text-watermark');
  });

  test('every check has a stable id, a messageKey and an english message', () => {
    for (const check of modelChecks(ihubModel(), context())) {
      expect(check.id).toMatch(/^[a-z]+(\.[a-zA-Z]+)+$/);
      expect(check.messageKey).toMatch(/^admin\.euAiAct\.checks\./);
      expect(check.message.length).toBeGreaterThan(5);
      expect([LEVEL.OK, LEVEL.WARN, LEVEL.ERROR]).toContain(check.level);
    }
  });
});

describe('self-test store', () => {
  const imageRoute = { api: 'model', url: 'https://gpu-02.example/watermark/v1/detect' };
  const gatewayRoute = { api: 'gateway', url: 'https://gw.example/v1/gateway/detections/text' };

  test('diagnoses map to states', () => {
    expect(stateOfDiagnosis('watermark_found')).toBe('passed');
    expect(stateOfDiagnosis('too_short')).toBe('inconclusive');
    for (const d of ['no_watermark_found', 'detector_unreachable', 'not_applied']) {
      expect(stateOfDiagnosis(d)).toBe('failed');
    }
    // A diagnosis of iHub's former key store is no pass.
    expect(stateOfDiagnosis('keys_match')).toBe('failed');
  });

  test('a result is stored with its time and route, and holds no key', async () => {
    const now = new Date('2026-11-30T10:00:00.000Z');
    await recordSelfTest('vl', { diagnosis: 'watermark_found' }, { now, detector: imageRoute });
    await recordSelfTest('x', { diagnosis: 'no_watermark_found' }, { now });
    const stored = await readSelfTests();
    expect(stored.vl).toEqual({
      at: '2026-11-30T10:00:00.000Z',
      diagnosis: 'watermark_found',
      state: 'passed',
      detector: imageRoute
    });
    expect(stored.x).toEqual({
      at: '2026-11-30T10:00:00.000Z',
      diagnosis: 'no_watermark_found',
      state: 'failed'
    });
    expect(JSON.stringify(stored)).not.toMatch(/key"|keyId|keyHolder/);
  });

  test('a route without a URL is stored as null', async () => {
    await recordSelfTest('vl', { diagnosis: 'watermark_found' }, { detector: { api: 'model' } });
    expect((await readSelfTests()).vl.detector).toEqual({ api: 'model', url: null });
  });

  test('a failed write never fails the test the admin just ran', async () => {
    const spy = jest.spyOn(configStore, 'updateJson').mockRejectedValue(new Error('disk full'));
    try {
      await expect(
        recordSelfTest('vl', { diagnosis: 'watermark_found' }, { detector: imageRoute })
      ).resolves.toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  test('a pass is stale once the detection route or its address changed', async () => {
    await recordSelfTest('img', { diagnosis: 'watermark_found' }, { detector: imageRoute });
    const stored = await readSelfTests();
    expect(selfTestSummary(stored.img, imageRoute)).toEqual({
      state: 'passed',
      at: stored.img.at,
      diagnosis: 'watermark_found'
    });
    // The model moved behind a gateway after the test: the image was tested, not the gateway.
    expect(selfTestSummary(stored.img, gatewayRoute).state).toBe('stale');
    // Same route, another address.
    expect(
      selfTestSummary(stored.img, { ...imageRoute, url: 'https://gpu-03.example/x' }).state
    ).toBe('stale');
    // Same URL, another route: only the api differs, and that alone makes it stale.
    expect(
      selfTestSummary({ ...stored.img, detector: gatewayRoute }, { ...gatewayRoute, api: 'model' })
        .state
    ).toBe('stale');
  });

  test('every result ages with a route change, a failure too; on its route it stays', async () => {
    await recordSelfTest('short', { diagnosis: 'too_short' }, { detector: imageRoute });
    await recordSelfTest('bad', { diagnosis: 'no_watermark_found' }, { detector: imageRoute });
    const stored = await readSelfTests();
    expect(selfTestSummary(stored.short, imageRoute).state).toBe('inconclusive');
    expect(selfTestSummary(stored.short, gatewayRoute).state).toBe('stale');
    expect(selfTestSummary(stored.bad, imageRoute).state).toBe('failed');
    // A failure on the image says nothing about the gateway; its diagnosis is kept.
    expect(selfTestSummary(stored.bad, gatewayRoute)).toMatchObject({
      state: 'stale',
      diagnosis: 'no_watermark_found'
    });
  });

  test('without a route on either side nothing ages; no entry is never', async () => {
    await recordSelfTest('img', { diagnosis: 'watermark_found' }, { detector: imageRoute });
    const stored = await readSelfTests();
    const { detector: _omit, ...legacy } = stored.img;
    expect(selfTestSummary(legacy, gatewayRoute).state).toBe('passed');
    expect(selfTestSummary(stored.img, null).state).toBe('passed');
    expect(selfTestSummary(stored.img).state).toBe('passed');
    expect(selfTestSummary(undefined, gatewayRoute)).toEqual({
      state: 'never',
      at: null,
      diagnosis: null
    });
  });
});

describe('detector probe', () => {
  test('answers from the cache for 30 s; refresh bypasses it but is rate limited', async () => {
    const model = ihubModel();
    let t = 1_000_000;
    const now = () => t;
    await probeDetector(model, { now });
    await probeDetector(model, { now });
    expect(image.calls).toHaveLength(1);
    t += 6000;
    await probeDetector(model, { now, refresh: true });
    expect(image.calls).toHaveLength(2);
    t += 1000;
    await probeDetector(model, { now, refresh: true });
    expect(image.calls).toHaveLength(2);
    t += 31_000;
    await probeDetector(model, { now });
    expect(image.calls).toHaveLength(3);
  });

  test('pings the image and the gateway with the model key and the short timeout', async () => {
    const callModel = jest.fn(async () => ({ latencyMs: 1, checks: [] }));
    const callGateway = jest.fn(async () => ({ latencyMs: 2 }));
    // The key is the configured model's (looked up by id), as for verify.
    configCache.setCacheEntry('config/models.json', [ihubModel(), gatewayModel()]);
    expect(await probeDetector(ihubModel(), { callModel, callGateway })).toMatchObject({
      reachable: true,
      authenticated: true,
      contractValid: true,
      latencyMs: 1
    });
    expect(await probeDetector(gatewayModel(), { callModel, callGateway })).toMatchObject({
      reachable: true,
      latencyMs: 2
    });
    expect(callModel).toHaveBeenCalledTimes(1);
    expect(callGateway).toHaveBeenCalledTimes(1);
    for (const [args] of [callModel.mock.calls[0], callGateway.mock.calls[0]]) {
      expect(args.timeoutMs).toBe(PROBE_TIMEOUT_MS);
      expect(args.apiKey).toBe(MODEL_KEY);
      // Only a sentence: no key of iHub's former detector contract.
      expect(Object.keys(args).sort()).toEqual(['apiKey', 'text', 'timeoutMs', 'url']);
    }
    expect(callModel.mock.calls[0][0].url).toBe(image.detectUrl);
    expect(callGateway.mock.calls[0][0].url).toBe(gateway.url);
  });

  test('models on one detector with one key source are probed once, other keys apart', async () => {
    const urls = [];
    const callModel = jest.fn(async args => {
      urls.push([args.url, args.apiKey]);
      return { latencyMs: 1, checks: [] };
    });
    const callGateway = jest.fn(async args => {
      urls.push([args.url, args.apiKey]);
      return { latencyMs: 1 };
    });
    const models = [
      // One image, two own keys: two probes.
      ihubModel({}, { id: 'a', apiKey: 'own-key-a' }),
      ihubModel({}, { id: 'b', apiKey: 'own-key-b' }),
      // One gateway, one provider entry: one probe.
      gatewayModel({ id: 'g1', apiKey: undefined, providerId: 'gw' }),
      gatewayModel({ id: 'g2', apiKey: undefined, providerId: 'gw' })
    ];
    configCache.setCacheEntry('config/models.json', models);
    const results = await probeDetectors(models, { callModel, callGateway });
    expect(callModel).toHaveBeenCalledTimes(2);
    expect(callGateway).toHaveBeenCalledTimes(1);
    expect([...results.keys()].sort()).toEqual(['a', 'b', 'g1', 'g2']);
    expect(results.get('g1')).toBe(results.get('g2'));
    expect(
      urls
        .filter(([url]) => url === image.detectUrl)
        .map(([, key]) => key)
        .sort()
    ).toEqual(['own-key-a', 'own-key-b']);
  });

  test('a changed route is not a cache hit', async () => {
    const callModel = jest.fn(async () => ({ latencyMs: 1, checks: [] }));
    const callGateway = jest.fn(async () => ({ latencyMs: 1 }));
    await probeDetector(ihubModel(), { callModel, callGateway });
    // Same model id, now behind the gateway.
    await probeDetector(ihubModel({}, { url: gateway.proxyUrl }), { callModel, callGateway });
    expect(callModel).toHaveBeenCalledTimes(1);
    expect(callGateway).toHaveBeenCalledTimes(1);
  });

  test('a model without a detection endpoint is "not_configured", never thrown', async () => {
    const result = await probeDetector(ihubModel({}, { url: 'not a url' }));
    expect(result).toMatchObject({
      reachable: false,
      authenticated: false,
      contractValid: false,
      latencyMs: null,
      error: 'not_configured'
    });
    expect(typeof result.checkedAt).toBe('string');
  });

  test('a detector that does not answer in time is unreachable', async () => {
    image.setMode('slow');
    const started = Date.now();
    expect(await probeDetector(ihubModel())).toMatchObject({ reachable: false, error: 'timeout' });
    expect(Date.now() - started).toBeLessThan(PROBE_TIMEOUT_MS + 2000);
  });

  test('no bare fetch in the feature (the SSL whitelist rule)', () => {
    const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../services/euAiAct');
    for (const file of fs.readdirSync(dir)) {
      expect(fs.readFileSync(path.join(dir, file), 'utf8')).not.toMatch(
        /\bfetch\(|https?\.request\(/
      );
    }
  });
});

describe('GET /api/admin/eu-ai-act/status', () => {
  const get = (query = '') =>
    request(app).get(`/api/admin/eu-ai-act/status${query}`).set('x-role', 'admin');

  test('needs an admin', async () => {
    expect((await request(app).get('/api/admin/eu-ai-act/status')).status).toBe(401);
    expect(
      (await request(app).get('/api/admin/eu-ai-act/status').set('x-role', 'user')).status
    ).toBe(403);
  });

  test('an image model that answers, before any self-test: detector ok, self-test to run', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.summary.level).toBe('warn');
    expect(find(res.body.checks, 'model.watermark.key')).toBeUndefined();
    expect(find(res.body.checks, 'model.watermark.detector').level).toBe('ok');
    expect(find(res.body.checks, 'model.watermark.selftest').messageKey).toBe(
      'admin.euAiAct.checks.watermark.selfTestNever'
    );
    expect(res.body.models[0]).toMatchObject({
      modelId: 'vl',
      detector: { configured: true, api: 'model', urlOk: true, reachable: true },
      selfTest: { state: 'never' }
    });
    expect(image.calls).toHaveLength(1);
    expect(image.calls[0].headers.authorization).toBe(`Bearer ${MODEL_KEY}`);
  });

  test('a passed self-test on the current route is green; a dead or rejecting detector is red', async () => {
    await recordSelfTest(
      'vl',
      { diagnosis: 'watermark_found' },
      { detector: { api: 'model', url: image.detectUrl } }
    );
    const green = await get('?refresh=true');
    expect(
      green.body.checks
        .filter(c => c.modelId === 'vl' && c.id.startsWith('model.watermark'))
        .map(c => c.level)
    ).toEqual(['ok', 'ok']);
    expect(green.body.summary.level).toBe('ok');

    image.setMode('401');
    clearProbeCache();
    const rejected = await get('?refresh=true');
    expect(rejected.status).toBe(200);
    expect(find(rejected.body.checks, 'model.watermark.detector')).toMatchObject({
      level: 'error',
      messageKey: 'admin.euAiAct.checks.watermark.detectorUnauthorized'
    });

    configCache.setCacheEntry('config/models.json', [
      ihubModel({ detectorUrl: 'http://127.0.0.1:1/watermark/v1/detect' })
    ]);
    clearProbeCache();
    const down = await get('?refresh=true');
    expect(find(down.body.checks, 'model.watermark.detector')).toMatchObject({
      level: 'error',
      messageKey: 'admin.euAiAct.checks.watermark.detectorUnreachable'
    });
    expect(down.body.summary.level).toBe('error');
  });

  test('a model moved behind a gateway after its self-test shows the test as outdated', async () => {
    await recordSelfTest(
      'vl',
      { diagnosis: 'watermark_found' },
      { detector: { api: 'model', url: image.detectUrl } }
    );
    configCache.setCacheEntry('config/models.json', [ihubModel({}, { url: gateway.proxyUrl })]);
    const res = await get();
    expect(res.body.models[0]).toMatchObject({
      detector: { api: 'gateway', reachable: true },
      selfTest: { state: 'stale' }
    });
    expect(find(res.body.checks, 'model.watermark.selftest').messageKey).toBe(
      'admin.euAiAct.checks.watermark.selfTestStale'
    );
    expect(gateway.calls.map(call => call.url)).toEqual(['/v1/gateway/detections/text']);
    expect(image.calls).toHaveLength(0);
  });

  test('a model without a detection endpoint is a hint and is not probed', async () => {
    configCache.setCacheEntry('config/models.json', [ihubModel({}, { url: 'not a url' })]);
    const res = await get();
    expect(find(res.body.checks, 'model.watermark.detector').messageKey).toBe(
      'admin.euAiAct.checks.watermark.detectorNotSet'
    );
    expect(res.body.models[0].detector).toMatchObject({ configured: false, reachable: null });
    expect(image.calls).toHaveLength(0);
  });

  test('a refused URL is reported and never called', async () => {
    configCache.setCacheEntry('config/models.json', [
      ihubModel({ detectorUrl: 'http://169.254.169.254/x' })
    ]);
    const res = await get();
    expect(find(res.body.checks, 'model.watermark.detector')).toMatchObject({
      level: 'error',
      messageKey: 'admin.euAiAct.checks.watermark.detectorUrlRefused'
    });
    expect(res.body.models[0].detector.urlOk).toBe(false);
    expect(image.calls).toHaveLength(0);
  });

  test('disabled models are skipped and counted', async () => {
    configCache.setCacheEntry('config/models.json', [{ ...ihubModel(), enabled: false }]);
    const res = await get();
    expect(res.body.models).toEqual([]);
    expect(res.body.summary.skippedDisabledModels).toBe(1);
  });

  test("never contains the model's API key or a detector URL secret", async () => {
    configCache.setCacheEntry('config/models.json', [ihubModel(), gatewayModel()]);
    const res = await get('?refresh=true');
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(MODEL_KEY);
    expect(text).not.toMatch(/"(key|token|secret|apiKey)"/);
  });

  test('a probe that gave no answer for a model is "not checked", a warning', async () => {
    const status = await buildStatus({
      deps: {
        platform: {},
        models: [ihubModel()],
        probe: async () => new Map(),
        checkUrl: async () => ({ ok: true }),
        acknowledgementSummary: async () => ({
          enabled: true,
          enforce: true,
          requiredVersion: 1,
          acknowledged: 0,
          pending: 0,
          total: 0
        }),
        selfTests: {},
        conformity: { enabled: true }
      }
    });
    expect(find(status.checks, 'model.watermark.detector')).toMatchObject({
      level: 'warn',
      messageKey: 'admin.euAiAct.checks.watermark.detectorNotChecked'
    });
    expect(status.models[0].detector.reachable).toBeNull();
  });

  test('acknowledgement counts and provenance settings are part of the answer', async () => {
    const res = await get();
    expect(res.body.acknowledgements).toMatchObject({ enabled: true, enforced: true });
    expect(res.body.acknowledgements.counts).toHaveProperty('total');
    expect(res.body.provenance.retentionDays).toBe(365);
    expect(
      res.body.summary.counts.error + res.body.summary.counts.warn + res.body.summary.counts.ok
    ).toBe(res.body.checks.length);
  });
});
