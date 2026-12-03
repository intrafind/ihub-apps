// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The telemetry of the iFinder browser's profile routes (plan 4.8, slice S2):
 *
 * - `ihub.ifinder.browser.requests` / `.duration` with the operations
 *   `profiles` and `profile_config`;
 * - `ihub.ifinder.profile_config.fallbacks` {ihub.ifinder.fallback_reason};
 * - `ihub.security.events` {security.event=cross_origin_refused};
 * - `retrieval ifinder` spans with `ihub.retrieval.operation` around the
 *   configuration read (`profile_config`) and the field catalog (`fields`).
 *
 * Every label set is exactly an allowed one, a value outside a closed set is
 * `other`, and a sentinel profile id, served by iFinder and asked for, ends up
 * in no label, no span and no log line.
 */
import http from 'node:http';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider
} from '@opentelemetry/sdk-trace';

const PROFILE_SENTINEL = 'zq-sentinel-profile-b71d';
const NAME_SENTINEL = 'zq-sentinel-profile-name-0c55';
const ASKED_SENTINEL = 'zq-sentinel-asked-profile-93fe';
const SENTINELS = [PROFILE_SENTINEL, NAME_SENTINEL, ASKED_SENTINEL];

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { startBrowserStandIn, startBrowserApp, get, configurationOf, source, facetConfig, MOUNT } =
  await import('./helpers/ifinderBrowserApp.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const {
  initializeMetrics,
  METRIC_LABEL_KEYS,
  recordIFinderProfileConfigFallback,
  IFINDER_FALLBACK_REASONS
} = await import('../telemetry/metrics.js');
const { withRetrievalSpan, RETRIEVAL_OPERATIONS } = await import('../telemetry/traces.js');
const { configureSpans, resetSpansForTests } = await import('../telemetry/spans.js');
const { RedactingSpanProcessor } = await import('../telemetry/spanRedaction.js');

const standIn = await startBrowserStandIn();
const app = await startBrowserApp({ router, errorHandler, users: { ada: ADA } });
const AS_ADA = { 'x-test-user': 'ada' };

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
const retrievalSpans = () =>
  exporter.getFinishedSpans().filter(span => span.name === 'retrieval ifinder');

const LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'];
const records = [];
const originalLogger = {};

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
  records.length = 0;
  exporter.reset();
});

describe('label sets', () => {
  test('Given the profile routes answer, fall back and refuse, then every label set of their metrics is exactly an allowed one', async () => {
    await get(app.url, '/profiles', AS_ADA);
    await get(app.url, '/profiles/contracts?lang=de', AS_ADA);
    await get(app.url, '/profiles/offers', AS_ADA);
    await get(app.url, '/profiles/unknown-profile', AS_ADA);
    await get(app.url, '/profiles', { ...AS_ADA, Origin: 'https://evil.example.com' });

    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'ok' },
      { 'ihub.ifinder.operation': 'profile_config', 'ihub.ifinder.outcome': 'ok' },
      { 'ihub.ifinder.operation': 'profile_config', 'ihub.ifinder.outcome': 'fallback' },
      { 'ihub.ifinder.operation': 'profile_config', 'ihub.ifinder.outcome': 'scope_denied' },
      { 'ihub.ifinder.operation': 'profiles', 'ihub.ifinder.outcome': 'forbidden' }
    ]);
    expect(labelsOf('ihub.ifinder.browser.duration')).toEqual([
      { 'ihub.ifinder.operation': 'profiles' },
      { 'ihub.ifinder.operation': 'profile_config' },
      { 'ihub.ifinder.operation': 'profile_config' },
      { 'ihub.ifinder.operation': 'profile_config', 'error.type': 'scope_denied' }
    ]);
    expect(labelsOf('ihub.ifinder.profile_config.fallbacks')).toEqual([
      { 'ihub.ifinder.fallback_reason': 'unavailable' }
    ]);
    expect(labelsOf('ihub.security.events')).toEqual([
      { 'security.event': 'cross_origin_refused' }
    ]);

    for (const name of [
      'ihub.ifinder.browser.requests',
      'ihub.ifinder.browser.duration',
      'ihub.ifinder.profile_config.fallbacks',
      'ihub.security.events'
    ]) {
      for (const labels of labelsOf(name)) {
        for (const key of Object.keys(labels)) expect(allowed.has(key)).toBe(true);
      }
    }
  });

  test('Given a fallback reason outside the closed set, then it is counted as other', () => {
    for (const reason of IFINDER_FALLBACK_REASONS) recordIFinderProfileConfigFallback(reason);
    recordIFinderProfileConfigFallback(PROFILE_SENTINEL);
    expect(labelsOf('ihub.ifinder.profile_config.fallbacks')).toEqual([
      { 'ihub.ifinder.fallback_reason': 'forbidden' },
      { 'ihub.ifinder.fallback_reason': 'unavailable' },
      { 'ihub.ifinder.fallback_reason': 'unreadable' },
      { 'ihub.ifinder.fallback_reason': 'legacy_facets' },
      { 'ihub.ifinder.fallback_reason': 'other' }
    ]);
  });
});

describe('retrieval spans', () => {
  test('Given a profile configuration read, then the configuration read and the field catalog each run in a retrieval ifinder span with their operation', async () => {
    await get(app.url, '/profiles/contracts', AS_ADA);
    const operations = retrievalSpans().map(span => span.attributes['ihub.retrieval.operation']);
    expect(operations.sort()).toEqual(['fields', 'profile_config']);
    for (const span of retrievalSpans()) {
      expect(span.attributes['source.provider']).toBe('ifinder');
    }
  });

  test('Given the field catalog read in flight, when the client closes the connection, then the fields span is a stop (ihub.aborted, no error.type), and no span is marked as failed', async () => {
    standIn.state.hold.add('fields');
    const req = http.get(`${app.url}${MOUNT}/profiles/contracts`, { headers: AS_ADA });
    req.on('error', () => {});
    await standIn.arrived('fields');
    req.destroy();
    await standIn.hangUp('fields');
    const fieldsSpan = () =>
      retrievalSpans().find(span => span.attributes['ihub.retrieval.operation'] === 'fields');
    for (let n = 0; n < 200 && !fieldsSpan(); n += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }

    expect(fieldsSpan()).toBeDefined();
    expect(fieldsSpan().attributes).not.toHaveProperty('error.type');
    expect(fieldsSpan().attributes['ihub.aborted']).toBe(true);
    expect(
      exporter.getFinishedSpans().filter(span => span.attributes['error.type'] !== undefined)
    ).toEqual([]);
  });

  test('Given an operation outside the closed set, then the span says other; without one, it sets none', async () => {
    await withRetrievalSpan('ifinder', async () => [], undefined, { operation: PROFILE_SENTINEL });
    await withRetrievalSpan('ifinder', async () => []);
    const [named, plain] = retrievalSpans();
    expect(named.attributes['ihub.retrieval.operation']).toBe('other');
    expect(plain.attributes).not.toHaveProperty('ihub.retrieval.operation');
    expect(RETRIEVAL_OPERATIONS).toContain('profile_config');
  });
});

describe('privacy', () => {
  test('Given a sentinel profile id served by iFinder and another one asked for, when the routes answer, fall back and refuse, then neither is in a label, a span or a log line', async () => {
    standIn.state.configuration = configurationOf([
      source(PROFILE_SENTINEL, NAME_SENTINEL, {
        isDefault: true,
        facets: facetConfig({ standard: ['creators.keyword'] })
      }),
      source('offers', 'Offers')
    ]);
    h.setPlatform({
      iFinder: { baseUrl: standIn.url, defaultSearchProfile: PROFILE_SENTINEL, timeout: 5000 }
    });

    const listed = await get(app.url, '/profiles', AS_ADA);
    expect(listed.body.items[0].id).toBe(PROFILE_SENTINEL);
    expect((await get(app.url, `/profiles/${PROFILE_SENTINEL}`, AS_ADA)).status).toBe(200);
    expect((await get(app.url, `/profiles/${ASKED_SENTINEL}`, AS_ADA)).status).toBe(403);
    standIn.state.configuration = 403;
    iFinderSearchProfiles.reset();
    expect((await get(app.url, `/profiles/${PROFILE_SENTINEL}`, AS_ADA)).body.fallbackReason).toBe(
      'forbidden'
    );

    const metricText = JSON.stringify(recorded);
    const spanText = JSON.stringify(
      exporter.getFinishedSpans().map(span => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events
      }))
    );
    const logText = JSON.stringify(records.map(({ args }) => args));
    for (const sentinel of SENTINELS) {
      expect(metricText).not.toContain(sentinel);
      expect(spanText).not.toContain(sentinel);
      expect(logText).not.toContain(sentinel);
    }
  });
});
