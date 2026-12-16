// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder search page inside iHub: the settings the browser loads the
 * iFinder web UI with, and the token it signs in to iFinder with.
 *
 * Native ESM: `jest.unstable_mockModule` + dynamic imports.
 */
import { jest } from '@jest/globals';
import express from 'express';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { metricsMock } from './helpers/metricsMock.js';

const authEvents = [];
const generateIFinderJWT = jest.fn();
const getExchangedAccessToken = jest.fn();
/** The installed iFinder instance the routes read, through `configCache`. */
let installed;

jest.unstable_mockModule('../telemetry/metrics.js', () =>
  metricsMock({ recordAuthEvent: (...args) => authEvents.push(args) })
);
jest.unstable_mockModule('../utils/iFinderJwt.js', () => ({
  generateIFinderJWT: (...args) => generateIFinderJWT(...args)
}));
jest.unstable_mockModule('../services/integrations/iFinderTokenProvider.js', () => ({
  IFINDER_AUTH_MODES: { IHUB_SIGNED: 'ihubSigned', OIDC_TOKEN_EXCHANGE: 'oidcTokenExchange' },
  getAuthMode: cfg => cfg.authMode,
  getExchangedAccessToken: (...args) => getExchangedAccessToken(...args)
}));

const { default: configCache } = await import('../configCache.js');
const ifinderConfig = await import('../services/integrations/ifinderConfig.js');
const {
  getSearchUiSettings,
  issueSearchUiToken,
  isSearchUiOffered,
  mayUseSearchUi,
  BROWSER_TOKEN_SECONDS
} = await import('../services/integrations/iFinderSearchUi.js');
const { default: searchUiRouter } = await import('../routes/integrations/ifinderSearchUi.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

/** A user whose groups grant the iFinder installation. */
const USER = {
  id: 'user-1',
  email: 'user@example.com',
  permissions: { integrations: ['ifinder'] }
};
/** A signed-in user whose groups grant no integration. */
const UNGRANTED = { id: 'user-2', email: 'other@example.com', permissions: { integrations: [] } };

/** An installation as the admin saves it. */
function instanceWith(values, { enabled = true } = {}) {
  return {
    id: 'ifinder',
    definition: 'com.intrafind/ifinder',
    enabled,
    values: { baseUrl: 'https://ifinder.example.com', ...values }
  };
}

/** The connection an installation describes, through the real config mapping. */
function configWith(values, options) {
  return ifinderConfig.iFinderConfigFromInstance(instanceWith(values, options));
}

/** What the routes see as the installed iFinder. */
function install(values, options) {
  installed = instanceWith(values, options);
}

function buildApp(user = USER) {
  const app = express();
  // Harness-only limiter: the production app rate-limits at the server level.
  app.use(rateLimit({ windowMs: 60000, limit: 1000 }));
  app.use((req, res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/integrations/ifinder/search-ui', searchUiRouter);
  app.use(errorHandler);
  return app;
}

function expectProblem(res, status, code) {
  expect(res.status).toBe(status);
  expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
  expect(res.body.code).toBe(code);
}

function signedToken(seconds) {
  return jwt.sign({ sub: USER.email }, 'test-secret', { expiresIn: seconds });
}

beforeEach(() => {
  authEvents.length = 0;
  generateIFinderJWT.mockReset();
  getExchangedAccessToken.mockReset();
  install({ searchUiEnabled: true });
  jest
    .spyOn(configCache, 'getIntegrations')
    .mockImplementation(() => ({ data: { installed: [installed] } }));
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('search page settings', () => {
  test('are off unless the admin turns the page on', () => {
    expect(getSearchUiSettings(configWith({}))).toBeNull();
  });

  test('are off while the iFinder installation is switched off', () => {
    expect(
      getSearchUiSettings(configWith({ searchUiEnabled: true }, { enabled: false }))
    ).toBeNull();
  });

  test('point at the iFinder base URL by default', () => {
    expect(
      getSearchUiSettings(configWith({ searchUiEnabled: true, baseUrl: 'https://if.example.com/' }))
    ).toEqual({
      url: 'https://if.example.com',
      scriptUrl: 'https://if.example.com/js/entrypoint.js',
      configUrl: 'https://if.example.com/configs/config.json',
      config: null,
      customConfig: {},
      colors: 'ihub'
    });
  });

  test("load the admin's config.json when one is set", () => {
    const configUrl = values =>
      getSearchUiSettings(configWith({ searchUiEnabled: true, ...values }))?.configUrl;
    expect(configUrl({ searchUiConfigUrl: ' https://cdn.example.com/ihub/config.json ' })).toBe(
      'https://cdn.example.com/ihub/config.json'
    );
    // Not an http(s) address: the one under the web UI address.
    expect(configUrl({ searchUiConfigUrl: 'javascript:alert(1)' })).toBe(
      'https://ifinder.example.com/configs/config.json'
    );
    expect(configUrl({ searchUiConfigUrl: '' })).toBe(
      'https://ifinder.example.com/configs/config.json'
    );
  });

  test("pass the admin's configuration overrides, typed, and skip what is not key=value", () => {
    const settings = getSearchUiSettings(
      configWith({
        searchUiEnabled: true,
        searchUiConfigOverrides: [
          'defaultI18nPath = https://ifinder.example.com/i18n/',
          'ajax.timeout=30000',
          'feature.enabled=true',
          'label="42"',
          'no equals sign',
          '=value',
          '__proto__.polluted=true',
          'a.constructor.b=1'
        ]
      })
    );
    expect(settings.customConfig).toEqual({
      defaultI18nPath: 'https://ifinder.example.com/i18n/',
      'ajax.timeout': 30000,
      'feature.enabled': true,
      label: '42'
    });
    expect({}.polluted).toBeUndefined();
  });

  test("pass the admin's complete configuration, and none for text that is not a JSON object", () => {
    const config = searchUiConfig =>
      getSearchUiSettings(configWith({ searchUiEnabled: true, searchUiConfig }))?.config;
    expect(config('{ "searchbar": { "tabbar": { "items": [] } }, "mailUrl": "x" }')).toEqual({
      searchbar: { tabbar: { items: [] } },
      mailUrl: 'x'
    });
    expect(config('')).toBeNull();
    expect(config(undefined)).toBeNull();
    expect(config('{ not json')).toBeNull();
    expect(config('[1, 2]')).toBeNull();
    expect(config('"text"')).toBeNull();
  });

  test("show iHub's colours unless the admin keeps iFinder's", () => {
    const colors = values =>
      getSearchUiSettings(configWith({ searchUiEnabled: true, ...values }))?.colors;
    expect(colors({})).toBe('ihub');
    expect(colors({ searchUiColors: 'ihub' })).toBe('ihub');
    expect(colors({ searchUiColors: 'ifinder' })).toBe('ifinder');
    expect(colors({ searchUiColors: 'purple' })).toBe('ihub');
  });

  test('use the web UI address when one is set', () => {
    const settings = getSearchUiSettings(
      configWith({ searchUiEnabled: true, searchUiUrl: ' https://search.example.com/ifinder/ ' })
    );
    expect(settings.scriptUrl).toBe('https://search.example.com/ifinder/js/entrypoint.js');
  });

  test('drop every trailing slash, and only those', () => {
    const settings = getSearchUiSettings(
      configWith({ searchUiEnabled: true, searchUiUrl: 'https://search.example.com//a/b///' })
    );
    expect(settings.url).toBe('https://search.example.com//a/b');
  });

  test('are off for an address with a query or a fragment, or not http(s)', () => {
    for (const searchUiUrl of [
      'https://finder.example.com/ifinder#app-search',
      'https://finder.example.com/ifinder?x=1',
      'ftp://finder.example.com',
      'not a url'
    ]) {
      expect(getSearchUiSettings(configWith({ searchUiEnabled: true, searchUiUrl }))).toBeNull();
    }
  });

  test('strip a long run of slashes in linear time', () => {
    const url = 'https://search.example.com' + '/'.repeat(50000) + 'x';
    const started = Date.now();
    const settings = getSearchUiSettings(configWith({ searchUiEnabled: true, searchUiUrl: url }));
    expect(settings.url).toBe(url);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe('who is offered the search page', () => {
  test('a signed-in user whose groups grant iFinder', () => {
    expect(mayUseSearchUi(USER)).toBe(true);
    expect(isSearchUiOffered(USER, configWith({ searchUiEnabled: true }))).toBe(true);
  });

  test('not a user whose groups do not grant iFinder', () => {
    expect(mayUseSearchUi(UNGRANTED)).toBe(false);
    expect(isSearchUiOffered(UNGRANTED, configWith({ searchUiEnabled: true }))).toBe(false);
  });

  test('not the anonymous user, even where anonymous may use iFinder', () => {
    expect(mayUseSearchUi({ id: 'anonymous', permissions: { integrations: ['*'] } })).toBe(false);
  });

  test('nobody while the page is off', () => {
    expect(isSearchUiOffered(USER, configWith({}))).toBe(false);
  });
});

describe('search page token', () => {
  test('is signed by iHub for five minutes at most', async () => {
    generateIFinderJWT.mockImplementation(() => signedToken(BROWSER_TOKEN_SECONDS));
    const result = await issueSearchUiToken(USER, configWith({ searchUiEnabled: true }));

    expect(generateIFinderJWT).toHaveBeenCalledWith(USER, {
      scope: 'fa_index_read',
      expiresIn: BROWSER_TOKEN_SECONDS
    });
    expect(Date.parse(result.expiresAt) - Date.now()).toBeLessThanOrEqual(
      BROWSER_TOKEN_SECONDS * 1000
    );
  });

  test('never outlives the token lifetime the admin set', async () => {
    generateIFinderJWT.mockImplementation(() => signedToken(60));
    await issueSearchUiToken(
      USER,
      configWith({ searchUiEnabled: true, tokenExpirationSeconds: 60 })
    );
    expect(generateIFinderJWT.mock.calls[0][1].expiresIn).toBe(60);
  });

  test('comes from the OIDC token exchange in that mode, with its own expiry', async () => {
    const expiresAtMs = Date.now() + 60_000;
    getExchangedAccessToken.mockResolvedValue({ token: 'opaque-token', expiresAtMs });
    const result = await issueSearchUiToken(
      USER,
      configWith({ searchUiEnabled: true, authMode: 'oidcTokenExchange' })
    );

    expect(getExchangedAccessToken).toHaveBeenCalledWith(USER, { scope: 'fa_index_read' });
    expect(result.token).toBe('opaque-token');
    // The provider's `expires_in`, not a lifetime iHub makes up.
    expect(Date.parse(result.expiresAt)).toBe(expiresAtMs);
    expect(result.expiresIn).toBeGreaterThanOrEqual(59);
    expect(result.expiresIn).toBeLessThanOrEqual(60);
    expect(generateIFinderJWT).not.toHaveBeenCalled();
  });

  test('is renewed as often as a signed one when nobody states its lifetime', async () => {
    getExchangedAccessToken.mockResolvedValue({ token: 'opaque-token', expiresAtMs: null });
    const before = Date.now();
    const result = await issueSearchUiToken(
      USER,
      configWith({ searchUiEnabled: true, authMode: 'oidcTokenExchange' })
    );

    expect(Date.parse(result.expiresAt)).toBeGreaterThanOrEqual(
      before + BROWSER_TOKEN_SECONDS * 1000
    );
  });
});

describe('GET /api/integrations/ifinder/search-ui', () => {
  test('returns where the web UI is, uncached', async () => {
    const res = await request(buildApp()).get('/api/integrations/ifinder/search-ui');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      url: 'https://ifinder.example.com',
      scriptUrl: 'https://ifinder.example.com/js/entrypoint.js',
      configUrl: 'https://ifinder.example.com/configs/config.json',
      config: null,
      customConfig: {},
      colors: 'ihub'
    });
  });

  test('returns 404 INTEGRATION_NOT_CONFIGURED while the page is off', async () => {
    install({});
    const res = await request(buildApp()).get('/api/integrations/ifinder/search-ui');
    expectProblem(res, 404, 'INTEGRATION_NOT_CONFIGURED');
  });

  test('returns 403 INTEGRATION_NOT_GRANTED when the groups do not grant iFinder', async () => {
    const res = await request(buildApp(UNGRANTED)).get('/api/integrations/ifinder/search-ui');

    expectProblem(res, 403, 'INTEGRATION_NOT_GRANTED');
  });

  test('returns 401 AUTH_REQUIRED to an anonymous user', async () => {
    const res = await request(buildApp({ id: 'anonymous' })).get(
      '/api/integrations/ifinder/search-ui'
    );
    expectProblem(res, 401, 'AUTH_REQUIRED');
  });
});

describe('POST /api/integrations/ifinder/search-ui/_token', () => {
  test('returns a token and its expiry, uncached, and counts it', async () => {
    generateIFinderJWT.mockImplementation(() => signedToken(BROWSER_TOKEN_SECONDS));
    const res = await request(buildApp()).post('/api/integrations/ifinder/search-ui/_token');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(Object.keys(res.body).sort()).toEqual(['expiresAt', 'expiresIn', 'token']);
    expect(res.body.expiresIn).toBeLessThanOrEqual(BROWSER_TOKEN_SECONDS);
    expect(jwt.decode(res.body.token).sub).toBe(USER.email);
    expect(authEvents).toEqual([['ifinder', 'token_issued']]);
  });

  test('returns 401 AUTH_REQUIRED to an anonymous user and signs nothing', async () => {
    const res = await request(buildApp({ id: 'anonymous' })).post(
      '/api/integrations/ifinder/search-ui/_token'
    );
    expectProblem(res, 401, 'AUTH_REQUIRED');
    expect(generateIFinderJWT).not.toHaveBeenCalled();
  });

  test('returns 404 INTEGRATION_NOT_CONFIGURED while the page is off and signs nothing', async () => {
    install({});
    const res = await request(buildApp()).post('/api/integrations/ifinder/search-ui/_token');
    expectProblem(res, 404, 'INTEGRATION_NOT_CONFIGURED');
    expect(generateIFinderJWT).not.toHaveBeenCalled();
    expect(authEvents).toEqual([]);
  });

  test('returns 403 INTEGRATION_NOT_GRANTED when the groups do not grant iFinder, signs nothing and counts the denial', async () => {
    const res = await request(buildApp(UNGRANTED)).post(
      '/api/integrations/ifinder/search-ui/_token'
    );

    expectProblem(res, 403, 'INTEGRATION_NOT_GRANTED');
    expect(generateIFinderJWT).not.toHaveBeenCalled();
    expect(authEvents).toEqual([['ifinder', 'token_denied']]);
  });

  test('keeps the status of a refused exchange and counts the failure', async () => {
    install({ searchUiEnabled: true, authMode: 'oidcTokenExchange' });
    getExchangedAccessToken.mockRejectedValue(
      Object.assign(new Error('iFinder requires sign-in via Corp'), {
        status: 403,
        code: 'ifinder_sign_in_required'
      })
    );
    const res = await request(buildApp()).post('/api/integrations/ifinder/search-ui/_token');

    expectProblem(res, 403, 'FORBIDDEN');
    expect(res.body.detail).toBe('iFinder requires sign-in via Corp');
    expect(authEvents).toEqual([['ifinder', 'token_issue_failed']]);
  });

  test('returns 500 without leaking the message of an unexpected failure', async () => {
    generateIFinderJWT.mockImplementation(() => {
      throw new Error('private key file /secret/key.pem unreadable');
    });
    const res = await request(buildApp()).post('/api/integrations/ifinder/search-ui/_token');

    expectProblem(res, 500, 'INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('/secret/key.pem');
  });
});
