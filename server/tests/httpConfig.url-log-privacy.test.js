// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `httpFetch` / `createAgent` (server/utils/httpConfig.js) log how a request
 * is routed (proxied, bypassed, direct, TLS bypass) with the host and a fixed
 * operation label, never the URL's path or query string: the path can carry a
 * document id (`…/docs/{id}`) and the query search terms (`?sSearchTerm=`).
 *
 * Every log call is recorded at every level (the logger is replaced), and
 * `node-fetch` is replaced so a request is "sent" without a network.
 *
 * Slice S1a of the iFinder project browser (control C5,
 * concepts/ifinder-project-browser/implementation/security.md).
 */
import { jest } from '@jest/globals';

const SEARCH_SENTINEL = 'zq-sentinel-search-7c1e';
const DOCUMENT_SENTINEL = 'zq-sentinel-doc-4b9a';
const WHITELISTED = 'ifinder.example.com';
const OTHER = 'other.example.org';

const state = { platform: {} };
const records = [];
const fetched = [];

jest.unstable_mockModule('../configCache.js', () => ({
  default: { getPlatform: () => state.platform }
}));

jest.unstable_mockModule('../config.js', () => ({
  default: { HTTP_PROXY: undefined, HTTPS_PROXY: undefined, NO_PROXY: undefined }
}));

const record =
  level =>
  (...args) =>
    records.push({ level, args });
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: Object.fromEntries(
    ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'].map(level => [
      level,
      record(level)
    ])
  )
}));

jest.unstable_mockModule('node-fetch', () => ({
  default: async (url, options) => {
    fetched.push({ url, agent: options?.agent });
    return { ok: true, status: 200, headers: new Map(), text: async () => '' };
  }
}));

const { createAgent, hostForLog, httpFetch } = await import('../utils/httpConfig.js');

/** Everything a log record holds, as one string (errors with message and stack). */
function serialized(entry) {
  return JSON.stringify(entry.args, (_key, value) =>
    value instanceof Error ? { message: value.message, stack: value.stack } : value
  );
}

function leaks(sentinel) {
  return records.filter(entry => serialized(entry).includes(sentinel));
}

const PROXY_ENV_VARS = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY'];
const savedEnv = {};

beforeAll(() => {
  for (const name of PROXY_ENV_VARS) {
    savedEnv[name] = process.env[name];
    delete process.env[name];
  }
});

afterAll(() => {
  for (const name of PROXY_ENV_VARS) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
});

beforeEach(() => {
  records.length = 0;
  fetched.length = 0;
  state.platform = {
    proxy: { enabled: true, http: 'http://proxy.local:3128', https: 'http://proxy.local:3128' },
    ssl: { ignoreInvalidCertificates: true, domainWhitelist: [WHITELISTED] }
  };
});

const searchUrl = host =>
  `https://${host}/internal-api/v2/search?action=search&sSearchTerm=${SEARCH_SENTINEL}&limit=1`;
const documentUrl = host =>
  `https://${host}/public-api/retrieval/api/v1/search-profiles/standard/docs/${DOCUMENT_SENTINEL}`;

describe('Given a proxy and an SSL-whitelisted host, when a URL with `sSearchTerm=<sentinel>` or a document-content URL with a sentinel document id is fetched, then no log record at any level contains the sentinel', () => {
  test('a search URL through the proxy logs the host, not the search terms', async () => {
    const response = await httpFetch(searchUrl(WHITELISTED), { dependency: 'ifinder' });
    expect(response.status).toBe(200);
    expect(fetched).toHaveLength(1);
    expect(records.length).toBeGreaterThan(0);
    expect(leaks(SEARCH_SENTINEL)).toEqual([]);
    expect(leaks('internal-api')).toEqual([]);
    const proxied = records.find(entry => entry.args[0] === 'Using proxy for URL');
    expect(proxied.args[1]).toMatchObject({ host: WHITELISTED, operation: 'outbound-agent' });
    expect(proxied.args[1]).not.toHaveProperty('url');
  });

  test('a document-content URL through the proxy logs the host, not the document id', async () => {
    await httpFetch(documentUrl(WHITELISTED), { dependency: 'ifinder' });
    expect(leaks(DOCUMENT_SENTINEL)).toEqual([]);
    expect(leaks('/docs/')).toEqual([]);
  });

  test('a host on proxy.noProxy (bypassed) logs the host only', async () => {
    state.platform.proxy.noProxy = [WHITELISTED];
    await httpFetch(searchUrl(WHITELISTED));
    await httpFetch(documentUrl(WHITELISTED));
    const bypassed = records.filter(entry => entry.args[0] === 'Bypassing proxy for URL');
    expect(bypassed).toHaveLength(2);
    expect(bypassed[0].args[1]).toMatchObject({ host: WHITELISTED });
    expect(leaks(SEARCH_SENTINEL)).toEqual([]);
    expect(leaks(DOCUMENT_SENTINEL)).toEqual([]);
  });

  test('a direct request with the TLS bypass (no proxy) logs the host only', async () => {
    state.platform.proxy = { enabled: false };
    await httpFetch(searchUrl(WHITELISTED));
    await httpFetch(documentUrl(WHITELISTED));
    const direct = records.filter(
      entry => entry.args[0] === 'SSL certificate verification disabled for direct HTTPS request'
    );
    expect(direct).toHaveLength(2);
    expect(leaks(SEARCH_SENTINEL)).toEqual([]);
    expect(leaks(DOCUMENT_SENTINEL)).toEqual([]);
  });

  test('a URL outside the proxy patterns logs the host only', async () => {
    state.platform.proxy.urlPatterns = ['^https://nowhere\\.invalid/'];
    await httpFetch(searchUrl(WHITELISTED));
    expect(records.some(entry => entry.args[0] === 'URL does not match proxy patterns')).toBe(true);
    expect(leaks(SEARCH_SENTINEL)).toEqual([]);
  });
});

describe('a host that is not SSL-whitelisted', () => {
  test('is verified as before, and its path and query are not logged either', async () => {
    state.platform.proxy = { enabled: false };
    const agent = createAgent(searchUrl(OTHER));
    // No bypass for a host outside the whitelist: no agent that skips verification.
    expect(agent?.options?.rejectUnauthorized).not.toBe(false);
    await httpFetch(searchUrl(OTHER));
    await httpFetch(documentUrl(OTHER));
    expect(leaks(SEARCH_SENTINEL)).toEqual([]);
    expect(leaks(DOCUMENT_SENTINEL)).toEqual([]);
    expect(records.some(entry => serialized(entry).includes(OTHER))).toBe(true);
  });

  test('keeps the SSL bypass for the whitelisted host only', () => {
    state.platform.proxy = { enabled: false };
    const whitelisted = createAgent(searchUrl(WHITELISTED));
    expect(whitelisted.options.rejectUnauthorized).toBe(false);
  });
});

describe('hostForLog', () => {
  test('keeps the host name and drops everything else', () => {
    expect(hostForLog(`https://user:pw@${WHITELISTED}:8443/a/b?q=${SEARCH_SENTINEL}#f`)).toBe(
      WHITELISTED
    );
    expect(hostForLog('not a url')).toBe('invalid');
    expect(hostForLog(undefined)).toBe('invalid');
  });
});
