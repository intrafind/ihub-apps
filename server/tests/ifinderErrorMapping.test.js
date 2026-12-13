// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One mapping of iFinder failures to answers (plan section 4.4,
 * `services/integrations/ifinder/IFinderError.js`): an `IFinderError`
 * `{ status, kind, retryAfterMs }` is thrown where iFinder answers or fails
 * to, survives every wrapper (`iFinderService`, `IFinderHandler`), and
 * `toServiceError` turns it into the problem+json answer. The `detail` is
 * always ours: the body iFinder answered with never reaches it.
 *
 * Two layers are tested:
 *  - the mapping itself, as a table over statuses and kinds;
 *  - the search of the iFinder browser (E3, `POST /api/integrations/ifinder/documents/_search`;
 *    until S6c the old picker search `GET /api/projects/pickers/ifinder/search`)
 *    against a stand-in iFinder that answers 400, 403, 429, 503 or 504 with a
 *    body holding a sentinel, refuses the connection, or never answers.
 *
 * Slice S1b of the iFinder project browser.
 */
import { jest } from '@jest/globals';
import http from 'node:http';

const BODY_SENTINEL = 'zq-sentinel-upstream-body-e41c';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const {
  IFinderError,
  fromFailure,
  fromResponse,
  retryAfterMsOf,
  toServiceError,
  outcomeOf,
  knowledgeCodeOf,
  DEFAULT_RETRY_AFTER_MS,
  MAX_RETRY_AFTER_MS
} = await import('../services/integrations/ifinder/IFinderError.js');
const { ServiceError } = await import('../utils/ServiceError.js');
const { toErrorResponse } = await import('../utils/errorResponse.js');
const { wrapIFinderError } = await import('../sources/IFinderHandler.js');

// --- the stand-in iFinder -------------------------------------------------------

/**
 * How the stand-in answers a search: `ok`, `hang` (never), or an HTTP status
 * with a body that holds the sentinel. `retryAfter` is sent with 429/503.
 */
let mode = { search: 'ok', retryAfter: undefined };
const RETRIEVAL = '/public-api/retrieval/api/v1/search-profiles/';
let searches = 0;

function standIn(req, res) {
  const url = new URL(req.url, 'http://stand-in');
  req.resume();
  req.on('end', () => {
    const json = (status, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.endsWith('/_search')) {
      searches += 1;
      if (mode.search === 'hang') return undefined;
      if (typeof mode.search === 'number') {
        return json(
          mode.search,
          { error: `${BODY_SENTINEL}: cannot parse the query` },
          mode.retryAfter ? { 'Retry-After': mode.retryAfter } : {}
        );
      }
      return json(200, {
        results: [{ document: { id: ['doc-1'], title: ['Lease'] }, metadata: { score: 1 } }],
        metadata: { total_hits: 1, took: 1 }
      });
    }
    return json(404, { error: `${BODY_SENTINEL} not found` });
  });
}

const server = http.createServer(standIn);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const STAND_IN_URL = `http://127.0.0.1:${server.address().port}`;

/** A port nobody listens on: a server opened and closed again. */
async function closedPortUrl() {
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return `http://127.0.0.1:${port}`;
}

const { default: browserRouter } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { startBrowserApp, post } = await import('./helpers/ifinderBrowserApp.js');
const app = await startBrowserApp({ router: browserRouter, errorHandler, users: { ada: ADA } });
/** E3 as Ada. */
const search = q => post(app.url, '/documents/_search', { q }, { 'x-test-user': 'ada' });

afterAll(async () => {
  await app.close();
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  await h.close();
});

beforeEach(() => {
  h.reset();
  h.setPlatform({
    iFinder: { baseUrl: STAND_IN_URL, defaultSearchProfile: 'standard', timeout: 400 }
  });
  mode = { search: 'ok', retryAfter: undefined };
  searches = 0;
});

// --- the mapping ------------------------------------------------------------------

/** An `IFinderError` the way the HTTP edge builds it from an answer. */
function answered(status, headers = {}) {
  return fromResponse('search', { status, headers: new Headers(headers) });
}

describe('toServiceError: one mapping of iFinder failures (plan 4.4)', () => {
  test.each([
    // [failure, options, status, code]
    [
      'an upstream 400 on a query call',
      answered(400),
      { queryPointer: '/q' },
      400,
      'VALIDATION_FAILED'
    ],
    [
      'an upstream 400 on a document call',
      answered(400),
      { target: 'document' },
      502,
      'UPSTREAM_ERROR'
    ],
    ['an upstream 401', answered(401), {}, 403, 'FORBIDDEN'],
    [
      'an upstream 403 on a profile call',
      answered(403),
      { target: 'profile' },
      403,
      'INTEGRATION_SCOPE_NOT_ALLOWED'
    ],
    [
      'an upstream 404 on a profile call',
      answered(404),
      { target: 'profile' },
      403,
      'INTEGRATION_SCOPE_NOT_ALLOWED'
    ],
    ['an upstream 403 on a document call', answered(403), { target: 'document' }, 403, 'FORBIDDEN'],
    ['an upstream 404 on a document call', answered(404), { target: 'document' }, 404, 'NOT_FOUND'],
    ['an upstream 429', answered(429), {}, 429, 'RATE_LIMITED'],
    ['an upstream 503', answered(503), {}, 503, 'SERVICE_UNAVAILABLE'],
    ['an upstream 504', answered(504), {}, 502, 'UPSTREAM_ERROR'],
    ['an upstream 500', answered(500), {}, 502, 'UPSTREAM_ERROR'],
    ['a refused connection', new IFinderError('x', { kind: 'network' }), {}, 502, 'UPSTREAM_ERROR'],
    ['a TLS failure', new IFinderError('x', { kind: 'tls' }), {}, 502, 'UPSTREAM_ERROR'],
    ['an unreadable body', new IFinderError('x', { kind: 'shape' }), {}, 502, 'UPSTREAM_ERROR'],
    ['a deadline', new IFinderError('x', { kind: 'timeout' }), {}, 504, 'TIMEOUT'],
    [
      'a missing sign-in',
      new IFinderError('x', { kind: 'auth' }),
      {},
      409,
      'INTEGRATION_AUTH_REQUIRED'
    ]
  ])('Given %s, then it is answered %i %s', (_label, failure, options, status, code) => {
    const mapped = toServiceError(failure, options);
    expect(mapped).toBeInstanceOf(ServiceError);
    expect(mapped.status).toBe(status);
    expect(mapped.code).toBe(code);
    expect(mapped.status).not.toBe(500);
  });

  test('Given an upstream 400 on a query call, then the problem names the query by its pointer `/q`', () => {
    const { status, body } = toErrorResponse(toServiceError(answered(400), { queryPointer: '/q' }));
    expect(status).toBe(400);
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(body.errors).toEqual([expect.objectContaining({ pointer: '/q', code: 'QUERY_SYNTAX' })]);
  });

  test.each([
    ['429 with Retry-After in seconds', 429, { 'Retry-After': '7' }, '7'],
    ['503 with Retry-After in seconds', 503, { 'Retry-After': '12' }, '12'],
    ['429 without Retry-After', 429, {}, String(DEFAULT_RETRY_AFTER_MS / 1000)],
    ['503 without Retry-After', 503, {}, String(DEFAULT_RETRY_AFTER_MS / 1000)]
  ])(
    'Given an upstream %s, then the answer carries Retry-After %s',
    (_l, status, headers, sent) => {
      const response = toErrorResponse(toServiceError(answered(status, headers)));
      expect(response.status).toBe(status);
      expect(response.headers['Retry-After']).toBe(sent);
    }
  );

  test('Retry-After is read as seconds or as an HTTP date, and capped', () => {
    const now = Date.parse('2026-12-03T10:00:00Z');
    expect(retryAfterMsOf('3', now)).toBe(3000);
    expect(retryAfterMsOf('Thu, 03 Dec 2026 10:00:10 GMT', now)).toBe(10000);
    expect(retryAfterMsOf('99999', now)).toBe(MAX_RETRY_AFTER_MS);
    expect(retryAfterMsOf('soon', now)).toBeUndefined();
    expect(retryAfterMsOf(undefined, now)).toBeUndefined();
  });

  test('Given a failure wrapped by the source handler, then its facts survive the wrapper', () => {
    const wrapped = wrapIFinderError(
      'iFinder search failed',
      answered(429, { 'Retry-After': '9' })
    );
    const mapped = toServiceError(wrapped);
    expect(mapped.code).toBe('RATE_LIMITED');
    expect(toErrorResponse(mapped).headers['Retry-After']).toBe('9');
    expect(knowledgeCodeOf(wrapIFinderError('x', answered(404)))).toBe('SOURCE_GONE');
  });

  test('a caller signal aborted by a deadline is a timeout; aborted otherwise, it is a caller that left', () => {
    const deadline = AbortSignal.abort(new DOMException('deadline', 'TimeoutError'));
    const left = AbortSignal.abort();
    const abortError = new DOMException('aborted', 'AbortError');
    expect(fromFailure('search', abortError, deadline).kind).toBe('timeout');
    expect(fromFailure('search', abortError, left).kind).toBe('aborted');
    expect(outcomeOf(fromFailure('search', abortError, left))).toBe('aborted');
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    expect(fromFailure('search', refused).kind).toBe('network');
  });

  test('a ServiceError passes through unchanged', () => {
    const own = new ServiceError('BAD_REQUEST', 'A search query is required');
    expect(toServiceError(own)).toBe(own);
  });
});

// --- the picker search route --------------------------------------------------------

/** Every string of an answer, flattened, to look for the sentinel in. */
const textOf = value => JSON.stringify(value);

describe('Given iFinder fails a search of the browser, then the answer names the cause and never the upstream body', () => {
  test('Given iFinder answers 400, when the user searches, then the answer is 400 VALIDATION_FAILED with pointer `/q`', async () => {
    mode.search = 400;
    const res = await search('lease AND (');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors).toEqual([
      expect.objectContaining({ pointer: '/q', code: 'QUERY_SYNTAX' })
    ]);
    expect(textOf(res.body)).not.toContain(BODY_SENTINEL);
  });

  test.each([
    ['answers 403', { search: 403 }, 403, 'INTEGRATION_SCOPE_NOT_ALLOWED', undefined],
    ['answers 429 with Retry-After: 7', { search: 429, retryAfter: '7' }, 429, 'RATE_LIMITED', '7'],
    ['answers 503', { search: 503 }, 503, 'SERVICE_UNAVAILABLE', '5'],
    ['answers 504', { search: 504 }, 502, 'UPSTREAM_ERROR', undefined]
  ])(
    'Given iFinder %s, when the user searches, then the answer is %i %s',
    async (_label, how, status, code, retryAfter) => {
      mode = { ...mode, ...how };
      const res = await search('lease');
      expect(res.status).toBe(status);
      expect(res.body.code).toBe(code);
      expect(res.headers.get('retry-after') ?? undefined).toBe(retryAfter);
      expect(textOf(res.body)).not.toContain(BODY_SENTINEL);
    }
  );

  test('Given iFinder refuses the connection, when the user searches, then the answer is 502 UPSTREAM_ERROR (unreachable)', async () => {
    h.setPlatform({
      iFinder: { baseUrl: await closedPortUrl(), defaultSearchProfile: 'standard', timeout: 400 }
    });
    const res = await search('lease');
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('UPSTREAM_ERROR');
    expect(res.body.details).toEqual({ reason: 'unreachable' });
  });

  test('Given iFinder never answers, when the user searches, then the answer is 504 TIMEOUT after the deadline', async () => {
    mode.search = 'hang';
    const started = Date.now();
    const res = await search('lease');
    expect(res.status).toBe(504);
    expect(res.body.code).toBe('TIMEOUT');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test('Given iFinder answers, then the search is asked exactly once (no retry of a refusal)', async () => {
    mode.search = 403;
    await search('lease');
    expect(searches).toBe(1);
  });
});

jest.setTimeout(20000);
