// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The baseline metrics of the iFinder project browser (plan 4.8, slice S1b):
 *
 *  - `ihub.ifinder.browser.requests` {operation, outcome} and
 *    `ihub.ifinder.browser.duration` (s) {operation, error.type?} for the
 *    old picker routes (`/api/projects/pickers/ifinder/*`);
 *  - `ihub.projects.items.linked` {kind, origin, outcome, count_bucket} for
 *    the add routes of users and admins;
 *  - `ihub.projects.items.unreadable` {kind, reason} for refused or failed
 *    reads of linked items.
 *
 * Every label comes from a closed set and is in the allow-list; a value
 * outside the set becomes `other`. A search for a sentinel, failing in every
 * way, leaves the sentinel in no label, no span attribute and no log line.
 */
import { jest } from '@jest/globals';
import http from 'node:http';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider
} from '@opentelemetry/sdk-trace';

const QUERY_SENTINEL = 'zqsentinelbrowser5c1e';
const BODY_SENTINEL = 'zq-sentinel-browser-body-90ad';
const EMAIL = 'zq-sentinel-browser-mail-3f7b@example.com';
const SENTINELS = [QUERY_SENTINEL, BODY_SENTINEL, EMAIL];

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: EMAIL, groups: ['authenticated'] };
const BOB = { id: 'user-bob', name: 'Bob', email: 'bob@example.com', groups: ['noifinder'] };
const h = await createHarness({ users: [ADA, BOB] });

const { default: logger } = await import('../utils/logger.js');
const {
  initializeMetrics,
  METRIC_LABEL_KEYS,
  recordIFinderBrowserRequest,
  recordProjectItemLinked,
  recordProjectItemUnreadable,
  IFINDER_BROWSER_OPERATIONS,
  IFINDER_BROWSER_OUTCOMES
} = await import('../telemetry/metrics.js');
const { configureSpans, resetSpansForTests } = await import('../telemetry/spans.js');
const { RedactingSpanProcessor } = await import('../telemetry/spanRedaction.js');
const { linkOutcomeOf } = await import('../services/projects/itemLinkTelemetry.js');

// --- the stand-in iFinder -------------------------------------------------------

let searchMode = 'ok';
const RETRIEVAL = '/public-api/retrieval/api/v1/search-profiles/';
const upstream = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://stand-in');
  req.resume();
  req.on('end', () => {
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith(RETRIEVAL) && url.pathname.endsWith('/_search')) {
      if (searchMode === 'hang') return undefined;
      if (typeof searchMode === 'number') {
        return json(searchMode, { error: `${BODY_SENTINEL}: cannot parse '${QUERY_SENTINEL}'` });
      }
      const hits =
        searchMode === 'empty'
          ? []
          : [{ document: { id: ['doc-1'], title: ['Lease'] }, metadata: { score: 1 } }];
      return json(200, { results: hits, metadata: { total_hits: hits.length, took: 1 } });
    }
    return json(404, { error: BODY_SENTINEL });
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
const labelsOf = name => (recorded[name] || []).map(([, labels]) => labels);
const allowed = new Set(METRIC_LABEL_KEYS);

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({
  spanProcessors: [new RedactingSpanProcessor(new SimpleSpanProcessor({ exporter }))]
});

const LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'];
const records = [];
const originalLogger = {};

const route = {
  profiles: h.handlersFor('get', '/api/projects/pickers/ifinder/profiles'),
  search: h.handlersFor('get', '/api/projects/pickers/ifinder/search'),
  metadata: h.handlersFor('get', '/api/projects/pickers/ifinder/metadata'),
  create: h.handlersFor('post', '/api/projects'),
  addItem: h.handlersFor('post', '/api/projects/:projectId/items')
};

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(provider);
  configureSpans({ enabled: true });
  for (const level of LEVELS) {
    originalLogger[level] = logger[level];
    logger[level] = (...args) => records.push({ level, args });
  }
});

afterAll(async () => {
  for (const level of LEVELS) logger[level] = originalLogger[level];
  resetSpansForTests();
  await provider.shutdown();
  trace.disable();
  context.disable();
  upstream.closeAllConnections?.();
  await new Promise(resolve => upstream.close(resolve));
  await h.close();
});

beforeEach(() => {
  h.reset();
  h.setPlatform({
    iFinder: { baseUrl: UPSTREAM_URL, defaultSearchProfile: 'standard', timeout: 300 }
  });
  recorded = fakeMeter();
  searchMode = 'ok';
  records.length = 0;
  exporter.reset();
});

describe('ihub.ifinder.browser.* on the old picker routes', () => {
  test.each([
    ['answers with a hit', 'ok', 'ok'],
    ['finds nothing', 'empty', 'empty'],
    ['answers 400', 400, 'invalid_query'],
    ['answers 403', 403, 'scope_denied'],
    ['answers 429', 429, 'rate_limited'],
    ['answers 500', 500, 'upstream_error'],
    ['never answers', 'hang', 'timeout']
  ])(
    'Given iFinder %s, when the picker searches, then the outcome is %s',
    async (_l, mode, outcome) => {
      searchMode = mode;
      await h.drive(route.search, { user: ADA, query: { q: QUERY_SENTINEL } });
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
        { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': outcome }
      ]);
      const [duration] = recorded['ihub.ifinder.browser.duration'];
      expect(duration[0]).toBeGreaterThanOrEqual(0);
      expect(duration[1]['ihub.ifinder.operation']).toBe('search');
      if (outcome === 'ok' || outcome === 'empty')
        expect(duration[1]).not.toHaveProperty('error.type');
      else expect(duration[1]['error.type']).toBe(outcome);
    }
  );

  test('Given a user without the iFinder grant, when he searches, then the outcome is not_granted', async () => {
    const res = await h.drive(route.search, { user: BOB, query: { q: QUERY_SENTINEL } });
    expect(res.statusCode).toBe(403);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'not_granted' }
    ]);
  });

  test('Given a search without a query, then the outcome is invalid_request', async () => {
    await h.drive(route.search, { user: ADA, query: {} });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'invalid_request' }
    ]);
  });

  test('Given iFinder cannot list the profiles, when the picker reads them, then the configured default is a fallback', async () => {
    await h.drive(route.profiles, { user: ADA });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'fallback' }
    ]);
  });

  test('Given the metadata of a document, then it is counted as operation metadata', async () => {
    await h.drive(route.metadata, { user: ADA, query: { documentId: 'doc-1' } });
    expect(labelsOf('ihub.ifinder.browser.requests')[0]['ihub.ifinder.operation']).toBe('metadata');
  });
});

describe('closed label sets', () => {
  test('a value outside a set becomes `other`; an aborted request records no duration', () => {
    recordIFinderBrowserRequest({ operation: QUERY_SENTINEL, outcome: BODY_SENTINEL, seconds: 1 });
    recordIFinderBrowserRequest({ operation: 'search', outcome: 'aborted', seconds: 2 });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'other', 'ihub.ifinder.outcome': 'other' },
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'aborted' }
    ]);
    expect(recorded['ihub.ifinder.browser.duration']).toHaveLength(1);
  });

  test('items.linked: kind, origin, outcome and count bucket are closed', () => {
    recordProjectItemLinked({ kind: 'ifinder-document', origin: 'single', outcome: 'added' });
    recordProjectItemLinked({ kind: 'url', origin: 'admin', outcome: 'skipped_quota', count: 7 });
    recordProjectItemLinked({
      kind: QUERY_SENTINEL,
      origin: EMAIL,
      outcome: BODY_SENTINEL,
      count: 40
    });
    expect(labelsOf('ihub.projects.items.linked')).toEqual([
      {
        'ihub.item.kind': 'ifinder-document',
        'ihub.item.origin': 'single',
        'ihub.item.outcome': 'added',
        'ihub.item.count_bucket': '1'
      },
      {
        'ihub.item.kind': 'other',
        'ihub.item.origin': 'admin',
        'ihub.item.outcome': 'skipped_quota',
        'ihub.item.count_bucket': '6-20'
      },
      {
        'ihub.item.kind': 'other',
        'ihub.item.origin': 'other',
        'ihub.item.outcome': 'other',
        'ihub.item.count_bucket': '21+'
      }
    ]);
  });

  test('items.unreadable: kind and reason are closed; an unknown reason is `failed`', () => {
    recordProjectItemUnreadable('ifinder-query', 'not_granted');
    recordProjectItemUnreadable('page', QUERY_SENTINEL);
    expect(labelsOf('ihub.projects.items.unreadable')).toEqual([
      { 'ihub.item.kind': 'ifinder-query', 'ihub.item.unreadable_reason': 'not_granted' },
      { 'ihub.item.kind': 'page', 'ihub.item.unreadable_reason': 'failed' }
    ]);
  });

  test('the operation and outcome sets are the ones plan 4.8 lists', () => {
    expect(IFINDER_BROWSER_OPERATIONS).toEqual(
      expect.arrayContaining(['profiles', 'search', 'metadata', 'facet_values', 'folder_children'])
    );
    expect(IFINDER_BROWSER_OUTCOMES).toContain('aborted');
    expect(IFINDER_BROWSER_OUTCOMES).toContain('not_granted');
  });

  test('a refused add is counted by its code; a failure that says nothing about the item is not', () => {
    expect(linkOutcomeOf({ code: 'QUOTA_FILES' })).toBe('skipped_quota');
    expect(linkOutcomeOf({ code: 'INTEGRATION_SCOPE_NOT_ALLOWED' })).toBe('skipped_scope');
    expect(linkOutcomeOf({ code: 'SOURCE_GONE' })).toBe('skipped_not_found');
    expect(linkOutcomeOf({ code: 'VALIDATION_FAILED' })).toBe('invalid');
    expect(linkOutcomeOf({ code: 'LOCK_TIMEOUT' })).toBeNull();
    expect(linkOutcomeOf(new Error('x'))).toBeNull();
  });
});

describe('ihub.projects.items.linked on the add route', () => {
  test('Given Ada adds a saved search and then an item of an unknown kind, then one added and one invalid are counted', async () => {
    const created = await h.drive(route.create, {
      user: ADA,
      method: 'POST',
      body: { name: 'Leases' }
    });
    const projectId = created.body.id;
    const added = await h.drive(route.addItem, {
      user: ADA,
      method: 'POST',
      params: { projectId },
      body: { kind: 'ifinder-query', ref: { query: QUERY_SENTINEL } }
    });
    expect(added.statusCode).toBe(201);
    const refused = await h.drive(route.addItem, {
      user: ADA,
      method: 'POST',
      params: { projectId },
      body: { kind: 'no-such-kind', ref: {} }
    });
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);
    const linked = labelsOf('ihub.projects.items.linked');
    expect(linked[0]).toEqual({
      'ihub.item.kind': 'ifinder-query',
      'ihub.item.origin': 'single',
      'ihub.item.outcome': 'added',
      'ihub.item.count_bucket': '1'
    });
    expect(linked.slice(1)).toEqual([
      expect.objectContaining({ 'ihub.item.kind': 'other', 'ihub.item.outcome': 'invalid' })
    ]);
  });
});

describe('Given a search for a sentinel that fails in every way, then the sentinel is in no label, span attribute or log line', () => {
  test('labels, span attributes and logs', async () => {
    for (const mode of ['ok', 'empty', 400, 403, 429, 500, 'hang']) {
      searchMode = mode;
      await h.drive(route.search, { user: ADA, query: { q: QUERY_SENTINEL } });
    }
    const everyLabel = Object.values(recorded).flatMap(entries => entries.map(([, l]) => l));
    expect(everyLabel.length).toBeGreaterThan(0);
    for (const labels of everyLabel) {
      for (const key of Object.keys(labels)) expect(allowed.has(key)).toBe(true);
    }
    const text = JSON.stringify({
      labels: everyLabel,
      spans: exporter
        .getFinishedSpans()
        .map(span => ({ name: span.name, attributes: span.attributes, events: span.events })),
      logs: records.map(entry => entry.args)
    });
    expect(SENTINELS.filter(sentinel => text.includes(sentinel))).toEqual([]);
  });
});

jest.setTimeout(30000);
