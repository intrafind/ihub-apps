// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Independent QA of abort on client disconnect and the interactive deadline
 * of the old iFinder picker routes (`runPickerRequest` in
 * `server/routes/projectItemRoutes.js`, `server/utils/requestSignal.js`,
 * slice S1b).
 *
 * What these tests add to `ifinder-picker-abort.test.js` (the author's, which
 * covers a plain search):
 *
 *  - the metadata route: a client that leaves aborts the outbound search the
 *    metadata read makes;
 *  - (a search with a named profile whose client leaves during the profile
 *    read is in `s1b-qa-picker-abort-profile-read.test.js`: it crashes the
 *    process, see the regression test there);
 *  - the profiles route: a client that leaves gets no answer, outcome
 *    `aborted`, nothing logged as an error;
 *  - the interactive deadline: it reaches the outbound call (iFinder sees the
 *    hang-up), the answer is 504 and the outcome `timeout` with a duration.
 *
 * Routes run in a real express app on a real socket; a stand-in iFinder holds
 * the requests it is told to hold.
 *
 * How to run: `cd server && node --experimental-vm-modules
 * node_modules/jest/bin/jest.js tests/s1b-qa-picker-abort.test.js` (Node 24).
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
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');

// --- the stand-in iFinder ----------------------------------------------------------------

const RETRIEVAL = '/public-api/retrieval/api/v1/search-profiles/';
const CONFIGURATION = '/internal-api/v2/search';

/** Requests the stand-in holds, by kind, and how many callers hung up. */
const held = { search: [], configuration: [] };
const seen = { search: 0, configuration: 0 };
let hungUp = 0;
/** Whether the stand-in holds searches (else answers them at once). */
let holdSearches = true;

function hold(kind, res) {
  held[kind].push(res);
  res.on('close', () => {
    if (!res.writableEnded) hungUp += 1;
  });
}

const upstream = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://stand-in');
  if (url.pathname.startsWith(RETRIEVAL) && url.pathname.endsWith('/_search')) {
    seen.search += 1;
    if (holdSearches) return hold('search', res);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ results: [], metadata: { total_hits: 0 } }));
  }
  if (url.pathname === CONFIGURATION && url.searchParams.get('action') === 'getconfiguration') {
    seen.configuration += 1;
    return hold('configuration', res);
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  return res.end('{}');
});
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
const UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

/** Answer a held `getconfiguration` with the given profile ids. */
function answerConfiguration(res, ids) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      results: [
        {
          sources: ids.map((id, index) => ({
            value: Buffer.from(id).toString('base64'),
            name: id,
            default: index === 0
          }))
        }
      ]
    })
  );
}

// --- the app under test --------------------------------------------------------------------

const app = express();
app.use((req, _res, next) => {
  req.user = { ...ADA, groups: [...ADA.groups] };
  next();
});
registerProjectPickerRoutes(app);
app.use(errorHandler);
const server = http.createServer(app);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const APP_PORT = server.address().port;

// --- what is recorded -------------------------------------------------------------------------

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

const requestsRecorded = () =>
  (recorded['ihub.ifinder.browser.requests'] || []).map(([, labels]) => labels);

beforeAll(() => {
  for (const level of ['error', 'warn']) {
    originalLogger[level] = logger[level];
    logger[level] = (...args) => records.push({ level, args });
  }
});

afterAll(async () => {
  for (const level of ['error', 'warn']) logger[level] = originalLogger[level];
  for (const res of [...held.search, ...held.configuration]) res.destroy();
  server.closeAllConnections?.();
  upstream.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  await new Promise(resolve => upstream.close(resolve));
  await h.close();
});

function configure(timeout = 5000) {
  h.setPlatform({
    iFinder: { baseUrl: UPSTREAM_URL, defaultSearchProfile: 'standard', timeout }
  });
}

beforeEach(() => {
  h.reset();
  iFinderSearchProfiles.reset();
  configure();
  recorded = fakeMeter();
  records.length = 0;
  hungUp = 0;
  holdSearches = true;
  seen.search = 0;
  seen.configuration = 0;
});

/** Wait until `check()` holds, polling, or fail after `ms`. */
async function until(check, ms = 4000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not reached in time');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

/** Start a GET whose socket the test closes; resolves the client for `destroy()`. */
function openRequest(path) {
  const client = http.get({ host: '127.0.0.1', port: APP_PORT, path });
  const answered = { value: false };
  client.on('response', () => (answered.value = true));
  client.on('error', () => {});
  return { client, answered };
}

/** A GET that is read to its end. */
function getJson(path) {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port: APP_PORT, path }, res => {
        let raw = '';
        res.on('data', chunk => (raw += chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null })
        );
      })
      .on('error', reject);
  });
}

const errorsLogged = () => records.filter(entry => entry.level === 'error');

describe('Given the client leaves the metadata picker, then the outbound call stops too', () => {
  test('Given a metadata read waiting for iFinder, when the client closes the socket, then iFinder sees the hang-up, the outcome is `aborted` and no error is logged', async () => {
    const before = held.search.length;
    const configurationsBefore = held.configuration.length;
    const { client, answered } = openRequest(
      '/api/projects/pickers/ifinder/metadata?documentId=doc-1'
    );
    // The read names no profile: the user's profile list is read first for the
    // default (2026-12-05 order). Answer it, then the search is the held call.
    await until(() => held.configuration.length > configurationsBefore);
    answerConfiguration(held.configuration[held.configuration.length - 1], ['standard']);
    await until(() => held.search.length > before);
    client.destroy();

    await until(() => hungUp === 1);
    await until(() => requestsRecorded().length === 1);
    expect(requestsRecorded()).toEqual([
      { 'ihub.ifinder.operation': 'metadata', 'ihub.ifinder.outcome': 'aborted' }
    ]);
    expect(recorded['ihub.ifinder.browser.duration']).toEqual([]);
    expect(errorsLogged()).toEqual([]);
    expect(answered.value).toBe(false);
  });
});

describe('Given the client leaves while the profile list is read, then it gets no answer', () => {
  test('Given the profiles route waiting for iFinder, when the client closes the socket, then the outcome is `aborted`, there is no answer and no error is logged', async () => {
    const before = held.configuration.length;
    const { client, answered } = openRequest('/api/projects/pickers/ifinder/profiles');
    await until(() => held.configuration.length > before);
    client.destroy();

    await until(() => requestsRecorded().length === 1);
    expect(requestsRecorded()).toEqual([
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'aborted' }
    ]);
    expect(answered.value).toBe(false);
    expect(errorsLogged()).toEqual([]);
    answerConfiguration(held.configuration[held.configuration.length - 1], ['standard']);
  });
});

describe('Given iFinder does not answer within the interactive deadline, then the outbound call is cut and the answer is 504', () => {
  test('Given a deadline of 300 ms and a search iFinder holds, when the picker searches, then iFinder sees the hang-up, the answer is 504 TIMEOUT and the outcome `timeout` has a duration', async () => {
    configure(300);
    const started = Date.now();
    const answer = await getJson('/api/projects/pickers/ifinder/search?q=lease');
    expect(answer.status).toBe(504);
    expect(answer.body.code).toBe('TIMEOUT');
    expect(Date.now() - started).toBeLessThan(3000);
    await until(() => hungUp === 1);
    expect(requestsRecorded()).toEqual([
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'timeout' }
    ]);
    expect(recorded['ihub.ifinder.browser.duration']).toHaveLength(1);
    expect(recorded['ihub.ifinder.browser.duration'][0][1]).toEqual({
      'ihub.ifinder.operation': 'search',
      'error.type': 'timeout'
    });
  });
});

jest.setTimeout(30000);
