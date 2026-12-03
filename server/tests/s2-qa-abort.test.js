// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Independent QA of slice S2: a client that goes away, and a deadline that
 * runs out, while E1 or E2 waits for iFinder (plan 4.4 "Client went away",
 * S1b K7 single flight).
 *
 * - while the configuration is read: the outcome is `aborted`, nothing is
 *   logged as an error, the shared read runs on and serves the other callers
 *   of the same user, and fills the cache;
 * - while the field catalog is read: the upstream call is hung up, the outcome
 *   is `aborted`, the retrieval span is not marked as failed (a user stop is
 *   not an error), and the catalog is not cached;
 *
 * The stand-in below can hold a call and release it later.
 *
 * Tests whose name starts with `DEFECT:` describe the behaviour the
 * specification asks for and fail against the code they were written for.
 */
import http from 'node:http';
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

const { startBrowserApp, contractConfiguration, fullFieldCatalog, MOUNT } =
  await import('./helpers/ifinderBrowserApp.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { configureSpans, resetSpansForTests } = await import('../telemetry/spans.js');
const { RedactingSpanProcessor } = await import('../telemetry/spanRedaction.js');

const CONFIGURATION = '/internal-api/v2/search';
const FIELDS = '/public-api/retrieval/api/v1/schema-types/document/fields';

/**
 * A stand-in iFinder that answers `getconfiguration` and the field catalog
 * like `ifinderBrowserApp.js`'s, and can hold every call of a kind until
 * `release()` is called (`gate(kind)`).
 */
async function startGatedStandIn() {
  const state = {
    configuration: contractConfiguration(),
    fields: fullFieldCatalog(),
    requests: [],
    hungUp: []
  };
  const gates = new Map();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://stand-in');
    const kind =
      url.pathname === CONFIGURATION && url.searchParams.get('action') === 'getconfiguration'
        ? 'configuration'
        : url.pathname === FIELDS
          ? 'fields'
          : null;
    state.requests.push(kind);
    const gate = kind ? gates.get(kind) : null;
    if (gate) {
      let closed = false;
      res.on('close', () => {
        if (!res.writableEnded) {
          closed = true;
          state.hungUp.push(kind);
        }
      });
      await gate;
      if (closed) return;
    }
    const answer = kind ? state[kind] : 404;
    res.writeHead(typeof answer === 'number' ? answer : 200, {
      'Content-Type': 'application/json'
    });
    res.end(JSON.stringify(typeof answer === 'number' ? { error: 'refused' } : answer));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    state,
    gate(kind) {
      let release;
      gates.set(
        kind,
        new Promise(resolve => {
          release = resolve;
        })
      );
      return () => {
        gates.delete(kind);
        release();
      };
    },
    count: kind => state.requests.filter(entry => entry === kind).length,
    async arrived(kind, n = 1) {
      while (state.requests.filter(entry => entry === kind).length < n) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    },
    async hungUpOn(kind) {
      for (let n = 0; n < 400 && !state.hungUp.includes(kind); n += 1) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      return state.hungUp.includes(kind);
    },
    reset() {
      gates.clear();
      state.configuration = contractConfiguration();
      state.fields = fullFieldCatalog();
      state.requests.length = 0;
      state.hungUp.length = 0;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
  };
}

const standIn = await startGatedStandIn();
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
const outcomes = () =>
  (recorded['ihub.ifinder.browser.requests'] || []).map(
    ([, labels]) => `${labels['ihub.ifinder.operation']}:${labels['ihub.ifinder.outcome']}`
  );

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({
  spanProcessors: [new RedactingSpanProcessor(new SimpleSpanProcessor({ exporter }))]
});

const LEVELS = ['error', 'warn'];
const records = [];
const originalLogger = {};
/** Warnings and errors about the requests (not the models cache this bare app never loads). */
const problems = () =>
  records.filter(({ args }) => !/Models cache not initialized/.test(String(args[0])));

/** Start a request and keep it open; `abandon()` closes the connection. */
function open(pathBelowMount) {
  let settle;
  const done = new Promise(resolve => {
    settle = resolve;
  });
  const req = http.get(`${app.url}${MOUNT}${pathBelowMount}`, { headers: AS_ADA }, res => {
    let text = '';
    res.on('data', chunk => {
      text += chunk;
    });
    res.on('end', () => settle({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
  });
  req.on('error', () => settle({ status: 'closed' }));
  return { done, abandon: () => req.destroy() };
}

async function until(check) {
  for (let n = 0; n < 400 && !check(); n += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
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
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
  recorded = fakeMeter();
  records.length = 0;
  exporter.reset();
});

describe('the client goes away while the configuration is read', () => {
  test('Given two E2 calls of one user waiting for one configuration read, when the first client closes its connection, then it is counted aborted, the read runs on, and the second gets its answer from the same read', async () => {
    const release = standIn.gate('configuration');
    const first = open('/profiles/contracts?lang=en');
    await standIn.arrived('configuration');
    const second = open('/profiles/offers?lang=en');
    first.abandon();
    await until(() => outcomes().includes('profile_config:aborted'));
    release();

    const answer = await second.done;
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ id: 'offers', source: 'fallback' });
    expect((await first.done).status).toBe('closed');
    expect(standIn.count('configuration')).toBe(1);
    expect(standIn.state.hungUp).toEqual([]);
    expect(outcomes().sort()).toEqual(['profile_config:aborted', 'profile_config:fallback']);
    expect(problems()).toEqual([]);
  });

  test('Given an E1 call whose client leaves during the configuration read, when the read completes afterwards, then the list is cached and the next E1 call asks iFinder nothing', async () => {
    const release = standIn.gate('configuration');
    const first = open('/profiles');
    await standIn.arrived('configuration');
    first.abandon();
    await until(() => outcomes().includes('profiles:aborted'));
    release();
    await until(() => iFinderSearchProfiles.cache.size === 1);

    const next = open('/profiles');
    const answer = await next.done;
    expect(answer.status).toBe(200);
    expect(answer.body.source).toBe('ifinder');
    expect(standIn.count('configuration')).toBe(1);
    expect(outcomes()).toEqual(['profiles:aborted', 'profiles:ok']);
    expect(problems()).toEqual([]);
  });
});

describe('the client goes away while the field catalog is read', () => {
  test('Given an E2 call waiting for the field catalog, when its client closes the connection, then the catalog call is hung up, the outcome is aborted, nothing is logged as an error, and the catalog is not cached', async () => {
    const release = standIn.gate('fields');
    const first = open('/profiles/contracts');
    await standIn.arrived('fields');
    first.abandon();
    expect(await standIn.hungUpOn('fields')).toBe(true);
    await until(() => outcomes().length > 0);
    release();
    expect(outcomes()).toEqual(['profile_config:aborted']);
    expect(problems()).toEqual([]);

    const again = await open('/profiles/contracts').done;
    expect(again.status).toBe(200);
    expect(standIn.count('fields')).toBe(2);
  });

  test('DEFECT: Given an E2 call waiting for the field catalog, when its client closes the connection, then no span of the request is marked as failed: a user stop is not an error', async () => {
    const release = standIn.gate('fields');
    const first = open('/profiles/contracts');
    await standIn.arrived('fields');
    first.abandon();
    expect(await standIn.hungUpOn('fields')).toBe(true);
    await until(() =>
      exporter
        .getFinishedSpans()
        .some(span => span.attributes['ihub.retrieval.operation'] === 'fields')
    );
    release();

    const fieldsSpan = exporter
      .getFinishedSpans()
      .find(span => span.attributes['ihub.retrieval.operation'] === 'fields');
    expect(fieldsSpan).toBeDefined();
    const failed = exporter
      .getFinishedSpans()
      .filter(span => span.attributes['error.type'] !== undefined)
      .map(span => `${span.name}: ${span.attributes['error.type']}`);
    expect(failed).toEqual([]);
    expect(fieldsSpan.attributes['ihub.aborted']).toBe(true);
  });
});
