// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Independent QA of the one iFinder error mapping of slice S1b
 * (`server/services/integrations/ifinder/IFinderError.js`, plan section 4.4).
 *
 * What these tests add to `ifinderErrorMapping.test.js` (the author's):
 *
 *  - every upstream status from 100 to 599, on every call shape (query call,
 *    profile call, document call), never becomes a 500 or a 401 answer, and
 *    every outcome label stays inside the closed set of plan 4.8;
 *  - `Retry-After` edge values: negative, decimal, signed, exponent, zero, an
 *    HTTP date in the past and far in the future. A 429 or 503 answer must
 *    always carry a usable `Retry-After` (AC2: "429 with Retry-After");
 *  - the facts win over the message: an error whose message reads "403
 *    Forbidden" or "not found" is classified by `status` / `kind` / `code`
 *    only, and a wrapper chain with a cycle does not hang the classifier;
 *  - the detail of every answer is ours: a sentinel in the message of the
 *    typed error never reaches the problem body;
 *  - the old picker metadata route (a document call) and a 2xx answer whose
 *    body cannot be read, through the route.
 *
 * How to run: `cd server && node --experimental-vm-modules
 * node_modules/jest/bin/jest.js tests/s1b-qa-error-mapping.test.js` (Node 24).
 */
import { jest } from '@jest/globals';
import http from 'node:http';

const SENTINEL = 'qa-sentinel-7f3c-upstream-text';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const {
  IFinderError,
  fromResponse,
  retryAfterMsOf,
  toServiceError,
  outcomeOf,
  knowledgeCodeOf,
  unreadableReasonOf,
  factsOf,
  DEFAULT_RETRY_AFTER_MS,
  MAX_RETRY_AFTER_MS
} = await import('../services/integrations/ifinder/IFinderError.js');
const { toErrorResponse } = await import('../utils/errorResponse.js');
const { IFINDER_BROWSER_OUTCOMES, PROJECT_ITEM_UNREADABLE_REASONS } =
  await import('../telemetry/metrics.js');
const { interactiveTimeoutMs, IFINDER_INTERACTIVE_TIMEOUT_MS } =
  await import('../services/integrations/ifinderConfig.js');

/** An `IFinderError` the way the HTTP edge builds it from an answer. */
function answered(status, headers = {}, operation = 'search') {
  return fromResponse(operation, { status, headers: new Headers(headers) });
}

const CALL_SHAPES = [
  ['a query call on a profile', { queryPointer: '/q', target: 'profile' }],
  ['a profile call without a query', { target: 'profile' }],
  ['a document call', { target: 'document' }],
  ['a call with the default options', undefined]
];

/** The statuses section 4.4 allows an iFinder failure to be answered with. */
const ALLOWED_ANSWER_STATUSES = new Set([400, 403, 404, 409, 429, 502, 503, 504]);

describe('Given any upstream status on any call shape, then the answer is one of section 4.4', () => {
  const statuses = [];
  for (let status = 100; status <= 599; status += 1) statuses.push(status);

  test.each(CALL_SHAPES)(
    'Given every status from 100 to 599 on %s, when it is mapped, then the answer is never 500 or 401 and is a status of section 4.4',
    (_label, options) => {
      const wrong = [];
      for (const status of statuses) {
        const mapped = toServiceError(answered(status), options);
        if (!ALLOWED_ANSWER_STATUSES.has(mapped.status)) wrong.push([status, mapped.status]);
      }
      expect(wrong).toEqual([]);
    }
  );

  test.each(CALL_SHAPES)(
    'Given every status from 100 to 599 on %s, when the outcome is taken, then it is in the closed outcome set',
    (_label, options) => {
      const outside = [];
      for (const status of statuses) {
        const outcome = outcomeOf(toServiceError(answered(status), options));
        if (!IFINDER_BROWSER_OUTCOMES.includes(outcome)) outside.push([status, outcome]);
      }
      expect(outside).toEqual([]);
    }
  );

  test('Given an upstream 401 on any call shape, when it is mapped, then the answer is 403 FORBIDDEN with reason upstream, never 401', () => {
    for (const [, options] of CALL_SHAPES) {
      const mapped = toServiceError(answered(401), options);
      expect(mapped.status).toBe(403);
      expect(mapped.code).toBe('FORBIDDEN');
      expect(mapped.details).toEqual({ reason: 'upstream' });
    }
  });

  test("Given an upstream 400 on a call without a query pointer, when it is mapped, then it is not answered as the caller's validation error", () => {
    const mapped = toServiceError(answered(400), { target: 'document' });
    expect(mapped.code).not.toBe('VALIDATION_FAILED');
    expect(mapped.status).toBe(502);
  });

  test.each([
    ['timeout', 504, 'TIMEOUT', undefined],
    ['network', 502, 'UPSTREAM_ERROR', 'unreachable'],
    ['tls', 502, 'UPSTREAM_ERROR', 'tls'],
    ['shape', 502, 'UPSTREAM_ERROR', 'unreadable'],
    ['auth', 409, 'INTEGRATION_AUTH_REQUIRED', undefined]
  ])(
    'Given a failure of kind %s that also carries a status 403, when it is mapped, then the kind decides (%i %s)',
    (kind, status, code, reason) => {
      const failure = new IFinderError('x', { kind, status: 403 });
      const mapped = toServiceError(failure, { target: 'profile', queryPointer: '/q' });
      expect(mapped.status).toBe(status);
      expect(mapped.code).toBe(code);
      if (reason) expect(mapped.details).toEqual({ reason });
    }
  );

  test('Given a kind outside the closed set, when an IFinderError is built, then it falls back to http and is mapped by its status', () => {
    const failure = new IFinderError('x', { kind: 'Forbidden', status: 404 });
    expect(failure.kind).toBe('http');
    expect(toServiceError(failure, { target: 'document' }).code).toBe('NOT_FOUND');
  });
});

describe('Given a typed error whose message holds a sentinel, then no answer carries it', () => {
  test.each([400, 401, 403, 404, 409, 413, 429, 500, 502, 503, 504])(
    'Given an upstream %i whose error message names the sentinel, when it is answered on every call shape, then the problem body does not contain the sentinel',
    status => {
      for (const [, options] of CALL_SHAPES) {
        const failure = new IFinderError(`Document not found: ${SENTINEL}`, {
          kind: 'http',
          status,
          operation: 'content'
        });
        const { body } = toErrorResponse(toServiceError(failure, options));
        expect(JSON.stringify(body)).not.toContain(SENTINEL);
      }
    }
  );

  test.each(['timeout', 'network', 'tls', 'shape', 'auth', 'aborted'])(
    'Given a failure of kind %s whose cause message names the sentinel, when it is answered, then the problem body does not contain the sentinel',
    kind => {
      const failure = new IFinderError('iFinder search failed', {
        kind,
        cause: new Error(`connect ECONNREFUSED ${SENTINEL}`)
      });
      const { body } = toErrorResponse(toServiceError(failure, { queryPointer: '/q' }));
      expect(JSON.stringify(body)).not.toContain(SENTINEL);
    }
  );
});

describe('Given an error classified for a project item read, then facts decide, never the message', () => {
  test.each([
    ['a plain error saying "403 Forbidden"', new Error('403 Forbidden'), 'SOURCE_FAILED'],
    [
      'a plain error saying "Access denied"',
      new Error('Access denied to document'),
      'SOURCE_FAILED'
    ],
    ['a plain error saying "not found"', new Error('Document not found'), 'SOURCE_FAILED'],
    ['a plain error saying "timed out"', new Error('request timed out'), 'SOURCE_FAILED'],
    [
      'a 500 whose message reads "Forbidden"',
      new IFinderError('Forbidden', { kind: 'http', status: 500 }),
      'SOURCE_FAILED'
    ],
    [
      'a 404 whose message reads "access denied"',
      new IFinderError('access denied', { kind: 'http', status: 404 }),
      'SOURCE_GONE'
    ],
    [
      'a 403 whose message reads "not found"',
      new IFinderError('not found', { kind: 'http', status: 403 }),
      'SOURCE_FORBIDDEN'
    ],
    ['an upstream 401', answered(401), 'SOURCE_FORBIDDEN'],
    ['an upstream 429', answered(429), 'SOURCE_FAILED'],
    ['an upstream 503', answered(503), 'SOURCE_FAILED'],
    ['a deadline', new IFinderError('x', { kind: 'timeout' }), 'SOURCE_TIMEOUT'],
    ['a refused connection', new IFinderError('x', { kind: 'network' }), 'SOURCE_FAILED'],
    ['an unreadable body', new IFinderError('x', { kind: 'shape' }), 'SOURCE_FAILED'],
    ['a missing sign-in', new IFinderError('x', { kind: 'auth' }), 'SOURCE_FORBIDDEN'],
    [
      'a token provider error with a sign-in code',
      Object.assign(new Error('x'), { code: 'ifinder_reauthorization_required' }),
      'SOURCE_FORBIDDEN'
    ],
    [
      'a refused profile (code only)',
      Object.assign(new Error('The profile "secret" is not available'), {
        code: 'INTEGRATION_SCOPE_NOT_ALLOWED'
      }),
      'INTEGRATION_SCOPE_NOT_ALLOWED'
    ]
  ])('Given %s, then the read is classified as %s', (_label, error, code) => {
    expect(knowledgeCodeOf(error)).toBe(code);
    expect(PROJECT_ITEM_UNREADABLE_REASONS).toContain(unreadableReasonOf(code));
  });

  test('Given a wrapper (status copied) around a deadline, when it is classified, then the deadline wins over the copied status', () => {
    const cause = new IFinderError('x', { kind: 'timeout' });
    const wrapper = Object.assign(new Error('Error loading from iFinder: 403 Forbidden'), {
      status: 403,
      cause
    });
    expect(knowledgeCodeOf(wrapper)).toBe('SOURCE_TIMEOUT');
  });

  test('Given an error chain with a cycle, when its facts are read, then the reader stops and answers', () => {
    const a = new Error('a');
    const b = new Error('b');
    a.cause = b;
    b.cause = a;
    expect(factsOf(a)).toEqual({});
    expect(knowledgeCodeOf(a)).toBe('SOURCE_FAILED');
    expect(toServiceError(a).status).toBe(502);
  });

  test('Given a code a reader made up, when the unreadable reason is taken, then it is `failed`', () => {
    expect(unreadableReasonOf('SOMETHING_ELSE')).toBe('failed');
    expect(unreadableReasonOf(undefined)).toBe('failed');
  });
});

describe('Given iFinder sends a well-formed Retry-After, then it is read', () => {
  const now = Date.parse('2026-12-03T10:00:00Z');

  test.each([
    ['7', 7000],
    [' 7 ', 7000],
    ['0120', 120000],
    ['121', MAX_RETRY_AFTER_MS],
    ['99999999999999999999999', MAX_RETRY_AFTER_MS],
    ['Thu, 03 Dec 2026 10:00:30 GMT', 30000],
    ['Thu, 03 Dec 2099 10:00:30 GMT', MAX_RETRY_AFTER_MS]
  ])('Given Retry-After %p, then the wait is %i ms', (value, ms) => {
    expect(retryAfterMsOf(value, now)).toBe(ms);
  });

  test.each([
    [undefined],
    [null],
    [7],
    [''],
    ['   '],
    ['soon'],
    ['1e3'],
    ['10 seconds'],
    ['07:00']
  ])('Given Retry-After %p, then it is not usable (undefined)', value => {
    expect(retryAfterMsOf(value, now)).toBeUndefined();
  });
});

describe('DEFECT: a malformed Retry-After is read as a date in the past instead of being ignored', () => {
  const now = Date.parse('2026-12-03T10:00:00Z');

  // RFC 9110 10.2.3: Retry-After is an HTTP-date or delay-seconds (1*DIGIT).
  // V8's lenient Date.parse reads "-5" as May 2001 and "1.5" as January 2001,
  // so retryAfterMsOf answers 0 instead of "unreadable".
  test.each([['-5'], ['-1'], ['1.5'], ['+5'], ['5,5']])(
    'Given Retry-After %p, then it is not usable (undefined), not a wait of 0 ms',
    value => {
      expect(retryAfterMsOf(value, now)).toBeUndefined();
    }
  );
});

describe('DEFECT: a 429 or 503 answer can lose its Retry-After header', () => {
  // AC2 of S1b and plan 4.4: upstream 429 → 429 RATE_LIMITED + Retry-After.
  // errorResponse.js sets the header only for retryAfterMs > 0; a malformed
  // header (read as 0, see above), "0" or a past HTTP date leaves the answer
  // without one, and `retryAfterMs ?? DEFAULT_RETRY_AFTER_MS` does not apply
  // because 0 is not nullish.
  test.each([
    [429, '-5'],
    [429, '1.5'],
    [503, '-5'],
    [429, '0'],
    [429, 'Thu, 01 Jan 1970 00:00:00 GMT']
  ])(
    'Given an upstream %i with Retry-After %p, when it is answered, then the answer carries a Retry-After header',
    (status, value) => {
      const response = toErrorResponse(toServiceError(answered(status, { 'Retry-After': value })));
      expect(response.status).toBe(status);
      expect(response.headers['Retry-After']).toEqual(expect.stringMatching(/^\d+$/));
    }
  );

  test.each([
    [429, '-5'],
    [503, '1.5']
  ])(
    'Given an upstream %i with the malformed Retry-After %p, when it is answered, then the client is asked to wait the default 5 s',
    (status, value) => {
      const response = toErrorResponse(toServiceError(answered(status, { 'Retry-After': value })));
      expect(response.headers['Retry-After']).toBe(String(DEFAULT_RETRY_AFTER_MS / 1000));
    }
  );
});

describe('Given the installation timeout, then an interactive call waits min(timeout, 10 s)', () => {
  test.each([
    [{ timeout: 30000 }, 10000],
    [{ timeout: 10000 }, 10000],
    [{ timeout: 4000 }, 4000],
    [{ timeout: 1 }, 1],
    [{ timeout: '7000' }, 7000],
    [{ timeout: 0 }, IFINDER_INTERACTIVE_TIMEOUT_MS],
    [{ timeout: -5 }, IFINDER_INTERACTIVE_TIMEOUT_MS],
    [{ timeout: Number.NaN }, IFINDER_INTERACTIVE_TIMEOUT_MS],
    [{ timeout: Infinity }, IFINDER_INTERACTIVE_TIMEOUT_MS],
    [{}, IFINDER_INTERACTIVE_TIMEOUT_MS],
    [null, IFINDER_INTERACTIVE_TIMEOUT_MS]
  ])('Given iFinder config %p, then the interactive deadline is %i ms', (cfg, ms) => {
    expect(interactiveTimeoutMs(cfg)).toBe(ms);
  });
});

// --- the old picker routes against a stand-in iFinder ----------------------------------

/**
 * How the stand-in answers a search: `ok`, `empty`, `hang`, `null-body`
 * (200 with the JSON literal `null`), `html` (200 with an HTML page), or an
 * HTTP status with a body holding the sentinel. `retryAfter` is sent with it.
 */
let mode = { search: 'ok', retryAfter: undefined };
let searches = 0;
const RETRIEVAL = '/public-api/retrieval/api/v1/search-profiles/';

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://stand-in');
  req.resume();
  req.on('end', () => {
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(body);
    };
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.endsWith('/_search')) {
      searches += 1;
      if (mode.search === 'hang') return undefined;
      if (mode.search === 'null-body') return send(200, 'null');
      if (mode.search === 'html') return send(200, `<html>${SENTINEL}</html>`);
      if (typeof mode.search === 'number') {
        return send(
          mode.search,
          JSON.stringify({ error: `${SENTINEL}: refused` }),
          mode.retryAfter !== undefined ? { 'Retry-After': mode.retryAfter } : {}
        );
      }
      const hits =
        mode.search === 'empty'
          ? []
          : [{ document: { id: ['doc-1'], title: ['Lease'] }, metadata: { score: 1 } }];
      return send(200, JSON.stringify({ results: hits, metadata: { total_hits: hits.length } }));
    }
    return send(404, JSON.stringify({ error: SENTINEL }));
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const STAND_IN_URL = `http://127.0.0.1:${server.address().port}`;

const searchRoute = h.handlersFor('get', '/api/projects/pickers/ifinder/search');
const metadataRoute = h.handlersFor('get', '/api/projects/pickers/ifinder/metadata');

afterAll(async () => {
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

describe('Given iFinder fails the old picker metadata route (a document call), then the answer follows section 4.4', () => {
  test.each([
    [403, 403, 'FORBIDDEN'],
    [401, 403, 'FORBIDDEN'],
    [400, 502, 'UPSTREAM_ERROR'],
    [500, 502, 'UPSTREAM_ERROR'],
    [503, 503, 'SERVICE_UNAVAILABLE']
  ])(
    'Given iFinder answers %i, when the picker reads a document, then the answer is %i %s without the upstream body',
    async (upstream, status, code) => {
      mode.search = upstream;
      const res = await h.drive(metadataRoute, { user: ADA, query: { documentId: 'doc-1' } });
      expect(res.statusCode).toBe(status);
      expect(res.body.code).toBe(code);
      expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
    }
  );

  test('Given iFinder finds no such document, when the picker reads it, then the answer is 404 NOT_FOUND whose detail does not name the id', async () => {
    mode.search = 'empty';
    const res = await h.drive(metadataRoute, {
      user: ADA,
      query: { documentId: 'doc-qa-sentinel-1' }
    });
    expect(res.statusCode).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
    expect(JSON.stringify(res.body)).not.toContain('doc-qa-sentinel-1');
  });

  test('Given iFinder never answers, when the picker reads a document, then the answer is 504 TIMEOUT within the deadline', async () => {
    mode.search = 'hang';
    const started = Date.now();
    const res = await h.drive(metadataRoute, { user: ADA, query: { documentId: 'doc-1' } });
    expect(res.statusCode).toBe(504);
    expect(res.body.code).toBe('TIMEOUT');
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('Given iFinder answers a picker search 2xx with a body that cannot be read, then it is 502 unreadable', () => {
  test('Given a 200 with an HTML page, when the picker searches, then the answer is 502 UPSTREAM_ERROR with reason unreadable and no upstream text', async () => {
    mode.search = 'html';
    const res = await h.drive(searchRoute, { user: ADA, query: { q: 'lease' } });
    expect(res.statusCode).toBe(502);
    expect(res.body.code).toBe('UPSTREAM_ERROR');
    expect(res.body.details).toEqual({ reason: 'unreadable' });
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
  });
});

describe('DEFECT: a 2xx search answer whose JSON body is `null` is not classified as unreadable', () => {
  // iFinderService.search reads `data.metadata` of the parsed body without a
  // guard; `null` throws a TypeError, which is not an IFinderError of kind
  // `shape`, so the answer is reason `upstream` (and outcome
  // `upstream_error`) instead of `unreadable`.
  test('Given a 200 with the body `null`, when the picker searches, then the answer is 502 UPSTREAM_ERROR with reason unreadable', async () => {
    mode.search = 'null-body';
    const res = await h.drive(searchRoute, { user: ADA, query: { q: 'lease' } });
    expect(res.statusCode).toBe(502);
    expect(res.body.code).toBe('UPSTREAM_ERROR');
    expect(res.body.details).toEqual({ reason: 'unreadable' });
  });
});

describe('DEFECT: the picker answers a 429 without Retry-After when iFinder sends a malformed or zero Retry-After', () => {
  test.each([['-5'], ['1.5'], ['0'], ['Thu, 01 Jan 1970 00:00:00 GMT']])(
    'Given iFinder answers 429 with Retry-After %p, when the picker searches, then the answer is 429 RATE_LIMITED with a Retry-After header',
    async value => {
      mode = { search: 429, retryAfter: value };
      const res = await h.drive(searchRoute, { user: ADA, query: { q: 'lease' } });
      expect(res.statusCode).toBe(429);
      expect(res.body.code).toBe('RATE_LIMITED');
      expect(res.headers['retry-after']).toEqual(expect.stringMatching(/^\d+$/));
    }
  );
});

describe('Given iFinder sends a usable Retry-After to a picker search, then it is passed on in seconds', () => {
  test.each([
    ['3', '3'],
    ['500', String(MAX_RETRY_AFTER_MS / 1000)]
  ])(
    'Given Retry-After %p, when the picker searches, then the answer carries Retry-After %s',
    async (value, sent) => {
      mode = { search: 429, retryAfter: value };
      const res = await h.drive(searchRoute, { user: ADA, query: { q: 'lease' } });
      expect(res.statusCode).toBe(429);
      expect(res.headers['retry-after']).toBe(sent);
      expect(searches).toBe(1);
    }
  );
});

jest.setTimeout(30000);
