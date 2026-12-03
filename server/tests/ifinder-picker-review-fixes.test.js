// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The review fixes of slice S1b on the iFinder pickers and the iFinder files
 * connector, against a stand-in iFinder:
 *
 *  - L1: a refused search profile is answered with a `detail` of ours that
 *    does not name the profile (the picker and the files connector);
 *  - RV4 / CR5: a failure inside a picker that is not iFinder's (a
 *    `TypeError`) is answered 500 and counted `other`, not 502 "iFinder could
 *    not answer";
 *  - CR3: a picker search whose iFinder call waits in a full throttle queue
 *    is answered 504 when the interactive deadline runs out, not when the
 *    queue frees, and the queued call sends nothing;
 *  - CR-nit8: an installation without iFinder answers 404 and counts the
 *    request as `not_configured`;
 *  - I2: the files connector's text download and details emit no progress
 *    event (their chat ids are fixed names other users share);
 *  - L3: the download deadline of the files connector takes only a positive
 *    timeout, capped at the timer limit: 0, a negative or a huge timeout
 *    does not cut off every download at once;
 *  - RV5 (changed by T1): a profile list cut off by the picker's deadline is
 *    answered 504 `timeout`; only iFinder's own failure offers the default.
 *
 * How to run: `cd server && node --experimental-vm-modules
 * node_modules/jest/bin/jest.js tests/ifinder-picker-review-fixes.test.js` (Node 24).
 */
import { jest } from '@jest/globals';
import http from 'node:http';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { initializeMetrics } = await import('../telemetry/metrics.js');
const { throttledRun } = await import('../requestThrottler.js');
const { observeEmittedEnvelopes } = await import('../services/loop/RunStream.js');
const { default: IFinderHandler } = await import('../sources/IFinderHandler.js');
const { default: ifinderFiles } =
  await import('../services/integrations/protocols/native/connectors/ifinder/files.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');

const PROFILE_SENTINEL = 'zq-sentinel-board-profile-5e21';

// --- the stand-in iFinder -------------------------------------------------------

const RETRIEVAL = '/public-api/retrieval/api/v1/search-profiles/';
/** Requests the stand-in saw, by path. */
const seen = [];
/** How long the stand-in waits before it sends a download. */
let downloadDelayMs = 30;
/** Whether the stand-in holds the profile list (else answers it 404). */
let holdProfiles = false;
/** Profile list requests the stand-in holds. */
const heldProfiles = [];

const upstream = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://stand-in');
  seen.push(url.pathname);
  req.resume();
  req.on('end', () => {
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.endsWith('/_search')) {
      return json(200, {
        results: [{ document: { id: ['doc-1'], title: ['Lease'] }, metadata: { score: 1 } }],
        metadata: { total_hits: 1, took: 1 }
      });
    }
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.includes('/docs/')) {
      return json(200, {
        document: { id: 'doc-1', title: 'Lease', content: 'The lease runs a year.' },
        metadata: { took: 1 }
      });
    }
    if (url.pathname === '/internal-api/v2/search' && url.searchParams.get('action') === 'search') {
      return json(200, {
        documents: [{ id: 'doc-1', links: [{ type: 'ACCESS', url: 'internal-api/v2/docs?id=1' }] }]
      });
    }
    if (url.pathname === '/internal-api/v2/docs') {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('the document');
      }, downloadDelayMs);
      return undefined;
    }
    if (holdProfiles && url.searchParams.get('action') === 'getconfiguration') {
      heldProfiles.push(res);
      return undefined;
    }
    // The profile list cannot be read: the allow-list decides.
    return json(404, {});
  });
});
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
const UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

// --- what is recorded -------------------------------------------------------------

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

const route = {
  search: h.handlersFor('get', '/api/projects/pickers/ifinder/search'),
  metadata: h.handlersFor('get', '/api/projects/pickers/ifinder/metadata'),
  profiles: h.handlersFor('get', '/api/projects/pickers/ifinder/profiles')
};

function configure(iFinder = {}) {
  h.setPlatform({
    iFinder: {
      baseUrl: UPSTREAM_URL,
      defaultSearchProfile: 'standard',
      allowedSearchProfiles: ['standard'],
      timeout: 2000,
      ...iFinder
    }
  });
}

afterAll(async () => {
  for (const res of heldProfiles) res.destroy();
  upstream.closeAllConnections?.();
  await new Promise(resolve => upstream.close(resolve));
  await h.close();
});

beforeEach(() => {
  h.reset();
  configure();
  recorded = fakeMeter();
  seen.length = 0;
  downloadDelayMs = 30;
  holdProfiles = false;
  iFinderSearchProfiles.reset();
});

describe('L1: a refused search profile is answered without naming it', () => {
  test('Given a profile outside the allow-list, when the picker searches in it, then the answer is 403 INTEGRATION_SCOPE_NOT_ALLOWED whose detail does not name the profile', async () => {
    const res = await h.drive(route.search, {
      user: ADA,
      query: { q: 'lease', profile: PROFILE_SENTINEL }
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('INTEGRATION_SCOPE_NOT_ALLOWED');
    expect(res.body.detail).toBe('This iFinder search profile is not available to you');
    expect(res.body.details).toEqual({ available: ['standard'] });
    expect(JSON.stringify(res.body)).not.toContain(PROFILE_SENTINEL);
  });

  test('Given a profile outside the allow-list, when the picker reads a document in it, then the detail does not name the profile', async () => {
    const res = await h.drive(route.metadata, {
      user: ADA,
      query: { documentId: 'doc-1', profile: PROFILE_SENTINEL }
    });
    expect(res.statusCode).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain(PROFILE_SENTINEL);
  });

  test('Given a profile the user may not read in, when the files connector is asked for a document in it, then its message does not name the profile', async () => {
    const error = await ifinderFiles
      .content({ ref: { id: 'doc-1', scope: PROFILE_SENTINEL }, user: ADA })
      .then(
        () => null,
        thrown => thrown
      );
    expect(error).toMatchObject({ status: 403, code: 'INTEGRATION_SCOPE_NOT_ALLOWED' });
    expect(error.details).toEqual({ available: ['standard'] });
    expect(error.message).not.toContain(PROFILE_SENTINEL);
  });
});

describe('RV4 / CR5: a failure that is not iFinder’s is not answered as iFinder’s', () => {
  const original = IFinderHandler.prototype.searchDocuments;
  afterEach(() => {
    IFinderHandler.prototype.searchDocuments = original;
  });

  test('Given a TypeError inside the picker search, when the picker searches, then the answer is 500 INTERNAL_ERROR and the outcome is `other`', async () => {
    IFinderHandler.prototype.searchDocuments = async () => {
      throw new TypeError("Cannot read properties of undefined (reading 'map')");
    };
    const res = await h.drive(route.search, { user: ADA, query: { q: 'lease' } });
    expect(res.statusCode).toBe(500);
    expect(res.body.code).not.toBe('UPSTREAM_ERROR');
    expect(requestsRecorded()).toEqual([
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'other' }
    ]);
  });

  test('Given an iFinder failure wrapped by the handler, when the picker searches, then it is still mapped as iFinder’s (502 upstream_error)', async () => {
    IFinderHandler.prototype.searchDocuments = async () => {
      const { IFinderError } = await import('../services/integrations/ifinder/IFinderError.js');
      const cause = new IFinderError('iFinder search failed with status 500', {
        kind: 'http',
        status: 500
      });
      throw Object.assign(new Error('Error searching iFinder', { cause }), { status: 500 });
    };
    const res = await h.drive(route.search, { user: ADA, query: { q: 'lease' } });
    expect(res.statusCode).toBe(502);
    expect(res.body.code).toBe('UPSTREAM_ERROR');
    expect(requestsRecorded()[0]['ihub.ifinder.outcome']).toBe('upstream_error');
  });
});

describe('CR3: the interactive deadline covers the wait for a throttle slot', () => {
  afterEach(() => {
    delete h.platform.requestConcurrency;
    h.configCache.setCacheEntry('config/platform.json', h.platform);
  });

  test('Given the iFinder search slot is taken, when the picker searches with a 300 ms deadline, then it is answered 504 TIMEOUT on time and the queued search is never sent', async () => {
    configure({ timeout: 300 });
    h.platform.requestConcurrency = 1;
    h.configCache.setCacheEntry('config/platform.json', h.platform);
    let release;
    const held = throttledRun('iFinderSearch', () => new Promise(resolve => (release = resolve)));

    const started = Date.now();
    const res = await h.drive(route.search, { user: ADA, query: { q: 'lease' } });
    const took = Date.now() - started;
    expect(res.statusCode).toBe(504);
    expect(res.body.code).toBe('TIMEOUT');
    expect(took).toBeLessThan(1500);
    expect(requestsRecorded()).toEqual([
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'timeout' }
    ]);

    // The slot frees: the queued search runs out without a request to iFinder.
    release();
    await held;
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(seen.filter(path => path.endsWith('/_search'))).toEqual([]);
  });
});

describe('CR-nit8: an installation without iFinder is counted', () => {
  test.each([
    ['search', { q: 'lease' }],
    ['metadata', { documentId: 'doc-1' }],
    ['profiles', {}]
  ])(
    'Given iFinder is not configured, when the %s picker is asked, then the answer is 404 and the outcome is `not_configured`',
    async (operation, query) => {
      h.setPlatform({ iFinder: {} });
      const res = await h.drive(route[operation], { user: ADA, query });
      expect(res.statusCode).toBe(404);
      expect(requestsRecorded()).toEqual([
        { 'ihub.ifinder.operation': operation, 'ihub.ifinder.outcome': 'not_configured' }
      ]);
      expect(recorded['ihub.ifinder.browser.duration']).toEqual([]);
    }
  );
});

describe('I2: the files connector emits no progress event', () => {
  let envelopes;
  let stop;
  beforeEach(() => {
    envelopes = [];
    stop = observeEmittedEnvelopes((envelope, streamId) => envelopes.push({ envelope, streamId }));
  });
  afterEach(() => stop());

  test('Given a text download and the details of a document, when the files connector reads them, then no progress event is emitted', async () => {
    const text = await ifinderFiles.content({ ref: { id: 'doc-1' }, user: ADA, format: 'text' });
    expect(text.body).toBe('The lease runs a year.');
    const details = await ifinderFiles.metadata({ ref: { id: 'doc-1' }, user: ADA });
    expect(details.title).toBe('Lease');
    expect(envelopes).toEqual([]);
  });
});

describe('L3: the download deadline takes only a positive timeout, capped at the timer limit', () => {
  test.each([[0], [-5], [3_000_000_000]])(
    'Given the iFinder timeout %p, when a document is downloaded that takes 30 ms, then it is served',
    async timeout => {
      configure({ timeout });
      const download = await ifinderFiles.content({ ref: { id: 'doc-1' }, user: ADA });
      expect(download.contentType).toBe('text/plain');
      download.stream.resume();
    }
  );

  test('Given the iFinder timeout 100 ms, when the download takes 1 s, then it is cut off with 504', async () => {
    configure({ timeout: 100 });
    downloadDelayMs = 1000;
    await expect(ifinderFiles.content({ ref: { id: 'doc-1' }, user: ADA })).rejects.toMatchObject({
      status: 504
    });
  });
});

jest.setTimeout(30000);

describe('RV5: the profile list falls back only on iFinder’s own failure', () => {
  test('Given iFinder answers the profile list 404, when the picker lists the profiles, then the configured default is offered (outcome `fallback`)', async () => {
    const res = await h.drive(route.profiles, { user: ADA });
    expect(res.statusCode).toBe(200);
    expect(res.body.profiles.map(profile => profile.id)).toEqual(['standard']);
    expect(requestsRecorded()).toEqual([
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'fallback' }
    ]);
  });

  test('Given iFinder holds the profile list, when the picker’s 300 ms deadline runs out, then the answer is 504 TIMEOUT, not the default', async () => {
    configure({ timeout: 300 });
    holdProfiles = true;
    const res = await h.drive(route.profiles, { user: ADA });
    expect(res.statusCode).toBe(504);
    expect(res.body.code).toBe('TIMEOUT');
    expect(requestsRecorded()).toEqual([
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'timeout' }
    ]);
  });
});
