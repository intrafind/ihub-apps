// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * S4a QA: what `ifinderBrowserRoutes.facets.test.js` and its neighbours did
 * not pin down for E4 (`POST /api/integrations/ifinder/facets/{facetId}/_search`,
 * plan 4.2–4.5, 4.8, slice S4a):
 *
 * - the prefix is never sent to iFinder in any form (path, query string,
 *   body), and it matches the label the user sees, literally (no pattern),
 *   with the value kept as iFinder sent it;
 * - `complete` follows iFinder's `has_more` and nothing else: not the number
 *   of values, not the limit (a limit equal to the number of values, `has_more`
 *   true with few values, false with many, absent, null, `results: []`);
 * - the facet's own filters are dropped, every other filter is kept as it was
 *   compiled, an exclusion included, in its order;
 * - `limit` above the cap and at 1;
 * - the facet must be one of the profile's: case-sensitive, not a field name
 *   of the catalog; the fallback set (a profile without a configuration) with
 *   its own kinds, cut by the field catalog;
 * - iFinder answering the facet call with 404, 429, 503, a body that is no
 *   JSON, a dropped connection, and the outcome each is counted under;
 * - E3's facet block and E4's list agree on the same search (S6a fixture
 *   parity of `search-page1.json` and `facet-values.json`), and on the values
 *   iFinder sends that cannot be offered.
 *
 * Same setup as the route test: a real express app on a real socket against
 * the golden iFinder stand-in. Tests that make many calls take a user of
 * their own, so the browser's limit of 120 requests a minute never decides.
 */
import crypto from 'node:crypto';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { startBrowserApp, post, fullFieldCatalog } = await import('./helpers/ifinderBrowserApp.js');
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

const users = { ada: ADA };
const app = await startBrowserApp({ router, errorHandler, users });

let userCount = 0;
/** A signed-in user with iFinder of their own: one rate budget each. */
function freshUser() {
  userCount += 1;
  const name = `s4aqa${userCount}`;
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
const CREATORS = 'creators.keyword';
const SEARCH = '/documents/_search';
const facetValues = (facetId, body, headers = AS_ADA) =>
  post(app.url, `/facets/${facetId}/_search`, body, headers);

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

/** The facet calls the stand-in answered (an injected fault is not recorded). */
const facetCalls = () => standIn.requests.filter(request => request.path.includes('/facets/'));

/** iFinder's `FacetsResult` for one facet, as the facet endpoint answers it. */
function facetsResult(id, values, extra = { has_more: false }) {
  return {
    metadata: { took: 1 },
    results: [{ id, type: 'TERMS', ...extra, values }]
  };
}

/** Answer the next facet call with these values. */
function serveFacetValues(id, values, extra) {
  standIn.inject({ on: 'facets', status: 200, body: facetsResult(id, values, extra) });
}

const LEVELS = ['error', 'warn'];
const originalLogger = {};

beforeAll(() => {
  for (const level of LEVELS) {
    originalLogger[level] = logger[level];
    logger[level] = () => {};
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
  h.setPlatform({
    iFinder: {
      baseUrl: standIn.baseUrl,
      defaultSearchProfile: 'contracts',
      timeout: 5000
    }
  });
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
  recorded = fakeMeter();
});

describe('S4a QA: the prefix stays in iHub', () => {
  test('Given a prefix, a query and a filter, when the user lists a facet, then no request to iFinder carries the prefix in any case, the facet call has only size and sort in its query and only query and filters in its body', async () => {
    const PREFIX = 'ZqPrefixSentinel';
    const res = await facetValues(
      CREATORS,
      {
        q: CONTRACT_QUERY,
        prefix: PREFIX,
        filters: [{ facet: 'sourceName.keyword', values: ['SharePoint Einkauf'] }]
      },
      freshUser()
    );
    expect(res.status).toBe(200);
    const sent = standIn.requests.map(({ method, path, query, body }) => ({
      method,
      path,
      query,
      body
    }));
    expect(sent.length).toBeGreaterThan(0);
    expect(JSON.stringify(sent).toLowerCase()).not.toContain(PREFIX.toLowerCase());
    const [asked] = facetCalls();
    expect(Object.keys(asked.query).sort()).toEqual(['size', 'sort']);
    expect(Object.keys(asked.body).sort()).toEqual(['filters', 'query']);
    expect(asked.body.query).toEqual({ query: CONTRACT_QUERY, query_type: 'QueryStringQuery' });
    expect(JSON.stringify(sent)).not.toMatch(/sFilter|sSearchTerm|prefix/i);
  });

  test('Given iFinder serves values whose label differs from the value (blanks), when a prefix matches the label only, then the value is offered, its value kept as iFinder sent it', async () => {
    serveFacetValues(CREATORS, [
      { value: '  Hubert, Anna', count: 5 },
      { value: 'Hu   go', count: 4 },
      { value: 'Schulz, Hugo', count: 3 }
    ]);
    const res = await facetValues(CREATORS, { prefix: 'hu g' }, freshUser());
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([{ value: 'Hu   go', label: 'Hu go', count: 4 }]);

    serveFacetValues(CREATORS, [
      { value: '  Hubert, Anna', count: 5 },
      { value: 'Schulz, Hugo', count: 3 }
    ]);
    const leading = await facetValues(CREATORS, { prefix: 'hu' }, freshUser());
    expect(leading.body.items).toEqual([
      { value: '  Hubert, Anna', label: 'Hubert, Anna', count: 5 }
    ]);
  });

  test.each([
    ['(', ['(intern)']],
    ['.', ['.hidden']],
    ['.*', []],
    ['*', ['*star']],
    ['[a', ['[a] Akte']],
    ['\\', ['\\\\server\\share']]
  ])(
    'Given prefix %p with a pattern character, when the user lists a facet, then it is matched literally: %p',
    async (prefix, expected) => {
      serveFacetValues(CREATORS, [
        { value: '(intern)', count: 6 },
        { value: '.hidden', count: 5 },
        { value: 'a.b', count: 4 },
        { value: '*star', count: 3 },
        { value: '[a] Akte', count: 2 },
        { value: '\\\\server\\share', count: 1 }
      ]);
      const res = await facetValues(CREATORS, { prefix }, freshUser());
      expect(res.status).toBe(200);
      expect(res.body.items.map(item => item.value)).toEqual(expected);
    }
  );

  test('Given iFinder serves a value in decomposed form (NFD), when the prefix is the composed "hü", then it matches and the value is sent back as iFinder wrote it', async () => {
    const decomposed = 'Hünig, Eva';
    serveFacetValues(CREATORS, [
      { value: decomposed, count: 4 },
      { value: 'Haase, Ute', count: 2 }
    ]);
    const res = await facetValues(CREATORS, { prefix: 'hü' }, freshUser());
    expect(res.body.items.map(item => item.value)).toEqual([decomposed]);
  });

  test('Given a composed value and a decomposed prefix, then they match too', async () => {
    serveFacetValues(CREATORS, [{ value: 'Hünig, Eva', count: 4 }]);
    const res = await facetValues(CREATORS, { prefix: 'Hün' }, freshUser());
    expect(res.body.items.map(item => item.value)).toEqual(['Hünig, Eva']);
  });

  test('Given the same prefix "i" in German, Turkish and English, then the same values match for every language: the dotted capital İ is an I, the dotless ı is no i', async () => {
    const values = [
      { value: 'İzmir', count: 3 },
      { value: 'Ilgaz', count: 2 },
      { value: 'ılık', count: 1 }
    ];
    const answers = [];
    for (const lang of ['de', 'tr', 'en']) {
      serveFacetValues(CREATORS, values);
      answers.push((await facetValues(CREATORS, { prefix: 'i', lang }, freshUser())).body.items);
    }
    expect(answers[0].map(item => item.value)).toEqual(['İzmir', 'Ilgaz']);
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
  });

  test('Given an empty prefix, then every value is listed, as without one', async () => {
    const withEmpty = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY, prefix: '' }, freshUser());
    expect(withEmpty.status).toBe(200);
    expect(withEmpty.body).toEqual(fixture('facet-values.json'));
  });

  test('Given a blank prefix, then it counts as no prefix: every value is listed, as without one (changed in the S4a fix round, fix 3)', async () => {
    const res = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY, prefix: '   ' }, freshUser());
    expect(res.status).toBe(200);
    expect(res.body).toEqual(fixture('facet-values.json'));
  });

  test('Given a prefix of exactly 100 characters, then it is accepted; one of 101 is 400 too_big at /prefix and iFinder is not asked for values', async () => {
    const ok = await facetValues(FILE_TYPE, { prefix: 'p'.repeat(100) }, freshUser());
    expect(ok.status).toBe(200);
    expect(facetCalls()).toHaveLength(1);
    const tooLong = await facetValues(FILE_TYPE, { prefix: 'p'.repeat(101) }, freshUser());
    expect(tooLong.status).toBe(400);
    expect(issuesOf(tooLong.body)).toEqual([['/prefix', 'too_big']]);
    expect(facetCalls()).toHaveLength(1);
  });
});

describe('S4a QA: complete follows has_more', () => {
  test('Given seven values, when limit is 7, then complete is true; when limit is 6, then complete is false', async () => {
    const seven = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY, limit: 7 }, freshUser());
    expect(seven.body.items).toHaveLength(7);
    expect(seven.body.complete).toBe(true);
    const six = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY, limit: 6 }, freshUser());
    expect(six.body.items).toHaveLength(6);
    expect(six.body.complete).toBe(false);
  });

  test('Given has_more true with only two values and limit 100, then complete is false: it is not derived from the number of values', async () => {
    serveFacetValues(
      CREATORS,
      [
        { value: 'A', count: 2 },
        { value: 'B', count: 1 }
      ],
      { has_more: true }
    );
    const res = await facetValues(CREATORS, {}, freshUser());
    expect(res.body.items).toHaveLength(2);
    expect(res.body.complete).toBe(false);
  });

  test('Given has_more false with exactly 100 values and limit 100, then complete is true', async () => {
    serveFacetValues(
      CREATORS,
      Array.from({ length: 100 }, (_, index) => ({ value: `V${index}`, count: 100 - index })),
      { has_more: false }
    );
    const res = await facetValues(CREATORS, {}, freshUser());
    expect(res.body.items).toHaveLength(100);
    expect(res.body.complete).toBe(true);
  });

  test.each([
    ['absent', {}],
    ['null', { has_more: null }]
  ])('Given has_more %s, then complete is true', async (_label, extra) => {
    serveFacetValues(CREATORS, [{ value: 'A', count: 1 }], extra);
    const res = await facetValues(CREATORS, {}, freshUser());
    expect(res.status).toBe(200);
    expect(res.body.complete).toBe(true);
  });

  test('Given has_more true and a prefix that keeps every value answered, then complete stays false', async () => {
    serveFacetValues(
      CREATORS,
      [
        { value: 'Hubert', count: 2 },
        { value: 'Huber', count: 1 }
      ],
      { has_more: true }
    );
    const res = await facetValues(CREATORS, { prefix: 'hu' }, freshUser());
    expect(res.body.items).toHaveLength(2);
    expect(res.body.complete).toBe(false);
  });

  test('Given iFinder answers results: [] (a facet without terms), then items is empty, complete is true and the outcome is empty', async () => {
    standIn.inject({
      on: 'facets',
      status: 200,
      body: { metadata: { took: 1 }, results: [] }
    });
    const res = await facetValues(CREATORS, {}, freshUser());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], nextCursor: null, complete: true, filtered: true });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('empty')]);
  });

  test('Given every value iFinder answers is one a filter would refuse, then items is empty and the outcome is empty, not ok', async () => {
    serveFacetValues(CREATORS, [
      { value: 'Ada​Lovelace', count: 2 },
      { value: '   ', count: 1 }
    ]);
    const res = await facetValues(CREATORS, {}, freshUser());
    expect(res.body.items).toEqual([]);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('empty')]);
  });
});

describe("S4a QA: only the facet's own filters are dropped", () => {
  test('Given an own include and an own exclude filter between an exclusion and a value filter of other facets, then iFinder gets the two others, compiled and in order, the exclusion included', async () => {
    const res = await facetValues(
      FILE_TYPE,
      {
        q: CONTRACT_QUERY,
        filters: [
          { facet: CREATORS, values: ['Nobody, Nemo'], exclude: true },
          { facet: FILE_TYPE, values: ['PDF'] },
          { facet: FILE_TYPE, values: ['Word'], exclude: true },
          { facet: 'sourceName.keyword', values: ['SharePoint Einkauf'] }
        ]
      },
      freshUser()
    );
    expect(res.status).toBe(200);
    expect(facetCalls()[0].body.filters).toEqual([
      { query: '(-creators.keyword:"Nobody, Nemo")', query_type: 'QueryStringQuery' },
      { query: '(sourceName.keyword:"SharePoint Einkauf")', query_type: 'QueryStringQuery' }
    ]);
  });

  test('Given only filters on the facet itself, then the facet call carries no filters at all and counts as without them', async () => {
    const res = await facetValues(
      FILE_TYPE,
      {
        q: CONTRACT_QUERY,
        filters: [
          { facet: FILE_TYPE, values: ['PDF', 'Word'] },
          { facet: FILE_TYPE, values: ['Excel'], exclude: true }
        ]
      },
      freshUser()
    );
    expect(res.status).toBe(200);
    expect(facetCalls()[0].body).not.toHaveProperty('filters');
    expect(res.body).toEqual(fixture('facet-values.json'));
  });

  test('Given a filter on another terms facet, then the counts are lower than without it: the filter reaches iFinder', async () => {
    const all = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY }, freshUser());
    const filtered = await facetValues(
      FILE_TYPE,
      {
        q: CONTRACT_QUERY,
        filters: [{ facet: 'sourceName.keyword', values: ['SharePoint Einkauf'] }]
      },
      freshUser()
    );
    const total = body => body.items.reduce((sum, item) => sum + item.count, 0);
    expect(total(filtered.body)).toBeLessThan(total(all.body));
  });
});

describe('S4a QA: limit', () => {
  test.each([
    [1, '1'],
    [1001, '1000'],
    [Number.MAX_SAFE_INTEGER, '1000']
  ])('Given limit %p, then iFinder is asked for %s values', async (limit, size) => {
    const res = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY, limit }, freshUser());
    expect(res.status).toBe(200);
    expect(facetCalls()[0].query.size).toBe(size);
  });

  test('Given limit 1, then one value comes back and complete is false', async () => {
    const res = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY, limit: 1 }, freshUser());
    expect(res.body.items).toEqual([{ value: 'PDF', label: 'PDF', count: 64 }]);
    expect(res.body.complete).toBe(false);
  });
});

describe("S4a QA: the facet must be one of the profile's", () => {
  test.each([
    ['another case', 'Application.keyword'],
    ['the field name of the catalog, not the facet id', 'application'],
    ['a facet id with a suffix', 'application.keyword.raw']
  ])(
    'Given %s, when the user lists its values, then 404 NOT_FOUND and iFinder is not asked for values',
    async (_label, facetId) => {
      const res = await facetValues(facetId, { q: CONTRACT_QUERY }, freshUser());
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/not-found.json')));
      expect(facetCalls()).toEqual([]);
    }
  );

  test('Given the profile offers falls back to the fixed set, when the user lists languages.keyword (in the fixed set, not in contracts), then it is answered from offers', async () => {
    const res = await facetValues('languages.keyword', { profileId: 'offers' }, freshUser());
    expect(res.status).toBe(200);
    expect(facetCalls()).toHaveLength(1);
    expect(facetCalls()[0].path).toBe(
      '/public-api/retrieval/api/v1/search-profiles/offers/facets/languages.keyword/_search'
    );
  });

  test('Given the fallback profile, when the user lists its folder facet, then 502 IFINDER_FACET_UNAVAILABLE; its date facet, then 400 FACET_KIND_MISMATCH at /facetId: the fallback kinds count', async () => {
    const tree = await facetValues('navigationTree', { profileId: 'offers' }, freshUser());
    expect(tree.status).toBe(502);
    expect(problemOf(tree.body)).toEqual(
      problemOf(fixture('errors/ifinder-facet-unavailable.json'))
    );
    const date = await facetValues('modificationDate', { profileId: 'offers' }, freshUser());
    expect(date.status).toBe(400);
    expect(issuesOf(date.body)).toEqual([['/facetId', 'FACET_KIND_MISMATCH']]);
    expect(facetCalls()).toEqual([]);
  });

  test('Given a field catalog in which languages does not aggregate, when the user lists languages.keyword in the fallback profile, then 404 and iFinder is not asked for values', async () => {
    const catalog = fullFieldCatalog();
    delete catalog.languages;
    standIn.useResultSet({ ...contractCorpus(), fieldCatalog: catalog });
    const res = await facetValues('languages.keyword', { profileId: 'offers' }, freshUser());
    expect(res.status).toBe(404);
    expect(facetCalls()).toEqual([]);
    const still = await facetValues(FILE_TYPE, { profileId: 'offers' }, freshUser());
    expect(still.status).toBe(200);
  });

  test('Given the intranet profile, which lists only sourceName.keyword, when the user lists that facet, then it is answered from intranet', async () => {
    const res = await facetValues('sourceName.keyword', { profileId: 'intranet' }, freshUser());
    expect(res.status).toBe(200);
    expect(facetCalls()[0].path).toContain('/search-profiles/intranet/facets/sourceName.keyword/');
  });
});

describe('S4a QA: iFinder failing the facet call', () => {
  test('Given iFinder answers the facet call with 404, then 403 INTEGRATION_SCOPE_NOT_ALLOWED as integration-scope-not-allowed.json, counted as scope_denied', async () => {
    standIn.inject({ on: 'facets', status: 404 });
    const res = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY }, freshUser());
    expect(res.status).toBe(403);
    expect(problemOf(res.body)).toEqual(
      problemOf(fixture('errors/integration-scope-not-allowed.json'))
    );
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('scope_denied')]);
  });

  test('Given iFinder answers 429 with Retry-After, then 429 RATE_LIMITED with a Retry-After, counted as rate_limited', async () => {
    standIn.inject({ on: 'facets', status: 429, headers: { 'retry-after': '3' } });
    const res = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY }, freshUser());
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('RATE_LIMITED');
    // iFinder's own delay, not the error mapper's default of 5.
    expect(res.headers.get('retry-after')).toBe('3');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('rate_limited')]);
  });

  test.each([
    [
      'a 503 with Retry-After 7',
      { status: 503, headers: { 'retry-after': '7' } },
      'service-unavailable.json',
      res => expect(res.headers.get('retry-after')).toBe('7'),
      'upstream_error'
    ],
    [
      'an unreadable 200',
      { status: 200, body: 'not json' },
      'upstream-error.json',
      res => expect(res.body.details).toEqual({ reason: 'unreadable' }),
      'unreadable'
    ],
    [
      'a dropped connection',
      { destroy: true },
      'upstream-error.json',
      res => expect(res.body.details).toEqual(fixture('errors/upstream-error.json').details),
      'upstream_error'
    ],
    [
      'a 500 whose body repeats the request',
      { status: 500, body: { error: 'zqprefixfail rahmenvertrag application.keyword' } },
      'upstream-error.json',
      res => expect(res.body.details).toEqual({ reason: 'upstream' }),
      'upstream_error'
    ]
  ])(
    'Given iFinder answers the facet call with %s, then the problem is %s as for E3, counted with the outcome E3 counts it under, and no value of the request is in the answer',
    async (_label, fault, name, extra, expectedOutcome) => {
      standIn.inject({ on: 'facets', ...fault });
      const res = await facetValues(
        FILE_TYPE,
        { q: CONTRACT_QUERY, prefix: 'zqprefixfail' },
        freshUser()
      );
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      const { details: _ignored, ...contract } = problemOf(res.body);
      const { details: _fixtureDetails, ...expected } = problemOf(fixture(`errors/${name}`));
      expect(contract).toEqual(expected);
      extra(res);
      expect(JSON.stringify(res.body)).not.toMatch(/zqprefixfail|rahmenvertrag|application/i);
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome(expectedOutcome)]);
    }
  );
});

describe('S4a QA: E3 and E4 agree', () => {
  test('Given the contract query, when the user searches (E3) and lists the file type facet (E4), then the five values of E3 block are the first five of E4, with the same labels and counts', async () => {
    const asUser = freshUser();
    const search = await post(app.url, SEARCH, { q: CONTRACT_QUERY, lang: 'de' }, asUser);
    const values = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY, lang: 'de' }, asUser);
    expect(search.status).toBe(200);
    expect(values.status).toBe(200);
    const block = search.body.facets.find(facet => facet.id === FILE_TYPE);
    const strip = ({ value, label, count }) => ({ value, label, count });
    // The length comes from the S6a fixture, not from the live block: a block
    // that lost a value must not shorten the comparison and pass.
    const page1 = fixture('search-page1.json').facets.find(facet => facet.id === FILE_TYPE);
    expect(page1.values).toHaveLength(5);
    expect(block.values.map(strip)).toEqual(values.body.items.slice(0, page1.values.length));
    // The S6a fixtures say the same.
    expect(page1.values.map(strip)).toEqual(
      fixture('facet-values.json').items.slice(0, page1.values.length)
    );
  });

  test('Given a filter on another facet, when the user searches and lists the facet, then E3 block and E4 count the same', async () => {
    const asUser = freshUser();
    const filters = [{ facet: 'sourceName.keyword', values: ['SharePoint Einkauf'] }];
    const search = await post(app.url, SEARCH, { q: CONTRACT_QUERY, filters }, asUser);
    const values = await facetValues(FILE_TYPE, { q: CONTRACT_QUERY, filters }, asUser);
    const block = search.body.facets.find(facet => facet.id === FILE_TYPE);
    const strip = ({ value, label, count }) => ({ value, label, count });
    expect(block.values.map(strip)).toEqual(values.body.items.slice(0, block.values.length));
  });

  test('Given iFinder serves the same values a filter would refuse to E3 and E4, then E3 leaves out what E4 leaves out', async () => {
    const raw = [
      { value: 'Ada​Lovelace', count: 9 },
      { value: 'Rechnung\u202efdp.exe', count: 8 },
      { value: 'x'.repeat(501), count: 7 },
      { value: 'Grace Hopper', count: '5' },
      { value: 2025, count: 3 },
      { value: '', count: 2 }
    ];
    const asUser = freshUser();
    standIn.inject({
      on: 'search',
      status: 200,
      body: {
        metadata: { total_hits: 0, took: 1 },
        results: [],
        facets: { results: [{ id: CREATORS, type: 'TERMS', has_more: false, values: raw }] }
      }
    });
    const search = await post(app.url, SEARCH, { q: 'x' }, asUser);
    serveFacetValues(CREATORS, raw);
    const values = await facetValues(CREATORS, { q: 'x' }, asUser);
    expect(search.status).toBe(200);
    const block = search.body.facets.find(facet => facet.id === CREATORS);
    const strip = ({ value, label, count }) => ({ value, label, count });
    expect(values.body.items).toEqual([
      { value: 'Grace Hopper', label: 'Grace Hopper', count: 5 },
      { value: '2025', label: '2025', count: 3 }
    ]);
    expect(block.values.map(strip)).toEqual(values.body.items);
  });

  test('Given iFinder serves a value-less entry to E3, then E3 does not offer it (E4: see the S4a QA report)', async () => {
    standIn.inject({
      on: 'search',
      status: 200,
      body: {
        metadata: { total_hits: 0, took: 1 },
        results: [],
        facets: {
          results: [
            {
              id: CREATORS,
              type: 'TERMS',
              has_more: false,
              values: [{ count: 3 }, { value: 'Grace Hopper', count: 1 }]
            }
          ]
        }
      }
    });
    const search = await post(app.url, SEARCH, { q: 'x' }, freshUser());
    const block = search.body.facets.find(facet => facet.id === CREATORS);
    expect(block.values.map(item => item.value)).toEqual(['Grace Hopper']);
  });
});
