// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * S3b QA: privacy of E3 at every log level (plan 4.8, 6.3; security C21).
 *
 * `ifinderBrowser.search.metrics.test.js` checks the sentinels against every
 * log line but one: the debug line of the project loader for a project id that
 * names no project. These tests look at what that test does not:
 *
 * - the id of a real project the caller may not use, sent with a search and
 *   with a restore, is in no log line of any level, no metric, no span and no
 *   problem detail (the 404 says nothing about the project);
 * - a sentinel in a value the schema refuses (a `q` over 1000 characters, a
 *   filter value with a control character, a filter list over 8 KiB) is not
 *   written back in the problem and reaches no log line, metric or span.
 */
import crypto from 'node:crypto';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider
} from '@opentelemetry/sdk-trace';

const QUERY_SENTINEL = 'zqsentinellongquery';
const FILTER_SENTINEL = 'zq-sentinel-refused-filter';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const RITA = {
  id: 'user-rita',
  name: 'Rita',
  email: 'rita@example.com',
  groups: ['authenticated']
};
const h = await createHarness({ users: [ADA, RITA] });

const { startBrowserApp, post } = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { contractCorpus, CONTRACT_QUERY } = await import('./helpers/ifinderSearchCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { configureSpans, resetSpansForTests } = await import('../telemetry/spans.js');
const { RedactingSpanProcessor } = await import('../telemetry/spanRedaction.js');

const standIn = await startIFinderStandIn({
  resultSet: contractCorpus(),
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});
const app = await startBrowserApp({ router, errorHandler, users: { ada: ADA, rita: RITA } });
const search = (body, user = 'rita') =>
  post(app.url, '/documents/_search', body, { 'x-test-user': user });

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

/** Everything telemetry and logs hold after the requests, as text. */
function telemetryText() {
  return {
    metrics: JSON.stringify(recorded),
    spans: JSON.stringify(
      exporter.getFinishedSpans().map(span => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events,
        status: span.status
      }))
    ),
    logs: JSON.stringify(records.map(({ level, args }) => [level, args]))
  };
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
    iFinder: { baseUrl: standIn.baseUrl, defaultSearchProfile: 'contracts', timeout: 5000 }
  });
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
  recorded = fakeMeter();
  records.length = 0;
  exporter.reset();
});

describe('S3b QA: a real project the caller may not use', () => {
  test('Given the id of Ada project, when Rita searches and restores with it, then 404 both times and the id is in no log line of any level, metric, span or problem', async () => {
    const project = await getProjectRepository().createUser({
      owner: ADA,
      content: { name: 'Nur für Ada' }
    });
    records.length = 0;
    exporter.reset();
    const answers = [
      await search({ q: CONTRACT_QUERY, projectId: project.id }),
      await search({ documentIds: ['offers:open-1'], profileId: 'offers', projectId: project.id })
    ];
    expect(answers.map(res => res.status)).toEqual([404, 404]);
    expect(standIn.requests.filter(request => request.path.endsWith('/_search'))).toEqual([]);

    const text = telemetryText();
    expect(exporter.getFinishedSpans().length).toBeGreaterThan(0);
    for (const where of [
      text.metrics,
      text.spans,
      text.logs,
      JSON.stringify(answers.map(res => res.body))
    ]) {
      expect(where).not.toContain(project.id);
      expect(where).not.toContain('Nur für Ada');
    }
  });
});

describe('S3b QA: values the schema refuses', () => {
  test('Given a sentinel in a q of 1001 characters, a filter value with a control character and a filter list over 8 KiB, when E3 refuses them, then the sentinel is in no problem, log line, metric or span', async () => {
    const answers = [
      await search({ q: `${QUERY_SENTINEL}${'k'.repeat(1001)}` }),
      await search({
        q: CONTRACT_QUERY,
        filters: [{ facet: 'creators.keyword', values: [`${FILTER_SENTINEL}\u0007`] }]
      }),
      await search({
        q: CONTRACT_QUERY,
        filters: [
          {
            facet: 'creators.keyword',
            values: Array.from({ length: 20 }, () => `${FILTER_SENTINEL}${'x'.repeat(450)}`)
          }
        ]
      })
    ];
    expect(answers.map(res => [res.status, res.body.errors?.[0]?.pointer])).toEqual([
      [400, '/q'],
      [400, '/filters/0/values/0'],
      [400, '/filters']
    ]);
    const text = telemetryText();
    for (const where of [
      text.metrics,
      text.spans,
      text.logs,
      JSON.stringify(answers.map(res => res.body))
    ]) {
      expect(where).not.toContain(QUERY_SENTINEL);
      expect(where).not.toContain(FILTER_SENTINEL);
    }
  });
});
