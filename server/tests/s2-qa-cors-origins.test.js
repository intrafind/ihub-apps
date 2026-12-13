// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Independent QA of slice S2: the CORS allow-list helpers moved from
 * `middleware/setup.js` to `utils/corsOrigins.js`.
 *
 * - the CORS middleware answers as before the move: an allow-list entry with a
 *   trailing slash or a path still admits its origin, an environment variable
 *   still expands into several origins, `*` with credentials still echoes any
 *   origin, an unlisted origin gets no `Access-Control-Allow-Origin`;
 * - `isListedCorsOrigin`, which the iFinder browser's Origin check uses, agrees
 *   with the middleware on every explicit entry and names no origin for a
 *   wildcard (plan 8.1, CSRF row).
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

const mockPlatform = { current: {} };
jest.unstable_mockModule('../configCache.js', () => ({
  __esModule: true,
  default: { getPlatform: () => mockPlatform.current }
}));

const { setupMiddleware } = await import('../middleware/setup.js');
const { isListedCorsOrigin, normalizeOriginForMatch, processCorsOrigins } =
  await import('../utils/corsOrigins.js');

function appWith(cors) {
  mockPlatform.current = { cors };
  const app = express();
  setupMiddleware(app, mockPlatform.current);
  app.get('/api/probe', (_req, res) => res.json({}));
  return app;
}

async function allowOrigin(cors, origin) {
  const res = await request(appWith(cors)).get('/api/probe').set('Origin', origin);
  return res.headers['access-control-allow-origin'];
}

afterEach(() => {
  delete process.env.QA_S2_ORIGINS;
});

describe('the CORS middleware after the move', () => {
  test.each([
    [
      'an entry with a trailing slash',
      { origin: ['https://intranet.example.com/'] },
      'https://intranet.example.com'
    ],
    [
      'an entry with a path',
      { origin: ['chrome-extension://abcdef/options.html'] },
      'chrome-extension://abcdef'
    ],
    [
      'an entry with a port',
      { origin: ['https://intranet.example.com:8443'] },
      'https://intranet.example.com:8443'
    ],
    [
      'a single string entry',
      { origin: 'https://intranet.example.com' },
      'https://intranet.example.com'
    ]
  ])(
    'Given %s, when its origin calls, then the origin is allowed',
    async (_label, cors, origin) => {
      expect(await allowOrigin(cors, origin)).toBe(origin);
    }
  );

  test('Given an allow-list from an environment variable with two origins, when either calls, then it is allowed; a third is not', async () => {
    process.env.QA_S2_ORIGINS = 'https://a.example.com, https://b.example.com';
    const cors = { origin: ['${QA_S2_ORIGINS}'] };
    expect(await allowOrigin(cors, 'https://a.example.com')).toBe('https://a.example.com');
    expect(await allowOrigin(cors, 'https://b.example.com')).toBe('https://b.example.com');
    expect(await allowOrigin(cors, 'https://c.example.com')).toBeUndefined();
  });

  test('Given an allow-list string from an environment variable, when a listed origin calls, then it is allowed', async () => {
    process.env.QA_S2_ORIGINS = 'https://a.example.com,https://b.example.com';
    expect(await allowOrigin({ origin: '${QA_S2_ORIGINS}' }, 'https://b.example.com')).toBe(
      'https://b.example.com'
    );
  });

  test('Given "*" with credentials, when any origin calls, then it is echoed (unchanged by the move)', async () => {
    expect(await allowOrigin({ origin: '*' }, 'https://anyone.example')).toBe(
      'https://anyone.example'
    );
  });

  test('Given an allow-list, when an unlisted origin calls, then no Access-Control-Allow-Origin is sent', async () => {
    expect(
      await allowOrigin({ origin: ['https://intranet.example.com'] }, 'https://evil.example')
    ).toBeUndefined();
  });

  test('Given no CORS origin configured, when another origin calls, then no Access-Control-Allow-Origin is sent', async () => {
    expect(await allowOrigin({}, 'https://evil.example')).toBeUndefined();
  });
});

describe('the helpers in utils/corsOrigins.js', () => {
  test('Given the forms processCorsOrigins reads, then it answers as the middleware expects', () => {
    process.env.QA_S2_ORIGINS = 'https://a.example.com, ,https://b.example.com';
    expect(processCorsOrigins(undefined)).toBe(false);
    expect(processCorsOrigins('')).toBe(false);
    expect(processCorsOrigins('*')).toBe('*');
    expect(processCorsOrigins(true)).toBe(true);
    expect(processCorsOrigins('${QA_S2_ORIGINS}')).toEqual([
      'https://a.example.com',
      'https://b.example.com'
    ]);
    expect(processCorsOrigins(['${QA_S2_ORIGINS}', 'https://c.example.com'])).toEqual([
      'https://a.example.com',
      'https://b.example.com',
      'https://c.example.com'
    ]);
    expect(processCorsOrigins(['${QA_S2_UNSET_VARIABLE}'])).toBe(false);
    expect(processCorsOrigins([])).toBe(false);
  });

  test('Given origins with slashes, paths and spaces, then normalizeOriginForMatch keeps scheme, host and port only', () => {
    expect(normalizeOriginForMatch(' https://a.example.com/ ')).toBe('https://a.example.com');
    expect(normalizeOriginForMatch('https://a.example.com:8443/x/y')).toBe(
      'https://a.example.com:8443'
    );
    expect(normalizeOriginForMatch('chrome-extension://abc/options.html')).toBe(
      'chrome-extension://abc'
    );
    expect(normalizeOriginForMatch('no-scheme///')).toBe('no-scheme');
    expect(normalizeOriginForMatch(undefined)).toBeUndefined();
  });

  test.each([
    [{ origin: ['https://intranet.example.com/'] }, 'https://intranet.example.com', true],
    [{ origin: ['chrome-extension://abc/options.html'] }, 'chrome-extension://abc', true],
    [{ origin: 'https://intranet.example.com' }, 'https://intranet.example.com', true],
    [{ origin: ['https://intranet.example.com'] }, 'https://intranet.example.com:444', false],
    [{ origin: ['https://intranet.example.com'] }, 'http://intranet.example.com', false],
    [{ origin: ['https://intranet.example.com'] }, 'null', false],
    [{ origin: ['https://intranet.example.com'] }, '', false],
    [{}, 'https://intranet.example.com', false],
    [undefined, 'https://intranet.example.com', false]
  ])(
    'Given the allow-list %j, when %s asks, then isListedCorsOrigin is %s and the middleware agrees',
    async (cors, origin, listed) => {
      expect(isListedCorsOrigin(origin, cors)).toBe(listed);
      if (cors && origin) {
        expect((await allowOrigin(cors, origin)) === origin).toBe(listed);
      }
    }
  );

  test.each([
    ['"*"', { origin: '*' }],
    ['["*"]', { origin: ['*'] }],
    ['" * " with spaces', { origin: [' * '] }],
    ['true', { origin: true }]
  ])(
    'Given a wildcard allow-list %s, then isListedCorsOrigin names no origin, whatever the middleware echoes',
    (_label, cors) => {
      expect(isListedCorsOrigin('https://anyone.example', cors)).toBe(false);
    }
  );

  test('Given an origin that is not a string, then isListedCorsOrigin is false', () => {
    const cors = { origin: ['https://intranet.example.com'] };
    expect(isListedCorsOrigin(undefined, cors)).toBe(false);
    expect(isListedCorsOrigin(['https://intranet.example.com'], cors)).toBe(false);
  });
});
