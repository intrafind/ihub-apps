// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `httpFetch(url, { timeout })` cuts a slow server off (slice S1b of the
 * iFinder project browser). node-fetch 3 ignores the `timeout` option
 * node-fetch 2 had, so every caller that passed one (the iFinder service
 * among them) waited for a hung server forever. Now:
 *
 *  - the timeout is a deadline on the signal (`AbortSignal.timeout`),
 *    combined with the caller's signal (`AbortSignal.any`);
 *  - when the deadline runs out the call rejects with a `TimeoutError`
 *    (`code: 'ETIMEDOUT'`) that names the host only, and which the iFinder
 *    mapping answers with 504;
 *  - when the caller's signal fires first it rejects with node-fetch's
 *    `AbortError`: a caller that left, not a timeout.
 *
 * Against real sockets: a plain HTTP server that answers late, and a
 * self-signed TLS server that answers late, with its host on the SSL
 * whitelist (the deadline applies on top of the bypass) and not on it (the
 * certificate is refused before any deadline).
 */
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import http from 'node:http';
import https from 'node:https';
import configCache from '../configCache.js';
import { httpFetch, withDeadline } from '../utils/httpConfig.js';
import { isTimeoutReason, networkErrorClass } from '../telemetry/networkErrors.js';
import { tlsCertificateErrorCode } from '../utils/connectionErrors.js';
import { fromFailure, toServiceError } from '../services/integrations/ifinder/IFinderError.js';
import { createSelfSignedCertificate, opensslAvailable } from './helpers/selfSignedCertificate.js';

const DOC = 'zq-timeout-doc-77a1';
const SLOW_MS = 1500;

/** A handler that answers after SLOW_MS, unless the client left. */
function slowly(req, res) {
  const timer = setTimeout(() => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('late');
  }, SLOW_MS);
  res.on('close', () => clearTimeout(timer));
}

async function failureOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the request was expected to fail');
}

describe('Given a server that answers after 1.5 s', () => {
  let server;
  let baseUrl;
  beforeAll(async () => {
    server = http.createServer(slowly);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });

  test('when httpFetch is called with a timeout of 100 ms, then it rejects with a TimeoutError naming the host only, well before the answer', async () => {
    const started = Date.now();
    const error = await failureOf(httpFetch(`${baseUrl}/docs/${DOC}`, { timeout: 100 }));
    expect(Date.now() - started).toBeLessThan(SLOW_MS);
    expect(error.name).toBe('TimeoutError');
    expect(error.code).toBe('ETIMEDOUT');
    expect(error.message).toBe('request to 127.0.0.1 timed out after 100 ms');
    expect(JSON.stringify({ message: error.message, stack: error.stack })).not.toContain(DOC);
    expect(networkErrorClass(error).type).toBe('timeout');
  });

  test('when the timeout runs out, then the iFinder mapping answers 504 TIMEOUT', async () => {
    const error = await failureOf(httpFetch(`${baseUrl}/search`, { timeout: 100 }));
    const mapped = toServiceError(fromFailure('search', error));
    expect(mapped.status).toBe(504);
    expect(mapped.code).toBe('TIMEOUT');
  });

  test("when the caller's signal fires before the timeout, then it rejects with an AbortError, not a timeout", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const error = await failureOf(
      httpFetch(`${baseUrl}/search`, { timeout: 1000, signal: controller.signal })
    );
    expect(error.name).toBe('AbortError');
    expect(fromFailure('search', error, controller.signal).kind).toBe('aborted');
  });

  test('when the timeout is longer than the server needs, then the answer arrives', async () => {
    const response = await httpFetch(`${baseUrl}/search`, { timeout: 5000 });
    expect(await response.text()).toBe('late');
  });
});

describe('withDeadline', () => {
  test('no timeout: the caller signal as it is, no deadline', () => {
    const caller = new AbortController().signal;
    expect(withDeadline(caller, undefined)).toEqual({ signal: caller, deadline: null });
    expect(withDeadline(undefined, 0)).toEqual({ signal: undefined, deadline: null });
    expect(withDeadline(undefined, 'soon').deadline).toBeNull();
  });

  test('a timeout without a caller signal: the deadline is the signal', async () => {
    const { signal, deadline } = withDeadline(undefined, 10);
    expect(signal).toBe(deadline);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(signal.aborted).toBe(true);
    expect(isTimeoutReason(signal.reason)).toBe(true);
  });

  test('a timeout and a caller signal: either one aborts the request', () => {
    const caller = new AbortController();
    const { signal, deadline } = withDeadline(caller.signal, 60000);
    caller.abort();
    expect(signal.aborted).toBe(true);
    expect(deadline.aborted).toBe(false);
  });
});

(opensslAvailable ? describe : describe.skip)(
  'Given a self-signed TLS server that answers after 1.5 s, with and without its host on the SSL whitelist',
  () => {
    let certificate;
    let server;
    let baseUrl;
    beforeAll(async () => {
      certificate = createSelfSignedCertificate();
      server = https.createServer({ key: certificate.key, cert: certificate.cert }, slowly);
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      baseUrl = `https://127.0.0.1:${server.address().port}`;
    });
    afterAll(async () => {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
      certificate.remove();
      configCache.setCacheEntry('config/platform.json', {});
    });

    test('whitelisted: the bypass applies and the deadline still cuts the slow answer off', async () => {
      configCache.setCacheEntry('config/platform.json', {
        ssl: { ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] }
      });
      const error = await failureOf(httpFetch(`${baseUrl}/search`, { timeout: 200 }));
      expect(error.name).toBe('TimeoutError');
      const answered = await httpFetch(`${baseUrl}/search`, { timeout: 5000 });
      expect(await answered.text()).toBe('late');
    });

    test('not whitelisted: the certificate is refused, not timed out', async () => {
      configCache.setCacheEntry('config/platform.json', {
        ssl: { ignoreInvalidCertificates: true, domainWhitelist: ['ifinder.internal'] }
      });
      const error = await failureOf(httpFetch(`${baseUrl}/search`, { timeout: 1000 }));
      expect(error.name).toBe('FetchError');
      expect(tlsCertificateErrorCode(error)).toBe(error.code);
      expect(fromFailure('search', error).kind).toBe('tls');
    });
  }
);
