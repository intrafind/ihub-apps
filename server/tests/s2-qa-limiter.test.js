// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Independent QA of slice S2: the iFinder browser limiter
 * (`createIFinderBrowserLimiter`, plan 4.5: 120 requests a minute per user,
 * shared across workers).
 *
 * - it counts in the cluster-shared store (`ClusterRateLimitStore`), under one
 *   store id of its own, one instance for both routes;
 * - it counts per signed-in user: one user on two addresses spends one budget,
 *   two users behind one address spend two;
 * - only a refusal of the limiter is counted as outcome `rate_limited`, not a
 *   failure of its store.
 *
 * The store module is replaced by a recording one that counts in memory like
 * the real store outside cluster mode, and can be told to fail.
 *
 * Tests whose name starts with `DEFECT:` describe the behaviour the
 * specification asks for and fail against the code they were written for.
 */
import { jest } from '@jest/globals';
import http from 'node:http';
import express from 'express';
import { MemoryStore } from 'express-rate-limit';

const stores = [];
const failing = { on: false };
jest.unstable_mockModule('../utils/clusterRateLimitStore.js', () => {
  class ClusterRateLimitStore {
    constructor(storeId) {
      this.storeId = storeId;
      this.prefix = `${storeId}:`;
      this.localKeys = false;
      this.memory = new MemoryStore();
      stores.push(this);
    }
    init(options) {
      this.memory.init(options);
    }
    async increment(key) {
      if (failing.on) throw new Error('the primary process lost its counters');
      return this.memory.increment(key);
    }
    async decrement(key) {
      return this.memory.decrement(key);
    }
    async resetKey(key) {
      return this.memory.resetKey(key);
    }
    shutdown() {
      this.memory.shutdown();
    }
  }
  return {
    __esModule: true,
    ClusterRateLimitStore,
    MAX_COUNTERS: 50000,
    incrementInPrimary: () => ({ totalHits: 1, resetAt: Date.now() + 60000 }),
    resetClusterRateLimitCounters: () => {},
    clusterRateLimitCounterCount: () => 0
  };
});

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { startBrowserStandIn, startBrowserApp, get } =
  await import('./helpers/ifinderBrowserApp.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { createIFinderBrowserLimiter, IFINDER_BROWSER_RATE_LIMIT } =
  await import('../middleware/rateLimiting.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');

const routerStores = stores.filter(store => store.storeId === 'ifinder browser');

const standIn = await startBrowserStandIn();
const app = await startBrowserApp({ router, errorHandler, users: { ada: ADA } });

let recorded;
function fakeMeter() {
  const byName = {};
  const instrument = name => {
    byName[name] = [];
    const push = (value, labels) => byName[name].push([value, labels || {}]);
    return { add: push, record: push };
  };
  initializeMetrics({
    getMeter: () => ({
      createHistogram: instrument,
      createCounter: instrument,
      createUpDownCounter: instrument,
      createObservableGauge: () => ({ addCallback: () => {} })
    })
  });
  return byName;
}
const outcomes = () =>
  (recorded['ihub.ifinder.browser.requests'] || []).map(
    ([, labels]) => `${labels['ihub.ifinder.operation']}:${labels['ihub.ifinder.outcome']}`
  );

/**
 * An app with a limiter of `limit` requests in front of one route; the user
 * comes from `x-user`, the client address from `x-ip`.
 */
async function limitedApp(limit) {
  const limited = express();
  limited.use((req, _res, next) => {
    req.user = { id: req.get('x-user'), groups: ['authenticated'] };
    Object.defineProperty(req, 'ip', { value: req.get('x-ip') });
    next();
  });
  limited.get('/probe', createIFinderBrowserLimiter({ limit }), (_req, res) => res.json({}));
  limited.use(errorHandler);
  const server = http.createServer(limited);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    status: async (user, ip) =>
      (
        await fetch(`http://127.0.0.1:${server.address().port}/probe`, {
          headers: { 'x-user': user, 'x-ip': ip }
        })
      ).status,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

const originalError = logger.error;

afterAll(async () => {
  logger.error = originalError;
  await app.close();
  await standIn.close();
  await h.close();
});

beforeEach(() => {
  h.reset();
  standIn.reset();
  h.setPlatform({
    iFinder: { baseUrl: standIn.url, defaultSearchProfile: 'contracts', timeout: 5000 }
  });
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
  recorded = fakeMeter();
  failing.on = false;
  logger.error = () => {};
});

describe('where the browser limiter counts', () => {
  test('Given the browser routes are loaded, then their limiter counts in one cluster-shared store of its own, 120 a minute', () => {
    expect(routerStores).toHaveLength(1);
    expect(stores.filter(store => store.storeId === 'ifinder browser')).toHaveLength(1);
    expect(IFINDER_BROWSER_RATE_LIMIT).toEqual({ limit: 120, windowMs: 60000 });
  });

  test('Given one user on two addresses, when they send three requests with a limit of two, then the third is refused: the budget is the user one', async () => {
    const limited = await limitedApp(2);
    try {
      expect(await limited.status('user-one', '10.0.0.1')).toBe(200);
      expect(await limited.status('user-one', '10.0.0.2')).toBe(200);
      expect(await limited.status('user-one', '10.0.0.3')).toBe(429);
    } finally {
      await limited.close();
    }
  });

  test('Given two users behind one address, when each sends two requests with a limit of two, then none is refused', async () => {
    const limited = await limitedApp(2);
    try {
      const statuses = [];
      for (const user of ['user-a', 'user-b', 'user-a', 'user-b']) {
        statuses.push(await limited.status(user, '10.0.0.9'));
      }
      expect(statuses).toEqual([200, 200, 200, 200]);
    } finally {
      await limited.close();
    }
  });
});

describe('what the limiter counts as rate_limited', () => {
  test('DEFECT: Given the limiter store fails, when a user lists the profiles, then the request is not counted as rate_limited (only a refusal of the limiter is)', async () => {
    failing.on = true;
    const res = await get(app.url, '/profiles', { 'x-test-user': 'ada' });
    expect(res.status).not.toBe(429);
    expect(outcomes()).not.toContain('profiles:rate_limited');
  });
});
