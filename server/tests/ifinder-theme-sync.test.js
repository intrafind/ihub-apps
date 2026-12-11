// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder theme sync (#4233): iHub fetches iFinder's token values from
 * `GET <base>/public-api/theme/api/v0/tokens` and stores them like an
 * imported theme file.
 *
 * Against a real local iFinder stand-in, over HTTP and HTTPS:
 *
 * - 200, 304 with the ETag of the last sync, 401, 404, a redirect, a body that
 *   is not JSON, a wrong version, unknown or invalid values, an oversized
 *   answer, and an iFinder that does not answer in time;
 * - the SSL whitelist (CLAUDE.md, "Outbound Connections and the SSL
 *   Whitelist"): a self-signed iFinder works only when its host is whitelisted;
 * - a failed sync keeps the values of the last good one;
 * - the daily run signs in as the admin who last synced, and does nothing
 *   while the sync is off; a failed sync never changes who that is; an account
 *   that is no longer an admin is not used; switching off forgets it;
 * - the contrast guard runs over every look, as the save and the CSS do;
 * - repeated failures of the daily run back off and leave ui.json alone;
 * - the outcome counter: closed labels, no host, URL or token on them, and the
 *   sign-in never in a log line.
 *
 * Native ESM, so `jest.unstable_mockModule` + dynamic imports.
 */
import { jest, describe, test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import http from 'node:http';
import https from 'node:https';
import { createSelfSignedCertificate, opensslAvailable } from './helpers/selfSignedCertificate.js';

const TOKEN = 'Bearer secret-ifinder-token';
const state = { files: {}, ifinder: null, logs: [] };

jest.unstable_mockModule('../services/config/ConfigStore.js', () => {
  const store = {
    readJson: async path => structuredClone(state.files[path] ?? null),
    updateJson: async (path, mutate) => {
      const next = await mutate(structuredClone(state.files[path] ?? null));
      if (next === undefined) return { data: state.files[path] ?? null, written: false };
      state.files[path] = structuredClone(next);
      return { data: structuredClone(next), written: true };
    }
  };
  return { default: store, configStore: store };
});
jest.unstable_mockModule('../services/integrations/ifinderConfig.js', () => ({
  getIFinderConfig: () => state.ifinder,
  isIFinderConfigured: (cfg = state.ifinder) => Boolean(cfg?.enabled && cfg.baseUrl)
}));
const getAuthorizationHeader = jest.fn(async () => TOKEN);
jest.unstable_mockModule('../services/integrations/iFinderTokenProvider.js', () => ({
  default: { getAuthorizationHeader }
}));
jest.unstable_mockModule('../services/scheduler/tasks/ownerPrincipal.js', () => ({
  ownerSnapshot: user => ({ userId: user.id, name: user.name, authMode: 'local' }),
  resolveOwnerPrincipal: task =>
    task.owner.userId === 'deleted-admin'
      ? { ok: false, code: 'OWNER_DELETED', action: 'disable' }
      : {
          ok: true,
          user: {
            id: task.owner.userId,
            name: task.owner.name,
            // As enhanceUserWithPermissions leaves it, from the current groups.
            isAdmin: task.owner.userId !== 'former-admin'
          }
        }
}));
jest.unstable_mockModule('../utils/logger.js', () => {
  const log =
    level =>
    (...args) =>
      state.logs.push([level, ...args]);
  const logger = { info: log('info'), warn: log('warn'), error: log('error'), debug: () => {} };
  return { default: logger, logger };
});

const { default: configCache } = await import('../configCache.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');
const {
  fetchIfinderThemeTokens,
  syncThemeFromIfinder,
  nextSyncAt: nextSyncAtOf,
  IfinderThemeSyncSource,
  ThemeSyncError,
  forgetThemeSyncIdentity,
  readSyncState,
  SYNC_STATE_FILE,
  UI_FILE,
  MAX_RESPONSE_BYTES,
  MAX_HOURLY_RETRIES,
  SYNC_INTERVAL_MS,
  SYNC_RETRY_MS
} = await import('../services/theme/ifinderThemeSync.js');

const TOKENS_PATH = '/public-api/theme/api/v0/tokens';
const GOOD_BODY = {
  version: 1,
  tokens: {
    '--ifs-primary-color': 'hsla(205, 100%, 30%, 1)',
    '--ifs-font__standard': '"LatoLatinWeb", Arial, sans-serif',
    '--ifs-unknown-token': 'red'
  }
};

/**
 * A stand-in for iFinder's token address. `reply` decides each answer; every
 * request is recorded.
 */
function startIfinder(server) {
  const mock = {
    requests: [],
    reply: (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('ETag', 'W/"v1"');
      if (req.headers['if-none-match'] === 'W/"v1"') {
        res.statusCode = 304;
        res.end();
        return;
      }
      res.end(JSON.stringify(GOOD_BODY));
    }
  };
  server.on('request', (req, res) => {
    mock.requests.push({ url: req.url, headers: req.headers });
    mock.reply(req, res);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const scheme = server instanceof https.Server ? 'https' : 'http';
      mock.baseUrl = `${scheme}://127.0.0.1:${port}`;
      mock.close = () =>
        new Promise(done => {
          server.close(done);
          server.closeAllConnections();
        });
      resolve(mock);
    });
  });
}

/** A fake meter, to read what the sync recorded. */
function fakeMeter() {
  const counters = {};
  const histograms = {};
  const meter = {
    createHistogram: name => {
      histograms[name] = { record: jest.fn() };
      return histograms[name];
    },
    createCounter: name => {
      counters[name] = { add: jest.fn() };
      return counters[name];
    },
    createUpDownCounter: () => ({ add: () => {} }),
    createObservableGauge: () => ({ addCallback: () => {} })
  };
  return { provider: { getMeter: () => meter }, counters, histograms };
}

const setUi = ui => {
  state.files[UI_FILE] = structuredClone(ui);
  configCache.setCacheEntry(UI_FILE, structuredClone(ui));
};
const storedTheme = () => state.files[UI_FILE].theme;

let ifinder;
let meter;
const originalRefresh = configCache.refreshCacheEntry;

beforeAll(async () => {
  ifinder = await startIfinder(http.createServer());
  configCache.refreshCacheEntry = async key => {
    configCache.setCacheEntry(key, structuredClone(state.files[key]));
  };
});
afterAll(async () => {
  await ifinder.close();
  configCache.refreshCacheEntry = originalRefresh;
  configCache.setCacheEntry('config/platform.json', {});
});

beforeEach(() => {
  ifinder.requests.length = 0;
  ifinder.reply = startIfinderReply;
  state.files = {};
  state.logs = [];
  state.ifinder = { enabled: true, baseUrl: `${ifinder.baseUrl}/` };
  getAuthorizationHeader.mockClear();
  configCache.setCacheEntry('config/platform.json', {});
  setUi({ title: { en: 'iHub' }, header: {}, footer: {}, theme: { sync: { enabled: true } } });
  meter = fakeMeter();
  initializeMetrics(meter.provider);
});

// The default answer, kept so a test can restore it after replacing it.
let startIfinderReply;
beforeAll(() => {
  startIfinderReply = ifinder.reply;
});

const admin = { id: 'admin', name: 'Ada Admin', email: 'ada@example.com', isAdmin: true };
const syncs = () =>
  meter.counters['ihub.ui.theme.syncs'].add.mock.calls.map(([, labels]) => labels);

describe('fetchIfinderThemeTokens', () => {
  const fetchTokens = (options = {}) =>
    fetchIfinderThemeTokens({ baseUrl: ifinder.baseUrl, authorization: TOKEN, ...options });

  test('200: the tokens and the ETag; signs in and asks for JSON', async () => {
    const answer = await fetchTokens();
    expect(answer).toEqual({ notModified: false, tokens: GOOD_BODY.tokens, etag: 'W/"v1"' });
    expect(ifinder.requests[0].url).toBe(TOKENS_PATH);
    expect(ifinder.requests[0].headers.authorization).toBe(TOKEN);
    expect(ifinder.requests[0].headers.accept).toBe('application/json');
  });

  test('304: If-None-Match with the ETag of the last sync', async () => {
    const answer = await fetchTokens({ etag: 'W/"v1"' });
    expect(answer).toEqual({ notModified: true, etag: 'W/"v1"' });
    expect(ifinder.requests[0].headers['if-none-match']).toBe('W/"v1"');
  });

  test.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [500, 'http_error']
  ])('%i: failed, %s', async (status, reason) => {
    ifinder.reply = (req, res) => {
      res.statusCode = status;
      res.end('{"error":"nope"}');
    };
    await expect(fetchTokens()).rejects.toMatchObject({ status: 'failed', reason });
  });

  test('a redirect is not followed: the sign-in stays with iFinder', async () => {
    ifinder.reply = (req, res) => {
      res.statusCode = 302;
      res.setHeader('Location', 'http://127.0.0.1:1/elsewhere');
      res.end();
    };
    await expect(fetchTokens()).rejects.toMatchObject({ status: 'failed', reason: 'http_error' });
    expect(ifinder.requests).toHaveLength(1);
  });

  test.each([
    ['not JSON', '<html>login</html>', 'not_json'],
    ['a wrong version', JSON.stringify({ version: 2, tokens: {} }), 'wrong_version'],
    ['no tokens object', JSON.stringify({ version: 1, tokens: ['x'] }), 'no_tokens']
  ])('%s: invalid', async (_label, body, reason) => {
    ifinder.reply = (req, res) => res.end(body);
    await expect(fetchTokens()).rejects.toMatchObject({ status: 'invalid', reason });
  });

  test('an answer larger than the cap is refused, declared or streamed', async () => {
    const big = JSON.stringify({ version: 1, tokens: { x: 'a'.repeat(MAX_RESPONSE_BYTES) } });
    ifinder.reply = (req, res) => {
      res.setHeader('Content-Length', Buffer.byteLength(big));
      res.end(big);
    };
    await expect(fetchTokens()).rejects.toMatchObject({ status: 'invalid', reason: 'too_large' });
    ifinder.reply = (req, res) => {
      res.write(big.slice(0, 40_000));
      res.end(big.slice(40_000));
    };
    await expect(fetchTokens()).rejects.toMatchObject({ status: 'invalid', reason: 'too_large' });
  });

  test('an iFinder that does not answer in time: failed, timeout', async () => {
    ifinder.reply = (req, res) =>
      setTimeout(() => res.end(JSON.stringify(GOOD_BODY)), 1000).unref();
    await expect(fetchTokens({ timeoutMs: 150 })).rejects.toMatchObject({
      status: 'failed',
      reason: 'timeout'
    });
  });

  test('an iFinder that cannot be reached: failed, unreachable', async () => {
    await expect(
      fetchIfinderThemeTokens({ baseUrl: 'http://127.0.0.1:1', authorization: TOKEN })
    ).rejects.toMatchObject({ status: 'failed', reason: 'unreachable' });
  });

  test('errors are ThemeSyncError and never carry the sign-in', async () => {
    ifinder.reply = (req, res) => {
      res.statusCode = 401;
      res.end();
    };
    const error = await fetchTokens().catch(caught => caught);
    expect(error).toBeInstanceOf(ThemeSyncError);
    expect(JSON.stringify({ ...error, message: error.message })).not.toContain('secret');
  });
});

(opensslAvailable ? describe : describe.skip)('SSL whitelist: real TLS handshake', () => {
  let certificate;
  let secure;
  const setSsl = ssl => configCache.setCacheEntry('config/platform.json', { ssl });

  beforeAll(async () => {
    certificate = createSelfSignedCertificate();
    secure = await startIfinder(
      https.createServer({ key: certificate.key, cert: certificate.cert })
    );
  });
  afterAll(async () => {
    await secure.close();
    certificate.remove();
  });

  const fetchSecure = () =>
    fetchIfinderThemeTokens({ baseUrl: secure.baseUrl, authorization: TOKEN });

  test('whitelisted host: the self-signed iFinder answers', async () => {
    setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
    expect(secure.baseUrl).toMatch(/^https:\/\//);
    await expect(fetchSecure()).resolves.toMatchObject({ tokens: GOOD_BODY.tokens });
  });

  test('host not whitelisted: the certificate check fails, nothing reaches iFinder', async () => {
    secure.requests.length = 0;
    setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['ifinder.internal'] });
    await expect(fetchSecure()).rejects.toMatchObject({ status: 'failed', reason: 'tls' });
    expect(secure.requests).toHaveLength(0);
  });

  test('a whitelisted host fails too while the switch is off', async () => {
    setSsl({ ignoreInvalidCertificates: false, domainWhitelist: ['127.0.0.1'] });
    await expect(fetchSecure()).rejects.toMatchObject({ status: 'failed', reason: 'tls' });
  });

  test('the whole sync records the TLS failure and keeps nothing it did not get', async () => {
    setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['ifinder.internal'] });
    state.ifinder = { enabled: true, baseUrl: secure.baseUrl };
    const result = await syncThemeFromIfinder({ user: admin });
    expect(result).toMatchObject({ outcome: 'failed', reason: 'tls' });
    expect(storedTheme().sync).toMatchObject({ lastStatus: 'failed', lastReason: 'tls' });
    expect(storedTheme().imported).toBeUndefined();
  });
});

describe('syncThemeFromIfinder', () => {
  test('stores the values like an import, records the admin for the daily run', async () => {
    const now = () => new Date('2026-12-11T08:00:00.000Z');
    const result = await syncThemeFromIfinder({ user: admin, now });

    expect(result).toMatchObject({ outcome: 'synced', rejected: 1 });
    expect(storedTheme().imported).toEqual({
      source: 'ifinder-sync',
      importedAt: '2026-12-11T08:00:00.000Z',
      tokens: {
        '--if-primary': 'hsla(205, 100%, 30%, 1)',
        '--if-font-sans': 'Lato, Arial, sans-serif'
      }
    });
    expect(storedTheme().sync).toEqual({
      enabled: true,
      lastAttemptAt: '2026-12-11T08:00:00.000Z',
      lastSyncedAt: '2026-12-11T08:00:00.000Z',
      lastStatus: 'synced'
    });
    // The cache /api/theme.css reads is current.
    expect(configCache.getUI().data.theme.imported.source).toBe('ifinder-sync');
    // Server-only: as whom the daily run signs in, and the ETag.
    expect(state.files[SYNC_STATE_FILE]).toEqual({
      runAs: { userId: 'admin', name: 'Ada Admin', authMode: 'local' },
      etag: 'W/"v1"'
    });
    expect(getAuthorizationHeader).toHaveBeenCalledWith(admin);
    expect(syncs()).toEqual([
      { 'ui.theme_sync.outcome': 'synced', 'ui.theme_sync.trigger': 'manual' }
    ]);
  });

  test('a second sync sends the ETag and keeps the values on 304', async () => {
    await syncThemeFromIfinder({ user: admin });
    const first = storedTheme().imported;
    const result = await syncThemeFromIfinder({
      user: admin,
      now: () => new Date('2026-12-12T08:00:00.000Z')
    });
    expect(result.outcome).toBe('not_modified');
    expect(ifinder.requests[1].headers['if-none-match']).toBe('W/"v1"');
    expect(storedTheme().imported).toEqual(first);
    expect(storedTheme().sync).toMatchObject({
      lastStatus: 'not_modified',
      lastSyncedAt: '2026-12-12T08:00:00.000Z'
    });
  });

  test('a failed sync (401) keeps the values of the last good one', async () => {
    await syncThemeFromIfinder({ user: admin });
    const good = storedTheme().imported;
    ifinder.reply = (req, res) => {
      res.statusCode = 401;
      res.end();
    };
    const result = await syncThemeFromIfinder({
      user: admin,
      now: () => new Date('2026-12-13T08:00:00.000Z')
    });
    expect(result).toMatchObject({ outcome: 'failed', reason: 'unauthorized' });
    expect(storedTheme().imported).toEqual(good);
    expect(storedTheme().sync).toMatchObject({
      lastStatus: 'failed',
      lastReason: 'unauthorized',
      lastAttemptAt: '2026-12-13T08:00:00.000Z'
    });
    expect(storedTheme().sync.lastSyncedAt).not.toBe('2026-12-13T08:00:00.000Z');
  });

  test('invalid values only: invalid, the last values stay', async () => {
    await syncThemeFromIfinder({ user: admin });
    const good = storedTheme().imported;
    ifinder.reply = (req, res) =>
      res.end(
        JSON.stringify({
          version: 1,
          tokens: { '--ifs-primary-color': 'url(https://evil.example/x)', '--ifs-x': 'red' }
        })
      );
    const result = await syncThemeFromIfinder({ user: admin });
    expect(result).toMatchObject({ outcome: 'invalid', reason: 'no_tokens' });
    expect(storedTheme().imported).toEqual(good);
    expect(syncs().map(labels => labels['ui.theme_sync.outcome'])).toEqual(['synced', 'invalid']);
  });

  test('without an iFinder integration: failed, not_configured; nothing is asked', async () => {
    state.ifinder = { enabled: false, baseUrl: '' };
    const result = await syncThemeFromIfinder({ user: admin });
    expect(result).toMatchObject({ outcome: 'failed', reason: 'not_configured' });
    expect(ifinder.requests).toHaveLength(0);
  });

  test('a sign-in that cannot be created: failed, auth_unavailable', async () => {
    getAuthorizationHeader.mockRejectedValueOnce(
      Object.assign(new Error('token exchange said secret-thing'), { code: 'EXCHANGE_FAILED' })
    );
    const result = await syncThemeFromIfinder({ user: admin });
    expect(result).toMatchObject({ outcome: 'failed', reason: 'auth_unavailable' });
    expect(JSON.stringify(state.logs)).not.toContain('secret-thing');
  });

  test('the sign-in is never logged', async () => {
    await syncThemeFromIfinder({ user: admin });
    ifinder.reply = (req, res) => {
      res.statusCode = 500;
      res.end();
    };
    await syncThemeFromIfinder({ user: admin });
    expect(JSON.stringify(state.logs)).not.toContain('secret-ifinder-token');
  });
});

describe('the daily run', () => {
  test('signs in as the admin who last synced', async () => {
    state.files[SYNC_STATE_FILE] = { runAs: { userId: 'admin', name: 'Ada Admin' } };
    const result = await syncThemeFromIfinder({ trigger: 'schedule' });
    expect(result.outcome).toBe('synced');
    expect(getAuthorizationHeader).toHaveBeenCalledWith({
      id: 'admin',
      name: 'Ada Admin',
      isAdmin: true
    });
    expect(syncs()).toEqual([
      { 'ui.theme_sync.outcome': 'synced', 'ui.theme_sync.trigger': 'schedule' }
    ]);
  });

  test('without anybody to sign in as, or with a deleted admin: failed, no_identity', async () => {
    let result = await syncThemeFromIfinder({ trigger: 'schedule' });
    expect(result).toMatchObject({ outcome: 'failed', reason: 'no_identity' });
    state.files[SYNC_STATE_FILE] = { runAs: { userId: 'deleted-admin', name: 'Gone' } };
    result = await syncThemeFromIfinder({ trigger: 'schedule' });
    expect(result).toMatchObject({ outcome: 'failed', reason: 'no_identity' });
    expect(ifinder.requests).toHaveLength(0);
  });

  test('does nothing while the sync is off', async () => {
    setUi({ title: {}, header: {}, footer: {}, theme: { sync: { enabled: false } } });
    state.files[SYNC_STATE_FILE] = { runAs: { userId: 'admin', name: 'Ada Admin' } };
    const result = await syncThemeFromIfinder({ trigger: 'schedule' });
    expect(result.outcome).toBe('disabled');
    expect(ifinder.requests).toHaveLength(0);
    expect(storedTheme().sync).toEqual({ enabled: false });
  });

  test('is due 24 hours after an attempt, 1 hour after a failed one, never while off', () => {
    const ui = lastAttempt => ({ theme: { sync: { enabled: true, ...lastAttempt } } });
    const cfg = state.ifinder;
    const nextSyncAt = options => nextSyncAtOf({ state: {}, ...options });
    const at = Date.parse('2026-12-11T08:00:00.000Z');
    expect(nextSyncAt({ ui: ui({}), ifinder: cfg })).toBe(0);
    expect(
      nextSyncAt({
        ui: ui({ lastAttemptAt: '2026-12-11T08:00:00.000Z', lastStatus: 'synced' }),
        ifinder: cfg
      })
    ).toBe(at + 24 * 3600_000);
    expect(
      nextSyncAt({
        ui: ui({ lastAttemptAt: '2026-12-11T08:00:00.000Z', lastStatus: 'failed' }),
        ifinder: cfg
      })
    ).toBe(at + 3600_000);
    expect(nextSyncAt({ ui: { theme: { sync: { enabled: false } } }, ifinder: cfg })).toBe(null);
    expect(nextSyncAt({ ui: ui({}), ifinder: { enabled: false } })).toBe(null);
  });

  test('the scheduler source starts a sync only when it is due, one at a time', async () => {
    let release;
    const sync = jest.fn(() => new Promise(resolve => (release = resolve)));
    let due = null;
    const source = new IfinderThemeSyncSource({ sync, nextAt: () => due });

    await source.runDue({ now: 1000 });
    expect(sync).not.toHaveBeenCalled();
    due = 2000;
    await source.runDue({ now: 1000 });
    expect(sync).not.toHaveBeenCalled();
    due = 500;
    await source.runDue({ now: 1000 });
    await source.runDue({ now: 1000 });
    await Promise.resolve();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith({ trigger: 'schedule' });
    release({ outcome: 'synced' });
    await source.running;
    expect(source.running).toBeNull();
  });
});

describe('telemetry labels', () => {
  test('closed sets; no host, URL, user or token; a stray value cannot make a series', async () => {
    const { recordThemeSync, themeSyncLabels, METRIC_LABEL_KEYS } =
      await import('../telemetry/metrics.js');
    await syncThemeFromIfinder({ user: admin });
    recordThemeSync({ outcome: 'https://ifinder.example', trigger: 'cron' });
    const recorded = syncs();
    expect(recorded[1]).toEqual(themeSyncLabels({}));
    expect(recorded[1]).toEqual({
      'ui.theme_sync.outcome': 'failed',
      'ui.theme_sync.trigger': 'manual'
    });
    for (const labels of recorded) {
      expect(Object.keys(labels).every(key => METRIC_LABEL_KEYS.includes(key))).toBe(true);
      expect(JSON.stringify(labels)).not.toMatch(/127\.0\.0\.1|http|admin|secret/);
    }
    const durations = meter.histograms['ihub.ui.theme.sync.duration'].record.mock.calls;
    expect(durations[0][1]).toEqual(recorded[0]);
    expect(durations[0][0]).toBeGreaterThanOrEqual(0);
  });
});

describe('who the daily run signs in as', () => {
  const bea = { id: 'bea', name: 'Bea Admin', email: 'bea@example.com', isAdmin: true };

  test('a failed sync by admin B leaves the identity of admin A', async () => {
    await syncThemeFromIfinder({ user: admin });
    expect(state.files[SYNC_STATE_FILE].runAs.userId).toBe('admin');
    ifinder.reply = (req, res) => {
      res.statusCode = 401;
      res.end();
    };
    const result = await syncThemeFromIfinder({ user: bea });
    expect(result).toMatchObject({ outcome: 'failed', reason: 'unauthorized' });
    expect(state.files[SYNC_STATE_FILE].runAs.userId).toBe('admin');
  });

  test('a sign-in that cannot be created does not change it either', async () => {
    await syncThemeFromIfinder({ user: admin });
    getAuthorizationHeader.mockRejectedValueOnce(new Error('no token for bea'));
    await syncThemeFromIfinder({ user: bea });
    expect(state.files[SYNC_STATE_FILE].runAs.userId).toBe('admin');
  });

  test('a working sync by admin B takes over; 304 counts as working', async () => {
    await syncThemeFromIfinder({ user: admin });
    const result = await syncThemeFromIfinder({ user: bea });
    expect(result.outcome).toBe('not_modified');
    expect(state.files[SYNC_STATE_FILE].runAs).toEqual({
      userId: 'bea',
      name: 'Bea Admin',
      authMode: 'local'
    });
  });

  test('a manual sync while the sync is off keeps nobody for the daily run', async () => {
    setUi({ title: {}, header: {}, footer: {}, theme: { sync: { enabled: false } } });
    const result = await syncThemeFromIfinder({ user: admin });
    expect(result.outcome).toBe('synced');
    expect(state.files[SYNC_STATE_FILE].runAs).toBeUndefined();
  });

  test('an account that is no longer an admin is not used: failed, no_identity', async () => {
    state.files[SYNC_STATE_FILE] = { runAs: { userId: 'former-admin', name: 'Former' } };
    const result = await syncThemeFromIfinder({ trigger: 'schedule' });
    expect(result).toMatchObject({ outcome: 'failed', reason: 'no_identity' });
    expect(getAuthorizationHeader).not.toHaveBeenCalled();
    expect(ifinder.requests).toHaveLength(0);
  });

  test('switching the sync off forgets the identity and the retries', async () => {
    await syncThemeFromIfinder({ user: admin });
    state.files[SYNC_STATE_FILE].retry = { key: 'failed:timeout', count: 2, at: 'x' };
    await expect(forgetThemeSyncIdentity()).resolves.toBe(true);
    expect(state.files[SYNC_STATE_FILE]).toEqual({ etag: 'W/"v1"' });
    // Nothing stored: nothing written.
    delete state.files[SYNC_STATE_FILE];
    await expect(forgetThemeSyncIdentity()).resolves.toBe(false);
    expect(state.files[SYNC_STATE_FILE]).toBeUndefined();
  });
});

describe('what iHub takes', () => {
  test('the contrast guard runs over every look: a token that fails in the other is dropped and counted', async () => {
    // #f5f5f5 as the page passes against the IntraFind look's text, not Classic's.
    setUi({
      title: {},
      header: {},
      footer: {},
      theme: { look: 'intrafind', sync: { enabled: true } }
    });
    ifinder.reply = (req, res) =>
      res.end(
        JSON.stringify({
          version: 1,
          tokens: { '--ifs-primary-color': '#00704a', '--ifs-page-color-background': '#f5f5f5' }
        })
      );
    const result = await syncThemeFromIfinder({ user: admin });
    expect(result.outcome).toBe('synced');
    expect(storedTheme().imported.tokens).toEqual({ '--if-primary': '#00704a' });
    expect(result.accepted).toBe(1);
    expect(result.fallbacks).toBeGreaterThanOrEqual(1);
  });

  test('more values than allowed: invalid, too_many (not no_tokens)', async () => {
    const tokens = {};
    for (let i = 0; i < 65; i += 1) tokens[`--ifs-x-${i}`] = 'red';
    tokens['--ifs-primary-color'] = '#00704a';
    ifinder.reply = (req, res) => res.end(JSON.stringify({ version: 1, tokens }));
    const result = await syncThemeFromIfinder({ user: admin });
    expect(result).toMatchObject({ outcome: 'invalid', reason: 'too_many' });
    expect(storedTheme().sync).toMatchObject({ lastStatus: 'invalid', lastReason: 'too_many' });
  });
});

describe('retries of the daily run', () => {
  const at = iso => () => new Date(iso);

  test(`the same failure is retried hourly ${MAX_HOURLY_RETRIES} times, then daily; ui.json is written once`, async () => {
    // Nobody to sign in as: the failure repeats until an admin syncs.
    const first = '2026-12-11T08:00:00.000Z';
    await syncThemeFromIfinder({ trigger: 'schedule', now: at(first) });
    const written = structuredClone(state.files[UI_FILE]);
    expect(written.theme.sync).toMatchObject({
      lastStatus: 'failed',
      lastReason: 'no_identity',
      lastAttemptAt: first
    });
    let state1 = await readSyncState();
    expect(nextSyncAtOf({ state: state1 })).toBe(Date.parse(first) + SYNC_RETRY_MS);

    for (let run = 2; run <= MAX_HOURLY_RETRIES; run += 1) {
      const when = new Date(Date.parse(first) + (run - 1) * SYNC_RETRY_MS).toISOString();
      const result = await syncThemeFromIfinder({ trigger: 'schedule', now: at(when) });
      expect(result).toMatchObject({ outcome: 'failed', reason: 'no_identity' });
      // Nothing an admin sees changed: ui.json stays as it was.
      expect(state.files[UI_FILE]).toEqual(written);
      state1 = await readSyncState();
      expect(state1.retry).toEqual({ key: 'failed:no_identity', count: run, at: when });
    }
    const lastTry = Date.parse(state1.retry.at);
    // Backed off: the next attempt is the daily slot.
    expect(nextSyncAtOf({ state: state1 })).toBe(lastTry + SYNC_INTERVAL_MS);
  });

  test('another reason starts the count afresh and is written', async () => {
    await syncThemeFromIfinder({ trigger: 'schedule', now: at('2026-12-11T08:00:00.000Z') });
    state.files[SYNC_STATE_FILE] = {
      ...state.files[SYNC_STATE_FILE],
      runAs: { userId: 'admin', name: 'Ada Admin' }
    };
    ifinder.reply = (req, res) => {
      res.statusCode = 500;
      res.end();
    };
    await syncThemeFromIfinder({ trigger: 'schedule', now: at('2026-12-11T09:00:00.000Z') });
    expect(storedTheme().sync).toMatchObject({
      lastReason: 'http_error',
      lastAttemptAt: '2026-12-11T09:00:00.000Z'
    });
    expect(state.files[SYNC_STATE_FILE].retry.count).toBe(1);
  });

  test('a manual sync restarts the hourly retries; a working sync clears them', async () => {
    state.files[SYNC_STATE_FILE] = {
      retry: { key: 'failed:no_identity', count: MAX_HOURLY_RETRIES, at: '2026-12-11T10:00:00Z' }
    };
    getAuthorizationHeader.mockRejectedValueOnce(new Error('nope'));
    await syncThemeFromIfinder({ user: admin, now: at('2026-12-11T11:00:00.000Z') });
    expect(state.files[SYNC_STATE_FILE].retry).toEqual({
      key: 'failed:auth_unavailable',
      count: 1,
      at: '2026-12-11T11:00:00.000Z'
    });
    await syncThemeFromIfinder({ user: admin });
    expect(state.files[SYNC_STATE_FILE].retry).toBeUndefined();
  });
});
