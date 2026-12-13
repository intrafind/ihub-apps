// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The one GET of iFinder's internal searchbar API (`ifinder/internalApi.js`),
 * shared by `getconfiguration` (`iFinderSearchProfiles.js`) and
 * `getfacetentries` (`iFinderFacetEntries.js`), against real sockets:
 *
 * - the URL: the base URL without trailing slashes, the path, the query;
 * - no error message, stack or `cause` names the path or the query of the
 *   URL, which can hold a user's search or folder level: a connection that
 *   is refused, and one that is reset in the middle of the body;
 * - a reset in the middle of the body is a transport failure, not a refused
 *   connection;
 * - capped reads: an error body is read from the stream up to 2,000
 *   characters (a body that never ends does not hold the call), a JSON body
 *   up to 5 MB, and a body that is no JSON throws without the parser's
 *   message (which quotes the body).
 */
import http from 'node:http';
import { jest } from '@jest/globals';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const {
  CONFIGURATION_PATH,
  MAX_ERROR_BODY_CHARS,
  MAX_JSON_BODY_BYTES,
  fetchInternalApi,
  getInternalApiJson,
  internalApiUrl,
  withoutTrailingSlashes,
  readErrorText,
  readJsonBody
} = await import('../services/integrations/ifinder/internalApi.js');
const { IFinderError, outcomeOf, toServiceError } =
  await import('../services/integrations/ifinder/IFinderError.js');
const { default: logger } = await import('../utils/logger.js');
const { getFacetEntries } = await import('../services/integrations/iFinderFacetEntries.js');

jest.setTimeout(30_000);

const SENTINEL = 'SENTINEL-internal-api-5d1c';
const LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'];
const records = [];
const originalLogger = {};

/** Every text an error carries: message and stack of it and of each cause. */
function textsOf(error) {
  const texts = [];
  const seen = new Set();
  for (let current = error; current && typeof current === 'object'; current = current.cause) {
    if (seen.has(current)) break;
    seen.add(current);
    texts.push(String(current.message), String(current.stack));
  }
  return texts.join('\n');
}

/** A socket server whose handler the test sets; it records nothing else. */
async function startServer(handler) {
  const server = http.createServer((req, res) => handler(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
  };
}

/** The URL of an internal API call whose query holds the sentinel. */
const sentinelUrl = baseUrl =>
  internalApiUrl(`${baseUrl}//`, new URLSearchParams({ action: 'x', sPath: SENTINEL }));

const call = url =>
  fetchInternalApi({
    url,
    user: ADA,
    operation: 'facet_entries',
    throttleId: 'iFinderFacetEntries',
    timeout: 5000
  });

beforeAll(() => {
  for (const level of LEVELS) {
    originalLogger[level] = logger[level];
    logger[level] = (...args) => records.push({ level, args });
  }
});

afterAll(async () => {
  for (const level of LEVELS) logger[level] = originalLogger[level];
  await h.close();
});

beforeEach(() => {
  h.reset();
  records.length = 0;
});

describe('internalApiUrl', () => {
  test('Given a base URL with trailing slashes, then the URL is the base URL, the path and the query', () => {
    const url = internalApiUrl(
      'https://ifinder.example.com/base//',
      new URLSearchParams({ action: 'getconfiguration' })
    );
    expect(url).toBe(
      `https://ifinder.example.com/base${CONFIGURATION_PATH}?action=getconfiguration`
    );
  });

  test('Given 200,000 slashes followed by one other character, then the slashes are kept, and fast', () => {
    // `/\/+$/` backtracks quadratically on this input.
    const value = `${'/'.repeat(200_000)}x`;
    const started = performance.now();
    expect(withoutTrailingSlashes(value)).toBe(value);
    expect(withoutTrailingSlashes(`${value}///`)).toBe(value);
    expect(withoutTrailingSlashes('///')).toBe('');
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('no URL path or query in an error', () => {
  test('Given a connection that is refused, then the error is a network failure and no message, stack, cause or log line holds the query', async () => {
    const server = await startServer(() => {});
    const { baseUrl } = server;
    await server.close();
    const error = await call(sentinelUrl(baseUrl)).then(
      () => new Error('The call succeeded'),
      failure => failure
    );
    expect(error).toBeInstanceOf(IFinderError);
    expect(error.kind).toBe('network');
    expect(textsOf(error)).not.toContain(SENTINEL);
    expect(textsOf(error)).not.toContain(CONFIGURATION_PATH);
    expect(JSON.stringify(records)).not.toContain(SENTINEL);
  });

  test('Given a connection that is reset in the middle of the body, then the error is a transport failure that broke off, not a refused connection, and nothing names the query', async () => {
    const server = await startServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100000' });
      res.write('{"results": [');
      setTimeout(() => req.socket.destroy(), 20);
    });
    try {
      const url = sentinelUrl(server.baseUrl);
      const response = await call(url);
      const error = await readJsonBody(response, { operation: 'facet_entries', url }).then(
        () => new Error('The read succeeded'),
        failure => failure
      );
      expect(error).toBeInstanceOf(IFinderError);
      expect(error.kind).toBe('network');
      expect(error.message).toBe('iFinder facet_entries answer broke off');
      expect(error.message).not.toContain('connection_refused');
      expect(textsOf(error)).not.toContain(SENTINEL);
      expect(textsOf(error)).not.toContain(CONFIGURATION_PATH);
      expect(JSON.stringify(records)).not.toContain(SENTINEL);
      const mapped = toServiceError(error);
      expect([mapped.status, mapped.code, mapped.details]).toEqual([
        502,
        'UPSTREAM_ERROR',
        { reason: 'unreachable' }
      ]);
      expect(outcomeOf(error)).toBe('upstream_error');
    } finally {
      await server.close();
    }
  });
});

describe('the folder call (getFacetEntries) over the helper', () => {
  test('Given a folder level holding a sentinel, when iFinder resets the connection in the middle of the body, then the call fails as a transport failure and no message, stack, cause or log line holds the sentinel', async () => {
    const server = await startServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100000' });
      res.write('{"results": [');
      setTimeout(() => req.socket.destroy(), 20);
    });
    try {
      const error = await getFacetEntries({
        user: ADA,
        config: { baseUrl: server.baseUrl, timeout: 5000 },
        profileId: 'contracts',
        facet: 'navigationTree',
        treeFacets: ['navigationTree'],
        node: ['Wiki', SENTINEL],
        query: SENTINEL,
        language: 'de',
        filters: []
      }).then(
        () => new Error('The call succeeded'),
        failure => failure
      );
      expect(error).toBeInstanceOf(IFinderError);
      expect(error.kind).toBe('network');
      expect(textsOf(error)).not.toContain(SENTINEL);
      expect(JSON.stringify(records)).not.toContain(SENTINEL);
      expect(outcomeOf(error)).toBe('upstream_error');
    } finally {
      await server.close();
    }
  });
});

describe('capped body reads', () => {
  test(`Given an error body that never ends, then the first ${MAX_ERROR_BODY_CHARS} characters are read and the call does not wait for the rest`, async () => {
    const server = await startServer((req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.write(`{"message":"${'x'.repeat(MAX_ERROR_BODY_CHARS * 2)}`);
      // Never ended: a read of the whole body would wait for the deadline.
    });
    try {
      const startedAt = Date.now();
      const response = await call(sentinelUrl(server.baseUrl));
      const text = await readErrorText(response);
      expect(text).toHaveLength(MAX_ERROR_BODY_CHARS);
      expect(Date.now() - startedAt).toBeLessThan(2500);
    } finally {
      await server.close();
    }
  });

  test(`Given a JSON body larger than ${MAX_JSON_BODY_BYTES} bytes, then it is an unreadable answer`, async () => {
    const server = await startServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(`{"pad":"${'a'.repeat(MAX_JSON_BODY_BYTES)}"}`);
    });
    try {
      const url = sentinelUrl(server.baseUrl);
      const error = await getInternalApiJson({
        url,
        user: ADA,
        operation: 'profiles',
        throttleId: 'iFinderSearchProfiles',
        label: 'Reading the iFinder search profiles'
      }).then(
        () => new Error('The read succeeded'),
        failure => failure
      );
      expect(error).toBeInstanceOf(IFinderError);
      expect(error.kind).toBe('shape');
    } finally {
      await server.close();
    }
  });

  test('Given a body that is no JSON and quotes the query, then the error is unreadable and carries no part of the body', async () => {
    const server = await startServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(`<html>${SENTINEL}</html>`);
    });
    try {
      const url = sentinelUrl(server.baseUrl);
      const response = await call(url);
      const error = await readJsonBody(response, { operation: 'facet_entries', url }).then(
        () => new Error('The read succeeded'),
        failure => failure
      );
      expect(error.kind).toBe('shape');
      expect(error.cause).toBeUndefined();
      expect(textsOf(error)).not.toContain(SENTINEL);
    } finally {
      await server.close();
    }
  });

  test('Given a status outside 2xx, then getInternalApiJson drops the body and throws the status', async () => {
    const server = await startServer((req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: SENTINEL }));
    });
    try {
      const error = await getInternalApiJson({
        url: sentinelUrl(server.baseUrl),
        user: ADA,
        operation: 'profiles',
        throttleId: 'iFinderSearchProfiles',
        label: 'Reading the iFinder search profiles'
      }).then(
        () => new Error('The read succeeded'),
        failure => failure
      );
      expect([error.kind, error.status]).toEqual(['http', 500]);
      expect(error.message).toBe('Reading the iFinder search profiles failed with status 500');
      expect(textsOf(error)).not.toContain(SENTINEL);
    } finally {
      await server.close();
    }
  });
});
