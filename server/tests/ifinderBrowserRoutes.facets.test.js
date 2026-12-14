// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The values of one facet of the iFinder project browser (plan 4.2–4.5 E4,
 * slice S4a): `POST /api/integrations/ifinder/facets/{facetId}/_search`.
 *
 * The route runs in a real express app on a real socket against the golden
 * iFinder stand-in (`golden/surfaces/ifinderStandIn.js`), whose facet endpoint
 * counts the values of a field over what the query and the compiled filters
 * find, under each user's read rights, as iFinder's `FacetsController` does.
 * Its index is built from the S6a contract fixtures
 * (`helpers/ifinderSearchCorpus.js`), and the answers are compared with those
 * fixtures in `tests/fixtures/ifinder-browser/` (`facet-values.json` and
 * `errors/*.json`: type, title, status, code, details and errors, not detail).
 *
 * The gate parity of E4 with E1–E3 is in `ifinderBrowserRoutes.search.test.js`
 * ("gate parity of E1, E2, E3 and E4").
 */
import crypto from 'node:crypto';
import http from 'node:http';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const BOB = { id: 'user-bob', name: 'Bob', email: 'bob@example.com', groups: ['noifinder'] };
const h = await createHarness({ users: [ADA, BOB] });

const {
  startBrowserApp,
  post,
  MOUNT,
  configurationOf,
  contractConfiguration,
  facetConfig,
  fullFieldCatalog,
  source
} = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const {
  contractCorpus,
  contractFixture: fixture,
  CONTRACT_QUERY
} = await import('./helpers/ifinderSearchCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');

const corpus = contractCorpus();
const standIn = await startIFinderStandIn({
  resultSet: corpus,
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});

/** `x-test-user` → user. Tests that make many calls take a user of their own (one rate budget each). */
const users = { ada: ADA, bob: BOB };
const app = await startBrowserApp({ router, errorHandler, users });

/** A signed-in user with iFinder of their own, for a test that makes many calls. */
function freshUser(name) {
  users[name] = {
    id: `user-${name}`,
    name,
    email: `${name}@example.com`,
    groups: ['authenticated']
  };
  return { 'x-test-user': name };
}

const PROBLEM = 'application/problem+json';
const AS_ADA = { 'x-test-user': 'ada' };
const FILE_TYPE = 'application.keyword';
const FACET_PATH = facetId => `/facets/${facetId}/_search`;
const facetValues = (facetId, body, headers = AS_ADA) =>
  post(app.url, FACET_PATH(facetId), body, headers);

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
const outcome = value => ({
  'ihub.ifinder.operation': 'facet_values',
  'ihub.ifinder.outcome': value
});

const LEVELS = ['error', 'warn'];
const records = [];
const originalLogger = {};
/** The warnings and errors about a request, not the one of the models cache this bare app never loads. */
const aboutRequests = () =>
  records.filter(({ args }) => !/Models cache not initialized/.test(String(args[0])));

/** Point the installation at the stand-in; `iFinder` adds to its settings. */
function configure(iFinder = {}) {
  h.setPlatform({
    iFinder: {
      baseUrl: standIn.baseUrl,
      defaultSearchProfile: 'contracts',
      timeout: 5000,
      ...iFinder
    }
  });
}

/** The members of a problem a test compares with a fixture (not `detail`, not `requestId`). */
function problemOf(body) {
  const { type, title, status, code, details, errors } = body;
  return {
    type,
    title,
    status,
    code,
    ...(details ? { details } : {}),
    ...(errors ? { errors } : {})
  };
}

/** A problem's `errors[]` as `[pointer, code]` pairs. */
const issuesOf = body => (body.errors ?? []).map(({ pointer, code }) => [pointer, code]);

/** How long a test waits for the stand-in to see a call arrive or close. */
const WAIT_MS = 5000;

/**
 * `promise`, or a failure naming `what` once `ms` have passed: a wait that can
 * never end fails the test with its reason instead of Jest's timeout.
 *
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {string} what - What the test waits for, for the failure message.
 * @returns {Promise<T>}
 * @template T
 */
async function within(promise, ms, what) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not happen within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** The facet calls the stand-in answered. */
const facetCalls = () => standIn.requests.filter(request => request.path.includes('/facets/'));

const FACET_VALUES = fixture('facet-values.json');

beforeAll(() => {
  for (const level of LEVELS) {
    originalLogger[level] = logger[level];
    logger[level] = (...args) => records.push({ level, args });
  }
});

afterAll(async () => {
  for (const level of LEVELS) logger[level] = originalLogger[level];
  await app.close();
  await standIn.close();
  await h.close();
});

beforeEach(() => {
  h.reset();
  standIn.reset();
  standIn.useResultSet(corpus);
  configure();
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
  recorded = fakeMeter();
  records.length = 0;
});

/**
 * One profile, `contracts`, whose documents carry the creators of the prefix
 * tests, each as often as `counts` says.
 */
function creatorsCorpus(counts) {
  const documents = Object.entries(counts).flatMap(([creator, count], group) =>
    Array.from({ length: count }, (_, index) => ({
      id: `people:${group}-${index}`,
      title: `Dokument ${group}-${index}`,
      sourceName: 'Fileshare Recht',
      sourceType: 'fileshare',
      mediaType: 'application/pdf',
      language: 'de',
      modificationDate: '2025-01-01T00:00:00.000Z',
      file: { name: `d-${group}-${index}.pdf`, size: 1 },
      url: `https://files.example.com/${group}-${index}`,
      score: 1,
      content: '',
      fields: { creators: [creator], application: 'PDF', navigationTree: ['Recht'] }
    }))
  );
  return {
    searchProfile: null,
    profiles: [],
    documents,
    profileDocuments: {
      contracts: documents.map(document => document.id),
      offers: [],
      intranet: []
    },
    queries: {},
    configuration: contractConfiguration(),
    fieldCatalog: fullFieldCatalog()
  };
}

/**
 * One profile, `contracts`, with one document that carries every creator
 * once: every value counts 1, so iFinder's order is the order of the values'
 * code units (the stand-in's `count:desc` tie-break).
 */
function oneDocumentCorpus(creators) {
  const base = creatorsCorpus({ placeholder: 1 });
  base.documents[0].fields.creators = creators;
  return base;
}

/**
 * Creators whose `rank` (1-based) in iFinder's order is "Hubert, Anna", out
 * of `total`: "A-…" before it, "Z-…" after it.
 */
function creatorsWithHubertAt(rank, total) {
  const pad = index => String(index).padStart(4, '0');
  return [
    ...Array.from({ length: rank - 1 }, (_, index) => `A-${pad(index)}`),
    'Hubert, Anna',
    ...Array.from({ length: total - rank }, (_, index) => `Z-${pad(index)}`)
  ];
}

/** The creators of the prefix tests: three start with "hu" in some case or accent. */
const PEOPLE = {
  'Schulz, Hugo': 6,
  'Hubert, Anna': 5,
  'Hünig, Eva': 4,
  'HUBER, Max': 3,
  'Haase, Ute': 2,
  'Müller, Hu': 1
};

describe('E4 against the S6a contract', () => {
  test('Given the query rahmenvertrag in contracts, when the user lists the file type facet, then the answer is facet-values.json and iFinder was asked by POST for 100 values, most frequent first, without sFilter', async () => {
    const res = await facetValues(FILE_TYPE, {
      profileId: 'contracts',
      q: CONTRACT_QUERY,
      lang: 'de'
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.body).toEqual(FACET_VALUES);
    const [asked] = facetCalls();
    expect(asked.method).toBe('POST');
    expect(asked.path).toBe(
      '/public-api/retrieval/api/v1/search-profiles/contracts/facets/application.keyword/_search'
    );
    expect(asked.query).toEqual({ size: '100', sort: 'count:desc' });
    expect(asked.body).toEqual({
      query: { query: CONTRACT_QUERY, query_type: 'QueryStringQuery' }
    });
    expect(asked.bearer.claims.sub).toBe(ADA.email);
    // iFinder's free-text facet filter is never sent, nor the query in the URL.
    expect(JSON.stringify(standIn.requests)).not.toMatch(/sFilter/i);
    expect(JSON.stringify(asked.query)).not.toContain(CONTRACT_QUERY);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('ok')]);
    expect(labelsOf('ihub.ifinder.browser.duration')).toEqual([
      { 'ihub.ifinder.operation': 'facet_values' }
    ]);
  });

  test('Given no profileId and an empty q, when the user lists the file type facet, then the default profile is counted over everything (query *)', async () => {
    const res = await facetValues(FILE_TYPE, { q: '' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(FACET_VALUES);
    const [asked] = facetCalls();
    expect(asked.path).toContain('/search-profiles/contracts/facets/');
    expect(asked.body.query.query).toBe('*');
  });

  test('Given values nothing matches, when the user lists a facet, then items is empty, complete is true and the outcome is empty', async () => {
    const res = await facetValues(FILE_TYPE, { q: 'kurzarbeit' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], nextCursor: null, complete: true, filtered: true });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('empty')]);
  });
});

describe('E4 prefix', () => {
  test('Given prefix "hu", when the user lists the creators, then only values starting with "Hu" or "Hü" in any case come back, in iFinder\'s order, and complete reflects has_more', async () => {
    standIn.useResultSet(creatorsCorpus(PEOPLE));
    const res = await facetValues('creators.keyword', { q: '', prefix: 'hu' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [
        { value: 'Hubert, Anna', label: 'Hubert, Anna', count: 5 },
        { value: 'Hünig, Eva', label: 'Hünig, Eva', count: 4 },
        { value: 'HUBER, Max', label: 'HUBER, Max', count: 3 }
      ],
      nextCursor: null,
      complete: true,
      filtered: true
    });
    // The prefix stays in iHub: iFinder is asked for its 1000 most frequent values.
    const [asked] = facetCalls();
    expect(asked.query).toEqual({ size: '1000', sort: 'count:desc' });
    expect(JSON.stringify(asked)).not.toContain('"hu"');
  });

  test('Given prefix "HÜ" with an accent, when the user lists the creators, then "Hubert" and "HUBER" match as "Hünig" does', async () => {
    standIn.useResultSet(creatorsCorpus(PEOPLE));
    const res = await facetValues('creators.keyword', { prefix: 'HÜ' });
    expect(res.body.items.map(item => item.value)).toEqual([
      'Hubert, Anna',
      'Hünig, Eva',
      'HUBER, Max'
    ]);
  });

  test('Given more matches than the limit, when a prefix filters the answer, then the matches are cut to the limit and complete is false; iFinder is asked for 1000 values, not the limit', async () => {
    standIn.useResultSet(creatorsCorpus(PEOPLE));
    const res = await facetValues('creators.keyword', { prefix: 'hu', limit: 2 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [
        { value: 'Hubert, Anna', label: 'Hubert, Anna', count: 5 },
        { value: 'Hünig, Eva', label: 'Hünig, Eva', count: 4 }
      ],
      nextCursor: null,
      complete: false,
      filtered: true
    });
    expect(facetCalls()[0].query.size).toBe('1000');
  });

  test('Given as many matches as the limit and no more values, then all come back and complete is true', async () => {
    standIn.useResultSet(creatorsCorpus(PEOPLE));
    const res = await facetValues('creators.keyword', { prefix: 'hu', limit: 3 });
    expect(res.body.items.map(item => item.value)).toEqual([
      'Hubert, Anna',
      'Hünig, Eva',
      'HUBER, Max'
    ]);
    expect(res.body.complete).toBe(true);
  });

  test('Given a value at rank 500 of 700, when the user lists the creators with its prefix and the default limit, then it is found and complete is true; without the prefix it is not among the 100 answered', async () => {
    standIn.useResultSet(oneDocumentCorpus(creatorsWithHubertAt(500, 700)));
    const withPrefix = await facetValues('creators.keyword', { prefix: 'hub' });
    expect(withPrefix.status).toBe(200);
    expect(withPrefix.body).toEqual({
      items: [{ value: 'Hubert, Anna', label: 'Hubert, Anna', count: 1 }],
      nextCursor: null,
      complete: true,
      filtered: true
    });
    expect(facetCalls()[0].query).toEqual({ size: '1000', sort: 'count:desc' });

    const withoutPrefix = await facetValues('creators.keyword', {});
    expect(withoutPrefix.body.items).toHaveLength(100);
    expect(withoutPrefix.body.items.map(item => item.value)).not.toContain('Hubert, Anna');
    expect(withoutPrefix.body.complete).toBe(false);
    expect(facetCalls()[1].query).toEqual({ size: '100', sort: 'count:desc' });
  });

  test('Given a value at rank 500 of 1100, when the user lists it by prefix, then it is found but complete is false: a match may be beyond the 1000 values iFinder answered', async () => {
    standIn.useResultSet(oneDocumentCorpus(creatorsWithHubertAt(500, 1100)));
    const res = await facetValues('creators.keyword', { prefix: 'hub' });
    expect(res.body.items.map(item => item.value)).toEqual(['Hubert, Anna']);
    expect(res.body.complete).toBe(false);
  });

  test('Given a value at rank 1001, when the user lists it by prefix, then it is not found: iHub filters the 1000 most frequent values only', async () => {
    standIn.useResultSet(oneDocumentCorpus(creatorsWithHubertAt(1001, 1100)));
    const res = await facetValues('creators.keyword', { prefix: 'hub' });
    expect(res.body).toEqual({ items: [], nextCursor: null, complete: false, filtered: true });
  });

  test('Given no prefix, an empty one or only blanks, then iFinder is asked for the limit, as without a prefix; given a prefix, for 1000 values whatever the limit', async () => {
    const sizes = [];
    for (const body of [{}, { prefix: '' }, { prefix: '   ' }, { prefix: 'p', limit: 7 }]) {
      standIn.reset();
      standIn.useResultSet(corpus);
      const res = await facetValues(
        FILE_TYPE,
        { q: CONTRACT_QUERY, limit: 7, ...body },
        freshUser(`size${sizes.length}`)
      );
      expect(res.status).toBe(200);
      sizes.push(facetCalls()[0].query.size);
    }
    expect(sizes).toEqual(['7', '7', '7', '1000']);
  });

  test('Given a prefix with leading blanks, then they are dropped (labels are trimmed); trailing blanks count: "Ada " does not match "Adams"', async () => {
    standIn.useResultSet(
      creatorsCorpus({ 'Adams, John': 3, 'Ada Lovelace': 2, 'Hubert, Anna': 1 })
    );
    const leading = await facetValues('creators.keyword', { prefix: '  hu' });
    expect(leading.body.items.map(item => item.value)).toEqual(['Hubert, Anna']);
    const trailing = await facetValues('creators.keyword', { prefix: 'Ada ' });
    expect(trailing.body.items.map(item => item.value)).toEqual(['Ada Lovelace']);
    const bare = await facetValues('creators.keyword', { prefix: 'ada' });
    expect(bare.body.items.map(item => item.value)).toEqual(['Adams, John', 'Ada Lovelace']);
  });

  test('Given labels with letters the collation expands, when the user lists them by prefix, then "strasse" finds "Straßenbau", "straß" finds "Strassenbau" and "weiss" finds "Weiß, Anna"', async () => {
    standIn.useResultSet(
      creatorsCorpus({ 'Straßenbau AG': 3, 'Strassenbau GmbH': 2, 'Weiß, Anna': 1, Stratmann: 1 })
    );
    const strasse = await facetValues('creators.keyword', { prefix: 'strasse' });
    expect(strasse.body.items.map(item => item.value)).toEqual([
      'Straßenbau AG',
      'Strassenbau GmbH'
    ]);
    const strass = await facetValues('creators.keyword', { prefix: 'straß' });
    expect(strass.body.items.map(item => item.value)).toEqual([
      'Straßenbau AG',
      'Strassenbau GmbH'
    ]);
    const weiss = await facetValues('creators.keyword', { prefix: 'weiss' });
    expect(weiss.body.items.map(item => item.value)).toEqual(['Weiß, Anna']);
  });

  test('Given a prefix that matches nothing, then items is empty and the outcome is empty', async () => {
    standIn.useResultSet(creatorsCorpus(PEOPLE));
    const res = await facetValues('creators.keyword', { prefix: 'zz' });
    expect(res.body).toEqual({ items: [], nextCursor: null, complete: true, filtered: true });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('empty')]);
  });
});

describe('E4 limit', () => {
  test.each([
    ['no limit', undefined, '100'],
    ['limit 7', 7, '7'],
    ['limit 1000', 1000, '1000'],
    ['limit 5000', 5000, '1000']
  ])(
    'Given %s, when the user lists a facet, then iFinder is asked for %s values',
    async (_label, limit, size) => {
      const res = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY, limit });
      expect(res.status).toBe(200);
      expect(facetCalls()[0].query.size).toBe(size);
    }
  );

  test('Given limit 3 and seven values, then three come back and complete is false', async () => {
    const res = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY, limit: 3 });
    expect(res.body).toEqual({
      items: FACET_VALUES.items.slice(0, 3),
      nextCursor: null,
      complete: false,
      filtered: true
    });
  });
});

describe('E4 the facet must be one of the profile', () => {
  /** An ACL field as iFinder's field list shows it: aggregatable, but never offered (S14). */
  const ACL_FIELD = Object.freeze({
    type: 'keyword',
    full_text_search: null,
    filter: 'aclAllows',
    aggregation: 'aclAllows',
    sort: null
  });

  // Since S14 a field "+ Add filter" offers (E8) is answered too: a field iFinder knows is
  // refused only when E8 leaves it out (an ACL field here), or iFinder does not know it.
  test.each([
    ['a field iFinder knows that "+ Add filter" does not offer', 'contracts', 'aclAllows'],
    ['a field iFinder does not know', 'contracts', 'zz_unknown.keyword'],
    ['a meta field', 'contracts', '_id'],
    ['an id that is no field name', 'contracts', 'a%3Ab'],
    ['an id with an encoded slash', 'contracts', 'a%2Fb']
  ])(
    'Given %s, when the user lists its values, then 404 NOT_FOUND as not-found.json, and iFinder is not asked for values',
    async (_label, profileId, facetId) => {
      standIn.useResultSet({
        ...corpus,
        fieldCatalog: { ...corpus.fieldCatalog, aclAllows: ACL_FIELD }
      });
      const res = await facetValues(facetId, { profileId, q: CONTRACT_QUERY });
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/not-found.json')));
      expect(res.body.detail).toBe(fixture('errors/not-found.json').detail);
      expect(facetCalls()).toEqual([]);
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('invalid_request')]);
    }
  );

  // Security L4 (S4a review): a field no filter can name is no facet of the
  // profile (E2 leaves it out), so E4 never asks iFinder for its values.
  test.each(['_index', 'OR'])(
    'Given a profile whose configuration lists %p, when the user lists its values, then 404 NOT_FOUND and iFinder is not asked for values',
    async facetId => {
      standIn.useResultSet({
        ...corpus,
        configuration: configurationOf([
          source('contracts', 'Verträge (SharePoint)', {
            isDefault: true,
            facets: facetConfig({ standard: ['_index', 'OR', FILE_TYPE] })
          })
        ])
      });
      const res = await facetValues(facetId, { q: CONTRACT_QUERY });
      expect(res.status).toBe(404);
      expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/not-found.json')));
      expect(facetCalls()).toEqual([]);

      const listed = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY });
      expect(listed.status).toBe(200);
    }
  );

  test('Given a facet of another profile, when the user lists its values, then it is a field "+ Add filter" offers and is answered (S14); without the field list it is 503 SERVICE_UNAVAILABLE', async () => {
    const res = await facetValues(FILE_TYPE, { profileId: 'intranet', q: CONTRACT_QUERY });
    expect(res.status).toBe(200);
    expect(facetCalls()[0].path).toContain('/search-profiles/intranet/facets/application.keyword/');

    standIn.reset();
    standIn.useResultSet({ ...corpus, fieldCatalog: undefined });
    resetFieldCatalog();
    iFinderSearchProfiles.reset();
    const refused = await facetValues(FILE_TYPE, { profileId: 'intranet', q: CONTRACT_QUERY });
    // Whether the field may be listed cannot be told: iFinder's outage, not "no such facet".
    expect(refused.status).toBe(503);
    expect(refused.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(refused.headers.get('retry-after')).toBe('5');
    expect(facetCalls()).toEqual([]);
  });

  test('Given the fallback profile offers, when the user lists one of the fallback facets, then it is answered', async () => {
    const res = await facetValues(FILE_TYPE, { profileId: 'offers', q: '' });
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(facetCalls()[0].path).toContain('/search-profiles/offers/facets/application.keyword/');
  });

  test('Given a profile not in the user list, when the user lists a facet, then 403 INTEGRATION_SCOPE_NOT_ALLOWED as integration-scope-not-allowed.json, and iFinder is not asked for values', async () => {
    const res = await facetValues(FILE_TYPE, { profileId: 'archive' });
    expect(res.status).toBe(403);
    expect(problemOf(res.body)).toEqual(
      problemOf(fixture('errors/integration-scope-not-allowed.json'))
    );
    expect(facetCalls()).toEqual([]);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('scope_denied')]);
  });
});

describe("E4 the facet's own filter", () => {
  test('Given the facet own filter and another in filters, when the user lists the facet, then iFinder gets the other filter only, and the counts are those of the other filter', async () => {
    const res = await facetValues(FILE_TYPE, {
      q: CONTRACT_QUERY,
      filters: [
        { facet: FILE_TYPE, values: ['PDF'] },
        { facet: 'sourceName.keyword', values: ['SharePoint Einkauf'] },
        { facet: FILE_TYPE, values: ['Word'], exclude: true }
      ]
    });
    expect(res.status).toBe(200);
    const [asked] = facetCalls();
    expect(asked.body.filters).toEqual([
      { query: '(sourceName.keyword:"SharePoint Einkauf")', query_type: 'QueryStringQuery' }
    ]);
    // Every file type of SharePoint Einkauf is counted, not only PDF, and Word too.
    const values = res.body.items.map(item => item.value);
    expect(values).toContain('PDF');
    expect(values).toContain('Word');
    expect(res.body.items.reduce((sum, item) => sum + item.count, 0)).toBe(61);
  });

  test('Given a folder and a date filter, when the user lists a terms facet, then both are sent compiled and the answer is filtered', async () => {
    const res = await facetValues('creators.keyword', {
      q: '',
      filters: [
        { facet: 'navigationTree', node: ['SharePoint', 'Einkauf'] },
        { facet: 'modificationDate', range: { from: '2025-01-01' } }
      ]
    });
    expect(res.status).toBe(200);
    expect(res.body.filtered).toBe(true);
    expect(facetCalls()[0].body.filters.map(filter => filter.query)).toEqual([
      '(navigationTree:"SharePoint\u001FEinkauf")',
      '(modificationDate:[2025-01-01 TO *])'
    ]);
  });
});

describe('E4 values a filter would refuse', () => {
  test('Given values with a zero-width, a bidi, a control character and one of 501 characters, when the user lists the facet, then none is offered; the others keep their value', async () => {
    standIn.inject({
      on: 'facets',
      status: 200,
      body: {
        metadata: { took: 1 },
        results: [
          {
            id: 'creators.keyword',
            type: 'TERMS',
            has_more: false,
            values: [
              { value: 'Ada​Lovelace', count: 9 },
              { value: 'Rechnung\u202efdp.exe', count: 8 },
              { value: 'Bell\u0007Ringer', count: 7 },
              { value: 'x'.repeat(501), count: 6 },
              { value: 'Grace Hopper', count: '5' },
              { value: '   ', count: 4 },
              { value: 2025, count: 3 }
            ]
          }
        ]
      }
    });
    const res = await facetValues('creators.keyword', { q: 'x' });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      { value: 'Grace Hopper', label: 'Grace Hopper', count: 5 },
      { value: '2025', label: '2025', count: 3 }
    ]);
  });
});

describe("E4 reads iFinder's answer as E3 does", () => {
  test("Given iFinder answers the block of another facet only, when the user lists the creators, then no value is offered: never another facet's values in its place", async () => {
    standIn.inject({
      on: 'facets',
      status: 200,
      body: {
        metadata: { took: 1 },
        results: [
          {
            id: FILE_TYPE,
            type: 'TERMS',
            has_more: true,
            values: [{ value: 'PDF', count: 3 }]
          }
        ]
      }
    });
    const res = await facetValues('creators.keyword', { q: 'x' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], nextCursor: null, complete: true, filtered: true });
  });

  test.each([
    ['a key', { key: 'Ada', count: 3 }],
    ['a label', { label: 'Ada', count: 3 }],
    ['an object', { value: { text: 'Ada' }, count: 3 }],
    ['NaN', { value: Number.NaN, count: 3 }],
    ['a bare string', 'Ada']
  ])(
    'Given an entry with %s instead of a value, then it is not offered; the others are',
    async (_label, entry) => {
      standIn.inject({
        on: 'facets',
        status: 200,
        body: {
          metadata: { took: 1 },
          results: [
            {
              id: 'creators.keyword',
              type: 'TERMS',
              has_more: false,
              values: [entry, { value: 'Grace Hopper', count: 1 }]
            }
          ]
        }
      });
      const res = await facetValues('creators.keyword', { q: 'x' });
      expect(res.body.items.map(item => item.value)).toEqual(['Grace Hopper']);
    }
  );

  test.each([
    ['true', true, false],
    ['the text "true"', 'true', true],
    ['1', 1, true]
  ])(
    'Given has_more %s, then complete is %p: only true means more',
    async (_label, hasMore, complete) => {
      standIn.inject({
        on: 'facets',
        status: 200,
        body: {
          metadata: { took: 1 },
          results: [
            {
              id: 'creators.keyword',
              type: 'TERMS',
              has_more: hasMore,
              values: [{ value: 'Grace Hopper', count: 1 }]
            }
          ]
        }
      });
      const res = await facetValues('creators.keyword', { q: 'x' });
      expect(res.body.complete).toBe(complete);
    }
  );
});

describe('E4 folder and date facets, and node', () => {
  test('Given the folder facet and an iFinder without the folder call (400 "Invalid action"), when the user lists it, then 502 IFINDER_FACET_UNAVAILABLE reason unsupported as ifinder-facet-unavailable.json, and the public facet endpoint is not asked', async () => {
    const res = await facetValues('navigationTree', { q: CONTRACT_QUERY, node: [] });
    expect(res.status).toBe(502);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(problemOf(res.body)).toEqual(
      problemOf(fixture('errors/ifinder-facet-unavailable.json'))
    );
    expect(facetCalls()).toEqual([]);
    expect(standIn.count('facetEntries')).toBe(1);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { ...outcome('upstream_error'), 'ihub.ifinder.operation': 'folder_children' }
    ]);
  });

  test('Given node on a terms facet, when the user lists it, then 400 at /node as validation-node-not-tree.json, and iFinder is not asked', async () => {
    const res = await facetValues(FILE_TYPE, {
      q: CONTRACT_QUERY,
      node: ['SharePoint', 'Einkauf']
    });
    expect(res.status).toBe(400);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/validation-node-not-tree.json')));
    expect(facetCalls()).toEqual([]);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('invalid_request')]);
  });

  test('Given node null on a terms facet, then 400 with exactly one issue at /node: the schema refuses it, and it is not reported again as FACET_NOT_TREE', async () => {
    const res = await facetValues(FILE_TYPE, { node: null });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([['/node', 'invalid_type']]);
    expect(facetCalls()).toEqual([]);
  });

  test('Given an empty node on a terms facet, then 400 at /node too', async () => {
    const res = await facetValues(FILE_TYPE, { node: [] });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([['/node', 'FACET_NOT_TREE']]);
  });

  test('Given prefix together with node, then 400 at /prefix (and /node on a terms facet), all at once', async () => {
    const res = await facetValues(FILE_TYPE, { prefix: 'hu', node: ['A'] });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([
      ['/prefix', 'custom'],
      ['/node', 'FACET_NOT_TREE']
    ]);
    expect(facetCalls()).toEqual([]);
  });

  test('Given the date facet, when the user lists it, then 400 VALIDATION_FAILED with FACET_KIND_MISMATCH at /facetId', async () => {
    const res = await facetValues('modificationDate', { q: CONTRACT_QUERY });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      type: 'urn:ihub:problem:VALIDATION_FAILED',
      title: fixture('errors/validation-failed.json').title,
      code: 'VALIDATION_FAILED'
    });
    expect(issuesOf(res.body)).toEqual([['/facetId', 'FACET_KIND_MISMATCH']]);
    expect(facetCalls()).toEqual([]);
  });
});

describe('E4 validation', () => {
  test('Given several faults in one body, when the user sends it, then 400 VALIDATION_FAILED with every issue at once, no message repeats a value, and iFinder is not asked for values', async () => {
    const SENTINEL = 'zq-sentinel-validation-81c3';
    const res = await facetValues(FILE_TYPE, {
      q: 5,
      prefix: `${SENTINEL}${'x'.repeat(100)}`,
      limit: 0,
      sort: 'relevance',
      filters: [{ facet: 'secret_facet', values: [SENTINEL] }]
    });
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(issuesOf(res.body)).toEqual([
      ['/q', 'invalid_type'],
      ['/prefix', 'too_big'],
      ['/limit', 'too_small'],
      ['', 'unrecognized_keys'],
      ['/filters/0/facet', 'UNKNOWN_FACET']
    ]);
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
    expect(JSON.stringify(res.body)).not.toContain('"sort"');
    expect(facetCalls()).toEqual([]);
  });

  test('Given a filter on a facet the profile does not have, then 400 as validation-failed.json at its pointer', async () => {
    const res = await facetValues(FILE_TYPE, {
      filters: [
        { facet: 'sourceName.keyword', values: ['SharePoint Einkauf'] },
        { facet: 'secret_facet', values: ['x'] }
      ]
    });
    expect(res.status).toBe(400);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/validation-failed.json')));
  });

  test('Given a filter value with U+001F, then 400 UNSUPPORTED_CHARACTERS at its pointer', async () => {
    const res = await facetValues(FILE_TYPE, {
      filters: [{ facet: 'sourceName.keyword', values: ['A\u001FB'] }]
    });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([['/filters/0/values/0', 'UNSUPPORTED_CHARACTERS']]);
  });

  test('Given a profileId that is no profile id, then 400 at /profileId and iFinder is not asked at all', async () => {
    const res = await facetValues(FILE_TYPE, { profileId: '' });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([['/profileId', 'too_small']]);
    expect(standIn.requests).toEqual([]);
  });

  test('Given a body issue while iFinder refuses the profile, then the body issue is answered, not the refusal', async () => {
    const res = await facetValues(FILE_TYPE, { profileId: 'archive', limit: -1 });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([['/limit', 'too_small']]);
  });

  test('Given the query "Vertrag (2024", when iFinder cannot read it, then 400 QUERY_SYNTAX at /q as validation-query-syntax.json, outcome invalid_query, and iFinder text is not passed on', async () => {
    const res = await facetValues(FILE_TYPE, { q: 'Vertrag (2024' });
    expect(res.status).toBe(400);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/validation-query-syntax.json')));
    expect(JSON.stringify(res.body)).not.toContain('2024');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('invalid_query')]);
  });

  test('Given a form-encoded body, when it arrives, then 415 JSON_REQUIRED, counted under facet_values, and iFinder is not asked', async () => {
    const res = await post(app.url, FACET_PATH(FILE_TYPE), 'prefix=hu', {
      ...AS_ADA,
      'content-type': 'application/x-www-form-urlencoded'
    });
    expect(res.status).toBe(415);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(res.body).toMatchObject({ status: 415, code: 'JSON_REQUIRED' });
    expect(standIn.requests).toEqual([]);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('invalid_request')]);
  });
});

describe('E4 failures, timeout and abort', () => {
  test.each([
    ['403', { status: 403 }, 403, 'INTEGRATION_SCOPE_NOT_ALLOWED', 'scope_denied'],
    ['401', { status: 401 }, 403, 'FORBIDDEN', 'forbidden'],
    ['500', { status: 500 }, 502, 'UPSTREAM_ERROR', 'upstream_error'],
    ['503', { status: 503, headers: { 'retry-after': '7' } }, 503, 'SERVICE_UNAVAILABLE', null],
    ['429', { status: 429, headers: { 'retry-after': '3' } }, 429, 'RATE_LIMITED', null],
    ['a body that is no JSON', { status: 200, body: 'not json' }, 502, 'UPSTREAM_ERROR', null],
    ['a dropped connection', { destroy: true }, 502, 'UPSTREAM_ERROR', null]
  ])(
    'Given iFinder answers the facet call with %s, when the user lists a facet, then %s %s as problem+json',
    async (label, fault, status, code, expectedOutcome) => {
      standIn.inject({ on: 'facets', ...fault });
      const res = await facetValues(
        FILE_TYPE,
        { q: CONTRACT_QUERY },
        freshUser(`fail-${label.replace(/\W+/g, '-')}`)
      );
      expect(res.status).toBe(status);
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(res.body.code).toBe(code);
      if (code === 'INTEGRATION_SCOPE_NOT_ALLOWED') {
        expect(problemOf(res.body)).toEqual(
          problemOf(fixture('errors/integration-scope-not-allowed.json'))
        );
      }
      if (code === 'FORBIDDEN') {
        expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/forbidden-upstream.json')));
      }
      if (expectedOutcome) {
        expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome(expectedOutcome)]);
      }
    }
  );

  test('Given iFinder holds the facet call beyond the interactive timeout, when the user lists a facet, then 504 TIMEOUT as timeout.json', async () => {
    configure({ timeout: 300 });
    // One answered call first fills the profile and field caches, so the 300 ms
    // deadline covers only the held facet call and the 504 is that call's.
    expect((await facetValues(FILE_TYPE, { q: CONTRACT_QUERY })).status).toBe(200);
    recorded = fakeMeter();
    const facetCallsBefore = standIn.count('facets');
    standIn.inject({ on: 'facets', hold: true });
    const res = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY });
    expect(res.status).toBe(504);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/timeout.json')));
    expect(standIn.count('facets')).toBe(facetCallsBefore + 1);
    await within(standIn.hangUp('facets'), WAIT_MS, 'the held facet call closing');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('timeout')]);
  });

  test('Given the facet call in flight, when the client closes the connection, then the upstream call is aborted, the outcome is aborted, no duration is recorded and nothing is logged as an error', async () => {
    standIn.inject({ on: 'facets', hold: true });
    const payload = JSON.stringify({ q: CONTRACT_QUERY });
    const req = http.request(`${app.url}${MOUNT}${FACET_PATH(FILE_TYPE)}`, {
      method: 'POST',
      headers: { ...AS_ADA, 'content-type': 'application/json' }
    });
    // An answer or an error before the facet call ends the wait with its reason,
    // not with Jest's timeout.
    const endedEarly = new Promise((_, reject) => {
      req.on('response', response =>
        reject(new Error(`the app answered ${response.statusCode} before the facet call`))
      );
      req.on('error', reject);
    });
    endedEarly.catch(() => {}); // destroying the request below rejects it too
    try {
      req.end(payload);
      await within(
        Promise.race([standIn.arrived('facets'), endedEarly]),
        WAIT_MS,
        'the facet call arriving'
      );
    } finally {
      req.destroy();
    }
    await expect(
      within(standIn.hangUp('facets'), WAIT_MS, 'the held facet call closing')
    ).resolves.toBe('facets');
    for (let n = 0; n < 200 && labelsOf('ihub.ifinder.browser.requests').length === 0; n += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('aborted')]);
    expect(recorded['ihub.ifinder.browser.duration']).toEqual([]);
    expect(aboutRequests()).toEqual([]);
  });

  test('Given a user whose groups do not grant iFinder, when they list a facet, then 403 INTEGRATION_NOT_GRANTED and iFinder is not asked', async () => {
    const res = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY }, { 'x-test-user': 'bob' });
    expect(res.status).toBe(403);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/integration-not-granted.json')));
    expect(standIn.requests).toEqual([]);
  });
});
