// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The telemetry of the values of one facet of the iFinder browser (E4, plan
 * 4.8, slice S4a):
 *
 * - `ihub.ifinder.browser.requests` / `.duration` with the operation
 *   `facet_values` and the outcomes of a facet call (`ok`, `empty`,
 *   `invalid_request`, `invalid_query`, `scope_denied`, `upstream_error`);
 * - the `retrieval ifinder` span with `ihub.retrieval.operation`
 *   `facet_values` around the call, counting the values iFinder answered;
 * - privacy: a sentinel in the query, in the prefix, in a filter value, in the
 *   facet id (one the profile has, one it does not), in the profile id asked
 *   for, in a value iFinder serves and in iFinder's own error message ends up
 *   in no label, no span, no log line and no problem `detail`;
 * - the folder view (slice S4b): its outcomes (`unreadable` and `forbidden`
 *   among them) under the operation `folder_children` once the facet is known
 *   to be a folder facet (a refusal before that stays `facet_values`), its
 *   `retrieval ifinder` span of operation `facet_entries`, and the
 *   same privacy for a folder level, the query and a filter value, which
 *   travel in the URL of iFinder's internal API (the CLIENT span's URL loses
 *   its query: `telemetry-span-id-redaction.test.js`).
 */
import crypto from 'node:crypto';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider
} from '@opentelemetry/sdk-trace';

const QUERY_SENTINEL = 'zqsentinelquery3d7e';
const PREFIX_SENTINEL = 'zqsentinelprefix8b2a';
const FILTER_SENTINEL = 'zq-sentinel-filter-value-c41f';
/** A field the profile lists as a facet; its name is a sentinel. */
const FACET_SENTINEL = 'zqsentinelfacet_5e9b.keyword';
/** A field no profile lists. */
const UNKNOWN_FACET_SENTINEL = 'zqsentinelunknown_a07d.keyword';
const PROFILE_SENTINEL = 'zq-sentinel-profile-61c8';
/** A value of the sentinel facet iFinder serves. */
const VALUE_SENTINEL = 'zq-sentinel-served-value-2f44';
const SENTINELS = [
  QUERY_SENTINEL,
  PREFIX_SENTINEL,
  FILTER_SENTINEL,
  'zqsentinelfacet',
  'zqsentinelunknown',
  PROFILE_SENTINEL,
  VALUE_SENTINEL
];

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { startBrowserApp, post, configurationOf, source, facetConfig, CONTRACTS_FACETS } =
  await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { contractCorpus, CONTRACT_QUERY } = await import('./helpers/ifinderSearchCorpus.js');
const { folderCorpus } = await import('./helpers/ifinderFolderCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { initializeMetrics, METRIC_LABEL_KEYS } = await import('../telemetry/metrics.js');
const { configureSpans, resetSpansForTests } = await import('../telemetry/spans.js');
const { RedactingSpanProcessor } = await import('../telemetry/spanRedaction.js');

/**
 * The contract index, with the sentinel facet in `contracts`' list and a
 * served sentinel value on the documents of the contract query.
 */
function corpusWithSentinelFacet() {
  const corpus = contractCorpus();
  corpus.configuration = configurationOf([
    source('contracts', 'Verträge (SharePoint)', {
      isDefault: true,
      facets: facetConfig({
        ...CONTRACTS_FACETS,
        standard: [...CONTRACTS_FACETS.standard, FACET_SENTINEL]
      })
    }),
    source('offers', 'Angebote & Ausschreibungen'),
    source('intranet', 'Intranet (English)', {
      facets: facetConfig({ standard: ['sourceName.keyword'] })
    })
  ]);
  const field = FACET_SENTINEL.slice(0, -'.keyword'.length);
  corpus.documents = corpus.documents.map((document, index) => ({
    ...document,
    fields: { ...document.fields, [field]: index % 2 ? VALUE_SENTINEL : 'Neutral' }
  }));
  return corpus;
}

const standIn = await startIFinderStandIn({
  resultSet: corpusWithSentinelFacet(),
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});
const app = await startBrowserApp({ router, errorHandler, users: { ada: ADA } });
const AS_ADA = { 'x-test-user': 'ada' };
const FILE_TYPE = 'application.keyword';
const facetValues = (facetId, body) =>
  post(app.url, `/facets/${encodeURIComponent(facetId)}/_search`, body, AS_ADA);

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
const retrievalSpans = operation =>
  exporter
    .getFinishedSpans()
    .filter(
      span =>
        span.name === 'retrieval ifinder' &&
        span.attributes['ihub.retrieval.operation'] === operation
    );
const facetSpans = () => retrievalSpans('facet_values');
/** The spans of the folder call: the internal API's `getfacetentries`. */
const folderSpans = () => retrievalSpans('facet_entries');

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
  standIn.useResultSet(corpusWithSentinelFacet());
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
  test('Given facet calls that answer, find nothing, are refused and fail, then each is counted under operation facet_values with its outcome (the folder facet under folder_children), and every label is an allowed one', async () => {
    await facetValues(FILE_TYPE, { q: CONTRACT_QUERY });
    await facetValues(FILE_TYPE, { q: 'kurzarbeit' });
    // A field iFinder does not know: no facet of the profile, and not offered by
    // "+ Add filter" either (since S14 a field it offers is answered).
    await facetValues('zz_unknown.keyword', { q: CONTRACT_QUERY });
    await facetValues(FILE_TYPE, { q: 'Vertrag (2024' });
    await facetValues(FILE_TYPE, { profileId: 'archive' });
    await facetValues('navigationTree', {});
    standIn.inject({ on: 'facets', status: 500 });
    await facetValues(FILE_TYPE, { q: CONTRACT_QUERY });

    const outcome = value => ({
      'ihub.ifinder.operation': 'facet_values',
      'ihub.ifinder.outcome': value
    });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      outcome('ok'),
      outcome('empty'),
      outcome('invalid_request'),
      outcome('invalid_query'),
      outcome('scope_denied'),
      { ...outcome('upstream_error'), 'ihub.ifinder.operation': 'folder_children' },
      outcome('upstream_error')
    ]);
    const failed = type => ({ 'ihub.ifinder.operation': 'facet_values', 'error.type': type });
    expect(labelsOf('ihub.ifinder.browser.duration')).toEqual([
      { 'ihub.ifinder.operation': 'facet_values' },
      { 'ihub.ifinder.operation': 'facet_values' },
      failed('invalid_request'),
      failed('invalid_query'),
      failed('scope_denied'),
      { ...failed('upstream_error'), 'ihub.ifinder.operation': 'folder_children' },
      failed('upstream_error')
    ]);
    for (const name of ['ihub.ifinder.browser.requests', 'ihub.ifinder.browser.duration']) {
      for (const labels of labelsOf(name)) {
        for (const key of Object.keys(labels)) expect(allowed.has(key)).toBe(true);
      }
    }
  });
});

describe('retrieval spans', () => {
  test('Given a facet call, then iFinder is called in one retrieval ifinder span of provider ifinder and operation facet_values, counting the values iFinder answered', async () => {
    const res = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY });
    expect(res.status).toBe(200);
    const spans = facetSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0].attributes).toEqual({
      'source.provider': 'ifinder',
      'ihub.retrieval.operation': 'facet_values',
      'ihub.result.count': res.body.items.length
    });
  });

  test('Given an unknown facet and a refused body, then iFinder is not called and no facet_values span is opened', async () => {
    await facetValues(UNKNOWN_FACET_SENTINEL, {});
    await facetValues(FILE_TYPE, { limit: 0 });
    expect(facetSpans()).toEqual([]);
  });

  test('Given a folder facet (slice S4b), then its getfacetentries call runs in one facet_entries span and no facet_values span, here failing with error.type only (this iFinder does not know the action)', async () => {
    const res = await facetValues('navigationTree', {});
    expect(res.status).toBe(502);
    expect(facetSpans()).toEqual([]);
    const spans = folderSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0].attributes).toEqual({
      'source.provider': 'ifinder',
      'ihub.retrieval.operation': 'facet_entries',
      'error.type': expect.any(String)
    });
  });

  test('Given iFinder fails the facet call, then the span carries error.type and nothing else of the failure', async () => {
    standIn.inject({ on: 'facets', status: 500, body: { error: `boom ${QUERY_SENTINEL}` } });
    await facetValues(FILE_TYPE, { q: QUERY_SENTINEL });
    const [span] = facetSpans();
    expect(span.attributes['error.type']).toBeDefined();
    expect(span.attributes).not.toHaveProperty('error.message');
    expect(
      JSON.stringify({ attributes: span.attributes, events: span.events, status: span.status })
    ).not.toContain(QUERY_SENTINEL);
  });
});

describe('privacy', () => {
  test('Given sentinels in the query, the prefix, a filter value, the facet id, the profile id, a served value and iFinder error text, when E4 answers, refuses and fails, then none is in a label, a span, a log line or a problem detail', async () => {
    const filters = [{ facet: 'creators.keyword', values: [FILTER_SENTINEL] }];
    const answers = [];
    // The sentinel facet with a served sentinel value, a query and a prefix.
    answers.push(await facetValues(FACET_SENTINEL, { q: '', prefix: 'zq' }));
    answers.push(
      await facetValues(FACET_SENTINEL, { q: QUERY_SENTINEL, prefix: PREFIX_SENTINEL, filters })
    );
    // A facet the profile does not have.
    answers.push(await facetValues(UNKNOWN_FACET_SENTINEL, { q: QUERY_SENTINEL }));
    // A profile not in the user's list.
    answers.push(await facetValues(FACET_SENTINEL, { profileId: PROFILE_SENTINEL }));
    // iFinder repeats the unreadable query in its message.
    answers.push(await facetValues(FACET_SENTINEL, { q: `${QUERY_SENTINEL} (` }));
    // A prefix that is too long, with a filter value on a facet the profile does not have.
    answers.push(
      await facetValues(FACET_SENTINEL, {
        prefix: PREFIX_SENTINEL.repeat(6),
        filters: [{ facet: 'secret', values: [FILTER_SENTINEL] }]
      })
    );
    // iFinder fails with the facet, the query and the filter value in its error body.
    standIn.inject({
      on: 'facets',
      status: 500,
      body: { error: `failed on ${FACET_SENTINEL} ${FILTER_SENTINEL} for ${QUERY_SENTINEL}` }
    });
    answers.push(await facetValues(FACET_SENTINEL, { q: QUERY_SENTINEL, filters }));

    expect(answers.map(res => res.status)).toEqual([200, 200, 404, 403, 400, 400, 502]);
    // The served value is in the answer the user gets, and only there.
    expect(answers[0].body.items).toEqual([
      { value: VALUE_SENTINEL, label: VALUE_SENTINEL, count: expect.any(Number) }
    ]);
    // The sentinel facet was asked for by its name; the stand-in saw it.
    expect(standIn.requests.some(request => request.path.includes(FACET_SENTINEL))).toBe(true);

    const details = JSON.stringify(
      answers.filter(res => res.status >= 400).map(res => [res.body.detail, res.body.errors])
    );
    const metricText = JSON.stringify(recorded);
    const spans = exporter.getFinishedSpans();
    const spanText = JSON.stringify(
      spans.map(span => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events,
        status: span.status
      }))
    );
    const logText = JSON.stringify(records.map(({ args }) => args));
    expect(spans.length).toBeGreaterThan(0);
    expect(records.length).toBeGreaterThan(0);
    for (const sentinel of SENTINELS) {
      expect(details).not.toContain(sentinel);
      expect(metricText).not.toContain(sentinel);
      expect(spanText).not.toContain(sentinel);
      expect(logText).not.toContain(sentinel);
    }
    // Nor the profile the facet was counted in.
    expect(spanText).not.toContain('/search-profiles/contracts');
    expect(logText).not.toContain('/search-profiles/contracts');
  });
});

describe('the folder view (slice S4b)', () => {
  /** A folder level that must not leave the request, beside the query and filter sentinels. */
  const LEVEL_SENTINEL = 'zq-sentinel-level-4e0b';
  const FOLDER_SENTINELS = [QUERY_SENTINEL, FILTER_SENTINEL, LEVEL_SENTINEL];

  /** The folder corpus with a folder named by the sentinel, under Wiki. */
  function folderCorpusWithSentinel() {
    const corpus = folderCorpus();
    const [template] = corpus.documents;
    const document = {
      ...template,
      id: 'folder:sentinel',
      fields: { ...template.fields, navigationTree: ['Wiki', `Wiki\u001F${LEVEL_SENTINEL}`] }
    };
    corpus.documents.push(document);
    corpus.profileDocuments.contracts.push(document.id);
    return corpus;
  }

  const folderChildren = body => facetValues('navigationTree', body);

  test('Given folder calls that answer, find nothing, are refused and fail, then each is counted under folder_children with its outcome, and every label is an allowed one', async () => {
    standIn.useResultSet(folderCorpusWithSentinel());
    await folderChildren({ node: [] });
    await folderChildren({ node: ['Exchange'] });
    await folderChildren({ node: ['Wiki', 'a\u001Fb'] });
    standIn.inject({ on: 'facetEntries', status: 200, body: { results: 'x' } });
    await folderChildren({ node: [] });
    standIn.inject({ on: 'facetEntries', status: 403, body: { message: 'no' } });
    await folderChildren({ node: [] });
    standIn.inject({ on: 'facetEntries', status: 500 });
    await folderChildren({ node: [] });

    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual(
      ['ok', 'empty', 'invalid_request', 'unreadable', 'forbidden', 'upstream_error'].map(
        value => ({ 'ihub.ifinder.operation': 'folder_children', 'ihub.ifinder.outcome': value })
      )
    );
    for (const name of ['ihub.ifinder.browser.requests', 'ihub.ifinder.browser.duration']) {
      for (const labels of labelsOf(name)) {
        for (const key of Object.keys(labels)) expect(allowed.has(key)).toBe(true);
      }
    }
  });

  test("Given folder requests refused before the facet is known (another user's profile, a facet the profile does not have), then they stay under facet_values; one refused after it is known counts under folder_children", async () => {
    standIn.useResultSet(folderCorpus());
    await folderChildren({ node: [], profileId: 'archive' });
    await facetValues('navigationTreeUnknown', { node: [] });
    await folderChildren({ node: ['Wiki', ''] });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'facet_values', 'ihub.ifinder.outcome': 'scope_denied' },
      { 'ihub.ifinder.operation': 'facet_values', 'ihub.ifinder.outcome': 'invalid_request' },
      { 'ihub.ifinder.operation': 'folder_children', 'ihub.ifinder.outcome': 'invalid_request' }
    ]);
    expect(folderSpans()).toEqual([]);
  });

  test('Given a folder call, then iFinder is called in one retrieval ifinder span of operation facet_entries, counting the children iFinder answered', async () => {
    standIn.useResultSet(folderCorpus());
    const res = await folderChildren({ node: [] });
    expect(res.status).toBe(200);
    const spans = folderSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0].attributes).toEqual({
      'source.provider': 'ifinder',
      'ihub.retrieval.operation': 'facet_entries',
      'ihub.result.count': 3
    });
  });

  test('Given sentinels in the query, a folder level and a filter value, when the folder call answers, refuses and fails, then none is in a label, a span, a log line or a problem detail', async () => {
    standIn.useResultSet(folderCorpusWithSentinel());
    const filters = [{ facet: 'creators.keyword', values: [FILTER_SENTINEL] }];
    const answers = [];
    // The sentinel folder is listed to the user, and only to them.
    answers.push(await folderChildren({ node: ['Wiki'] }));
    answers.push(
      await folderChildren({ q: QUERY_SENTINEL, node: ['Wiki', LEVEL_SENTINEL], filters })
    );
    // iFinder answers an unreadable query with an empty level (`SearchHandler.java:142-157`).
    answers.push(await folderChildren({ q: `${QUERY_SENTINEL} (`, node: [LEVEL_SENTINEL] }));
    // A level with U+001F, next to a sentinel.
    answers.push(await folderChildren({ node: [`${LEVEL_SENTINEL}\u001Fx`], filters }));
    const failing = `${LEVEL_SENTINEL} ${FILTER_SENTINEL} ${QUERY_SENTINEL}`;
    for (const fault of [
      { status: 200, body: { results: [{ facetname: 'navigationTree', term: failing }] } },
      { status: 403, body: { message: `not allowed: ${failing}` } },
      { status: 400, body: { message: `failed: ${failing}` } },
      { status: 400, body: { message: `Invalid action [${failing}]!` } },
      { status: 500, body: { message: `failed: ${failing}` } }
    ]) {
      standIn.inject({ on: 'facetEntries', ...fault });
      answers.push(
        await folderChildren({ q: QUERY_SENTINEL, node: ['Wiki', LEVEL_SENTINEL], filters })
      );
    }

    expect(answers.map(res => res.status)).toEqual([200, 200, 200, 400, 502, 502, 502, 502, 502]);
    expect(answers[0].body.items.map(child => child.value)).toContain(LEVEL_SENTINEL);
    // The stand-in saw the level, the query and the filter value: they were sent.
    const sent = JSON.stringify(standIn.requests.map(request => request.query));
    for (const sentinel of FOLDER_SENTINELS) expect(sent).toContain(sentinel);

    const details = JSON.stringify(
      answers.filter(res => res.status >= 400).map(res => [res.body.detail, res.body.errors])
    );
    const metricText = JSON.stringify(recorded);
    const spans = exporter.getFinishedSpans();
    const spanText = JSON.stringify(
      spans.map(span => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events,
        status: span.status
      }))
    );
    const logText = JSON.stringify(records.map(({ args }) => args));
    expect(spans.length).toBeGreaterThan(0);
    expect(records.length).toBeGreaterThan(0);
    for (const sentinel of FOLDER_SENTINELS) {
      expect(details).not.toContain(sentinel);
      expect(metricText).not.toContain(sentinel);
      expect(spanText).not.toContain(sentinel);
      expect(logText).not.toContain(sentinel);
    }
    for (const text of ['sPath', 'sSearchTerm', 'sFilter', 'not allowed', 'failed:']) {
      expect(logText).not.toContain(text);
      expect(details).not.toContain(text);
    }
  });
});
