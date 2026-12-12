// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A client that closes its connection while the old iFinder picker waits for
 * iFinder stops the iFinder request too (`server/utils/requestSignal.js`):
 * the socket close aborts the upstream call, the request is counted with
 * outcome `aborted` in `ihub.ifinder.browser.requests`, no duration is
 * recorded for it, and nothing is logged at `warn` or `error` (a user who
 * types on is not a failure).
 *
 * The routes run in a real express app on a real socket; a stand-in iFinder
 * holds every search and records when its caller hangs up.
 *
 * Slice S1b of the iFinder project browser.
 */
import { jest } from '@jest/globals';
import http from 'node:http';
import express from 'express';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { default: logger } = await import('../utils/logger.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { registerProjectPickerRoutes } = await import('../routes/projectItemRoutes.js');

// --- the stand-in iFinder: holds every search, records when the caller hangs up ---

const held = [];
let hungUp = 0;
let resolveHungUp = () => {};
const RETRIEVAL = '/public-api/retrieval/api/v1/search-profiles/';

const upstream = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://stand-in');
  if (url.pathname.startsWith(RETRIEVAL) && url.pathname.endsWith('/_search')) {
    held.push(res);
    res.on('close', () => {
      if (!res.writableEnded) {
        hungUp += 1;
        resolveHungUp();
      }
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end('{}');
});
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
const UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

// --- the app under test ---------------------------------------------------------------

const app = express();
app.use((req, _res, next) => {
  req.user = { ...ADA, groups: [...ADA.groups] };
  next();
});
registerProjectPickerRoutes(app);
const server = http.createServer(app);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const APP_PORT = server.address().port;

// --- what is recorded -----------------------------------------------------------------

const LEVELS = ['error', 'warn'];
const records = [];
const originalLogger = {};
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

beforeAll(() => {
  for (const level of LEVELS) {
    originalLogger[level] = logger[level];
    logger[level] = (...args) => records.push({ level, args });
  }
});

afterAll(async () => {
  for (const level of LEVELS) logger[level] = originalLogger[level];
  for (const res of held) res.destroy();
  server.closeAllConnections?.();
  upstream.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  await new Promise(resolve => upstream.close(resolve));
  await h.close();
});

beforeEach(() => {
  h.reset();
  h.setPlatform({
    iFinder: { baseUrl: UPSTREAM_URL, defaultSearchProfile: 'standard', timeout: 5000 }
  });
  recorded = fakeMeter();
  records.length = 0;
  hungUp = 0;
});

/**
 * A warning about the aborted request, from any part of its path. Other
 * warnings (the models cache this bare app never loads) are not about it.
 */
function aboutTheRequest({ args }) {
  return /ifinder|picker|outbound|fetch|abort/i.test(JSON.stringify(args));
}

/** Wait until `check()` holds, polling, or fail after `ms`. */
async function until(check, ms = 3000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not reached in time');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('Given a picker search waiting for iFinder, when the client closes the socket, then the iFinder request is aborted, the outcome is `aborted` and nothing is logged as an error', async () => {
  const heldBefore = held.length;
  const upstreamHungUp = new Promise(resolve => (resolveHungUp = resolve));

  const client = http.get({
    host: '127.0.0.1',
    port: APP_PORT,
    path: '/api/projects/pickers/ifinder/search?q=lease'
  });
  client.on('error', () => {});
  // iFinder has the search: the client hangs up.
  await until(() => held.length > heldBefore);
  client.destroy();

  await upstreamHungUp;
  expect(hungUp).toBe(1);

  await until(() =>
    (recorded['ihub.ifinder.browser.requests'] || []).some(
      ([, labels]) => labels['ihub.ifinder.outcome'] === 'aborted'
    )
  );
  expect(recorded['ihub.ifinder.browser.requests']).toEqual([
    [1, { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'aborted' }]
  ]);
  // A request the client gave up on has no duration worth comparing.
  expect(recorded['ihub.ifinder.browser.duration']).toEqual([]);
  expect(records.filter(entry => entry.level === 'error')).toEqual([]);
  expect(records.filter(aboutTheRequest)).toEqual([]);
});

test('Given a picker search, when iFinder answers before the client leaves, then the outcome is `ok` and a duration is recorded', async () => {
  const heldBefore = held.length;
  const answer = new Promise((resolve, reject) => {
    const client = http.get(
      { host: '127.0.0.1', port: APP_PORT, path: '/api/projects/pickers/ifinder/search?q=lease' },
      res => {
        let raw = '';
        res.on('data', chunk => (raw += chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
      }
    );
    client.on('error', reject);
  });
  await until(() => held.length > heldBefore);
  const pending = held[held.length - 1];
  pending.writeHead(200, { 'Content-Type': 'application/json' });
  pending.end(
    JSON.stringify({
      results: [{ document: { id: ['doc-1'], title: ['Lease'] }, metadata: { score: 1 } }],
      metadata: { total_hits: 1, took: 1 }
    })
  );

  const { status, body } = await answer;
  expect(status).toBe(200);
  expect(body.items).toHaveLength(1);
  expect(recorded['ihub.ifinder.browser.requests']).toEqual([
    [1, { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'ok' }]
  ]);
  expect(recorded['ihub.ifinder.browser.duration']).toHaveLength(1);
  expect(hungUp).toBe(0);
});

jest.setTimeout(20000);
