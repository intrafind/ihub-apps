// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The children of a folder of the iFinder project browser (E4 for a folder
 * facet, plan 4.2–4.5 and 4.7, slice S4b):
 * `POST /api/integrations/ifinder/facets/{facetId}/_search` with `node`.
 *
 * The route runs in a real express app on a real socket against the golden
 * iFinder stand-in (`golden/surfaces/ifinderStandIn.js`), whose internal
 * `getfacetentries` counts the children of a folder over what the query and
 * the `sFilter<N>` parameters find, under each user's read rights, as
 * iFinder's `FacetsMoreAction` does. Its index is the folder corpus
 * (`helpers/ifinderFolderCorpus.js`), built so that the stand-in answers the
 * derived fixtures `fixtures/ifinder/getfacetentries/root.json`,
 * `node.json` and `filtered.json` (`iFinderFacetEntries.test.js` checks
 * that). The answers are compared in shape with the S6a contract fixtures
 * `tests/fixtures/ifinder-browser/tree-*.json`, and the problems with
 * `errors/*.json` (type, title, status, code, details and errors, not detail).
 *
 * The gate parity of the folder call with E1–E4 is in
 * `ifinderBrowserRoutes.search.test.js` ("gate parity of E1, E2, E3 and E4").
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { jest } from '@jest/globals';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const EVE = { id: 'user-eve', name: 'Eve', email: 'eve@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA, EVE] });

const { startBrowserApp, post, get, MOUNT } = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { contractFixture: fixture } = await import('./helpers/ifinderSearchCorpus.js');
const { FOLDER_FACET, FOLDER_QUERY, facetEntriesFixture, folderCorpus, wideFolderCorpus } =
  await import('./helpers/ifinderFolderCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { TREE_UNAVAILABLE_MS } = await import('../services/integrations/iFinderFacetEntries.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');

jest.setTimeout(30_000);

const standIn = await startIFinderStandIn({
  resultSet: folderCorpus(),
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});

/** `x-test-user` → user. Tests that make many calls take a user of their own (one rate budget each). */
const users = { ada: ADA, eve: EVE };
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
const SEP = '\u001F';
const FOLDER_PATH = `/facets/${FOLDER_FACET}/_search`;
const folderChildren = (body, headers = AS_ADA) => post(app.url, FOLDER_PATH, body, headers);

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
  'ihub.ifinder.operation': 'folder_children',
  'ihub.ifinder.outcome': value
});

const LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'];
const records = [];
const originalLogger = {};
/** The warnings and errors about a request, not the one of the models cache this bare app never loads. */
const aboutRequests = () =>
  records.filter(
    ({ level, args }) =>
      (level === 'error' || level === 'warn') &&
      !/Models cache not initialized/.test(String(args[0]))
  );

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

/** The `getfacetentries` calls the stand-in answered. */
const folderCalls = () =>
  standIn.requests.filter(request => request.query.action === 'getfacetentries');

/** The children of a derived fixture as E4 answers them. */
const childrenOf = name =>
  facetEntriesFixture(name).results[0].facets.map(({ term, count }) => ({
    value: term,
    label: term,
    count: Number(count)
  }));

/** The members and their types, of the answer and of each item, for a comparison in shape. */
function shapeOf(body) {
  const typeOf = value => (value === null ? 'null' : typeof value);
  return {
    members: Object.fromEntries(Object.entries(body).map(([key, value]) => [key, typeOf(value)])),
    items: body.items.map(item =>
      Object.fromEntries(Object.entries(item).map(([key, value]) => [key, typeOf(value)]))
    )
  };
}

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
  standIn.useResultSet(folderCorpus());
  configure();
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
  recorded = fakeMeter();
  records.length = 0;
});

describe('E4 folder children from getfacetentries', () => {
  test('Given the root fixture, when E4 is called with node [], then the top folders with numeric counts are answered, and the URL carries a blank sPath, the Base64 profile id and no sFilter, start, limit or sSimDocId', async () => {
    const res = await folderChildren({ profileId: 'contracts', node: [], lang: 'de' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: childrenOf('root.json'),
      nextCursor: null,
      complete: true,
      filtered: true
    });
    // The full path of each child is the node and its level.
    expect(res.body.items.map(child => [child.value])).toEqual([
      ['Wiki'],
      ['Fileshare'],
      ['Exchange']
    ]);
    const [asked] = folderCalls();
    expect(asked.method).toBe('GET');
    expect(asked.path).toBe('/internal-api/v2/search');
    expect(asked.body).toBeUndefined();
    expect(asked.bearer.claims.sub).toBe(ADA.email);
    expect(asked.query).toEqual({
      action: 'getfacetentries',
      'searchprofile.applications': 'ifinder',
      profileId: Buffer.from('contracts').toString('base64'),
      sName: FOLDER_FACET,
      hierarchicalFacets: FOLDER_FACET,
      sPath: '',
      sSearchTerm: '*',
      appLanguage: 'de'
    });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('ok')]);
  });

  test('Given the node fixture, when E4 is called with node ["Wiki", "PSO"] and filters, then the children of Wiki › PSO are answered with full paths node + value, sPath is the levels joined by U+001F, and every filter is a ++/-- sFilter<N>', async () => {
    const res = await folderChildren({
      node: ['Wiki', 'PSO'],
      filters: [
        { facet: 'application.keyword', values: ['PDF'] },
        { facet: 'creators.keyword', values: ['Niemand'], exclude: true }
      ]
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: childrenOf('filtered.json'),
      nextCursor: null,
      complete: true,
      filtered: true
    });
    expect(res.body.items.map(child => ['Wiki', 'PSO', child.value])).toEqual([
      ['Wiki', 'PSO', 'Verträge'],
      ['Wiki', 'PSO', 'Prüfberichte [alt]'],
      ['Wiki', 'PSO', 'Q&A | *neu*?']
    ]);
    const [asked] = folderCalls();
    expect(asked.query.sPath).toBe(`Wiki${SEP}PSO`);
    expect(asked.query.sFilter0).toBe('++application.keyword|[PDF]');
    expect(asked.query.sFilter1).toBe('--creators.keyword|[Niemand]');
    for (const name of ['sFilter', 'start', 'limit', 'sSimDocId', 'sFilter2']) {
      expect(asked.query).not.toHaveProperty(name);
    }
  });

  test('Given no filter, then the children of Wiki › PSO are node.json, a value starting with -- included', async () => {
    const res = await folderChildren({ node: ['Wiki', 'PSO'] });
    expect(res.body.items).toEqual(childrenOf('node.json'));
  });

  test('Given an exclude filter, then the counts react to it (the Word documents are left out)', async () => {
    const res = await folderChildren({
      node: ['Wiki', 'PSO'],
      filters: [{ facet: 'application.keyword', values: ['Word'], exclude: true }]
    });
    expect(res.body.items).toEqual(childrenOf('filtered.json'));
    expect(folderCalls()[0].query.sFilter0).toBe('--application.keyword|[Word]');
  });

  test('Given a filter on the folder facet itself, then it is left out of its own counts and filtered stays true', async () => {
    const res = await folderChildren({
      node: ['Wiki', 'PSO'],
      filters: [{ facet: FOLDER_FACET, node: ['Fileshare'] }]
    });
    expect(res.body.items).toEqual(childrenOf('node.json'));
    expect(res.body.filtered).toBe(true);
    expect(JSON.stringify(folderCalls()[0].query)).not.toContain('sFilter');
  });

  test('Given a date filter active, then it is left out of the counts and filtered is false', async () => {
    const res = await folderChildren({
      node: ['Wiki', 'PSO'],
      filters: [{ facet: 'modificationDate', range: { from: '2030-01-01' } }]
    });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual(childrenOf('node.json'));
    expect(res.body.filtered).toBe(false);
    expect(JSON.stringify(folderCalls()[0].query)).not.toContain('sFilter');
  });

  test('Given a query, then sSearchTerm carries it and the counts follow it', async () => {
    const res = await folderChildren({ q: FOLDER_QUERY, node: [] });
    expect(res.body.items).toEqual([{ value: 'Wiki', label: 'Wiki', count: 12 }]);
    expect(folderCalls()[0].query.sSearchTerm).toBe(FOLDER_QUERY);
  });

  test('Given a folder only Eve may read, then it is among Eve’s children and not among Ada’s: iFinder is asked as the user', async () => {
    const asEve = await folderChildren({ node: ['Wiki', 'PSO'] }, { 'x-test-user': 'eve' });
    const asAda = await folderChildren({ node: ['Wiki', 'PSO'] });
    expect(asEve.body.items.map(child => child.value)).toContain('Vertraulich');
    expect(asAda.body.items.map(child => child.value)).not.toContain('Vertraulich');
  });

  test.each([
    ['|', 'A|B'],
    ['[', '[Entwurf'],
    [']', 'Entwurf]'],
    ['*', 'Ent*'],
    ['?', 'Ent?']
  ])(
    'Given %s in a level and in a filter value, then both are sent as they are',
    async (_, text) => {
      const res = await folderChildren({
        node: ['Wiki', text],
        filters: [{ facet: 'creators.keyword', values: [text] }]
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ items: [], nextCursor: null, complete: true, filtered: true });
      const [asked] = folderCalls();
      expect(asked.query.sPath).toBe(`Wiki${SEP}${text}`);
      expect(asked.query.sFilter0).toBe(`++creators.keyword|[${text}]`);
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('empty')]);
    }
  );

  test('Given a value beginning with --, then it is sent as an include of that literal value', async () => {
    const res = await folderChildren({
      node: ['Wiki', 'PSO'],
      filters: [{ facet: 'creators.keyword', values: ['--Entwurf'] }]
    });
    expect(res.status).toBe(200);
    expect(folderCalls()[0].query.sFilter0).toBe('++creators.keyword|[--Entwurf]');
  });

  test('Given a node of 31 levels, then the children are 32 deep and carry hasChildren: false', async () => {
    const node = Array.from({ length: 31 }, (_, index) => `L${index}`);
    standIn.inject({
      on: 'facetEntries',
      status: 200,
      body: facetEntriesFixture('filesystem-leaf.json')
    });
    // The fixture is for the facet NavigationTree; read as navigationTree it is no block of this facet.
    expect((await folderChildren({ node })).body.items).toEqual([]);
    standIn.inject({
      on: 'facetEntries',
      status: 200,
      body: {
        results: [{ ...facetEntriesFixture('root.json').results[0] }],
        systemData: { version: '6.9.0' }
      }
    });
    const res = await folderChildren({ node });
    expect(res.body.items.every(child => child.hasChildren === false)).toBe(true);
  });
});

describe('complete', () => {
  test("Given a level holding the profile's maxcount values, then complete is false", async () => {
    standIn.useResultSet(wideFolderCorpus(150, { maxcount: 100 }));
    const res = await folderChildren({ node: ['Wiki', 'Viele'] });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(100);
    expect(res.body.complete).toBe(false);
  });

  test('Given hasMore: true with fewer values, then complete is true: hasMore is not read', async () => {
    standIn.inject({
      on: 'facetEntries',
      status: 200,
      body: facetEntriesFixture('active-filter.json')
    });
    const res = await folderChildren({ node: ['Wiki'] });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual(childrenOf('active-filter.json'));
    expect(res.body.complete).toBe(true);
  });

  test('Given more children than limit, then limit of them are answered and complete is false', async () => {
    standIn.useResultSet(wideFolderCorpus(30));
    const res = await folderChildren({ node: ['Wiki', 'Viele'], limit: 20 });
    expect(res.body.items).toHaveLength(20);
    expect(res.body.complete).toBe(false);
  });

  test('Known limitation: given a profile maxcount below limit, then a cut level reads as complete (iHub cannot read maxcount)', async () => {
    standIn.useResultSet(wideFolderCorpus(30, { maxcount: 10 }));
    const res = await folderChildren({ node: ['Wiki', 'Viele'] });
    expect(res.body.items).toHaveLength(10);
    expect(res.body.complete).toBe(true);
  });
});

describe('the answer matches the S6a contract fixtures in shape', () => {
  test.each([
    ['tree-root.json', []],
    ['tree-child.json', ['Wiki', 'PSO']]
  ])(
    'Given %s, then every member of the answer has the fixture’s type, and each item the fixture item’s members and types, except hasChildren, which iFinder does not give',
    async (name, node) => {
      const contract = shapeOf(fixture(name));
      const res = await folderChildren({ node });
      expect(res.status).toBe(200);
      const answer = shapeOf(res.body);
      expect(answer.members).toEqual(contract.members);
      expect(answer.items.length).toBeGreaterThan(0);
      const { hasChildren, ...itemWithoutChildren } = contract.items[0];
      expect(hasChildren).toBe('boolean');
      for (const item of answer.items) expect(item).toEqual(itemWithoutChildren);
    }
  );
});

describe('a profile whose folder facet iFinder did not name', () => {
  test('Given a fallback profile (no facet configuration, E2 source fallback) and its folder facet, then iFinder is not asked for folders: 502 IFINDER_FACET_UNAVAILABLE unsupported, and the folder view stays available', async () => {
    const config = await get(app.url, '/profiles/offers', AS_ADA);
    expect(config.body.source).toBe('fallback');
    expect(config.body.facets).toContainEqual(
      expect.objectContaining({ id: FOLDER_FACET, kind: 'tree' })
    );
    const res = await folderChildren({ profileId: 'offers', node: [] });
    expect(res.status).toBe(502);
    expect(problemOf(res.body)).toEqual(
      problemOf(fixture('errors/ifinder-facet-unavailable.json'))
    );
    expect(folderCalls()).toEqual([]);
    expect((await get(app.url, '/profiles', AS_ADA)).body.capabilities).toEqual({ tree: true });
  });

  test('Given a real profile whose folder facet iFinder answers with hierarchical: false, then 502 IFINDER_FACET_UNAVAILABLE unreadable for this request, and the folder view stays available', async () => {
    standIn.inject({
      on: 'facetEntries',
      status: 200,
      body: {
        results: [
          {
            facetname: FOLDER_FACET,
            datepicker: false,
            expanded: false,
            hasMore: false,
            hasMonolingual: false,
            hierarchical: false,
            termSort: '',
            facets: [{ term: `Wiki${SEP}PSO`, count: '4' }]
          }
        ],
        systemData: { version: '6.9.0' }
      }
    });
    const res = await folderChildren({ profileId: 'contracts', node: [] });
    expect(res.status).toBe(502);
    expect(problemOf(res.body)).toEqual({
      ...problemOf(fixture('errors/ifinder-facet-unavailable.json')),
      details: { reason: 'unreadable' }
    });
    expect((await get(app.url, '/profiles', AS_ADA)).body.capabilities).toEqual({ tree: true });
  });
});

describe('failures', () => {
  test('Given an unreadable shape, then 502 IFINDER_FACET_UNAVAILABLE reason unreadable, outcome unreadable, and E1 reports capabilities.tree false for 10 minutes', async () => {
    const start = Date.UTC(2026, 11, 4, 9, 0, 0);
    // Only the clock is fake: the sockets keep their timers.
    jest.useFakeTimers({
      now: start,
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'hrtime',
        'performance'
      ]
    });
    try {
      standIn.inject({
        on: 'facetEntries',
        status: 200,
        body: facetEntriesFixture('unreadable-active-tree.json')
      });
      const res = await folderChildren({ node: ['Wiki'] });
      expect(res.status).toBe(502);
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(problemOf(res.body)).toEqual({
        ...problemOf(fixture('errors/ifinder-facet-unavailable.json')),
        details: { reason: 'unreadable' }
      });
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('unreadable')]);

      const capability = async () => (await get(app.url, '/profiles', AS_ADA)).body.capabilities;
      expect(await capability()).toEqual({ tree: false });
      jest.setSystemTime(start + TREE_UNAVAILABLE_MS - 1000);
      expect(await capability()).toEqual({ tree: false });
      jest.setSystemTime(start + TREE_UNAVAILABLE_MS);
      expect(await capability()).toEqual({ tree: true });
    } finally {
      jest.useRealTimers();
    }
  });

  test('Given iFinder 403 on getfacetentries, then the folder facet is reported unavailable (forbidden) for this request, outcome forbidden, no path appears in any log line, and the installation keeps the folder view', async () => {
    const LEVEL = 'zq-sentinel-level-7c1e';
    standIn.inject({
      on: 'facetEntries',
      status: 403,
      body: { message: `You may not use ${LEVEL}` }
    });
    const res = await folderChildren({ node: ['Wiki', LEVEL] });
    expect(res.status).toBe(502);
    expect(problemOf(res.body)).toEqual({
      ...problemOf(fixture('errors/ifinder-facet-unavailable.json')),
      details: { reason: 'forbidden' }
    });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('forbidden')]);
    const logText = JSON.stringify(records.map(({ args }) => args));
    expect(records.length).toBeGreaterThan(0);
    for (const text of [LEVEL, 'Wiki', 'sPath', 'getfacetentries', 'You may not']) {
      expect(logText).not.toContain(text);
    }
    expect(JSON.stringify(res.body)).not.toContain(LEVEL);
    expect((await get(app.url, '/profiles', AS_ADA)).body.capabilities).toEqual({ tree: true });
  });

  test.each([
    ['404', 404, { message: 'Not Found' }, true],
    ['400 Invalid action', 400, { message: 'Invalid action [getfacetentries]!' }, false]
  ])(
    'Given iFinder answers %s, then the folder call is unsupported: 502 as ifinder-facet-unavailable.json; only the unknown action hides the folder view',
    async (_, status, body, tree) => {
      standIn.inject({ on: 'facetEntries', status, body });
      const res = await folderChildren({ node: [] });
      expect(problemOf(res.body)).toEqual(
        problemOf(fixture('errors/ifinder-facet-unavailable.json'))
      );
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('upstream_error')]);
      expect((await get(app.url, '/profiles', AS_ADA)).body.capabilities).toEqual({ tree });
    }
  );

  test.each([
    [
      'a page that is no JSON',
      { status: 200, body: '<html>login</html>', headers: { 'content-type': 'text/html' } }
    ],
    ['a redirect', { status: 302, body: '', headers: { location: '/login' } }]
  ])(
    'Given iFinder answers the folder call with %s, then 502 UPSTREAM_ERROR reason upstream, and the folder view stays available',
    async (_, fault) => {
      standIn.inject({ on: 'facetEntries', ...fault });
      const res = await folderChildren({ node: [] });
      expect(res.status).toBe(502);
      expect([res.body.code, res.body.details]).toEqual(['UPSTREAM_ERROR', { reason: 'upstream' }]);
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('upstream_error')]);
      expect((await get(app.url, '/profiles', AS_ADA)).body.capabilities).toEqual({ tree: true });
    }
  );

  test.each([
    ['429', { status: 429, headers: { 'retry-after': '7' } }, 429, 'RATE_LIMITED', 'rate_limited'],
    ['500', { status: 500 }, 502, 'UPSTREAM_ERROR', 'upstream_error'],
    ['503', { status: 503 }, 503, 'SERVICE_UNAVAILABLE', 'upstream_error'],
    [
      'a 400 that is no unknown action',
      { status: 400, body: { message: 'Query could not be parsed' } },
      502,
      'UPSTREAM_ERROR',
      'upstream_error'
    ]
  ])(
    'Given iFinder answers %s, then the one mapping of S1b applies and the folder view stays available',
    async (label, fault, status, code, expectedOutcome) => {
      const headers = freshUser(`fail-${label.replace(/\W+/g, '-')}`);
      standIn.inject({ on: 'facetEntries', ...fault });
      const res = await folderChildren({ q: 'x', node: [] }, headers);
      expect(res.status).toBe(status);
      expect(res.body.code).toBe(code);
      expect(issuesOf(res.body)).toEqual([]);
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome(expectedOutcome)]);
      expect((await get(app.url, '/profiles', headers)).body.capabilities).toEqual({ tree: true });
    }
  );

  test('Given a query iFinder cannot parse, then iFinder answers an empty level and so does E4: no QUERY_SYNTAX for a folder facet (known limitation)', async () => {
    const res = await folderChildren({ q: 'Vertrag (2024', node: [] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], nextCursor: null, complete: true, filtered: true });
    expect(folderCalls()).toHaveLength(1);
  });

  test('Given iFinder holds the folder call beyond the interactive timeout, then 504 TIMEOUT as timeout.json', async () => {
    configure({ timeout: 300 });
    standIn.inject({ on: 'facetEntries', hold: true });
    const res = await folderChildren({ node: [] });
    expect(res.status).toBe(504);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/timeout.json')));
    await standIn.hangUp('facetEntries');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('timeout')]);
  });

  test('Given the folder call in flight, when the client closes the socket, then the upstream GET is aborted, the outcome is aborted and nothing is logged as an error', async () => {
    standIn.inject({ on: 'facetEntries', hold: true });
    const req = http.request(`${app.url}${MOUNT}${FOLDER_PATH}`, {
      method: 'POST',
      headers: { ...AS_ADA, 'content-type': 'application/json' }
    });
    req.on('error', () => {});
    req.end(JSON.stringify({ node: ['Wiki'] }));
    await standIn.arrived('facetEntries');
    req.destroy();
    await expect(standIn.hangUp('facetEntries')).resolves.toBe('facetEntries');
    for (let n = 0; n < 200 && labelsOf('ihub.ifinder.browser.requests').length === 0; n += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('aborted')]);
    expect(recorded['ihub.ifinder.browser.duration']).toEqual([]);
    expect(aboutRequests()).toEqual([]);
  });
});

describe('validation of the folder call (E4 only)', () => {
  test('Given a level with U+001F, then 400 UNSUPPORTED_CHARACTERS at its pointer as validation-unsupported-characters.json, and iFinder is not asked', async () => {
    const res = await folderChildren({ node: ['Wiki', `PSO${SEP}x`] });
    expect(res.status).toBe(400);
    const expected = fixture('errors/validation-unsupported-characters.json');
    expect(issuesOf(res.body)).toEqual(issuesOf(expected));
    expect(problemOf({ ...res.body, errors: undefined })).toEqual(
      problemOf({ ...expected, errors: undefined })
    );
    expect(folderCalls()).toEqual([]);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('invalid_request')]);
  });

  test.each([
    ['a control character in a level', { node: ['Wiki', 'P\u0007SO'] }, '/node/1'],
    [
      'U+001F in a filter value',
      { node: [], filters: [{ facet: 'creators.keyword', values: [`a${SEP}b`] }] },
      '/filters/0/values/0'
    ],
    [
      'a control character in a filter value',
      { node: [], filters: [{ facet: 'creators.keyword', values: ['a\u0000b'] }] },
      '/filters/0/values/0'
    ]
  ])('Given %s, then 400 UNSUPPORTED_CHARACTERS at its pointer', async (_, body, pointer) => {
    const res = await folderChildren(body);
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([[pointer, 'UNSUPPORTED_CHARACTERS']]);
    expect(folderCalls()).toEqual([]);
  });

  test('Given a level of 501 characters, then 400 too_big at its pointer; one of 500 is sent', async () => {
    const refused = await folderChildren({ node: ['Wiki', 'a'.repeat(501)] });
    expect(refused.status).toBe(400);
    expect(issuesOf(refused.body)).toEqual([['/node/1', 'too_big']]);
    expect(folderCalls()).toEqual([]);
    const sent = await folderChildren({ node: ['Wiki', 'a'.repeat(500)] });
    expect(sent.status).toBe(200);
    expect(folderCalls()).toHaveLength(1);
  });

  // iFinder reads `sPath` with `getStringParameter` (blank is no folder, the rest trimmed of
  // every character up to U+0020) and reads `__ROOT__` as the top level: it would list another
  // folder than the one the user opened.
  test.each([
    ['a first level with a leading blank', [' Wiki'], '/node/0'],
    ['a last level with a trailing blank', ['Wiki', 'PSO '], '/node/1'],
    ['a blank level', ['Wiki', '   '], '/node/1'],
    ['a level of Java whitespace only (U+3000)', ['Wiki', '\u3000'], '/node/1'],
    ['a level ending in a line separator (U+2028)', ['Wiki', 'PSO\u2028'], '/node/1'],
    ['the top level name __ROOT__', ['__ROOT__'], '/node/0']
  ])(
    'Given %s, then 400 UNSUPPORTED_CHARACTERS at its pointer and iFinder is not asked',
    async (_, node, pointer) => {
      const res = await folderChildren({ node });
      expect(res.status).toBe(400);
      expect(issuesOf(res.body)).toEqual([[pointer, 'UNSUPPORTED_CHARACTERS']]);
      expect(JSON.stringify(res.body)).not.toContain('PSO');
      expect(folderCalls()).toEqual([]);
    }
  );

  test('Given a level with blanks inside and a no-break space at its end (iFinder trims neither), then it is sent as it is', async () => {
    const res = await folderChildren({ node: ['Wiki', 'P S O\u00A0'] });
    expect(res.status).toBe(200);
    expect(folderCalls()[0].query.sPath).toBe(`Wiki${SEP}P S O\u00A0`);
  });

  test('Given one level of 500 characters of four UTF-8 bytes each (6,000 bytes encoded), then it fits the budget and is sent', async () => {
    const level = '\u{1F4C1}'.repeat(500);
    const res = await folderChildren({ node: [level], q: 'Rahmenvertrag' });
    expect(res.status).toBe(200);
    expect(folderCalls()[0].query.sPath).toBe(level);
  });

  // The folder call carries the folder, the query and the filters in its URL; iFinder's
  // Tomcat refuses a request line and headers (the JWT included) past 8 KB.
  test.each([
    [
      'deep levels of non-ASCII characters',
      { node: Array.from({ length: 12 }, () => 'ä'.repeat(100)) }
    ],
    [
      'a short folder and long filter values',
      {
        node: ['Wiki'],
        q: 'Rahmenvertrag',
        filters: [
          { facet: 'creators.keyword', values: ['ü'.repeat(400), 'ö'.repeat(400), 'ä'.repeat(400)] }
        ]
      }
    ]
  ])(
    'Given %s that make the request target pass 6656 bytes, then 400 too_big at /node and iFinder is not asked',
    async (_, body) => {
      const res = await folderChildren(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(issuesOf(res.body)).toEqual([['/node', 'too_big']]);
      expect(JSON.stringify(res.body)).not.toMatch(/[äöü]/);
      expect(folderCalls()).toEqual([]);
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([outcome('invalid_request')]);
    }
  );

  test('Given an empty level or more than 32 levels, then 400 at /node', async () => {
    expect(issuesOf((await folderChildren({ node: ['Wiki', ''] })).body)).toEqual([
      ['/node/1', 'too_small']
    ]);
    const deep = Array.from({ length: 33 }, (_, index) => `L${index}`);
    expect(issuesOf((await folderChildren({ node: deep })).body)).toEqual([['/node', 'too_big']]);
    expect(folderCalls()).toEqual([]);
  });

  test('Given prefix with node, then 400 at /prefix (S4a), and iFinder is not asked', async () => {
    const res = await folderChildren({ prefix: 'Wi', node: [] });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([['/prefix', 'custom']]);
    expect(folderCalls()).toEqual([]);
  });

  test('Given a prefix without node, then the top folders are kept whose label starts with it', async () => {
    const res = await folderChildren({ prefix: 'fi' });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([{ value: 'Fileshare', label: 'Fileshare', count: 25 }]);
  });
});
