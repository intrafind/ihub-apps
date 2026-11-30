// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The detector call honours `ssl.ignoreInvalidCertificates` + `ssl.domainWhitelist`
 * (CLAUDE.md, "Outbound Connections and the SSL Whitelist"): a self-signed
 * detector works only when its host is whitelisted. Every call goes through
 * `DetectorClient`, so a bare `fetch` in it would fail this test: iHub's own
 * detector, the if-vllm image's endpoint, the Model Gateway and the OAuth2 token
 * request of a gateway credential.
 */
import { describe, test, expect, beforeAll, afterAll, afterEach, beforeEach } from '@jest/globals';
import https from 'node:https';
import configCache from '../configCache.js';
import { shouldIgnoreSSLForURL } from '../utils/httpConfig.js';
import {
  callDetector,
  callGatewayDetector,
  callModelDetector,
  clearDetectorTokens
} from '../services/provenance/watermark/DetectorClient.js';
import { startMockDetector } from './helpers/mockWatermarkDetector.js';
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

(opensslAvailable ? describe : describe.skip)('detector SSL whitelist: real TLS handshake', () => {
  let certificate;
  let mock;

  beforeAll(async () => {
    certificate = createSelfSignedCertificate();
    const server = https.createServer({ key: certificate.key, cert: certificate.cert });
    mock = await startMockDetector({ token: 'tls-token-1234567', server });
    configCache.setCacheEntry('config/credentials.json', {
      credentials: { d: { id: 'd', type: 'bearer', token: 'tls-token-1234567' } }
    });
  });
  afterAll(async () => {
    await mock.close();
    certificate.remove();
    configCache.setCacheEntry('config/platform.json', {});
  });

  const call = () =>
    callDetector({
      url: mock.url,
      credentialRef: 'd',
      text: 'a b c',
      keys: [{ keyId: 'k', key: 5 }],
      tokenizer: 't',
      timeoutMs: 3000
    });

  test('a whitelisted host with a self-signed certificate succeeds', async () => {
    setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
    const answer = await call();
    expect(answer.results).toHaveLength(1);
  });

  test('a host that is not whitelisted fails the certificate check', async () => {
    setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['detector.internal'] });
    await expect(call()).rejects.toMatchObject({
      code: 'WATERMARK_DETECTOR_UNREACHABLE',
      details: { reason: 'network' }
    });
  });

  test('without the switch even a whitelisted host fails', async () => {
    setSsl({ ignoreInvalidCertificates: false, domainWhitelist: ['127.0.0.1'] });
    await expect(call()).rejects.toMatchObject({ code: 'WATERMARK_DETECTOR_UNREACHABLE' });
  });
});

(opensslAvailable ? describe : describe.skip)(
  'image, gateway and token SSL whitelist: real TLS handshake',
  () => {
    const OAUTH = { clientId: 'ihub', clientSecret: 'client-secret-tls', accessToken: 'jwt-tls' };
    let certificate;
    let image;
    let gateway;

    beforeAll(async () => {
      certificate = createSelfSignedCertificate();
      const tls = () => https.createServer({ key: certificate.key, cert: certificate.cert });
      image = await startMockModelDetector({ apiKey: 'model-key-tls', server: tls() });
      // The token endpoint is served by the gateway mock: one TLS server for both.
      gateway = await startMockModelGateway({ oauth: OAUTH, server: tls() });
    });
    afterAll(async () => {
      await image.close();
      await gateway.close();
      certificate.remove();
      configCache.setCacheEntry('config/platform.json', {});
    });
    beforeEach(() => {
      clearDetectorTokens();
      image.calls.length = 0;
      gateway.calls.length = 0;
      gateway.tokenCalls.length = 0;
      configCache.setCacheEntry('config/credentials.json', {
        credentials: {
          tls: {
            id: 'tls',
            type: 'oauth2',
            tokenUrl: gateway.tokenUrl,
            clientId: OAUTH.clientId,
            clientSecret: OAUTH.clientSecret,
            grantType: 'client_credentials'
          }
        }
      });
    });

    const callImage = () =>
      callModelDetector({
        url: image.detectUrl,
        apiKey: 'model-key-tls',
        text: 'a b c',
        timeoutMs: 3000
      });
    const callGateway = () =>
      callGatewayDetector({
        url: gateway.url,
        credentialRef: 'tls',
        text: 'a b c',
        timeoutMs: 3000
      });

    test('whitelisted: the image, the gateway and its token endpoint answer', async () => {
      setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
      expect((await callImage()).checks.length).toBeGreaterThan(0);
      expect((await callGateway()).verdict).toBeDefined();
      expect(gateway.tokenCalls).toHaveLength(1);
    });

    test('not whitelisted: the image and the token request fail the certificate check', async () => {
      setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['detector.internal'] });
      await expect(callImage()).rejects.toMatchObject({
        code: 'WATERMARK_DETECTOR_UNREACHABLE',
        details: { reason: 'network' }
      });
      await expect(callGateway()).rejects.toMatchObject({
        code: 'WATERMARK_DETECTOR_UNREACHABLE',
        details: { reason: 'token' }
      });
      expect(gateway.calls).toHaveLength(0);
    });
  }
);
