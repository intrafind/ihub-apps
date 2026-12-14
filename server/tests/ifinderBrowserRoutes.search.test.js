// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The document search of the iFinder project browser (plan 4.2–4.5 E3, slice S3b):
 * `POST /api/integrations/ifinder/documents/_search`.
 *
 * The route runs in a real express app on a real socket against the golden
 * iFinder stand-in (`golden/surfaces/ifinderStandIn.js`), which evaluates
 * what iHub sends it: the query, the compiled filters, the sort, the paging,
 * the facets and each user's read rights. Its index is built from the S6a
 * contract fixtures (`helpers/ifinderSearchCorpus.js`), and the answers are
 * compared with those fixtures in `tests/fixtures/ifinder-browser/`.
 *
 * The restore of a stored selection (`documentIds`, plan 4.2, security C35)
 * runs against the same stand-in, which answers `_id:(…)` lookups under each
 * user's read rights.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { jest } from '@jest/globals';

const { createHarness, collectionId } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const BOB = { id: 'user-bob', name: 'Bob', email: 'bob@example.com', groups: ['noifinder'] };
const RITA = {
  id: 'user-rita',
  name: 'Rita',
  email: 'rita@example.com',
  groups: ['authenticated']
};
const h = await createHarness({ users: [ADA, BOB, RITA] });

const { startBrowserApp, get, post, MOUNT } = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn, answer, idsOfLookup } =
  await import('./golden/surfaces/ifinderStandIn.js');
const {
  contractCorpus,
  contractFixture: fixture,
  deepCorpus,
  CONTRACT_QUERY,
  PROJECT_ITEM_ID,
  HOSTILE_TEASER
} = await import('./helpers/ifinderSearchCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { encodeCursor, searchHash } =
  await import('../services/integrations/ifinder/searchCursor.js');
const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
const { default: iFinderService } = await import('../services/integrations/iFinderService.js');
const { ifinderProjectIdOf } = await import('../services/projects/projectConstants.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');

const corpus = contractCorpus();
const standIn = await startIFinderStandIn({
  resultSet: corpus,
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});

/** `x-test-user` → user. Tests that make many calls take a user of their own (one rate budget each). */
const users = { ada: ADA, bob: BOB, rita: RITA };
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
const AS_RITA = { 'x-test-user': 'rita' };
const SEARCH = '/documents/_search';
const search = (body, headers = AS_ADA) => post(app.url, SEARCH, body, headers);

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
/** The label E3 adds to its metrics for a search (not a restore). */
const SEARCH_KIND = { 'ihub.ifinder.search_kind': 'search' };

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

/** The searches the stand-in answered (configuration reads left out). */
const searches = () => standIn.requests.filter(request => request.path.endsWith('/_search'));

/** A cursor's decoded content. */
const cursorOf = cursor => JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));

let projectId;
const PAGE1 = fixture('search-page1.json');
const PAGE2 = fixture('search-page2.json');
const EMPTY = fixture('search-empty.json');

beforeAll(async () => {
  for (const level of LEVELS) {
    originalLogger[level] = logger[level];
    logger[level] = (...args) => records.push({ level, args });
  }
  // Ada's project holds hit 1 of page 1, added from another profile.
  const repository = getProjectRepository();
  const project = await repository.createUser({ owner: ADA, content: { name: 'Verträge' } });
  projectId = project.id;
  await repository.mutate(projectId, current => ({
    ...current,
    items: [
      {
        id: PROJECT_ITEM_ID,
        kind: 'ifinder-document',
        name: PAGE1.items[0].title,
        ref: { documentId: PAGE1.items[0].documentId, searchProfile: 'offers' }
      },
      {
        id: 'itm_note_not_a_document',
        kind: 'note',
        name: 'A note',
        ref: { documentId: PAGE1.items[1].documentId }
      }
    ]
  }));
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

describe('E3 against the S6a contract', () => {
  test('Given the query rahmenvertrag in contracts with a project, when the user asks for page 1, then the answer is search-page1.json (the cursor is the server own)', async () => {
    const res = await search({ profileId: 'contracts', q: CONTRACT_QUERY, projectId, lang: 'de' });
    expect(res.status).toBe(200);
    expect(typeof res.body.nextCursor).toBe('string');
    expect(cursorOf(res.body.nextCursor)).toEqual({
      v: 1,
      o: 20,
      h: expect.stringMatching(/^[0-9a-f]{32}$/)
    });
    expect({ ...res.body, nextCursor: 'cursor' }).toEqual({ ...PAGE1, nextCursor: 'cursor' });
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { ...SEARCH_KIND, 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'ok' }
    ]);
    expect(recorded['ihub.ifinder.browser.duration']).toHaveLength(1);
  });

  test('Given page 1, when the user sends its nextCursor with facets false, then the answer is search-page2.json and iFinder is asked from 20 without facets', async () => {
    const body = { profileId: 'contracts', q: CONTRACT_QUERY, projectId, lang: 'de' };
    const page1 = await search(body);
    standIn.reset();
    const res = await search({ ...body, cursor: page1.body.nextCursor, facets: false });
    expect(res.status).toBe(200);
    expect(cursorOf(res.body.nextCursor)).toMatchObject({ v: 1, o: 40 });
    expect({ ...res.body, nextCursor: 'cursor' }).toEqual({ ...PAGE2, nextCursor: 'cursor' });
    const [asked] = searches();
    expect(asked.query).toMatchObject({ from: '20', size: '20' });
    expect(asked.query.return_facets).toBeUndefined();
  });

  test('Given a query nothing matches, when the user searches, then the answer is search-empty.json and the outcome is empty', async () => {
    const res = await search({ profileId: 'contracts', q: 'kurzarbeit' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(EMPTY);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { ...SEARCH_KIND, 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'empty' }
    ]);
  });

  test('Given a search, when iFinder answers, then items, their order and total are the stand-in answer, and iFinder got the query in the body, query logging as the service sets it and only the hit view fields', async () => {
    const res = await search({
      q: CONTRACT_QUERY,
      filters: [{ facet: 'sourceName.keyword', values: ['SharePoint Einkauf', 'Fileshare Recht'] }],
      sort: '-modificationDate',
      limit: 30
    });
    expect(res.status).toBe(200);
    const [asked] = searches();
    // The stand-in's own answer to exactly what iHub sent.
    const expected = answer(
      corpus,
      {
        method: 'POST',
        pathname: asked.path,
        searchParams: new URLSearchParams([
          ['size', asked.query.size],
          ['sort', asked.query.sort]
        ]),
        body: asked.body
      },
      { subject: ADA.email }
    );
    expect(res.body.items.map(item => item.documentId)).toEqual(
      expected.body.results.map(hit => hit.document.id[0])
    );
    expect(res.body.total).toBe(expected.body.metadata.total_hits);
    expect(res.body.total).toBe(61 + 33);
    expect(res.body.profileId).toBe('contracts');
    expect(asked.body).toEqual({
      query: { query: CONTRACT_QUERY, query_type: 'QueryStringQuery' },
      filters: [
        {
          query:
            '(sourceName.keyword:"SharePoint Einkauf" OR sourceName.keyword:"Fileshare Recht")',
          query_type: 'QueryStringQuery'
        }
      ]
    });
    expect(asked.query).toMatchObject({
      size: '30',
      sort: 'modificationDate:desc',
      query_logging: 'enable',
      return_fields: { count: 12, names: expect.any(String) }
    });
    expect(asked.query.from).toBeUndefined();
    // The query is never in the URL.
    expect(JSON.stringify(asked.query)).not.toContain(CONTRACT_QUERY);
    // The facet block marks the values the filter names.
    const source = res.body.facets.find(facet => facet.id === 'sourceName.keyword');
    expect(source.values.filter(value => value.selected).map(value => value.value)).toEqual([
      'SharePoint Einkauf',
      'Fileshare Recht'
    ]);
  });
});

describe('E3 browse, filters and order', () => {
  test('Given an empty q, when the user browses, then iFinder is asked for * newest first and the hits come newest first', async () => {
    const res = await search({ profileId: 'contracts', q: '   ', facets: false });
    expect(res.status).toBe(200);
    const [asked] = searches();
    expect(asked.body.query.query).toBe('*');
    expect(asked.query.sort).toBe('modificationDate:desc');
    const dates = res.body.items.map(item => item.modifiedAt);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(res.body.total).toBe(143);
    expect(res.body.facets).toBeNull();
  });

  test('Given a query and no sort, when the user searches, then no sort is sent (relevance, iFinder default)', async () => {
    await search({ q: CONTRACT_QUERY, facets: false });
    expect(searches()[0].query.sort).toBeUndefined();
  });

  test('Given a folder, an excluded value and a date range, when the user browses, then each hit fits all three and the total is what the stand-in counts', async () => {
    const res = await search({
      q: '',
      filters: [
        { facet: 'navigationTree', node: ['SharePoint', 'Einkauf'] },
        { facet: 'creators.keyword', values: ['Doe, John'], exclude: true },
        { facet: 'modificationDate', range: { from: '2025-01-01', to: '2025-12-31' } }
      ],
      limit: 50
    });
    expect(res.status).toBe(200);
    expect(res.body.total).toBeGreaterThan(0);
    for (const item of res.body.items) {
      expect(item.path.slice(0, 2)).toEqual(['SharePoint', 'Einkauf']);
      expect(item.creators).not.toContain('Doe, John');
      expect(item.modifiedAt.startsWith('2025-')).toBe(true);
    }
    expect(searches()[0].body.filters.map(filter => filter.query)).toEqual([
      '(navigationTree:"SharePoint\u001FEinkauf")',
      '(-creators.keyword:"Doe, John")',
      '(modificationDate:[2025-01-01 TO 2025-12-31])'
    ]);
  });

  test('Given an excluded folder, when the user browses, then no hit is in that folder or below it and iFinder gets the negated folder phrase', async () => {
    const all = await search({ q: '', limit: 50, facets: false });
    const res = await search({
      q: '',
      filters: [{ facet: 'navigationTree', node: ['SharePoint', 'Einkauf'], exclude: true }],
      limit: 50,
      facets: false
    });
    expect(res.status).toBe(200);
    expect(res.body.total).toBeGreaterThan(0);
    expect(res.body.total).toBeLessThan(all.body.total);
    for (const item of res.body.items) {
      expect(item.path.slice(0, 2)).not.toEqual(['SharePoint', 'Einkauf']);
    }
    expect(searches()[1].body.filters.map(filter => filter.query)).toEqual([
      '(-navigationTree:"SharePoint\u001FEinkauf")'
    ]);
  });

  test('Given no profileId, when the user searches, then the default profile runs', async () => {
    const res = await search({ q: CONTRACT_QUERY, facets: false });
    expect(res.body.profileId).toBe('contracts');
    expect(searches()[0].path).toContain('/search-profiles/contracts/_search');
  });

  test('Given a document only Ada may read, when Rita and Ada browse offers, then only Ada finds it (iFinder searches as the caller)', async () => {
    const asRita = await search({ profileId: 'offers', q: '' }, AS_RITA);
    const asAda = await search({ profileId: 'offers', q: '' });
    expect(asRita.body.items.map(item => item.documentId)).toEqual(['offers:open-1']);
    expect(asAda.body.items.map(item => item.documentId).sort()).toEqual([
      'offers:ada-only',
      'offers:open-1'
    ]);
    expect(searches().map(request => request.bearer.claims.sub)).toEqual([RITA.email, ADA.email]);
  });
});

describe('E3 paging and the cursor', () => {
  test('Given limit 500, when the user searches, then 50 items come with a nextCursor and iFinder is asked for 50', async () => {
    const res = await search({ q: CONTRACT_QUERY, limit: 500, facets: false });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(50);
    expect(cursorOf(res.body.nextCursor)).toMatchObject({ o: 50 });
    expect(searches()[0].query.size).toBe('50');
  });

  test('Given 1,200 hits, when the user pages to the end, then paging stops at 1,000 with truncated true and no nextCursor, and iFinder is never asked past 1,000', async () => {
    standIn.useResultSet(deepCorpus(1200));
    const asDeep = freshUser('deep');
    let cursor = null;
    const pages = [];
    for (let n = 0; n < 25; n += 1) {
      const res = await search({ q: '', limit: 50, facets: false, cursor }, asDeep);
      expect(res.status).toBe(200);
      pages.push(res.body);
      cursor = res.body.nextCursor;
      if (!cursor) break;
    }
    expect(pages).toHaveLength(20);
    expect(pages.flatMap(page => page.items)).toHaveLength(1000);
    expect(pages.slice(0, -1).every(page => page.truncated === false)).toBe(true);
    expect(pages.at(-1)).toMatchObject({ total: 1200, truncated: true, nextCursor: null });
    const reached = searches().map(
      request => Number(request.query.from ?? 0) + Number(request.query.size)
    );
    expect(Math.max(...reached)).toBe(1000);
  });

  test('Given a cursor at 980 and limit 50, when the user asks, then iFinder is asked for 20 and the page is truncated', async () => {
    standIn.useResultSet(deepCorpus(1200));
    const hash = searchHash({
      profileId: 'contracts',
      q: '',
      filters: [],
      sort: '-modificationDate',
      userId: ADA.id
    });
    const res = await search({ q: '', limit: 50, cursor: encodeCursor(980, hash) });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(20);
    expect(res.body).toMatchObject({ truncated: true, nextCursor: null, facets: null });
    expect(searches()[0].query).toMatchObject({ from: '980', size: '20' });
  });

  test('Given exactly 1,000 hits, when the last page is read, then it is not truncated', async () => {
    standIn.useResultSet(deepCorpus(1000));
    const hash = searchHash({
      profileId: 'contracts',
      q: '',
      filters: [],
      sort: '-modificationDate',
      userId: ADA.id
    });
    const res = await search({ q: '', limit: 50, cursor: encodeCursor(950, hash) });
    expect(res.body).toMatchObject({ total: 1000, truncated: false, nextCursor: null });
    expect(res.body.items).toHaveLength(50);
  });

  test('Given a cursor from search A, when it is sent with search B, by another user or tampered with, then each is 400 INVALID_CURSOR and iFinder is not searched', async () => {
    const page1 = await search({ q: CONTRACT_QUERY, facets: false });
    const cursor = page1.body.nextCursor;
    standIn.reset();
    const decoded = cursorOf(cursor);
    const forged = Buffer.from(JSON.stringify({ ...decoded, o: 1000 })).toString('base64url');
    const answers = [
      await search({ q: 'angebot', cursor }),
      await search({ q: CONTRACT_QUERY, sort: '-modificationDate', cursor }),
      await search(
        { q: CONTRACT_QUERY, filters: [{ facet: 'sourceName.keyword', values: ['X'] }], cursor },
        AS_ADA
      ),
      await search({ q: CONTRACT_QUERY, cursor }, AS_RITA),
      await search({ q: CONTRACT_QUERY, cursor: forged }),
      await search({ q: CONTRACT_QUERY, cursor: 'not*base64' }),
      await search({ q: CONTRACT_QUERY, cursor: Buffer.from('[1]').toString('base64url') })
    ];
    for (const res of answers) {
      expect(res.status).toBe(400);
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/invalid-cursor.json')));
    }
    expect(searches()).toEqual([]);
    expect(labelsOf('ihub.ifinder.browser.requests').slice(1)).toEqual(
      answers.map(() => ({
        ...SEARCH_KIND,
        'ihub.ifinder.operation': 'search',
        'ihub.ifinder.outcome': 'invalid_request'
      }))
    );
  });

  test('Given a cursor whose hash is 32 × "é" (32 characters, 64 bytes), when it is sent, then 400 INVALID_CURSOR, iFinder is not searched and nothing is logged as an error', async () => {
    const cursor = Buffer.from(JSON.stringify({ v: 1, o: 20, h: 'é'.repeat(32) })).toString(
      'base64url'
    );
    const res = await search({ q: CONTRACT_QUERY, cursor });
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/invalid-cursor.json')));
    expect(searches()).toEqual([]);
    expect(aboutRequests()).toEqual([]);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      {
        ...SEARCH_KIND,
        'ihub.ifinder.operation': 'search',
        'ihub.ifinder.outcome': 'invalid_request'
      }
    ]);
  });

  test('Given a cursor, when the request says facets true, then no facets come and none are asked for', async () => {
    const page1 = await search({ q: CONTRACT_QUERY });
    expect(page1.body.facets).toHaveLength(3);
    standIn.reset();
    const res = await search({ q: CONTRACT_QUERY, facets: true, cursor: page1.body.nextCursor });
    expect(res.status).toBe(200);
    expect(res.body.facets).toBeNull();
    expect(searches()[0].query.return_facets).toBeUndefined();
  });
});

describe('E3 validation', () => {
  test('Given a filter on a facet the profile does not have, when the user searches, then 400 VALIDATION_FAILED with UNKNOWN_FACET at /filters/1/facet (validation-failed.json) and iFinder is not searched', async () => {
    const res = await search({
      q: CONTRACT_QUERY,
      filters: [
        { facet: 'sourceName.keyword', values: ['SharePoint Einkauf'] },
        { facet: 'secret.keyword', values: ['x'] }
      ]
    });
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/validation-failed.json')));
    expect(searches()).toEqual([]);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      {
        ...SEARCH_KIND,
        'ihub.ifinder.operation': 'search',
        'ihub.ifinder.outcome': 'invalid_request'
      }
    ]);
  });

  test('Given several faults in one body, when the user searches, then every issue is answered at once', async () => {
    const res = await search({
      q: CONTRACT_QUERY,
      limit: 0,
      facets: 'yes',
      // No member of E3 (`documentIds` is one since the restore).
      documentId: 'a',
      filters: [{ facet: 'secret.keyword', values: ['x'] }]
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    const pointers = res.body.errors.map(error => error.pointer).sort();
    expect(pointers).toEqual(['', '/facets', '/filters/0/facet', '/limit'].sort());
    expect(res.body.errors.find(error => error.pointer === '/filters/0/facet').code).toBe(
      'UNKNOWN_FACET'
    );
    expect(searches()).toEqual([]);
  });

  test('Given a sort order the browser does not offer, when the user searches, then 400 VALIDATION_FAILED with INVALID_SORT at /sort (validation-invalid-sort.json) and iFinder is not searched', async () => {
    const res = await search({ q: CONTRACT_QUERY, sort: 'title' });
    expect(res.status).toBe(400);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/validation-invalid-sort.json')));
    expect(searches()).toEqual([]);
  });

  test('Given a profile that is not the caller own, when the user searches it, then 403 INTEGRATION_SCOPE_NOT_ALLOWED with details.available', async () => {
    const res = await search({ profileId: 'archive', q: CONTRACT_QUERY });
    expect(res.status).toBe(403);
    expect(problemOf(res.body)).toEqual(
      problemOf(fixture('errors/integration-scope-not-allowed.json'))
    );
    expect(searches()).toEqual([]);
  });

  test('Given the query "Vertrag (2024", when iFinder cannot parse it, then 400 VALIDATION_FAILED with QUERY_SYNTAX at /q (validation-query-syntax.json) and nothing of iFinder message or the query in the answer', async () => {
    const q = 'Vertrag (2024';
    const res = await search({ q });
    expect(res.status).toBe(400);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/validation-query-syntax.json')));
    expect(JSON.stringify(res.body)).not.toContain('2024');
    expect(JSON.stringify(res.body)).not.toContain('could not be parsed');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      {
        ...SEARCH_KIND,
        'ihub.ifinder.operation': 'search',
        'ihub.ifinder.outcome': 'invalid_query'
      }
    ]);
  });

  test('Given a browse without query, when iFinder refuses the request with 400, then QUERY_SYNTAX points at /filters', async () => {
    standIn.inject({ status: 400, body: { error: 'Bad Request' } });
    const res = await search({
      q: '',
      filters: [{ facet: 'sourceName.keyword', values: ['SharePoint Einkauf'] }]
    });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([
      expect.objectContaining({ pointer: '/filters', code: 'QUERY_SYNTAX' })
    ]);
  });
});

describe('E3 inProject', () => {
  test('Given a project the user may use, when the hits include a document of the project added from another profile, then that hit carries inProject.itemId and no other does', async () => {
    const res = await search({ q: CONTRACT_QUERY, projectId, facets: false });
    expect(res.status).toBe(200);
    const marked = res.body.items.filter(item => item.inProject);
    expect(marked).toEqual([
      expect.objectContaining({
        documentId: PAGE1.items[0].documentId,
        inProject: { itemId: PROJECT_ITEM_ID }
      })
    ]);
  });

  test.each([
    ['a project of another user', () => projectId, 'rita'],
    ['an unknown project', () => 'p-0000000000000000000000', 'ada'],
    ['an id that is no project id', () => 'not a project', 'ada']
  ])(
    'Given %s, when the user searches with it, then 404 NOT_FOUND for the whole request, no inProject and iFinder is not searched',
    async (_label, idOf, userName) => {
      const res = await search(
        { q: CONTRACT_QUERY, projectId: idOf() },
        { 'x-test-user': userName }
      );
      // An id the schema refuses is a 400, before the project is looked at.
      if (idOf() === 'not a project') {
        expect(res.status).toBe(400);
        expect(res.body.errors[0].pointer).toBe('/projectId');
      } else {
        expect(res.status).toBe(404);
        expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/not-found.json')));
        expect(JSON.stringify(res.body)).not.toContain('inProject');
      }
      expect(searches()).toEqual([]);
    }
  );

  test("Given a smart collection as projectId, when the user searches, then the project check sends no _id: title search: the only iFinder search is the user's own, and the collection's documents are marked", async () => {
    // The smart collection lives in the tier's fake iFinder, which also searches.
    h.setPlatform({
      iFinder: { baseUrl: h.ifinder.url, defaultSearchProfile: 'contracts', timeout: 5000 }
    });
    h.ifinder.setSearchProfiles(['contracts']);
    h.ifinder.addDocument('doc-alpha', { title: 'Alpha', content: 'rahmenvertrag' });
    h.ifinder.addDocument('doc-beta', { title: 'Beta', content: 'rahmenvertrag' });
    h.ifinder.addDocument('doc-gamma', { title: 'Gamma', content: 'rahmenvertrag' });
    h.collection(1, ADA.email, { documents: ['doc-alpha', 'doc-beta'] });

    const res = await search({
      q: 'rahmenvertrag',
      projectId: ifinderProjectIdOf(collectionId(1)),
      facets: false
    });
    expect(res.status).toBe(200);
    const queries = h.ifinder.calls('search').map(call => call.body?.query?.query);
    expect(queries).toEqual(['rahmenvertrag']);
    expect(
      res.body.items
        .filter(item => item.inProject)
        .map(item => item.documentId)
        .sort()
    ).toEqual(['doc-alpha', 'doc-beta']);
  });
});

describe('E3 snippets and the hit view', () => {
  test('Given a teaser with script, img onerror, entities and nested tags, when the hit is answered, then its snippet is text only and only the em parts are matches', async () => {
    const res = await search({ profileId: 'intranet', q: '' });
    expect(res.status).toBe(200);
    const [hit] = res.body.items;
    expect(hit.snippets).toHaveLength(1);
    const segments = hit.snippets[0];
    expect(segments.filter(segment => segment.match).map(segment => segment.text)).toEqual([
      'Kündigung',
      'nested'
    ]);
    const text = segments.map(segment => segment.text).join('');
    expect(text).not.toMatch(/<\s*\/?\s*(script|img|a|em)\b/i);
    expect(text).not.toContain('onerror');
    expect(text).not.toContain('javascript:');
    // Entities are decoded into text: `&lt;b&gt;` is the text "<b>", not a tag.
    expect(text).toContain('& <b>Frist</b> – ');
    expect(text).toContain('"Ende"');
    expect(HOSTILE_TEASER).toContain('<script>');
    expect(Object.keys(hit).sort()).toEqual(
      [
        'creators',
        'deepLink',
        'documentId',
        'fileName',
        'fileType',
        'mediaType',
        'modifiedAt',
        'path',
        'sizeBytes',
        'snippets',
        'source',
        'title'
      ].sort()
    );
  });
});

describe('E3 display text: hidden characters in titles, names and facet values', () => {
  /** One page of iFinder with one hit and a creators facet, as the public API answers it. */
  const hostilePage = () => ({
    metadata: { total_hits: 1, took: 1 },
    results: [
      {
        document: {
          id: ['sp:hostile-1'],
          title: ['Rechnung\u202Efdp.exe'],
          'file.name': ['Rechnung\u202Efdp.exe'],
          creators: ['Ada\u200B Lovelace', 'Grace\u2066 Hopper'],
          sourceName: ['Share\u202DPoint'],
          navigationTree: ['Ein\u200Bkauf', 'Ein\u200Bkauf\u001FVer\u202Eträge']
        },
        metadata: { score: 1 }
      }
    ],
    facets: {
      metadata: { took: 1 },
      results: [
        {
          id: 'creators.keyword',
          type: 'TERMS',
          has_more: false,
          values: [
            { value: 'Ada\u200BLovelace', count: 2 },
            { value: 'Grace Hopper', count: 1 },
            { value: 'x'.repeat(501), count: 1 }
          ]
        }
      ]
    }
  });

  test('Given a title Rechnung U+202E fdp.exe and hidden characters in the names, when the hit is answered, then title, fileName, creators, source and path come without them', async () => {
    standIn.inject({ status: 200, body: hostilePage() });
    const res = await search({ q: 'rechnung' });
    expect(res.status).toBe(200);
    const [hit] = res.body.items;
    expect(hit).toMatchObject({
      documentId: 'sp:hostile-1',
      title: 'Rechnungfdp.exe',
      fileName: 'Rechnungfdp.exe',
      creators: ['Ada Lovelace', 'Grace Hopper'],
      source: 'SharePoint',
      path: ['Einkauf', 'Verträge']
    });
    expect(JSON.stringify(hit)).not.toMatch(/[\u200B\u202D\u202E\u2066]/);
  });

  test('Given a creator facet value with U+200B and one of 501 characters, when page 1 is answered, then neither is offered: a filter could not send them back; the others keep their raw value', async () => {
    standIn.inject({ status: 200, body: hostilePage() });
    const res = await search({ q: 'rechnung' });
    expect(res.status).toBe(200);
    const creators = res.body.facets.find(facet => facet.id === 'creators.keyword');
    expect(creators.values).toEqual([
      { value: 'Grace Hopper', label: 'Grace Hopper', count: 1, selected: false }
    ]);
  });
});

describe('E3 when iFinder refuses the profile', () => {
  test.each([
    ['a search with 403', 403, { q: CONTRACT_QUERY }, 'search'],
    ['a search with 404', 404, { q: CONTRACT_QUERY }, 'search'],
    [
      'a restore lookup with 403',
      403,
      { profileId: 'offers', documentIds: ['offers:open-1'] },
      'restore'
    ]
  ])(
    "Given iFinder answers %s, when the user sends it, then 403 INTEGRATION_SCOPE_NOT_ALLOWED with details.available from the caller's own profiles, as integration-scope-not-allowed.json",
    async (_label, status, body, kind) => {
      standIn.inject({ status });
      const res = await search(body);
      expect(res.status).toBe(403);
      expect(problemOf(res.body)).toEqual(
        problemOf(fixture('errors/integration-scope-not-allowed.json'))
      );
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
        {
          'ihub.ifinder.operation': 'search',
          'ihub.ifinder.outcome': 'scope_denied',
          'ihub.ifinder.search_kind': kind
        }
      ]);
    }
  );
});

describe('E3 selectable: hits whose id cannot be restored or added', () => {
  test('Given iFinder answers hits whose ids hold a control character and a bidi control, when the user searches, then those carry selectable: false and the hits whose ids hold a space or a parenthesis carry no such member', async () => {
    const hit = (id, title) => ({ document: { id: [id], title: [title] }, metadata: { score: 1 } });
    standIn.inject({
      status: 200,
      body: {
        metadata: { total_hits: 4, took: 1 },
        results: [
          hit('confluence:Space\u0007Page', 'Mit Steuerzeichen'),
          hit('report\u202Efdp.exe', 'Mit Richtungszeichen'),
          // Since the wide id rule, spaces and parentheses are part of an id.
          hit('confluence:Space Page 12', 'Mit Leerzeichen'),
          hit('indexing-api:report(2025)', 'Mit Klammer')
        ]
      }
    });
    const res = await search({ q: 'bericht', facets: false });
    expect(res.status).toBe(200);
    expect(res.body.items.map(item => [item.documentId, item.selectable])).toEqual([
      ['confluence:Space\u0007Page', false],
      ['report\u202Efdp.exe', false],
      ['confluence:Space Page 12', undefined],
      ['indexing-api:report(2025)', undefined]
    ]);
    expect(Object.hasOwn(res.body.items[2], 'selectable')).toBe(false);
    expect(Object.hasOwn(res.body.items[3], 'selectable')).toBe(false);
  });
});

describe('E3 failures, timeout and abort', () => {
  test.each([
    ['500', { status: 500 }, 502, 'UPSTREAM_ERROR', 'upstream_error'],
    ['503', { status: 503, headers: { 'retry-after': '7' } }, 503, 'SERVICE_UNAVAILABLE', null],
    ['429', { status: 429, headers: { 'retry-after': '3' } }, 429, 'RATE_LIMITED', null],
    ['a dropped connection', { destroy: true }, 502, 'UPSTREAM_ERROR', null]
  ])(
    'Given iFinder answers the search with %s, when the user searches, then %s %s as problem+json',
    async (_label, fault, status, code, outcome) => {
      standIn.inject(fault);
      const res = await search({ q: CONTRACT_QUERY }, freshUser(`fail${status}${code}`));
      expect(res.status).toBe(status);
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(res.body.code).toBe(code);
      if (outcome) {
        expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
          { ...SEARCH_KIND, 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': outcome }
        ]);
      }
    }
  );

  // Moved here from the old picker's s1b-qa-picker-abort.test.js: a timeout is answered on time,
  // iFinder sees the hang-up, and the timeout has a duration (with `error.type`), unlike an abort.
  test('Given iFinder holds the search beyond the interactive timeout, when the user searches, then 504 TIMEOUT on time, iFinder sees the hang-up, and the outcome timeout has a duration', async () => {
    configure({ timeout: 300 });
    standIn.inject({ hold: true });
    const started = Date.now();
    const res = await search({ q: CONTRACT_QUERY });
    expect(res.status).toBe(504);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/timeout.json')));
    await expect(standIn.hangUp('search')).resolves.toBe('search');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { ...SEARCH_KIND, 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'timeout' }
    ]);
    expect(labelsOf('ihub.ifinder.browser.duration')).toEqual([
      { ...SEARCH_KIND, 'ihub.ifinder.operation': 'search', 'error.type': 'timeout' }
    ]);
  });

  test('Given the search in flight, when the client closes the connection, then the upstream call is aborted, the outcome is aborted, no duration is recorded and nothing is logged as an error', async () => {
    standIn.inject({ hold: true });
    const payload = JSON.stringify({ q: CONTRACT_QUERY });
    const req = http.request(`${app.url}${MOUNT}${SEARCH}`, {
      method: 'POST',
      headers: { ...AS_ADA, 'content-type': 'application/json' }
    });
    req.on('error', () => {});
    req.end(payload);
    await standIn.arrived('search');
    req.destroy();
    await expect(standIn.hangUp('search')).resolves.toBe('search');
    for (let n = 0; n < 200 && labelsOf('ihub.ifinder.browser.requests').length === 0; n += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { ...SEARCH_KIND, 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'aborted' }
    ]);
    expect(recorded['ihub.ifinder.browser.duration']).toEqual([]);
    expect(aboutRequests()).toEqual([]);
  });
});

/**
 * The browser routes share one gate (Origin, then configured, then granted)
 * and one limiter: E3 answers every refusal as E1 and E2 do.
 */
/** The ids of each `_id:(…)` lookup the stand-in answered, in order. */
const lookups = () =>
  searches().map(request => [...(idsOfLookup(request.body?.query?.query ?? '') ?? [])]);

/** A problem's `errors[]` as `[pointer, code]` pairs. */
const issuesOf = body => (body.errors ?? []).map(({ pointer, code }) => [pointer, code]);

/** The labels of one restore with this outcome. */
const restoreLabels = outcome => ({
  'ihub.ifinder.operation': 'search',
  'ihub.ifinder.outcome': outcome,
  'ihub.ifinder.search_kind': 'restore'
});

describe('E3 restore of a stored selection (documentIds)', () => {
  test('Given 3 stored ids of which Ada can open 2, when Ada restores them, then exactly those 2 come back in the order sent, with titles, as one page without cursor or facets', async () => {
    const res = await search({
      profileId: 'offers',
      documentIds: ['offers:ada-only', 'offers:gone', 'offers:open-1']
    });
    expect(res.status).toBe(200);
    // The stand-in ranks open-1 first: the answer keeps the order sent.
    expect(res.body.items.map(item => [item.documentId, item.title])).toEqual([
      ['offers:ada-only', 'Angebot Vertraulich'],
      ['offers:open-1', 'Angebot Wartung']
    ]);
    expect(res.body).toMatchObject({
      nextCursor: null,
      total: 2,
      truncated: false,
      facets: null,
      profileId: 'offers'
    });
    // Nothing names the id that did not come back.
    expect(JSON.stringify(res.body)).not.toContain('offers:gone');
    expect(searches()).toHaveLength(1);
    const [asked] = searches();
    expect(asked.path).toBe('/public-api/retrieval/api/v1/search-profiles/offers/_search');
    expect(asked.body.query.query).toBe(
      '_id:("offers:ada-only" OR "offers:gone" OR "offers:open-1")'
    );
    // Room for duplicates: twice the ids, at most 100 (restoreLookupSize).
    expect(asked.query.size).toBe('6');
    // Kept out of iFinder's query log (see restoreDocuments).
    expect(asked.query.query_logging).toBe('disable');
    expect(asked.query.return_facets).toBeUndefined();
    expect(asked.query.sort).toBeUndefined();
    expect(asked.bearer.claims.sub).toBe('ada@example.com');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([restoreLabels('ok')]);
  });

  test('Given the same 3 stored ids, when Rita restores them, then only the one she can open comes back (iFinder is asked as the caller)', async () => {
    const res = await search(
      { profileId: 'offers', documentIds: ['offers:ada-only', 'offers:gone', 'offers:open-1'] },
      AS_RITA
    );
    expect(res.status).toBe(200);
    expect(res.body.items.map(item => item.documentId)).toEqual(['offers:open-1']);
    expect(res.body.total).toBe(1);
    expect(searches()[0].bearer.claims.sub).toBe('rita@example.com');
  });

  test('Given 120 ids, when the user restores them, then iFinder gets 3 lookups of at most 50 ids and the answer holds every id in the order sent; limit and facets are ignored', async () => {
    standIn.useResultSet(deepCorpus(150));
    // The reverse of the stand-in's own order.
    const ids = Array.from(
      { length: 120 },
      (_, index) => `deep:doc-${String(120 - index).padStart(4, '0')}`
    );
    const res = await search({ documentIds: ids, limit: 5, facets: true });
    expect(res.status).toBe(200);
    expect(res.body.items.map(item => item.documentId)).toEqual(ids);
    expect(res.body).toMatchObject({
      total: 120,
      nextCursor: null,
      truncated: false,
      facets: null
    });
    expect(lookups().map(batch => batch.length)).toEqual([50, 50, 20]);
    expect(lookups().flat()).toEqual(ids);
    expect(searches().map(request => request.query.size)).toEqual(['100', '100', '40']);
  });

  test('Given a usable projectId, when the user restores ids of which one is in the project (added from another profile), then that hit carries inProject.itemId and no other does', async () => {
    const [inside, outside] = [PAGE1.items[0].documentId, PAGE1.items[1].documentId];
    const res = await search({ profileId: 'contracts', documentIds: [outside, inside], projectId });
    expect(res.status).toBe(200);
    expect(res.body.items.map(item => [item.documentId, item.inProject ?? null])).toEqual([
      [outside, null],
      [inside, { itemId: PROJECT_ITEM_ID }]
    ]);
  });

  test('Given a project the caller may not use, when Rita restores with it, then 404 NOT_FOUND and iFinder is not asked', async () => {
    const res = await search(
      { profileId: 'contracts', documentIds: [PAGE1.items[0].documentId], projectId },
      AS_RITA
    );
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
    expect(searches()).toEqual([]);
  });

  test.each([
    [
      '201 ids',
      Array.from({ length: 201 }, (_, index) => `doc-${index}`),
      [['/documentIds', 'too_big']]
    ],
    ['no id', [], [['/documentIds', 'too_small']]],
    ['ids that are no list', 'doc-1', [['/documentIds', 'invalid_type']]],
    [
      'a control character, a bidi control, ".." and a repeated id',
      ['ok-1', 'a\u0007b', 'a\u202Eb', '..', 'ok-1'],
      [
        ['/documentIds/1', 'custom'],
        ['/documentIds/2', 'custom'],
        ['/documentIds/3', 'custom'],
        ['/documentIds/4', 'custom']
      ]
    ]
  ])(
    'Given %s, when the user restores, then 400 VALIDATION_FAILED with every issue at its pointer, no id in the answer, and iFinder is not asked',
    async (_label, documentIds, expected) => {
      const res = await search({ documentIds });
      expect(res.status).toBe(400);
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(issuesOf(res.body)).toEqual(expected);
      expect(JSON.stringify([res.body.detail, res.body.errors])).not.toMatch(
        /a\\u0007b|a\u202Eb|ok-1/
      );
      expect(searches()).toEqual([]);
    }
  );

  test('Given documentIds with a q, filters, a sort and a cursor, when the user restores, then 400 VALIDATION_FAILED with NOT_WITH_DOCUMENT_IDS at each of them, all at once, and iFinder is not asked', async () => {
    const res = await search({
      documentIds: ['offers:open-1'],
      q: CONTRACT_QUERY,
      filters: [{ facet: 'sourceName.keyword', values: ['Intranet'] }],
      sort: 'relevance',
      cursor: 'eyJ2IjoxfQ'
    });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([
      ['/q', 'NOT_WITH_DOCUMENT_IDS'],
      ['/filters', 'NOT_WITH_DOCUMENT_IDS'],
      ['/sort', 'NOT_WITH_DOCUMENT_IDS'],
      ['/cursor', 'NOT_WITH_DOCUMENT_IDS']
    ]);
    expect(searches()).toEqual([]);
  });

  test.each([
    ['q', { q: CONTRACT_QUERY }, '/q'],
    ['filters', { filters: [{ facet: 'sourceName.keyword', values: ['Intranet'] }] }, '/filters'],
    ['cursor', { cursor: 'eyJ2IjoxfQ' }, '/cursor']
  ])(
    'Given documentIds with %s alone, when the user restores, then 400 with the pointer at that member',
    async (_label, extra, pointer) => {
      const res = await search({ documentIds: ['offers:open-1'], ...extra });
      expect(res.status).toBe(400);
      expect(issuesOf(res.body)).toEqual([[pointer, 'NOT_WITH_DOCUMENT_IDS']]);
      expect(searches()).toEqual([]);
    }
  );

  test("Given the body S6a's client sends for a restore ({ q: '', documentIds, facets: false }) and the other harmless empty forms, when the user restores, then each is accepted", async () => {
    // `searchIFinderDocuments` (S6a `client/src/api/endpoints/ifinderBrowser.js`)
    // always sends `q`, `''` when none, and drops null members.
    const ids = ['offers:open-1'];
    const bodies = [
      { q: '', documentIds: ids, facets: false },
      { q: '', documentIds: ids, projectId, lang: 'de' },
      { q: '   ', documentIds: ids, filters: [], cursor: null, limit: 80 }
    ];
    for (const body of bodies) {
      const res = await search({ profileId: 'offers', ...body });
      expect([res.status, res.body.items?.map(item => item.documentId)]).toEqual([200, ids]);
    }
  });

  test("Given ids with '/', '%', umlauts and a colon (S6a's client test), when the user restores, then they pass the id rule and reach iFinder quoted, as they are", async () => {
    const ids = [
      'sharepoint-einkauf:8798f082-5bac-dd3c-d061-14840e95b866',
      'share/point:Verträge/2025',
      '100%-Ziel',
      'a%2Fb'
    ];
    const res = await search({ q: '', documentIds: ids, facets: false });
    expect(res.status).toBe(200);
    expect(lookups()).toEqual([ids]);
  });

  test('Given iFinder refuses the lookup with 400, when the user restores, then QUERY_SYNTAX points at /documentIds and nothing of iFinder message comes back', async () => {
    standIn.inject({ status: 400, body: { message: 'could not parse _id:("offers:open-1")' } });
    const res = await search({ documentIds: ['offers:open-1'] });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([['/documentIds', 'QUERY_SYNTAX']]);
    expect(JSON.stringify(res.body)).not.toContain('offers:open-1');
  });

  test('Given iFinder holds the second lookup of 120 ids beyond the interactive timeout, when the user restores, then 504 TIMEOUT and the third lookup is never sent', async () => {
    standIn.useResultSet(deepCorpus(150));
    configure({ timeout: 300 });
    // The first lookup is answered as it is, the second never.
    standIn.inject({ delayMs: 0 });
    standIn.inject({ hold: true });
    const ids = Array.from(
      { length: 120 },
      (_, index) => `deep:doc-${String(index + 1).padStart(4, '0')}`
    );
    const res = await search({ documentIds: ids }, freshUser('restoretimeout'));
    expect(res.status).toBe(504);
    expect(res.body.code).toBe('TIMEOUT');
    await standIn.hangUp('search');
    expect(standIn.count('search')).toBe(2);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([restoreLabels('timeout')]);
  });

  test('Given a restore, when it is answered, then the profile is checked but its configuration (facets, field catalog) is not read; a search of the same profile reads it', async () => {
    const FIELDS = '/public-api/retrieval/api/v1/schema-types/document/fields';
    const restored = await search({ profileId: 'offers', documentIds: ['offers:open-1'] });
    expect(restored.status).toBe(200);
    expect(standIn.requests.map(request => request.path)).not.toContain(FIELDS);
    standIn.reset();
    const searched = await search({ profileId: 'offers', q: '' });
    expect(searched.status).toBe(200);
    expect(standIn.requests.map(request => request.path)).toContain(FIELDS);
  });

  test.each([
    ['sort: null', { sort: null }, '/sort'],
    ['a sort that is no order', { sort: 'title' }, '/sort'],
    ['a q of 1001 characters', { q: 'x'.repeat(1001) }, '/q'],
    ['filters that are no list', { filters: 'x' }, '/filters']
  ])(
    'Given a restore with %s, when the user sends it, then one issue at that member, NOT_WITH_DOCUMENT_IDS, and no lookup',
    async (_label, extra, pointer) => {
      const res = await search({ documentIds: ['offers:open-1'], ...extra });
      expect(res.status).toBe(400);
      expect(issuesOf(res.body)).toEqual([[pointer, 'NOT_WITH_DOCUMENT_IDS']]);
      expect(searches()).toEqual([]);
    }
  );

  test('Given iFinder fills its page of a lookup of 50 ids with one document twice, when the user restores them, then all 50 still come back, once each', async () => {
    standIn.useResultSet(deepCorpus(150));
    const ids = Array.from(
      { length: 50 },
      (_, index) => `deep:doc-${String(index + 1).padStart(4, '0')}`
    );
    const original = iFinderService.search.bind(iFinderService);
    // As iFinder with two indexed copies of the first document: it repeats
    // that hit and still answers no more hits than it was asked for.
    const spy = jest.spyOn(iFinderService, 'search').mockImplementationOnce(async params => {
      const answered = await original(params);
      const results = [answered.results[0], ...answered.results].slice(0, params.maxResults);
      return { ...answered, results };
    });
    try {
      const res = await search({ documentIds: ids }, freshUser('restoretwice'));
      expect(res.status).toBe(200);
      expect(res.body.items.map(item => item.documentId)).toEqual(ids);
      expect(res.body.total).toBe(50);
      expect(searches().map(request => request.query.size)).toEqual(['100']);
    } finally {
      spy.mockRestore();
    }
  });

  test('Given the deadline runs out while the first lookup of 120 ids is answered, when the restore would start the second, then 504 TIMEOUT counted as timeout, not a 500 counted as other, and the second lookup is never sent', async () => {
    standIn.useResultSet(deepCorpus(150));
    configure({ timeout: 300 });
    const original = iFinderService.search.bind(iFinderService);
    // The first lookup is answered after the deadline, as one that did not listen to the signal.
    const spy = jest.spyOn(iFinderService, 'search').mockImplementationOnce(async params => {
      const answered = await original({ ...params, signal: undefined });
      await new Promise(resolve => setTimeout(resolve, 400));
      return answered;
    });
    try {
      const ids = Array.from(
        { length: 120 },
        (_, index) => `deep:doc-${String(index + 1).padStart(4, '0')}`
      );
      const res = await search({ documentIds: ids }, freshUser('restoredeadline'));
      expect(res.status).toBe(504);
      expect(res.body.code).toBe('TIMEOUT');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(standIn.count('search')).toBe(1);
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([restoreLabels('timeout')]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the diagnostic lines of an _id: lookup', () => {
  /** The `Metadata …` info lines written while `fn` runs. */
  async function metadataLines(fn) {
    const lines = [];
    const original = logger.info;
    logger.info = (message, ...rest) => {
      if (/^Metadata (raw doc|empty) keys$/.test(String(message))) lines.push(message);
      return original.call(logger, message, ...rest);
    };
    try {
      await fn();
    } finally {
      logger.info = original;
    }
    return lines;
  }

  test('Given a restore of found ids, when iFinder answers the _id: lookup, then no Metadata raw doc keys or empty keys line is written', async () => {
    const lines = await metadataLines(async () => {
      const res = await search({ profileId: 'offers', documentIds: ['offers:open-1'] });
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(1);
    });
    expect(lines).toEqual([]);
  });

  test('Given getMetadata of a document, when iFinder answers, then its Metadata raw doc keys line is still written', async () => {
    const lines = await metadataLines(async () => {
      const metadata = await iFinderService.getMetadata({
        documentId: 'offers:open-1',
        chatId: 'diagnostic-test',
        user: ADA,
        searchProfile: 'offers',
        progress: false
      });
      expect(metadata).toBeTruthy();
    });
    expect(lines).toContain('Metadata raw doc keys');
  });
});

describe('gate parity of E1, E2, E3 and E4', () => {
  /** E4 of a terms facet and of the folder facet (slice S4b), with the body each takes. */
  const E4_KINDS = [
    ['E4', '/facets/application.keyword/_search', { q: CONTRACT_QUERY }],
    ['E4 folder', '/facets/navigationTree/_search', { q: CONTRACT_QUERY, node: [] }]
  ];
  const ROUTES = [
    ['E1', 'profiles', headers => get(app.url, '/profiles', headers)],
    ['E2', 'profile_config', headers => get(app.url, '/profiles/contracts', headers)],
    ['E3', 'search', headers => post(app.url, SEARCH, { q: CONTRACT_QUERY }, headers)],
    ...E4_KINDS.map(([name, path, body]) => [
      name,
      'facet_values',
      headers => post(app.url, path, body, headers)
    ])
  ];

  // The stand-in lists folders here, so that a folder call that passes the gate is answered.
  beforeEach(() => standIn.useResultSet({ ...corpus, facetEntries: {} }));

  test.each(E4_KINDS)(
    'Given a same-origin form post (application/x-www-form-urlencoded) to %s, then 415 JSON_REQUIRED and iFinder is not asked',
    async (_name, path) => {
      const res = await post(app.url, path, `q=${encodeURIComponent(CONTRACT_QUERY)}`, {
        ...AS_ADA,
        'content-type': 'application/x-www-form-urlencoded',
        'Sec-Fetch-Site': 'same-origin'
      });
      expect(res.status).toBe(415);
      expect(res.body.code).toBe('JSON_REQUIRED');
      expect(standIn.requests).toEqual([]);
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
        { 'ihub.ifinder.operation': 'facet_values', 'ihub.ifinder.outcome': 'invalid_request' }
      ]);
    }
  );

  test.each(E4_KINDS)(
    'Given a profile that is not the caller own, when the user calls %s, then 403 INTEGRATION_SCOPE_NOT_ALLOWED as integration-scope-not-allowed.json, and no facet or folder call is made',
    async (_name, path, body) => {
      const res = await post(app.url, path, { ...body, profileId: 'archive' }, AS_ADA);
      expect(res.status).toBe(403);
      expect(problemOf(res.body)).toEqual(
        problemOf(fixture('errors/integration-scope-not-allowed.json'))
      );
      expect(
        standIn.requests.filter(
          request => request.path.includes('/facets/') || request.query.action === 'getfacetentries'
        )
      ).toEqual([]);
    }
  );

  test.each(ROUTES)(
    'Given an anonymous caller, when it calls %s, then 401 AUTH_REQUIRED',
    async (_name, _operation, call) => {
      const res = await call({});
      expect(res.status).toBe(401);
      expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/auth-required.json')));
    }
  );

  test.each(ROUTES)(
    'Given no iFinder installation, when a user calls %s, then 404 INTEGRATION_NOT_CONFIGURED',
    async (_name, _operation, call) => {
      configure({ baseUrl: '' });
      const res = await call(AS_ADA);
      expect(res.status).toBe(404);
      expect(problemOf(res.body)).toEqual(
        problemOf(fixture('errors/integration-not-configured.json'))
      );
      expect(standIn.requests).toEqual([]);
    }
  );

  test.each(ROUTES)(
    'Given a user whose groups do not grant iFinder, when they call %s, then 403 INTEGRATION_NOT_GRANTED counted under its operation',
    async (_name, operation, call) => {
      const res = await call({ 'x-test-user': 'bob' });
      expect(res.status).toBe(403);
      expect(problemOf(res.body)).toEqual(
        problemOf(fixture('errors/integration-not-granted.json'))
      );
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
        { 'ihub.ifinder.operation': operation, 'ihub.ifinder.outcome': 'not_granted' }
      ]);
    }
  );

  test.each(ROUTES)(
    'Given a credentialed call from a foreign origin, when it calls %s, then 403 FORBIDDEN before anything else',
    async (_name, operation, call) => {
      const res = await call({
        ...AS_ADA,
        Origin: 'https://evil.example.com',
        'Sec-Fetch-Site': 'cross-site'
      });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
      expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
        { 'ihub.ifinder.operation': operation, 'ihub.ifinder.outcome': 'forbidden' }
      ]);
      expect(standIn.requests).toEqual([]);
    }
  );

  // Security review of S4a: the Origin checks of E1–E4 (E4's own among them)
  // against an allow-list that names one intranet host.
  const ALLOWED_ORIGIN = 'https://intranet.example.com';
  async function withAllowList(run) {
    h.platform.cors = { origin: ['null', ALLOWED_ORIGIN] };
    h.configCache.setCacheEntry('config/platform.json', h.platform);
    try {
      await run();
    } finally {
      delete h.platform.cors;
      h.configCache.setCacheEntry('config/platform.json', h.platform);
    }
  }

  const REFUSED_ORIGINS = [
    ['a cross-site unlisted Origin', 'https://evil.example.com', 'cross-site'],
    ['a same-site sibling host not listed', 'https://wiki.intranet.example.com', 'same-site'],
    ['the opaque Origin null (listed, but it names no host)', 'null', undefined]
  ];
  test.each(
    ROUTES.flatMap(([name, operation, call]) =>
      REFUSED_ORIGINS.map(([label, origin, site]) => [name, label, origin, site, operation, call])
    )
  )(
    'Given an allow-list, when %s is called with %s, then 403 FORBIDDEN and iFinder is not asked',
    async (_name, _label, origin, site, operation, call) => {
      await withAllowList(async () => {
        const res = await call({
          ...AS_ADA,
          Origin: origin,
          ...(site ? { 'Sec-Fetch-Site': site } : {})
        });
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('FORBIDDEN');
        expect(standIn.requests).toEqual([]);
        expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
          { 'ihub.ifinder.operation': operation, 'ihub.ifinder.outcome': 'forbidden' }
        ]);
      });
    }
  );

  test.each(ROUTES)(
    'Given an allow-list, when %s is called from the listed origin, then it passes the gate',
    async (_name, _operation, call) => {
      await withAllowList(async () => {
        const res = await call({
          ...AS_ADA,
          Origin: ALLOWED_ORIGIN,
          'Sec-Fetch-Site': 'same-site'
        });
        expect(res.status).toBe(200);
      });
    }
  );

  test('Given a same-site request (a sibling host) with an Origin outside the CORS allow-list, when it posts a search, then the gate refuses it with 403 FORBIDDEN and iFinder is not asked', async () => {
    const res = await post(
      app.url,
      SEARCH,
      { q: CONTRACT_QUERY },
      { ...AS_ADA, Origin: 'https://wiki.intranet.example.com', 'Sec-Fetch-Site': 'same-site' }
    );
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(standIn.requests).toEqual([]);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'forbidden' }
    ]);
  });

  test('Given a cross-site HTML form that posts a search, when it arrives, then the gate refuses it with 403 FORBIDDEN', async () => {
    const res = await post(app.url, SEARCH, `q=${encodeURIComponent(CONTRACT_QUERY)}`, {
      ...AS_ADA,
      'content-type': 'application/x-www-form-urlencoded',
      Origin: 'https://evil.example.com',
      'Sec-Fetch-Site': 'cross-site'
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(standIn.requests).toEqual([]);
  });

  test('Given a same-origin form post of a search (application/x-www-form-urlencoded), when it arrives, then 415 JSON_REQUIRED as problem+json, counted as invalid_request, and iFinder is not asked', async () => {
    const res = await post(app.url, SEARCH, `q=${encodeURIComponent(CONTRACT_QUERY)}`, {
      ...AS_ADA,
      'content-type': 'application/x-www-form-urlencoded',
      'Sec-Fetch-Site': 'same-origin'
    });
    expect(res.status).toBe(415);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(res.body).toMatchObject({ status: 415, code: 'JSON_REQUIRED' });
    expect(standIn.requests).toEqual([]);
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'invalid_request' }
    ]);
  });

  test.each([
    ['text/plain', `{"q":"${CONTRACT_QUERY}"}`],
    [
      'multipart/form-data; boundary=x',
      `--x\r\nContent-Disposition: form-data; name="q"\r\n\r\nx\r\n--x--\r\n`
    ]
  ])(
    'Given a same-origin post with %s (what a form can send without a preflight), when it arrives, then 415 JSON_REQUIRED and iFinder is not asked',
    async (type, payload) => {
      const res = await post(app.url, SEARCH, payload, { ...AS_ADA, 'content-type': type });
      expect(res.status).toBe(415);
      expect(res.body.code).toBe('JSON_REQUIRED');
      expect(standIn.requests).toEqual([]);
    }
  );

  test('Given the same search as JSON with a charset, when it arrives, then it is answered', async () => {
    const res = await post(app.url, SEARCH, JSON.stringify({ q: CONTRACT_QUERY, facets: false }), {
      ...AS_ADA,
      'content-type': 'application/json; charset=utf-8'
    });
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
  });

  test('Given 120 calls of one user across E1, E2, E3 and E4 within a minute, when the 121st comes, then it is 429 RATE_LIMITED: one budget for all browser routes', async () => {
    const asLimited = freshUser('limited');
    for (let n = 0; n < 120; n += 1) {
      const [, , call] = ROUTES[n % ROUTES.length];
      expect((await call(asLimited)).status).toBe(200);
    }
    const refused = await post(app.url, SEARCH, { q: CONTRACT_QUERY }, asLimited);
    expect(refused.status).toBe(429);
    expect(problemOf(refused.body)).toEqual(problemOf(fixture('errors/rate-limited.json')));
    expect(labelsOf('ihub.ifinder.browser.requests').at(-1)).toEqual({
      'ihub.ifinder.operation': 'search',
      'ihub.ifinder.outcome': 'rate_limited'
    });
  }, 30_000);
});
