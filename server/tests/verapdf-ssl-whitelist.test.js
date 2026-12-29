// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The check with veraPDF honours `ssl.ignoreInvalidCertificates` and
 * `ssl.domainWhitelist` (CLAUDE.md, "Outbound Connections and the SSL Whitelist").
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import configCache from '../configCache.js';
import { checkWithVeraPdf } from '../services/documents/accessibility/service/veraPdfCheck.js';
import { createSelfSignedCertificate, opensslAvailable } from './helpers/selfSignedCertificate.js';

const ANSWER = JSON.stringify({
  report: { jobs: [{ validationResult: [{ compliant: true, details: { ruleSummaries: [] } }] }] }
});

describe('veraPDF with a certificate of its own', { skip: !opensslAvailable }, () => {
  const bodies = [];
  let certificate;
  let server;

  before(async () => {
    certificate = createSelfSignedCertificate();
    server = https.createServer(
      { key: certificate.key, cert: certificate.cert },
      async (request, response) => {
        const parts = [];
        for await (const part of request) parts.push(part);
        bodies.push(Buffer.concat(parts).toString('latin1'));
        response.writeHead(200, { 'content-type': 'application/json' }).end(ANSWER);
      }
    );
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  });
  after(() => {
    server.closeAllConnections();
    server.close();
    certificate.remove();
    configCache.setCacheEntry('config/platform.json', {});
  });

  const check = domainWhitelist => {
    configCache.setCacheEntry('config/platform.json', {
      ssl: { ignoreInvalidCertificates: true, domainWhitelist }
    });
    const url = `https://127.0.0.1:${server.address().port}`;
    return checkWithVeraPdf(Buffer.from('%PDF-1.7 copy'), { url });
  };

  it('is asked when its host is whitelisted, with the whole file', async () => {
    assert.equal((await check(['127.0.0.1'])).state, 'passed');
    assert.match(bodies[0], /name="file"; filename="document\.pdf"[^]*%PDF-1\.7 copy/);
  });

  it('is not asked when another host is whitelisted', async () => {
    bodies.length = 0;
    assert.equal((await check(['verapdf.internal'])).state, 'unavailable');
    assert.equal(bodies.length, 0);
  });
});
