// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Regression (was a high defect): a search whose client leaves while the profile list
 * is read crashes the server process.
 *
 * Found on the old project picker (`GET /api/projects/pickers/ifinder/search`, slice S1b),
 * which is gone (S6c); the test now runs the same path through the iFinder browser's
 * search (E3, `POST /api/integrations/ifinder/documents/_search`):
 *
 *  1. E3 runs `resolveBrowserProfile` → `iFinderScopes.listScopes`, which
 *     waits for the shared profile read under the request's signal
 *     (`interactiveSignal`). (The picker ran `validateScope` → `listScopes`.)
 *  2. The client closes the socket (or the interactive deadline runs out):
 *     the wait rejects, `listScopes` catches every error and answers with the
 *     configured default, so a request naming that default (`standard`) passes.
 *  3. The route goes on towards the search with the signal that has already
 *     fired. `iFinderService.search` POSTs a JSON
 *     body through `httpFetch` → node-fetch 3.3.2, which, for a signal that
 *     is aborted before the request starts, calls
 *     `request.body.destroy(error)` on the body stream. Nobody listens for
 *     that stream's `error` event: it becomes an uncaught exception, and
 *     `server.js` exits the worker on an uncaught exception.
 *
 * Expected: the client that left gets no answer, the outcome is `aborted`, no
 * search is sent to iFinder, and the process keeps running. Observed before the fix: Jest
 * reports "Test suite failed to run — Unhandled error. (AbortError: The
 * operation was aborted.)" from node-fetch `abort`, called from
 * `IFinderService._searchTraced` → `fetchIFinder` → `httpFetch`.
 *
 * The same happens when the interactive deadline (min(timeout, 10 s)) runs
 * out during the profile read, and for any POST through `httpFetch` whose
 * signal fired before the request started (see
 * `s1b-qa-aborted-post-crash.test.js`).
 *
 * How to run: `cd server && node --experimental-vm-modules
 * node_modules/jest/bin/jest.js tests/s1b-qa-picker-abort-profile-read.test.js`
 */
import { jest } from '@jest/globals';
import http from 'node:http';
import express from 'express';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { default: logger } = await import('../utils/logger.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { default: browserRouter } = await import('../routes/integrations/ifinderBrowser.js');
const { MOUNT } = await import('./helpers/ifinderBrowserApp.js');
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
app.use(express.json());
app.use(MOUNT, browserRouter);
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

/** Start a JSON POST whose socket the test closes; resolves the client for `destroy()`. */
function openPost(path, body) {
  const client = http.request({
    host: '127.0.0.1',
    port: APP_PORT,
    path,
    method: 'POST',
    headers: { 'content-type': 'application/json' }
  });
  const answered = { value: false };
  client.on('response', () => (answered.value = true));
  client.on('error', () => {});
  client.end(JSON.stringify(body));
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

describe('a client that leaves during the profile read of a search does not crash the process', () => {
  test('Given a search naming a profile, when the client closes the socket during the profile read, then no search reaches iFinder and the outcome is `aborted`', async () => {
    const before = held.configuration.length;
    // `standard` is the configured default, so it passes even on the fallback list (step 2).
    const { client } = openPost(`${MOUNT}/documents/_search`, {
      q: 'lease',
      profileId: 'standard'
    });
    await until(() => held.configuration.length > before);
    client.destroy();

    await until(() => requestsRecorded().length === 1);
    expect(requestsRecorded()).toEqual([
      {
        'ihub.ifinder.operation': 'search',
        'ihub.ifinder.outcome': 'aborted',
        'ihub.ifinder.search_kind': 'search'
      }
    ]);
    // The shared profile read is not the client's: it is not hung up on.
    expect(hungUp).toBe(0);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(seen.search).toBe(0);
    expect(errorsLogged()).toEqual([]);

    // The shared read finishes and serves the next caller without a new request.
    answerConfiguration(held.configuration[held.configuration.length - 1], [
      'standard',
      'contracts'
    ]);
    holdSearches = false;
    await new Promise(resolve => setTimeout(resolve, 50));
    const next = await getJson(`${MOUNT}/profiles`);
    expect(next.status).toBe(200);
    expect(next.body.items.map(profile => profile.id)).toEqual(['standard', 'contracts']);
    expect(seen.configuration).toBe(1);
  });
});

jest.setTimeout(30000);
