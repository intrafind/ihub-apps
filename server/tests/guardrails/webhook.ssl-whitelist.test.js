// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A guardrail's check service honours `ssl.ignoreInvalidCertificates` +
 * `ssl.domainWhitelist` (CLAUDE.md, "Outbound Connections and the SSL
 * Whitelist"): a self-signed service works only when its host is whitelisted,
 * and a failed handshake is a failure the guardrail's `onError` decides.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import configCache from '../../configCache.js';
import { callWebhook, resetWebhookCircuits } from '../../services/guardrails/detectors/webhook.js';
import { createSelfSignedCertificate, opensslAvailable } from '../helpers/selfSignedCertificate.js';

const setSsl = ssl => configCache.setCacheEntry('config/platform.json', { ssl });

describe(
  'check service over https with a self-signed certificate',
  { skip: !opensslAvailable },
  () => {
    let certificate;
    let server;
    let url;
    let calls = 0;

    before(async () => {
      certificate = createSelfSignedCertificate();
      server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
        calls++;
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ verdict: 'flag', categories: ['customer_data'] }));
        });
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      url = `https://127.0.0.1:${server.address().port}/check`;
    });
    after(async () => {
      await new Promise(resolve => server.close(resolve));
      certificate.remove();
      configCache.setCacheEntry('config/platform.json', {});
    });
    beforeEach(() => {
      calls = 0;
      resetWebhookCircuits();
    });

    const ask = () =>
      callWebhook(
        { url, timeoutMs: 3000 },
        {
          parts: [{ part: 'userMessage', text: 'Kunde K-4711' }],
          stage: 'input',
          guardrailId: 'company-dlp'
        }
      );

    it('a whitelisted host answers', async () => {
      setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
      const findings = await ask();
      assert.equal(findings.length, 1);
      assert.equal(findings[0].label, 'customer_data');
      assert.equal(calls, 1);
    });

    it('a host that is not whitelisted fails the certificate check', async () => {
      setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['dlp.example.internal'] });
      await assert.rejects(ask(), { code: 'WEBHOOK_UNREACHABLE' });
      assert.equal(calls, 0);
    });

    it('without the switch even a whitelisted host fails', async () => {
      setSsl({ ignoreInvalidCertificates: false, domainWhitelist: ['127.0.0.1'] });
      await assert.rejects(ask(), { code: 'WEBHOOK_UNREACHABLE' });
      assert.equal(calls, 0);
    });
  }
);
