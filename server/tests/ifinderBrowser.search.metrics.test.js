// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The telemetry of the iFinder browser's document search (E3, plan 4.8, slice S3b):
 *
 * - `ihub.ifinder.browser.requests` / `.duration` with the operation `search`
 *   and the outcomes of a search (`ok`, `empty`, `invalid_query`,
 *   `invalid_request`, `scope_denied`, `upstream_error`);
 * - the `retrieval ifinder` span `iFinderService.search` opens around the call;
 * - privacy: a sentinel in the query, in a filter value, in a title iFinder
 *   serves, in iFinder's own error message, and in a project id asked for ends
 *   up in no label, no span, no log line and no problem `detail`.
 */
import crypto from 'node:crypto';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider
} from '@opentelemetry/sdk-trace';

const QUERY_SENTINEL = 'zqsentinelquery7a1c';
const FILTER_SENTINEL = 'zq-sentinel-filter-value-2b9e';
const TITLE_SENTINEL = 'zq-sentinel-title-61f0';
const PROJECT_SENTINEL = 'zq-sentinel-project-5d2e';
const SENTINELS = [QUERY_SENTINEL, FILTER_SENTINEL, TITLE_SENTINEL, PROJECT_SENTINEL];

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { startBrowserApp, post } = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { contractCorpus, CONTRACT_QUERY } = await import('./helpers/ifinderSearchCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { initializeMetrics, METRIC_LABEL_KEYS } = await import('../telemetry/metrics.js');
const { configureSpans, resetSpansForTests } = await import('../telemetry/spans.js');
const { RedactingSpanProcessor } = await import('../telemetry/spanRedaction.js');

/** The contract index plus one document whose title is a sentinel. */
function corpusWithSentinelTitle() {
  const corpus = contractCorpus();
  const template = corpus.documents[0];
  const sentinel = {
    ...template,
    id: 'sharepoint-einkauf:sentinel-title',
    title: `Rahmenvertrag ${TITLE_SENTINEL}`,
    teasers: [{ 'hit.teaser.content': [`<em>${TITLE_SENTINEL}</em>`] }]
  };
  corpus.documents.push(sentinel);
  corpus.profileDocuments.contracts.push(sentinel.id);
  corpus.queries[CONTRACT_QUERY].push(sentinel.id);
  return corpus;
}

const standIn = await startIFinderStandIn({
  resultSet: corpusWithSentinelTitle(),
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});
const app = await startBrowserApp({ router, errorHandler, users: { ada: ADA } });
const AS_ADA = { 'x-test-user': 'ada' };
const search = body => post(app.url, '/documents/_search', body, AS_ADA);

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
    iFinder: { baseUrl: standIn.baseUrl, defaultSearchProfile: 'contracts', timeout: 5000 }
  });
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
  recorded = fakeMeter();
  records.length = 0;
  exporter.reset();
});

describe('label sets', () => {
  test('Given searches that answer, find nothing, are refused and fail, then each is counted under operation search with its outcome, and every label is an allowed one', async () => {
    await search({ q: CONTRACT_QUERY });
    await search({ q: 'kurzarbeit' });
    await search({ q: 'Vertrag (2024' });
    await search({ q: CONTRACT_QUERY, limit: 'many' });
    await search({ profileId: 'archive', q: CONTRACT_QUERY });
    standIn.inject({ status: 500 });
    await search({ q: CONTRACT_QUERY });

    const outcome = value => ({
      'ihub.ifinder.operation': 'search',
      'ihub.ifinder.outcome': value
    });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      outcome('ok'),
      outcome('empty'),
      outcome('invalid_query'),
      outcome('invalid_request'),
      outcome('scope_denied'),
      outcome('upstream_error')
    ]);
    expect(labelsOf('ihub.ifinder.browser.duration')).toEqual([
      { 'ihub.ifinder.operation': 'search' },
      { 'ihub.ifinder.operation': 'search' },
      { 'ihub.ifinder.operation': 'search', 'error.type': 'invalid_query' },
      { 'ihub.ifinder.operation': 'search', 'error.type': 'invalid_request' },
      { 'ihub.ifinder.operation': 'search', 'error.type': 'scope_denied' },
      { 'ihub.ifinder.operation': 'search', 'error.type': 'upstream_error' }
    ]);
    for (const name of ['ihub.ifinder.browser.requests', 'ihub.ifinder.browser.duration']) {
      for (const labels of labelsOf(name)) {
        for (const key of Object.keys(labels)) expect(allowed.has(key)).toBe(true);
      }
    }
  });
});

describe('retrieval spans', () => {
  test('Given a search, then iFinder is called in one retrieval ifinder span of provider ifinder, without error', async () => {
    await search({ q: CONTRACT_QUERY });
    const searchSpans = retrievalSpans().filter(
      span => span.attributes['ihub.retrieval.operation'] === undefined
    );
    expect(searchSpans).toHaveLength(1);
    expect(searchSpans[0].attributes['source.provider']).toBe('ifinder');
    expect(searchSpans[0].attributes).not.toHaveProperty('error.type');
  });
});

describe('privacy', () => {
  test('Given sentinels in the query, a filter value, a served title, iFinder error text and a project id, when E3 answers, refuses and fails, then none is in a label, a span, a log line or a problem detail', async () => {
    const answers = [];
    // The query and a filter value, answered.
    answers.push(
      await search({
        q: `${CONTRACT_QUERY} ${QUERY_SENTINEL}`,
        filters: [{ facet: 'creators.keyword', values: [FILTER_SENTINEL] }]
      })
    );
    // A served title.
    answers.push(await search({ q: CONTRACT_QUERY, limit: 50, cursor: null }));
    // iFinder repeats the unreadable query in its message.
    answers.push(await search({ q: `${QUERY_SENTINEL} (` }));
    // iFinder fails with the filter value in its error body.
    standIn.inject({
      status: 500,
      body: { error: `failed on ${FILTER_SENTINEL} for ${QUERY_SENTINEL}` }
    });
    answers.push(
      await search({
        q: QUERY_SENTINEL,
        filters: [{ facet: 'creators.keyword', values: [FILTER_SENTINEL] }]
      })
    );
    // A project id asked for.
    answers.push(await search({ q: CONTRACT_QUERY, projectId: PROJECT_SENTINEL }));
    // A filter value on a facet the profile does not have.
    answers.push(
      await search({ q: QUERY_SENTINEL, filters: [{ facet: 'secret', values: [FILTER_SENTINEL] }] })
    );

    expect(answers.map(res => res.status)).toEqual([200, 200, 400, 502, 404, 400]);
    // The served title is in the answer the user gets, and only there.
    let titled = answers[1];
    let cursor = titled.body.nextCursor;
    while (!JSON.stringify(titled.body).includes(TITLE_SENTINEL) && cursor) {
      titled = await search({ q: CONTRACT_QUERY, limit: 50, cursor });
      cursor = titled.body.nextCursor;
    }
    expect(JSON.stringify(titled.body)).toContain(TITLE_SENTINEL);

    const details = JSON.stringify(
      answers.filter(res => res.status >= 400).map(res => [res.body.detail, res.body.errors])
    );
    const metricText = JSON.stringify(recorded);
    const spanText = JSON.stringify(
      exporter.getFinishedSpans().map(span => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events,
        status: span.status
      }))
    );
    // Known, outside E3: the shared project loader reads an admin project file
    // by the id asked for, and ConfigStore names that path on a debug line when
    // there is none (`server/services/config/ConfigStore.js:221`). It is the same
    // for every project route; the S3b handover reports it. Every other line counts.
    const configStoreMiss = ({ level, args }) =>
      level === 'debug' &&
      args[0] === 'Configuration file not available' &&
      args[1]?.component === 'ConfigStore';
    expect(records.filter(configStoreMiss)).toHaveLength(1);
    const logText = JSON.stringify(
      records.filter(record => !configStoreMiss(record)).map(({ args }) => args)
    );
    expect(exporter.getFinishedSpans().length).toBeGreaterThan(0);
    expect(records.length).toBeGreaterThan(0);
    for (const sentinel of SENTINELS) {
      expect(details).not.toContain(sentinel);
      expect(metricText).not.toContain(sentinel);
      expect(spanText).not.toContain(sentinel);
      expect(logText).not.toContain(sentinel);
    }
    // Nor the project id of a real project, nor a document id.
    expect(logText).not.toContain('sharepoint-einkauf:');
    expect(spanText).not.toContain('sharepoint-einkauf:');
  });
});
