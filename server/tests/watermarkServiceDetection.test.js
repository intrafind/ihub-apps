// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * "Is this text ours?" without an iHub key (RAG-1183): iHub holds no watermark
 * key; the vLLM server that marks the text does. Detection goes where the model
 * is served:
 *
 * - `model` route: the detection endpoint built into the model's if-vllm image
 *   (`/watermark/v1/detect` next to the chat URL, or `contentMarking.text.detectorUrl`),
 *   decided with Bonferroni as an iFinder Model Gateway does.
 * - `gateway` route: a model whose chat URL is an iFinder Model Gateway proxy URL
 *   (`…/v1/gateway/proxy/…`) is detected by that gateway
 *   (`<origin><prefix>/v1/gateway/detections/text`), which decides itself.
 *
 * Both routes get the model's API key, and only on the model URL's origin.
 * Detectors are asked once per route, address and key source. No key reaches a
 * request body or a log line.
 */
import { jest, describe, test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';

process.env.TOKEN_ENCRYPTION_KEY = 'f'.repeat(64);

const lines = [];
// Every line of the whole file, for the final check; `lines` is per test.
const allLines = [];
const capture = level => (message, meta) => {
  const line = JSON.stringify({ level, message, meta });
  lines.push(line);
  allLines.push(line);
};
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: capture('i'), warn: capture('w'), error: capture('e'), debug: capture('d') }
}));

const { default: configCache } = await import('../configCache.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { startMockModelGateway } = await import('./helpers/mockModelGateway.js');
const { startMockModelDetector } = await import('./helpers/mockModelDetector.js');
const { pinnedDetectorLookup } =
  await import('../services/provenance/watermark/detectorUrlPolicy.js');
const {
  combineVerdicts,
  decideFromGateway,
  DETECTOR_API,
  detectorConfigOf,
  detectWatermark,
  distinctDetectors,
  evaluateChecks,
  GATEWAY_DETECT_PATH,
  GATEWAY_MIN_TIMEOUT_MS,
  gatewayDetectorUrl,
  gatewayTimeoutMs,
  isGatewayProxyUrl,
  listDetectorConfigs,
  MODEL_DETECT_PATH,
  modelDetectorApiKey,
  modelDetectorUrl,
  WATERMARK_STATUS
} = await import('../services/provenance/watermark/detect.js');
const { planTextWatermark } = await import('../services/provenance/watermark/watermarkPlan.js');
const { runSelfTest, pingDetector } = await import('../services/provenance/watermark/selfTest.js');

const MODEL_KEY = 'vllm-api-key-test-123456';
const PROVIDER_KEY = 'gateway-provider-key-654321';
const TEXT = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
const SHORT = 'only a few words here';
// Never marked in a mock.
const UNMARKED = Array.from({ length: 200 }, (_, i) => `plain${i}`).join(' ');

let image; // requires MODEL_KEY
let openImage; // requires no key: records whichever key it gets
let gateway; // requires MODEL_KEY
let providerGateway; // requires PROVIDER_KEY (the gateway provider entry's key)
let prefixedGateway; // behind a reverse proxy path, requires MODEL_KEY

// `ihub.watermark.detections`, recorded by `detectWatermark`.
const detections = [];

/** A model marked by iHub whose chat goes straight to an if-vllm image. */
function imageModel({ id = 'gemma', url = image.chatUrl, apiKey = MODEL_KEY, extra = {} } = {}) {
  return {
    id,
    provider: 'local',
    modelId: 'org/model',
    url,
    ...(apiKey ? { apiKey } : {}),
    contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel', ...extra } }
  };
}

/** A model marked by iHub whose chat goes through an iFinder Model Gateway's proxy. */
function gatewayModel({
  id = 'gw-gemma',
  url = gateway.proxyUrl,
  apiKey = MODEL_KEY,
  providerId,
  extra = {}
} = {}) {
  return {
    id,
    provider: 'openai',
    ...(providerId ? { providerId } : {}),
    modelId: 'gemma',
    url,
    ...(apiKey ? { apiKey } : {}),
    contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel', ...extra } }
  };
}

function configure({ models = [imageModel()], providers = [], watermark = {} } = {}) {
  configCache.setCacheEntry('config/platform.json', {
    provenance: { watermark: { detectorTimeoutMs: 1000, ...watermark } }
  });
  configCache.setCacheEntry('config/models.json', models);
  configCache.setCacheEntry('config/providers.json', { providers });
  return models[0];
}

const authOf = calls => calls.map(call => call.headers.authorization);

beforeAll(async () => {
  image = await startMockModelDetector({ apiKey: MODEL_KEY, keys: ['key-2026-11', 'key-2027-03'] });
  openImage = await startMockModelDetector();
  gateway = await startMockModelGateway({ apiKey: MODEL_KEY });
  providerGateway = await startMockModelGateway({ apiKey: PROVIDER_KEY });
  prefixedGateway = await startMockModelGateway({ apiKey: MODEL_KEY, prefix: '/ifinder/gw' });
  const counter = { add: (value, labels) => detections.push(labels) };
  initializeMetrics({
    getMeter: () => ({
      createHistogram: () => ({ record: () => {} }),
      createCounter: name => (name === 'ihub.watermark.detections' ? counter : { add: () => {} }),
      createUpDownCounter: () => ({ add: () => {} }),
      createObservableGauge: () => ({ addCallback: () => {} })
    })
  });
});
afterAll(async () => {
  for (const mock of [image, openImage, gateway, providerGateway, prefixedGateway]) {
    await mock.close();
  }
});
beforeEach(() => {
  for (const mock of [image, openImage, gateway, providerGateway, prefixedGateway]) {
    mock.calls.length = 0;
    mock.setMode('ok');
    mock.clearMarks();
  }
  lines.length = 0;
  detections.length = 0;
  configure();
});

describe('routes: where a model is detected', () => {
  test('the image endpoint is derived from the chat URL, keeping a proxy prefix', () => {
    expect(MODEL_DETECT_PATH).toBe('/watermark/v1/detect');
    expect(modelDetectorUrl({ url: 'https://gpu-02.example/v1/chat/completions' })).toBe(
      'https://gpu-02.example/watermark/v1/detect'
    );
    expect(modelDetectorUrl({ url: 'https://proxy.example/gemma/v1/chat/completions' })).toBe(
      'https://proxy.example/gemma/watermark/v1/detect'
    );
    expect(modelDetectorUrl({ url: 'https://proxy.example/gemma//v1/chat/completions' })).toBe(
      'https://proxy.example/gemma/watermark/v1/detect'
    );
    expect(modelDetectorUrl({ url: 'http://10.0.0.5:8000/v1' })).toBe(
      'http://10.0.0.5:8000/watermark/v1/detect'
    );
    expect(modelDetectorUrl({ url: 'http://10.0.0.5:8000' })).toBe(
      'http://10.0.0.5:8000/watermark/v1/detect'
    );
    expect(modelDetectorUrl({ url: 'not a url' })).toBeNull();
    expect(modelDetectorUrl({})).toBeNull();
  });

  test.each([
    ['https://gw.example:9614/v1/gateway/proxy/openai/v1/chat/completions', true],
    ['https://proxy.example/ifinder/v1/gateway/proxy/x/v1/chat/completions', true],
    ['https://gpu-02.example/v1/chat/completions', false],
    // Only the path counts: a host or a query that says "gateway" is no gateway.
    ['https://v1-gateway.example/v1/chat/completions', false],
    ['https://gpu.example/v1/chat/completions?next=/v1/gateway/', false],
    ['not a url', false],
    [undefined, false]
  ])('isGatewayProxyUrl(%s) is %s', (url, expected) => {
    expect(isGatewayProxyUrl(url)).toBe(expected);
  });

  test('the gateway endpoint is derived from a proxy URL, keeping a path prefix', () => {
    expect(GATEWAY_DETECT_PATH).toBe('/v1/gateway/detections/text');
    expect(
      gatewayDetectorUrl({
        url: 'https://gw.example:9614/v1/gateway/proxy/openai/v1/chat/completions'
      })
    ).toBe('https://gw.example:9614/v1/gateway/detections/text');
    expect(
      gatewayDetectorUrl({
        url: 'https://proxy.example/ifinder/model-gateway/v1/gateway/proxy/x/v1/chat/completions'
      })
    ).toBe('https://proxy.example/ifinder/model-gateway/v1/gateway/detections/text');
    expect(
      gatewayDetectorUrl({ url: 'https://proxy.example/pre//v1/gateway/proxy/x/v1/chat' })
    ).toBe('https://proxy.example/pre/v1/gateway/detections/text');
    expect(gatewayDetectorUrl({ url: 'https://gpu-02.example/v1/chat/completions' })).toBeNull();
    expect(gatewayDetectorUrl({ url: 'not a url' })).toBeNull();
  });

  test('a model on an image detects at the image with its own key', () => {
    expect(
      detectorConfigOf(imageModel({ url: 'https://gpu-02.example/v1/chat/completions' }))
    ).toEqual({
      modelId: 'gemma',
      scheme: 'vllm-gumbel',
      keySource: 'model:gemma',
      api: DETECTOR_API.MODEL,
      detectorUrl: 'https://gpu-02.example/watermark/v1/detect',
      sendModelKey: true
    });
  });

  test('a model behind a gateway proxy detects at that gateway with its own key', () => {
    expect(
      detectorConfigOf(
        gatewayModel({
          url: 'https://proxy.example/ifinder/v1/gateway/proxy/openai/v1/chat/completions'
        })
      )
    ).toEqual({
      modelId: 'gw-gemma',
      scheme: 'vllm-gumbel',
      keySource: 'model:gw-gemma',
      api: DETECTOR_API.GATEWAY,
      detectorUrl: 'https://proxy.example/ifinder/v1/gateway/detections/text',
      sendModelKey: true
    });
  });

  test('a detectorUrl on a gateway model goes to the image route instead', () => {
    const elsewhere = detectorConfigOf(
      gatewayModel({
        url: 'https://gw.example:9614/v1/gateway/proxy/openai/v1/chat/completions',
        extra: { detectorUrl: 'https://gpu-02.example/watermark/v1/detect' }
      })
    );
    expect(elsewhere).toMatchObject({
      api: DETECTOR_API.MODEL,
      detectorUrl: 'https://gpu-02.example/watermark/v1/detect',
      // Another origin than the model URL: no key.
      sendModelKey: false
    });
    const sameOrigin = detectorConfigOf(
      gatewayModel({
        url: 'https://gw.example:9614/v1/gateway/proxy/openai/v1/chat/completions',
        extra: { detectorUrl: 'https://gw.example:9614/watermark/v1/detect' }
      })
    );
    expect(sameOrigin).toMatchObject({ api: DETECTOR_API.MODEL, sendModelKey: true });
  });

  test("the model's key goes only to the model URL's own origin", () => {
    const url = 'https://gpu-02.example/v1/chat/completions';
    const at = detectorUrl => detectorConfigOf(imageModel({ url, extra: { detectorUrl } }));
    expect(at('https://gpu-02.example/other/detect').sendModelKey).toBe(true);
    expect(at('https://detector.example/watermark/v1/detect').sendModelKey).toBe(false);
    // Scheme and port are part of the origin.
    expect(at('http://gpu-02.example/watermark/v1/detect').sendModelKey).toBe(false);
    expect(at('https://gpu-02.example:8443/watermark/v1/detect').sendModelKey).toBe(false);
  });

  test('a model with no usable URL and no override has no route', () => {
    expect(detectorConfigOf(imageModel({ url: 'not a url' }))).toMatchObject({
      api: DETECTOR_API.MODEL,
      detectorUrl: null,
      sendModelKey: false
    });
  });

  test('only models marked by iHub have a detector', () => {
    expect(detectorConfigOf({ id: 'x', contentMarking: { text: { by: 'provider' } } })).toBeNull();
    expect(detectorConfigOf({ id: 'x', contentMarking: { text: { by: 'none' } } })).toBeNull();
    expect(detectorConfigOf({ id: 'x' })).toBeNull();
    expect(detectorConfigOf(null)).toBeNull();
  });

  test('the key source is the model when it has its own key, else its provider entry', () => {
    expect(detectorConfigOf(imageModel()).keySource).toBe('model:gemma');
    expect(
      detectorConfigOf(gatewayModel({ apiKey: null, providerId: 'ifinder-gw' })).keySource
    ).toBe('provider:ifinder-gw');
    expect(detectorConfigOf(imageModel({ apiKey: null })).keySource).toBe('provider:local');
  });

  test('the scheme defaults to vllm-gumbel', () => {
    const model = imageModel();
    delete model.contentMarking.text.scheme;
    expect(detectorConfigOf(model).scheme).toBe('vllm-gumbel');
  });

  test('listDetectorConfigs lists the enabled iHub models, or every one on request', () => {
    configure({
      models: [
        imageModel({ id: 'on' }),
        { ...imageModel({ id: 'off' }), enabled: false },
        { id: 'hosted', provider: 'anthropic', contentMarking: { text: { by: 'provider' } } }
      ]
    });
    expect(listDetectorConfigs().map(config => config.modelId)).toEqual(['on']);
    expect(listDetectorConfigs({ includeDisabled: true }).map(config => config.modelId)).toEqual([
      'on',
      'off'
    ]);
  });

  test('the mark is claimed without an iHub key, and no key id is named', () => {
    const plan = planTextWatermark(imageModel(), { temperature: 0.7 }, {});
    expect(plan).toEqual({ by: 'ihub', scheme: 'vllm-gumbel', applied: true });
    // Greedy still cannot be marked.
    expect(planTextWatermark(imageModel(), { temperature: 0 }, {}).applied).toBe(false);
  });
});

describe('distinctDetectors: one call per route, address and key source', () => {
  const configs = models => models.map(model => detectorConfigOf(model));

  test('two models on one image with their own keys are asked apart', () => {
    const a = imageModel({ id: 'a', apiKey: 'key-a' });
    const b = imageModel({ id: 'b', apiKey: 'key-b' });
    expect(distinctDetectors(configs([a, b]))).toHaveLength(2);
  });

  test('two models on one image sharing a provider key are asked once', () => {
    const a = imageModel({ id: 'a', apiKey: null });
    const b = imageModel({ id: 'b', apiKey: null });
    expect(distinctDetectors(configs([a, b]))).toHaveLength(1);
  });

  test('two models behind one gateway sharing a provider are asked once', () => {
    const a = gatewayModel({ id: 'a', apiKey: null, providerId: 'ifinder-gw' });
    const b = gatewayModel({ id: 'b', apiKey: null, providerId: 'ifinder-gw' });
    const [only, ...rest] = distinctDetectors(configs([a, b]));
    expect(rest).toHaveLength(0);
    expect(only).toMatchObject({ api: DETECTOR_API.GATEWAY, modelId: 'a' });
  });

  test('two models behind one gateway on different provider entries are asked apart', () => {
    const a = gatewayModel({ id: 'a', apiKey: null, providerId: 'gw-team-a' });
    const b = gatewayModel({ id: 'b', apiKey: null, providerId: 'gw-team-b' });
    expect(distinctDetectors(configs([a, b]))).toHaveLength(2);
  });

  test('a cross-origin override gets no key, so its key source does not matter', () => {
    const extra = { detectorUrl: 'https://detector.example/watermark/v1/detect' };
    const a = imageModel({ id: 'a', apiKey: 'key-a', extra });
    const b = imageModel({ id: 'b', apiKey: 'key-b', extra });
    expect(distinctDetectors(configs([a, b]))).toHaveLength(1);
  });

  test('the image and the gateway route of one origin stay apart; no URL, no detector', () => {
    const viaGateway = gatewayModel({ id: 'gw' });
    const direct = imageModel({ id: 'img', url: 'not a url' });
    const result = distinctDetectors(configs([viaGateway, imageModel({ id: 'i' }), direct]));
    expect(result.map(config => config.api)).toEqual([DETECTOR_API.GATEWAY, DETECTOR_API.MODEL]);
  });
});

describe('evaluateChecks (Bonferroni, as the Model Gateway decides)', () => {
  const detector = { scheme: 'vllm-gumbel' };
  const settings = { alpha: 1e-4, minScoredTokens: 200 };
  const check = (keyLabel, pValue, numScoredTokens = 300, algorithm = 'gumbel') => ({
    keyLabel,
    algorithm,
    parameters: { context_width: 4, prf: 'philox' },
    pValue,
    numScoredTokens
  });
  const outcome = checks => ({ detector, checks, tokenizer: 't', vllmVersion: '0.34.0' });

  test('the strongest check times the number of checks must be below alpha', () => {
    // 3e-5 x 2 = 6e-5 < 1e-4: detected, as with the text generated on gpu-02.
    expect(
      evaluateChecks([outcome([check('spike', 3e-5), check('spike', 0.7, 300, 'dual')])], settings)
    ).toMatchObject({
      status: WATERMARK_STATUS.DETECTED,
      keyLabel: 'spike',
      algorithm: 'gumbel',
      pValue: 6e-5,
      checksMade: 2,
      scoredTokens: 300
    });
    // 3e-5 x 4 = 1.2e-4: not below alpha any more.
    const four = [
      check('a', 3e-5),
      check('a', 0.7, 300, 'd'),
      check('b', 0.5),
      check('b', 0.6, 300, 'd')
    ];
    expect(evaluateChecks([outcome(four)], settings)).toMatchObject({
      status: WATERMARK_STATUS.NOT_DETECTED,
      checksMade: 4
    });
  });

  test('a check two images report identically counts once; another result twice', () => {
    const same = [check('k', 3e-5), check('k', 0.7, 300, 'd')];
    expect(evaluateChecks([outcome(same), outcome(same)], settings)).toMatchObject({
      status: WATERMARK_STATUS.DETECTED,
      checksMade: 2,
      detectorsChecked: 2
    });
    const other = [check('k', 0.4), check('k', 0.7, 300, 'd')];
    expect(evaluateChecks([outcome(same), outcome(other)], settings).checksMade).toBe(3);
  });

  test('as the gateway since RAG-1190: not the key label or vLLM version, p up to rounding', () => {
    // One key under two file names, from images of two vLLM versions: one check.
    const a = { ...outcome([check('key-2026-11', 3e-5)]), vllmVersion: '0.34.0' };
    const b = { ...outcome([check('current', 3e-5 * (1 + 1e-9))]), vllmVersion: '0.35.0' };
    expect(evaluateChecks([a, b], settings)).toMatchObject({
      checksMade: 1,
      keyLabel: 'key-2026-11'
    });
    // A detector that names no tokenizer shares no check with another one.
    const bare = url => ({
      detector: { ...detector, detectorUrl: url },
      checks: [check('k', 3e-5)]
    });
    expect(evaluateChecks([bare('https://a'), bare('https://b')], settings).checksMade).toBe(2);
  });

  test('checks in one bucket give the same verdict in any order', () => {
    // Both p-values round to the same ln p bucket but lie on either side of alpha.
    const below = check('k', 0.999999999e-4);
    const above = check('k', 1.000000001e-4);
    const verdicts = [
      [below, above],
      [above, below]
    ].map(pair => evaluateChecks([outcome([pair[0]]), outcome([pair[1]])], settings));
    expect(verdicts.map(verdict => verdict.checksMade)).toEqual([1, 1]);
    expect(verdicts.map(verdict => verdict.status)).toEqual(['detected', 'detected']);
    expect(verdicts[0].pValue).toBe(verdicts[1].pValue);
  });

  test('too short, a detector down, or not detected', () => {
    expect(evaluateChecks([outcome([check('k', 0.3, 50)])], settings).status).toBe('too_short');
    // An image that answers without results is down, as for the gateway.
    expect(evaluateChecks([outcome([check('k', 0.3)]), outcome([])], settings).status).toBe(
      'unavailable'
    );
    expect(
      evaluateChecks([outcome([check('k', 0.3)]), { detector, error: new Error('x') }], settings)
        .status
    ).toBe('unavailable');
    expect(evaluateChecks([outcome([check('k', 0.3)])], settings)).toMatchObject({
      status: 'not_detected',
      pValue: 0.3
    });
    // A detection holds even with a detector down.
    expect(
      evaluateChecks([outcome([check('k', 1e-9)]), { detector, error: new Error('x') }], settings)
        .status
    ).toBe('detected');
  });
});

describe('decideFromGateway and combineVerdicts', () => {
  const answer = (verdict, reasons = [], extra = {}) => ({
    verdict,
    alpha: 0.01,
    textSha256: 'a'.repeat(64),
    detectedAt: '2026-11-23T10:00:00Z',
    gatewayVersion: '6.9.0',
    schemes: [{ scheme: 'vllm', verdict, unclearReasons: reasons, ...extra }]
  });
  const detector = { scheme: 'vllm-gumbel' };

  test('the verdict maps onto iHub statuses', () => {
    expect(decideFromGateway(answer('NOT_DETECTED'), { detector })).not.toHaveProperty(
      'checksMade'
    );
    expect(decideFromGateway(answer('NOT_DETECTED'), { detector }).status).toBe('not_detected');
    expect(
      decideFromGateway(answer('UNCLEAR', ['TOO_FEW_SCORED_TOKENS']), { detector }).status
    ).toBe('too_short');
    expect(
      decideFromGateway(answer('UNCLEAR', ['DETECTOR_UNAVAILABLE']), { detector }).status
    ).toBe('unavailable');
  });

  test("the gateway's own record and its number of tests are kept", () => {
    const verdict = decideFromGateway(answer('NOT_DETECTED', [], { tests: 3 }), { detector });
    expect(verdict).toMatchObject({
      checksMade: 3,
      detectorsChecked: 1,
      gateway: { verdict: 'NOT_DETECTED', alpha: 0.01, gatewayVersion: '6.9.0' }
    });
  });

  test('a gateway detection names no key file of a scheme that did not detect', () => {
    const result = {
      keyLabel: 'other-key',
      algorithm: 'gumbel',
      pValue: 0.4,
      numScoredTokens: 300
    };
    const detected = {
      ...answer('DETECTED'),
      schemes: [
        { scheme: 'a', verdict: 'DETECTED', unclearReasons: [] },
        { scheme: 'b', verdict: 'NOT_DETECTED', unclearReasons: [], strongestResult: result }
      ]
    };
    const verdict = decideFromGateway(detected, { detector });
    expect(verdict.status).toBe('detected');
    expect(verdict).not.toHaveProperty('keyLabel');
    expect(verdict).not.toHaveProperty('pValue');
  });

  test('a detection wins, then too short, then unavailable, then not detected', () => {
    expect(
      combineVerdicts([{ status: 'unavailable' }, { status: 'detected', pValue: 1e-9 }]).status
    ).toBe('detected');
    // A route that could not decide keeps a negative of another route open.
    expect(combineVerdicts([{ status: 'not_detected' }, { status: 'unavailable' }]).status).toBe(
      'unavailable'
    );
    // "Too short" outranks a route that could not answer.
    expect(combineVerdicts([{ status: 'too_short' }, { status: 'unavailable' }]).status).toBe(
      'too_short'
    );
  });

  test('of two detections the smaller p-value wins; the detectors add up', () => {
    const combined = combineVerdicts([
      { status: 'detected', pValue: 4e-9, source: 'model', detectorsChecked: 2 },
      { status: 'detected', pValue: 2e-9, source: 'gateway', detectorsChecked: 1 }
    ]);
    expect(combined).toMatchObject({ source: 'gateway', pValue: 2e-9, detectorsChecked: 3 });
    const single = { status: 'not_detected', detectorsChecked: 1 };
    expect(combineVerdicts([single])).toBe(single);
  });
});

describe('modelDetectorApiKey', () => {
  test("the model's own key, else its provider entry's key", async () => {
    configure({
      models: [imageModel(), gatewayModel({ apiKey: null, providerId: 'ifinder-gw' })],
      providers: [{ id: 'ifinder-gw', apiKey: PROVIDER_KEY }]
    });
    expect(await modelDetectorApiKey(detectorConfigOf(imageModel()))).toBe(MODEL_KEY);
    expect(
      await modelDetectorApiKey(
        detectorConfigOf(gatewayModel({ apiKey: null, providerId: 'ifinder-gw' }))
      )
    ).toBe(PROVIDER_KEY);
  });

  test('no key for an endpoint on another origin, and none without a detector', async () => {
    const elsewhere = detectorConfigOf(
      imageModel({
        extra: { detectorUrl: 'https://detector.elsewhere.example/watermark/v1/detect' }
      })
    );
    expect(await modelDetectorApiKey(elsewhere)).toBeNull();
    expect(await modelDetectorApiKey(null)).toBeNull();
  });

  test('no key once the model moved to another origin after the detector list was built', async () => {
    configure({ models: [imageModel()] });
    const detector = detectorConfigOf(imageModel());
    // The admin moves the model to another host while the request waits.
    configure({ models: [imageModel({ url: 'https://gpu-09.example/v1/chat/completions' })] });
    expect(await modelDetectorApiKey(detector)).toBeNull();
  });

  test('two models on one provider without own keys share one key source', () => {
    const a = detectorConfigOf(gatewayModel({ id: 'a', apiKey: null, providerId: 'ifinder-gw' }));
    const b = detectorConfigOf(gatewayModel({ id: 'b', apiKey: null, providerId: 'ifinder-gw' }));
    expect(a.keySource).toBe(b.keySource);
    expect(a.keySource).toBe('provider:ifinder-gw');
  });

  test('a disabled model still sends its key (test before enabling)', async () => {
    const disabled = { ...imageModel(), enabled: false };
    configure({ models: [disabled] });
    expect(await modelDetectorApiKey(detectorConfigOf(disabled))).toBe(MODEL_KEY);
  });
});

describe('gateway timeout floor', () => {
  test('iHub waits at least as long as the gateway waits for its detectors', () => {
    expect(gatewayTimeoutMs({ detectorTimeoutMs: 15_000 })).toBe(GATEWAY_MIN_TIMEOUT_MS);
    expect(gatewayTimeoutMs({ detectorTimeoutMs: 1000 })).toBe(GATEWAY_MIN_TIMEOUT_MS);
    expect(gatewayTimeoutMs({ detectorTimeoutMs: 90_000 })).toBe(90_000);
    // 30 s per detector plus 5 s for the discovery of built-in detectors.
    expect(GATEWAY_MIN_TIMEOUT_MS).toBeGreaterThan(35_000);
  });

  test('a gateway slower than detectorTimeoutMs still decides; an image that slow does not', async () => {
    configure({ models: [gatewayModel()] });
    gateway.markText(TEXT, 'key-2026-11');
    gateway.setMode('delayed', { delayMs: 1300 });
    // detectorTimeoutMs is 1000; the gateway answers after 1300 ms.
    expect(await detectWatermark(TEXT)).toMatchObject({ status: 'detected', source: 'gateway' });

    configure({ models: [imageModel()] });
    image.setMode('slow');
    expect((await detectWatermark(TEXT)).status).toBe('unavailable');
  });
});

describe('detectWatermark: the image route', () => {
  test('asks the image with the model API key and names the key file', async () => {
    image.markText(TEXT, 'key-2027-03');
    const result = await detectWatermark(TEXT);
    expect(result).toMatchObject({
      status: 'detected',
      technique: 'gumbel-max',
      keyLabel: 'key-2027-03',
      algorithm: 'gumbel',
      pValue: 4e-9,
      checksMade: 4,
      detectorsChecked: 1,
      source: 'model'
    });
    expect(result.keyId).toBeUndefined();
    expect(image.calls).toHaveLength(1);
    expect(image.calls[0].url).toBe('/watermark/v1/detect');
    expect(image.calls[0].headers.authorization).toBe(`Bearer ${MODEL_KEY}`);
    expect(image.calls[0].body).toEqual({ text: TEXT });
    expect(detections).toEqual([
      { 'ihub.watermark.route': 'model', 'ihub.watermark.status': 'detected' }
    ]);
  });

  test('a short text is too short; an unmarked one is not detected', async () => {
    expect((await detectWatermark(SHORT)).status).toBe('too_short');
    expect(await detectWatermark(UNMARKED)).toMatchObject({
      status: 'not_detected',
      source: 'model'
    });
  });

  test.each([['500'], ['401'], ['badContract'], ['empty']])(
    'an image that answers %s is unavailable',
    async mode => {
      image.setMode(mode);
      expect(await detectWatermark(TEXT)).toEqual({ status: 'unavailable' });
      expect(detections).toEqual([
        { 'ihub.watermark.route': 'none', 'ihub.watermark.status': 'unavailable' }
      ]);
    }
  );

  test('two models on one image with their own keys: two calls, each with its key', async () => {
    configure({
      models: [
        imageModel({ id: 'a', url: openImage.chatUrl, apiKey: 'own-key-a-1234' }),
        imageModel({ id: 'b', url: openImage.chatUrl, apiKey: 'own-key-b-5678' })
      ]
    });
    await detectWatermark(UNMARKED);
    expect(authOf(openImage.calls).sort()).toEqual([
      'Bearer own-key-a-1234',
      'Bearer own-key-b-5678'
    ]);
  });

  test('a cross-origin override is called without the model key', async () => {
    // Same mock, reached under another host name: another origin for iHub.
    const otherOrigin = image.detectUrl.replace('127.0.0.1', 'localhost');
    configure({ models: [imageModel({ extra: { detectorUrl: otherOrigin } })] });
    await detectWatermark(TEXT);
    expect(image.calls.length).toBeGreaterThan(0);
    for (const call of image.calls) expect(call.headers.authorization).toBeUndefined();
  });

  test('a model behind a reverse proxy path is detected under that path', async () => {
    const proxied = await startMockModelDetector({ apiKey: MODEL_KEY, prefix: '/llm/gemma' });
    try {
      configure({ models: [imageModel({ url: proxied.chatUrl })] });
      proxied.markText(TEXT, 'key-2026-11');
      expect((await detectWatermark(TEXT)).status).toBe('detected');
      expect(proxied.calls[0].url).toBe('/llm/gemma/watermark/v1/detect');
    } finally {
      await proxied.close();
    }
  });
});

describe('detectWatermark: the gateway route', () => {
  test('a gateway proxy model is detected by that gateway, with the model key', async () => {
    configure({ models: [gatewayModel()] });
    gateway.markText(TEXT, 'key-2026-11');
    expect(await detectWatermark(TEXT)).toMatchObject({
      status: 'detected',
      keyLabel: 'key-2026-11',
      pValue: 2e-9,
      checksMade: 2,
      detectorsChecked: 1,
      source: 'gateway',
      gateway: { verdict: 'DETECTED', gatewayVersion: '6.9.0' }
    });
    expect(gateway.calls).toHaveLength(1);
    expect(gateway.calls[0].url).toBe('/v1/gateway/detections/text');
    expect(gateway.calls[0].headers.authorization).toBe(`Bearer ${MODEL_KEY}`);
    expect(gateway.calls[0].body).toEqual({ text: TEXT });
    expect(image.calls).toHaveLength(0);
    expect(detections).toEqual([
      { 'ihub.watermark.route': 'gateway', 'ihub.watermark.status': 'detected' }
    ]);
  });

  test('a gateway behind a path prefix is asked under that prefix', async () => {
    configure({ models: [gatewayModel({ url: prefixedGateway.proxyUrl })] });
    prefixedGateway.markText(TEXT, 'key-2026-11');
    expect((await detectWatermark(TEXT)).status).toBe('detected');
    expect(prefixedGateway.calls.map(call => call.url)).toEqual([
      '/ifinder/gw/v1/gateway/detections/text'
    ]);
  });

  test('a detectorUrl on a gateway model goes to that image, not to the gateway', async () => {
    configure({
      models: [gatewayModel({ extra: { detectorUrl: openImage.detectUrl } })]
    });
    openImage.markText(TEXT, 'key-2026-11');
    expect(await detectWatermark(TEXT)).toMatchObject({ status: 'detected', source: 'model' });
    expect(gateway.calls).toHaveLength(0);
    expect(openImage.calls).toHaveLength(1);
    // Another port is another origin than the model URL: no key.
    expect(openImage.calls[0].headers.authorization).toBeUndefined();
  });

  test('two models behind one gateway sharing a provider: one call with the provider key', async () => {
    configure({
      models: [
        gatewayModel({ id: 'a', url: providerGateway.proxyUrl, apiKey: null, providerId: 'gw' }),
        gatewayModel({ id: 'b', url: providerGateway.proxyUrl, apiKey: null, providerId: 'gw' })
      ],
      providers: [{ id: 'gw', apiKey: PROVIDER_KEY }]
    });
    providerGateway.markText(TEXT, 'key-2026-11');
    expect((await detectWatermark(TEXT)).status).toBe('detected');
    expect(authOf(providerGateway.calls)).toEqual([`Bearer ${PROVIDER_KEY}`]);
  });

  test('a gateway model without any key calls without an Authorization header', async () => {
    const open = await startMockModelGateway();
    try {
      configure({
        models: [gatewayModel({ url: open.proxyUrl, apiKey: null, providerId: 'none' })]
      });
      await detectWatermark(TEXT);
      expect(open.calls).toHaveLength(1);
      expect(open.calls[0].headers.authorization).toBeUndefined();
    } finally {
      await open.close();
    }
  });

  test.each([
    ['short', 'too_short'],
    ['detectorsDown', 'unavailable']
  ])('an UNCLEAR gateway (%s) is %s', async (mode, status) => {
    configure({ models: [gatewayModel()] });
    gateway.setMode(mode);
    expect(await detectWatermark(TEXT)).toMatchObject({ status, source: 'gateway' });
  });

  test.each([['unavailable'], ['401'], ['badContract']])(
    'a gateway that answers %s is unavailable',
    async mode => {
      configure({ models: [gatewayModel()] });
      gateway.setMode(mode);
      expect(await detectWatermark(TEXT)).toEqual({ status: 'unavailable' });
    }
  );
});

describe('detectWatermark: image and gateway together', () => {
  const both = () =>
    configure({ models: [imageModel({ id: 'direct' }), gatewayModel({ id: 'proxied' })] });

  test('each route is asked once', async () => {
    both();
    await detectWatermark(UNMARKED);
    expect(image.calls).toHaveLength(1);
    expect(gateway.calls).toHaveLength(1);
  });

  test('the gateway detects, the image does not: detected by the gateway', async () => {
    both();
    gateway.markText(TEXT, 'key-2026-11');
    expect(await detectWatermark(TEXT)).toMatchObject({
      status: 'detected',
      source: 'gateway',
      detectorsChecked: 2
    });
  });

  test('the image detects, the gateway does not: detected by the image', async () => {
    both();
    image.markText(TEXT, 'key-2026-11');
    expect(await detectWatermark(TEXT)).toMatchObject({
      status: 'detected',
      source: 'model',
      keyLabel: 'key-2026-11'
    });
  });

  test('both detect: the smaller p-value decides', async () => {
    both();
    image.markText(TEXT, 'key-2026-11'); // 1e-9 x 4 checks = 4e-9
    gateway.markText(TEXT, 'key-2027-03'); // 2e-9, already corrected
    expect(await detectWatermark(TEXT)).toMatchObject({
      status: 'detected',
      source: 'gateway',
      pValue: 2e-9,
      keyLabel: 'key-2027-03'
    });
  });

  test('neither detects: not detected, with both counted', async () => {
    both();
    expect(await detectWatermark(UNMARKED)).toMatchObject({
      status: 'not_detected',
      detectorsChecked: 2
    });
  });

  test('a route that failed altogether keeps "not detected" open', async () => {
    both();
    gateway.setMode('unavailable');
    expect((await detectWatermark(UNMARKED)).status).toBe('unavailable');
    gateway.setMode('ok');
    image.setMode('500');
    expect((await detectWatermark(UNMARKED)).status).toBe('unavailable');
  });

  test('a detection wins over a route that failed', async () => {
    both();
    gateway.setMode('unavailable');
    image.markText(TEXT, 'key-2026-11');
    expect(await detectWatermark(TEXT)).toMatchObject({ status: 'detected', source: 'model' });
  });

  test('too short on one route outranks not detected on the other', async () => {
    both();
    gateway.setMode('short');
    expect((await detectWatermark(UNMARKED)).status).toBe('too_short');
  });

  test("a modelId limits the check to that model's route", async () => {
    both();
    await detectWatermark(UNMARKED, { modelId: 'proxied' });
    expect(gateway.calls).toHaveLength(1);
    expect(image.calls).toHaveLength(0);
  });
});

describe('detectWatermark: nothing to ask', () => {
  test('no model marked by iHub: not configured, no call', async () => {
    configure({ models: [{ id: 'hosted', provider: 'anthropic' }] });
    expect(await detectWatermark(TEXT)).toEqual({ status: 'not_configured' });
    expect(image.calls).toHaveLength(0);
    expect(detections).toEqual([
      { 'ihub.watermark.route': 'none', 'ihub.watermark.status': 'not_configured' }
    ]);
  });

  test('an unknown modelId: not configured', async () => {
    expect((await detectWatermark(TEXT, { modelId: 'nope' })).status).toBe('not_configured');
    expect(image.calls).toHaveLength(0);
  });

  test('a disabled model is not asked by verify', async () => {
    configure({ models: [{ ...imageModel(), enabled: false }] });
    expect((await detectWatermark(TEXT)).status).toBe('not_configured');
    expect(image.calls).toHaveLength(0);
  });
});

describe('ping and self-test against the mocks', () => {
  const llmClient = text => ({
    complete: async () => ({ content: text, marking: { text: { by: 'ihub', applied: true } } })
  });

  test('the image ping sends the sentence only and checks the contract', async () => {
    const model = configure();
    expect(await pingDetector(model)).toMatchObject({
      reachable: true,
      authenticated: true,
      contractValid: true
    });
    expect(Object.keys(image.calls[0].body)).toEqual(['text']);
    image.setMode('401');
    expect(await pingDetector(model)).toMatchObject({ reachable: true, authenticated: false });
  });

  test('the gateway ping goes to the derived gateway endpoint with the model key', async () => {
    const model = configure({ models: [gatewayModel()] });
    expect(await pingDetector(model)).toMatchObject({ reachable: true, contractValid: true });
    expect(gateway.calls[0].url).toBe('/v1/gateway/detections/text');
    expect(gateway.calls[0].headers.authorization).toBe(`Bearer ${MODEL_KEY}`);
    expect(image.calls).toHaveLength(0);
  });

  test('watermark_found with the key file, without any iHub key', async () => {
    const model = configure();
    image.markText(TEXT, 'key-2026-11');
    expect(await runSelfTest(model, { llmClient: llmClient(TEXT) })).toMatchObject({
      ok: true,
      diagnosis: 'watermark_found',
      matchedKeyLabel: 'key-2026-11'
    });
  });

  test('no_watermark_found, too_short and detector_unreachable', async () => {
    const model = configure();
    expect((await runSelfTest(model, { llmClient: llmClient(UNMARKED) })).diagnosis).toBe(
      'no_watermark_found'
    );
    expect((await runSelfTest(model, { llmClient: llmClient(SHORT) })).diagnosis).toBe('too_short');
    image.setMode('500');
    expect((await runSelfTest(model, { llmClient: llmClient(TEXT) })).diagnosis).toBe(
      'detector_unreachable'
    );
  });

  test('through the gateway: watermark_found', async () => {
    const model = configure({ models: [gatewayModel()] });
    gateway.markText(TEXT, 'key-2026-11');
    expect(await runSelfTest(model, { llmClient: llmClient(TEXT) })).toMatchObject({
      ok: true,
      diagnosis: 'watermark_found',
      matchedKeyLabel: 'key-2026-11'
    });
    expect(image.calls).toHaveLength(0);
  });
});

describe('the pinned lookup', () => {
  test('keeps loopback and drops forbidden addresses', async () => {
    const lookup = (addresses, options) =>
      new Promise((resolve, reject) =>
        pinnedDetectorLookup(addresses)('detector', options, (error, address) =>
          error ? reject(error) : resolve(address)
        )
      );
    await expect(lookup(['127.0.0.1'], {})).resolves.toBe('127.0.0.1');
    await expect(lookup(['169.254.169.254', '10.0.0.5'], {})).resolves.toBe('10.0.0.5');
    await expect(lookup(['169.254.169.254'], {})).rejects.toMatchObject({ code: 'ENOTFOUND' });
    await expect(lookup(['10.0.0.5'], { family: 6 })).rejects.toMatchObject({
      code: 'ENOTFOUND'
    });
  });
});

describe('logs', () => {
  test('no line logged in this file holds a key or the text', () => {
    const logged = allLines.join('\n');
    expect(allLines.length).toBeGreaterThan(0);
    for (const secret of [MODEL_KEY, PROVIDER_KEY, 'own-key-a-1234', 'own-key-b-5678', TEXT]) {
      expect(logged).not.toContain(secret);
    }
  });
});
