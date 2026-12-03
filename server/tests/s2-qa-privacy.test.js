// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Independent QA of slice S2, privacy (plan 4.8 and 6.3, control C21): a
 * sentinel planted where a user's or an installation's data enters E1 and E2
 * must not come out on any sink but the answer that is meant to carry it.
 *
 * Sentinels go into iFinder's error bodies (configuration and field catalog),
 * an administrator label, a profile id and name, an id refused for its origin,
 * an id refused by validation, and an id that is not valid percent-encoding.
 * The sinks are every log level (the audit mirror included), every span
 * attribute and event, every metric label, and the problem body.
 *
 * Tests whose name starts with `DEFECT:` describe the behaviour the
 * specification asks for and fail against the code they were written for.
 */
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider
} from '@opentelemetry/sdk-trace';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { startBrowserStandIn, startBrowserApp, get, configurationOf, source, facetConfig } =
  await import('./helpers/ifinderBrowserApp.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { initializeMetrics, METRIC_LABEL_KEYS } = await import('../telemetry/metrics.js');
const { configureSpans, resetSpansForTests } = await import('../telemetry/spans.js');
const { RedactingSpanProcessor } = await import('../telemetry/spanRedaction.js');

const SENTINEL = 'zq-s2qa-sentinel-7f3a';
const PROBLEM = 'application/problem+json';

const users = {};
const standIn = await startBrowserStandIn();
const app = await startBrowserApp({ router, errorHandler, users });

let counter = 0;
/** A signed-in user of the test's own (the routes share one limiter per module). */
function freshUser() {
  counter += 1;
  const id = `user-privacy-${counter}`;
  users[id] = {
    id,
    name: `P ${counter}`,
    email: `p${counter}@example.com`,
    groups: ['authenticated']
  };
  return { 'x-test-user': id };
}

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

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({
  spanProcessors: [new RedactingSpanProcessor(new SimpleSpanProcessor({ exporter }))]
});

const LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'];
const records = [];
const originalLogger = {};

/** Everything the sinks saw, as text, with errors expanded (a message is not enumerable). */
function sinks() {
  const expand = (_key, value) =>
    value instanceof Error
      ? { name: value.name, message: value.message, stack: value.stack, cause: value.cause }
      : value;
  return {
    logs: JSON.stringify(
      records.map(({ args }) => args),
      expand
    ),
    spans: JSON.stringify(
      exporter.getFinishedSpans().map(span => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events
      }))
    ),
    metrics: JSON.stringify(recorded)
  };
}

function expectNowhere(sentinel, ...bodies) {
  const seen = sinks();
  expect(seen.logs).not.toContain(sentinel);
  expect(seen.spans).not.toContain(sentinel);
  expect(seen.metrics).not.toContain(sentinel);
  for (const body of bodies) expect(JSON.stringify(body ?? null)).not.toContain(sentinel);
}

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
  // The audit entries are mirrored to the log, so the log sinks see them too.
  h.platform.audit = { winstonMirror: true };
  h.configCache.setCacheEntry('config/platform.json', h.platform);
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
  recorded = fakeMeter();
  records.length = 0;
  exporter.reset();
});

describe('a sentinel in what iFinder answers', () => {
  test.each([
    ['500', 500],
    ['403', 403]
  ])(
    'Given iFinder answers the configuration with %s and a body holding the sentinel, when the profiles are listed and read, then the sentinel is on no sink and in no answer',
    async (_label, status) => {
      standIn.state.configuration = status;
      standIn.state.errorBody = { message: `${SENTINEL} failed`, trace: SENTINEL };
      const asUser = freshUser();
      const listed = await get(app.url, '/profiles', asUser);
      const one = await get(app.url, '/profiles/contracts', asUser);
      expect([listed.status, one.status]).toEqual([200, 200]);
      expect(one.body.source).toBe('fallback');
      expectNowhere(SENTINEL, listed.body, one.body);
    }
  );

  test('Given iFinder answers the field catalog with 500 and a body holding the sentinel, when a profile is read, then the sentinel is on no sink and in no answer', async () => {
    standIn.state.fields = 500;
    standIn.state.errorBody = { error: SENTINEL };
    const res = await get(app.url, '/profiles/offers', freshUser());
    expect(res.status).toBe(200);
    expectNowhere(SENTINEL, res.body);
  });

  test('Given an administrator label and a profile name holding the sentinel, when the profile is read, then the answer carries them and no sink does', async () => {
    standIn.state.configuration = configurationOf(
      [
        source('contracts', `Name ${SENTINEL}`, {
          isDefault: true,
          facets: facetConfig({ standard: ['creators.keyword'] })
        })
      ],
      { translations: { 'ifs.filter.creators': { label_en_EN: `Label ${SENTINEL}` } } }
    );
    const res = await get(app.url, '/profiles/contracts?lang=en', freshUser());
    expect(res.status).toBe(200);
    expect(res.body.name).toBe(`Name ${SENTINEL}`);
    expect(res.body.facets[0].label).toBe(`Label ${SENTINEL}`);
    expectNowhere(SENTINEL);
  });
});

describe('a sentinel in the profile id asked for', () => {
  test('Given a request from an origin that is not allowed for a sentinel profile id, when it is refused, then the sentinel is in neither the audit entry nor any other sink nor the problem', async () => {
    const res = await get(app.url, `/profiles/${SENTINEL}`, {
      ...freshUser(),
      Origin: 'https://evil.example.com'
    });
    expect(res.status).toBe(403);
    expect(sinks().logs).toContain('"audit":true');
    expectNowhere(SENTINEL, res.body);
  });

  test('Given a sentinel profile id with a control character, when it is refused by validation, then the sentinel is on no sink and not in the problem', async () => {
    const res = await get(app.url, `/profiles/${SENTINEL}%07`, freshUser());
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expectNowhere(SENTINEL, res.body);
  });

  test('Given a sentinel profile id of 201 characters, when it is refused by validation, then the sentinel is on no sink and not in the problem', async () => {
    const id = SENTINEL + 'x'.repeat(201 - SENTINEL.length);
    const res = await get(app.url, `/profiles/${id}`, freshUser());
    expect(res.status).toBe(400);
    expectNowhere(SENTINEL, res.body);
  });

  test('Given a sentinel profile id that iFinder lists, when it is read, then the answer carries it and no sink does', async () => {
    standIn.state.configuration = configurationOf([
      source(SENTINEL, 'Sentinel', { isDefault: true, facets: facetConfig() })
    ]);
    h.setPlatform({
      iFinder: { baseUrl: standIn.url, defaultSearchProfile: SENTINEL, timeout: 5000 }
    });
    const res = await get(app.url, `/profiles/${SENTINEL}`, freshUser());
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(SENTINEL);
    expectNowhere(SENTINEL);
  });

  test('DEFECT: Given a profile id that is not valid percent-encoding, when it is asked for, then the answer is a 400 problem, not a 500, and the id is on no sink and not in the problem', async () => {
    const res = await get(app.url, `/profiles/${SENTINEL}%E0%A4%A`, freshUser());
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expectNowhere(SENTINEL, res.body);
    expect(res.status).toBe(400);
  });
});

describe('metric label keys', () => {
  test('Given the routes answer, fall back, refuse for origin, scope and validation, then every metric label key is an allowed one', async () => {
    const asUser = freshUser();
    await get(app.url, '/profiles', asUser);
    await get(app.url, '/profiles/offers', asUser);
    await get(app.url, '/profiles/not-mine', asUser);
    await get(app.url, '/profiles/%01', asUser);
    await get(app.url, '/profiles', { ...asUser, Origin: 'https://evil.example.com' });
    const allowed = new Set(METRIC_LABEL_KEYS);
    const keys = Object.values(recorded).flatMap(points =>
      points.flatMap(([, labels]) => Object.keys(labels))
    );
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter(key => !allowed.has(key))).toEqual([]);
  });
});
