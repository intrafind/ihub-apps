// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The detector call honours `ssl.ignoreInvalidCertificates` + `ssl.domainWhitelist`
 * (CLAUDE.md, "Outbound Connections and the SSL Whitelist"): a self-signed
 * detector works only when its host is whitelisted. Every call goes through
 * `DetectorClient`, so a bare `fetch` in it would fail this test: the if-vllm
 * image's endpoint and the iFinder Model Gateway's detection endpoint.
 */
import { describe, test, expect, beforeAll, afterAll, afterEach, beforeEach } from '@jest/globals';
import https from 'node:https';
import configCache from '../configCache.js';
import { shouldIgnoreSSLForURL } from '../utils/httpConfig.js';
import {
  callGatewayDetector,
  callModelDetector
} from '../services/provenance/watermark/DetectorClient.js';
import { startMockModelDetector } from './helpers/mockModelDetector.js';
import { startMockModelGateway } from './helpers/mockModelGateway.js';
import { createSelfSignedCertificate, opensslAvailable } from './helpers/selfSignedCertificate.js';

const setSsl = ssl => configCache.setCacheEntry('config/platform.json', { ssl });

describe('detector SSL whitelist: decision', () => {
  afterEach(() => configCache.setCacheEntry('config/platform.json', {}));

  test('whitelisted host skips verification; others and a disabled switch do not', () => {
    setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['detector.internal'] });
    expect(shouldIgnoreSSLForURL('https://detector.internal/detect')).toBe(true);
    expect(shouldIgnoreSSLForURL('https://other.example/detect')).toBe(false);
    setSsl({ ignoreInvalidCertificates: false, domainWhitelist: ['detector.internal'] });
    expect(shouldIgnoreSSLForURL('https://detector.internal/detect')).toBe(false);
  });
});

(opensslAvailable ? describe : describe.skip)(
  'image and gateway SSL whitelist: real TLS handshake',
  () => {
    const MODEL_KEY = 'model-key-tls-123456';
    let certificate;
    let image;
    let gateway;

    beforeAll(async () => {
      certificate = createSelfSignedCertificate();
      const tls = () => https.createServer({ key: certificate.key, cert: certificate.cert });
      image = await startMockModelDetector({ apiKey: MODEL_KEY, server: tls() });
      gateway = await startMockModelGateway({ apiKey: MODEL_KEY, server: tls() });
    });
    afterAll(async () => {
      await image.close();
      await gateway.close();
      certificate.remove();
      configCache.setCacheEntry('config/platform.json', {});
    });
    beforeEach(() => {
      image.calls.length = 0;
      gateway.calls.length = 0;
    });

    const callImage = () =>
      callModelDetector({
        url: image.detectUrl,
        apiKey: MODEL_KEY,
        text: 'a b c',
        timeoutMs: 3000
      });
    const callGateway = () =>
      callGatewayDetector({ url: gateway.url, apiKey: MODEL_KEY, text: 'a b c', timeoutMs: 3000 });

    test('both mocks really serve https', () => {
      expect(image.detectUrl).toMatch(/^https:\/\//);
      expect(gateway.url).toMatch(/^https:\/\//);
    });

    test('whitelisted: the image and the gateway answer', async () => {
      setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
      expect((await callImage()).checks.length).toBeGreaterThan(0);
      expect((await callGateway()).verdict).toBe('NOT_DETECTED');
      expect(image.calls).toHaveLength(1);
      expect(gateway.calls).toHaveLength(1);
    });

    test('not whitelisted: the image and the gateway fail the certificate check', async () => {
      setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['detector.internal'] });
      for (const call of [callImage, callGateway]) {
        await expect(call()).rejects.toMatchObject({
          code: 'WATERMARK_DETECTOR_UNREACHABLE',
          details: { reason: 'network' }
        });
      }
      // The handshake failed: neither request reached the handler.
      expect(image.calls).toHaveLength(0);
      expect(gateway.calls).toHaveLength(0);
    });

    test('without the switch even a whitelisted host fails', async () => {
      setSsl({ ignoreInvalidCertificates: false, domainWhitelist: ['127.0.0.1'] });
      for (const call of [callImage, callGateway]) {
        await expect(call()).rejects.toMatchObject({
          code: 'WATERMARK_DETECTOR_UNREACHABLE',
          details: { reason: 'network' }
        });
      }
    });
  }
);
