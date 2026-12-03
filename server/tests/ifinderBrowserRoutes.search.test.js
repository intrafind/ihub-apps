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
 */
import crypto from 'node:crypto';
import http from 'node:http';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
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
const { startIFinderStandIn, answer } = await import('./golden/surfaces/ifinderStandIn.js');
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
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'ok' }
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
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'empty' }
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
        'ihub.ifinder.operation': 'search',
        'ihub.ifinder.outcome': 'invalid_request'
      }))
    );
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
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'invalid_request' }
    ]);
  });

  test('Given several faults in one body, when the user searches, then every issue is answered at once', async () => {
    const res = await search({
      q: CONTRACT_QUERY,
      limit: 0,
      facets: 'yes',
      documentIds: ['a'],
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
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'invalid_query' }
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
          { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': outcome }
        ]);
      }
    }
  );

  test('Given iFinder holds the search beyond the interactive timeout, when the user searches, then 504 TIMEOUT', async () => {
    configure({ timeout: 300 });
    standIn.inject({ hold: true });
    const res = await search({ q: CONTRACT_QUERY });
    expect(res.status).toBe(504);
    expect(problemOf(res.body)).toEqual(problemOf(fixture('errors/timeout.json')));
    await standIn.hangUp('search');
    expect(labelsOf('ihub.ifinder.browser.requests')).toEqual([
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'timeout' }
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
      { 'ihub.ifinder.operation': 'search', 'ihub.ifinder.outcome': 'aborted' }
    ]);
    expect(recorded['ihub.ifinder.browser.duration']).toEqual([]);
    expect(aboutRequests()).toEqual([]);
  });
});

/**
 * The browser routes share one gate (Origin, then configured, then granted)
 * and one limiter: E3 answers every refusal as E1 and E2 do.
 */
describe('gate parity of E1, E2 and E3', () => {
  const ROUTES = [
    ['E1', 'profiles', headers => get(app.url, '/profiles', headers)],
    ['E2', 'profile_config', headers => get(app.url, '/profiles/contracts', headers)],
    ['E3', 'search', headers => post(app.url, SEARCH, { q: CONTRACT_QUERY }, headers)]
  ];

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

  test('Given 120 calls of one user across E1, E2 and E3 within a minute, when the 121st comes, then it is 429 RATE_LIMITED: one budget for all browser routes', async () => {
    const asLimited = freshUser('limited');
    for (let n = 0; n < 120; n += 1) {
      const [, , call] = ROUTES[n % 3];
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
