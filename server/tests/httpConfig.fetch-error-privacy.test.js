// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A failed `httpFetch` names the host of the request, never its path or query
 * string (slice S1a of the iFinder project browser, plan 4.8, control C5).
 *
 * node-fetch writes the whole URL into its error message
 * (`request to https://host/…/docs/<id>?token=… failed, reason: …`), and every
 * caller that logs the error, puts it into a response or a span hands the
 * document id, the search terms or a signed link's token on. `httpFetch`
 * rewrites the message (and the first line of the stack) to
 * `request to <host> failed, reason: <code or type>` and keeps `code`, `type`,
 * `errno` and `erroredSysCall`, which callers branch on.
 *
 * Covered against real sockets: a closed port, a self-signed TLS server whose
 * host is SSL-whitelisted (it answers) and the same server not whitelisted (the
 * certificate is refused, by code). The SSL whitelist decision itself is
 * unchanged (CLAUDE.md, "Outbound Connections and the SSL Whitelist").
 */
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import http from 'node:http';
import https from 'node:https';
import configCache from '../configCache.js';
import { httpFetch } from '../utils/httpConfig.js';
import { withHostOnlyMessage } from '../utils/urlForLog.js';
import { tlsCertificateErrorCode } from '../utils/connectionErrors.js';
import { isDnsFailure } from '../utils/dnsGuard.js';
import { isCertificateError } from '../services/integrations/integrationDiagnostics.js';
import { createSelfSignedCertificate, opensslAvailable } from './helpers/selfSignedCertificate.js';

const DOC = 'zq-fetch-doc-5e2a';
const TERMS = 'zq-fetch-terms-91c0';
const TOKEN = 'zq-fetch-token-0b7d';

/** A path and query that carry every sentinel. */
const SECRET_PATH = `/public-api/retrieval/api/v1/search-profiles/standard/docs/${DOC}?sSearchTerm=${TERMS}&token=${TOKEN}`;

/** The error a call rejected with. */
async function failureOf(url) {
  try {
    await httpFetch(url, { timeout: 3000 });
  } catch (error) {
    return error;
  }
  throw new Error('the request was expected to fail');
}

/** Everything an error can hand on, as one string. */
const everything = error =>
  JSON.stringify({ message: error.message, stack: error.stack, cause: error.cause, ...error });

function expectNoSentinel(error) {
  for (const sentinel of [DOC, TERMS, TOKEN]) expect(everything(error)).not.toContain(sentinel);
}

const setSsl = ssl => configCache.setCacheEntry('config/platform.json', { ssl });

describe('Given a host nothing listens on, when httpFetch requests a URL with a document id, search terms and a token, then the error names the host only', () => {
  let closedUrl;
  beforeAll(async () => {
    const closed = http.createServer();
    await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
    closedUrl = `http://127.0.0.1:${closed.address().port}`;
    await new Promise(resolve => closed.close(resolve));
  });

  test('the message and the stack hold neither the path nor the query', async () => {
    const error = await failureOf(`${closedUrl}${SECRET_PATH}`);
    expect(error.name).toBe('FetchError');
    expect(error.message).toBe('request to 127.0.0.1 failed, reason: ECONNREFUSED');
    expect(error.stack.split('\n')[0]).toBe(`FetchError: ${error.message}`);
    expectNoSentinel(error);
  });

  test('code, type, errno and the failed system call stay usable', async () => {
    const error = await failureOf(`${closedUrl}${SECRET_PATH}`);
    expect(error.code).toBe('ECONNREFUSED');
    expect(error.errno).toBe('ECONNREFUSED');
    expect(error.type).toBe('system');
    expect(error.erroredSysCall).toBe('connect');
    expect(isDnsFailure(error)).toBe(false);
  });
});

(opensslAvailable ? describe : describe.skip)(
  'Given a self-signed TLS server, when httpFetch requests a secret URL with and without the host on the SSL whitelist',
  () => {
    let certificate;
    let server;
    let baseUrl;
    const requested = [];

    beforeAll(async () => {
      certificate = createSelfSignedCertificate();
      server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
        requested.push(req.url);
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      baseUrl = `https://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
      certificate.remove();
      configCache.setCacheEntry('config/platform.json', {});
    });

    test('whitelisted: the request is answered (the bypass still applies)', async () => {
      setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
      const response = await httpFetch(`${baseUrl}${SECRET_PATH}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('ok');
      expect(requested.at(-1)).toContain(DOC);
    });

    test('not whitelisted: the certificate is refused, the message names the host and the code, and callers still recognise it', async () => {
      setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['ifinder.internal'] });
      const error = await failureOf(`${baseUrl}${SECRET_PATH}`);
      expect(error.name).toBe('FetchError');
      expect(error.message).toMatch(/^request to 127\.0\.0\.1 failed, reason: [A-Z_]+$/);
      expect(tlsCertificateErrorCode(error)).toBe(error.code);
      expect(isCertificateError(error)).toBe(true);
      expectNoSentinel(error);
    });
  }
);

describe('withHostOnlyMessage', () => {
  test('leaves an error that is not a FetchError as it is', () => {
    const abort = Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
    expect(withHostOnlyMessage(abort, `https://h.example${SECRET_PATH}`)).toBe(abort);
    expect(abort.message).toBe('The operation was aborted.');
  });

  test('falls back to the type when a FetchError has no code', () => {
    const error = Object.assign(
      new Error(`maximum redirect reached at: https://h.example${SECRET_PATH}`),
      { name: 'FetchError', type: 'max-redirect' }
    );
    withHostOnlyMessage(error, `https://h.example${SECRET_PATH}`);
    expect(error.message).toBe('request to h.example failed, reason: max-redirect');
    expectNoSentinel(error);
  });
});
