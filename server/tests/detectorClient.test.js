// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The watermark detector client (#3331, RAG-1183) against the mocks of the two
 * contracts iHub speaks: the if-vllm image's `/watermark/v1/detect`
 * (`callModelDetector`) and an iFinder Model Gateway's
 * `/v1/gateway/detections/text` (`callGatewayDetector`).
 *
 * Both carry the text and the model's API key, so both must: send exactly
 * `{ text }` with the key as a bearer token, refuse redirects, check the URL at
 * call time and pin DNS to the checked addresses, cap and schema-check the
 * response, map every failure to a reason, and never log the key.
 */
import {
  jest,
  describe,
  test,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach
} from '@jest/globals';
import http from 'node:http';
import winston from 'winston';
import configCache from '../configCache.js';
import { addLogTransport } from '../utils/logger.js';
import {
  callGatewayDetector,
  callModelDetector,
  MAX_RESPONSE_BYTES
} from '../services/provenance/watermark/DetectorClient.js';
import { startMockModelDetector } from './helpers/mockModelDetector.js';
import { startMockModelGateway } from './helpers/mockModelGateway.js';

const MODEL_KEY = 'model-api-key-123456';
const TEXT = 'one two three four five six seven eight nine ten';

let image;
let gateway;

// What really reaches the log (after the logger's own redaction), while a test captures.
const logLines = { capturing: false, entries: [] };
addLogTransport(
  new (class extends winston.Transport {
    log(info, callback) {
      if (logLines.capturing) logLines.entries.push(info);
      callback();
    }
  })()
);

/** A plain server answering every request with a fixed body (for contract edge cases). */
async function fixedServer(status, body) {
  const server = http.createServer((req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/detect`,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

/** A server that records whether it was hit (the target of a redirect). */
async function trapServer() {
  const trap = { hit: false };
  const server = http.createServer((req, res) => {
    trap.hit = true;
    res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  trap.url = `http://127.0.0.1:${server.address().port}/steal`;
  trap.close = () => new Promise(resolve => server.close(resolve));
  return trap;
}

beforeAll(async () => {
  image = await startMockModelDetector({ apiKey: MODEL_KEY, keys: ['key-2026-11', 'key-2027-03'] });
  gateway = await startMockModelGateway({ apiKey: MODEL_KEY });
});
afterAll(async () => {
  await image.close();
  await gateway.close();
});
beforeEach(() => {
  image.calls.length = 0;
  gateway.calls.length = 0;
  image.setMode('ok');
  gateway.setMode('ok');
});
afterEach(() => {
  jest.restoreAllMocks();
  configCache.setCacheEntry('config/platform.json', {});
});

const callImage = (overrides = {}) =>
  callModelDetector({
    url: image.detectUrl,
    apiKey: MODEL_KEY,
    text: TEXT,
    timeoutMs: 400,
    ...overrides
  });
const callGateway = (overrides = {}) =>
  callGatewayDetector({
    url: gateway.url,
    apiKey: MODEL_KEY,
    text: TEXT,
    timeoutMs: 400,
    ...overrides
  });

/** The detection endpoint of either mock. */
const urlOf = mock => mock.detectUrl || mock.url;

const CONTRACTS = [
  ['callModelDetector', () => image, callImage],
  ['callGatewayDetector', () => gateway, callGateway]
];

describe('callModelDetector: the if-vllm image contract', () => {
  test('sends only the text, with the model key as bearer, and maps every check', async () => {
    image.markText(TEXT, 'key-2027-03');
    const answer = await callImage();
    expect(image.calls).toHaveLength(1);
    const [sent] = image.calls;
    expect(sent.method).toBe('POST');
    expect(sent.url).toBe('/watermark/v1/detect');
    expect(sent.headers.authorization).toBe(`Bearer ${MODEL_KEY}`);
    expect(sent.headers['content-type']).toBe('application/json');
    // No key, tokenizer or algorithm leaves iHub: the image brings its own.
    expect(sent.body).toEqual({ text: TEXT });

    expect(answer.tokenizer).toBe('org/model@abc1234');
    expect(answer.vllmVersion).toBe('0.34.0');
    expect(typeof answer.latencyMs).toBe('number');
    expect(answer.checks).toHaveLength(4);
    expect(answer.checks).toContainEqual({
      keyLabel: 'key-2027-03',
      algorithm: 'gumbel',
      parameters: { context_width: 4, deduplicate_contexts: true, prf: 'philox' },
      pValue: 1e-9,
      numScoredTokens: 13
    });
    expect(answer.checks.map(check => check.algorithm)).toEqual([
      'gumbel',
      'dual_key_gumbel',
      'gumbel',
      'dual_key_gumbel'
    ]);
  });

  test('a null tokenizer or vLLM version does not discard the results', async () => {
    const server = await fixedServer(200, {
      tokenizer: null,
      vllm_version: null,
      results: [
        {
          key_label: 'k',
          algorithm: 'gumbel',
          parameters: {},
          p_value: 0.2,
          score: null,
          num_scored_tokens: 5
        }
      ]
    });
    try {
      const answer = await callModelDetector({ url: server.url, text: 'x', timeoutMs: 400 });
      expect(answer.tokenizer).toBeNull();
      expect(answer.checks).toEqual([
        { keyLabel: 'k', algorithm: 'gumbel', parameters: {}, pValue: 0.2, numScoredTokens: 5 }
      ]);
    } finally {
      await server.close();
    }
  });

  test.each([
    [
      'a p-value above 1',
      {
        results: [
          { key_label: 'k', algorithm: 'g', parameters: {}, p_value: 2, num_scored_tokens: 1 }
        ]
      }
    ],
    [
      'negative scored tokens',
      {
        results: [
          { key_label: 'k', algorithm: 'g', parameters: {}, p_value: 0.1, num_scored_tokens: -1 }
        ]
      }
    ],
    ['no results array', { tokenizer: 't' }]
  ])('%s does not match the contract', async (_name, body) => {
    const server = await fixedServer(200, body);
    try {
      await expect(
        callModelDetector({ url: server.url, text: 'x', timeoutMs: 400 })
      ).rejects.toMatchObject({
        code: 'WATERMARK_DETECTOR_UNREACHABLE',
        details: { reason: 'bad_response' }
      });
    } finally {
      await server.close();
    }
  });

  test('an image that answers without results is a valid, empty answer', async () => {
    image.setMode('empty');
    const answer = await callImage();
    expect(answer.checks).toEqual([]);
  });
});

describe('callGatewayDetector: the iFinder Model Gateway contract', () => {
  test('sends only the text, with the model key as bearer, and maps the verdict', async () => {
    gateway.markText(TEXT, 'key-2026-11');
    const answer = await callGateway();
    expect(gateway.calls).toHaveLength(1);
    const [sent] = gateway.calls;
    expect(sent.method).toBe('POST');
    expect(sent.url).toBe('/v1/gateway/detections/text');
    expect(sent.headers.authorization).toBe(`Bearer ${MODEL_KEY}`);
    expect(sent.body).toEqual({ text: TEXT });

    expect(answer).toMatchObject({
      verdict: 'DETECTED',
      alpha: 0.001,
      detectedAt: '2026-11-23T10:00:00Z',
      gatewayVersion: '6.9.0'
    });
    expect(answer.textSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(answer.schemes).toEqual([
      {
        scheme: 'vllm',
        verdict: 'DETECTED',
        unclearReasons: [],
        tests: 2,
        strongestResult: {
          // The first reporter names the key file; every reporter is kept.
          detector: 'gemma',
          keyLabel: 'key-2026-11',
          reportedBy: [
            { detector: 'gemma', keyLabel: 'key-2026-11' },
            { detector: 'gemma-image', keyLabel: 'current' }
          ],
          algorithm: 'gumbel',
          pValue: 2e-9,
          numScoredTokens: 13
        }
      }
    ]);
  });

  test('UNCLEAR without a strongest result maps to a scheme without one', async () => {
    gateway.setMode('detectorsDown');
    const answer = await callGateway();
    expect(answer.verdict).toBe('UNCLEAR');
    expect(answer.schemes[0]).toEqual({
      scheme: 'vllm',
      verdict: 'UNCLEAR',
      unclearReasons: ['DETECTOR_UNAVAILABLE'],
      tests: 2
    });
  });

  test('a scheme without an evaluation reports no number of tests', async () => {
    const server = await fixedServer(200, {
      detection: {
        verdict: 'NOT_DETECTED',
        alpha: 0.001,
        text_sha256: 'a'.repeat(64),
        detected_at: '2026-11-23T10:00:00Z',
        gateway_version: '6.9.0',
        schemes: [{ scheme: 'vllm', verdict: 'NOT_DETECTED', unclear_reasons: [] }]
      }
    });
    try {
      const answer = await callGatewayDetector({ url: server.url, text: 'x', timeoutMs: 400 });
      expect(answer.schemes[0]).not.toHaveProperty('tests');
      expect(answer.schemes[0]).not.toHaveProperty('strongestResult');
    } finally {
      await server.close();
    }
  });

  test('a gateway whose detectors all failed (503) is an http_error', async () => {
    gateway.setMode('unavailable');
    await expect(callGateway()).rejects.toMatchObject({
      code: 'WATERMARK_DETECTOR_UNREACHABLE',
      details: { reason: 'http_error', status: 503 }
    });
  });

  test.each([
    ['an unknown verdict', { verdict: 'MAYBE' }],
    ['a text hash that is not sha256', { text_sha256: 'abc' }],
    [
      'a strongest result without reporters',
      {
        schemes: [
          {
            scheme: 'vllm',
            verdict: 'DETECTED',
            unclear_reasons: [],
            strongest_result: {
              reported_by: [],
              algorithm: 'gumbel',
              p_value: 0.1,
              num_scored_tokens: 3
            }
          }
        ]
      }
    ]
  ])('%s does not match the contract', async (_name, override) => {
    const server = await fixedServer(200, {
      detection: {
        verdict: 'NOT_DETECTED',
        alpha: 0.001,
        text_sha256: 'a'.repeat(64),
        detected_at: '2026-11-23T10:00:00Z',
        gateway_version: '6.9.0',
        schemes: [],
        ...override
      }
    });
    try {
      await expect(
        callGatewayDetector({ url: server.url, text: 'x', timeoutMs: 400 })
      ).rejects.toMatchObject({ details: { reason: 'bad_response' } });
    } finally {
      await server.close();
    }
  });
});

describe.each(CONTRACTS)('%s: shared rules', (_name, mockOf, call) => {
  test('refuses before any network call without a URL', async () => {
    await expect(call({ url: undefined })).rejects.toMatchObject({
      code: 'WATERMARK_DETECTOR_NOT_CONFIGURED'
    });
    expect(mockOf().calls).toHaveLength(0);
  });

  test('without an API key the call goes out with no Authorization header', async () => {
    const open =
      mockOf() === image ? await startMockModelDetector() : await startMockModelGateway();
    try {
      await call({ url: urlOf(open), apiKey: null });
      expect(open.calls).toHaveLength(1);
      expect(open.calls[0].headers.authorization).toBeUndefined();
    } finally {
      await open.close();
    }
  });

  test('a wrong API key maps to unauthorized with the status', async () => {
    await expect(call({ apiKey: 'wrong-key-000000' })).rejects.toMatchObject({
      code: 'WATERMARK_DETECTOR_UNREACHABLE',
      details: { reason: 'unauthorized', status: 401 }
    });
  });

  test.each([
    ['401', 'unauthorized'],
    ['badContract', 'bad_response'],
    ['badJson', 'bad_response'],
    ['oversize', 'too_large'],
    ['slow', 'timeout']
  ])('mode %s maps to %s', async (mode, reason) => {
    mockOf().setMode(mode);
    await expect(call({ timeoutMs: 300 })).rejects.toMatchObject({
      code: 'WATERMARK_DETECTOR_UNREACHABLE',
      details: { reason }
    });
  });

  test('the response cap is the documented 64 KiB', () => {
    expect(MAX_RESPONSE_BYTES).toBe(64 * 1024);
  });

  test('a redirect is refused and the second host is never hit', async () => {
    const trap = await trapServer();
    try {
      mockOf().setMode('redirect', { redirectTo: trap.url });
      await expect(call()).rejects.toMatchObject({
        code: 'WATERMARK_DETECTOR_UNREACHABLE',
        details: { reason: 'redirect' }
      });
      expect(trap.hit).toBe(false);
    } finally {
      await trap.close();
    }
  });

  test("the caller's signal aborts a call in flight", async () => {
    mockOf().setMode('slow');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const started = Date.now();
    await expect(call({ signal: controller.signal, timeoutMs: 10_000 })).rejects.toMatchObject({
      code: 'WATERMARK_DETECTOR_UNREACHABLE',
      details: { reason: 'timeout' }
    });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test.each([
    ['plain http to a public address', 'http://detector.example/x', ['93.184.216.34']],
    ['a link-local (cloud metadata) address', 'https://metadata.example/x', ['169.254.169.254']],
    ['credentials in the URL', 'https://user:pw@detector.example/x', ['93.184.216.34']],
    ['a host that does not resolve', 'https://nowhere.example/x', []],
    ['a non-http scheme', 'ftp://detector.example/x', ['93.184.216.34']]
  ])('%s is refused before any call (SSRF policy)', async (_name, url, addresses) => {
    const resolve = jest.fn(async () => addresses);
    await expect(call({ url, resolve })).rejects.toMatchObject({
      code: 'WATERMARK_DETECTOR_UNREACHABLE',
      details: { reason: 'url_refused' }
    });
    expect(mockOf().calls).toHaveLength(0);
  });

  test('DNS is pinned to the addresses the policy checked', async () => {
    // `detector.invalid` never resolves for real: the call can only reach the
    // mock through the pinned lookup of the checked address.
    const target = new URL(urlOf(mockOf()));
    target.hostname = 'detector.invalid';
    const resolve = jest.fn(async () => ['127.0.0.1']);
    await call({ url: target.toString(), resolve });
    expect(resolve).toHaveBeenCalledWith('detector.invalid');
    expect(mockOf().calls).toHaveLength(1);
    expect(mockOf().calls[0].headers.host).toBe(`detector.invalid:${target.port}`);
  });

  test('neither the API key, the text nor a secret URL parameter is ever logged', async () => {
    logLines.entries.length = 0;
    logLines.capturing = true;
    try {
      const base = urlOf(mockOf());
      // A success, a refused key, a secret query parameter and a timeout.
      await call();
      await call({ apiKey: 'wrong-key-000000' }).catch(() => {});
      // Answered, so the success log line of this call is written too: its URL
      // carries no query at all.
      const before = logLines.entries.length;
      await expect(call({ url: `${base}?api_key=query-secret-999` })).resolves.toBeDefined();
      const ownLines = logLines.entries
        .slice(before)
        .filter(entry => entry.component === 'WatermarkDetector');
      expect(ownLines).toHaveLength(1);
      expect(ownLines[0].url).toBe(base);
      mockOf().setMode('slow');
      await call({ timeoutMs: 200 }).catch(() => {});
    } finally {
      logLines.capturing = false;
    }
    const logged = JSON.stringify(logLines.entries);
    expect(logLines.entries.some(entry => entry.component === 'WatermarkDetector')).toBe(true);
    expect(logged).not.toContain(MODEL_KEY);
    expect(logged).not.toContain('wrong-key-000000');
    expect(logged).not.toContain('query-secret-999');
    expect(logged).not.toContain(TEXT);
  });
});
