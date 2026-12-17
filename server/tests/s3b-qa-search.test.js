// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * S3b QA: what `ifinderBrowserRoutes.search.test.js` and its neighbours did
 * not pin down for E3 (`POST /api/integrations/ifinder/documents/_search`,
 * plan 4.2–4.5, 4.8) and the restore of a stored selection (`documentIds`):
 *
 * - the boundaries of the body: `limit` 0, 1, 50, 51; `q` of 1000 and 1001
 *   characters; 20 and 21 filters; a filter list of exactly 8 KiB and one
 *   byte more;
 * - the cursor next to the 1,000 ceiling (950, 999), a cursor sent to another
 *   profile, the members that are no part of the search (`limit`, `facets`,
 *   `projectId`, `lang`), and a cursor replayed after the profile's facets
 *   changed;
 * - the restore at 50, 51 and 200 ids, an id of exactly 1024 characters,
 *   missing ids between found ones, a hit iFinder returns that was not asked
 *   for or twice, a failure and a disconnect on the second lookup;
 * - `inProject` for a project the caller uses as a member;
 * - every E3 error against the S6a fixtures (`type`, `title`, `status`,
 *   `code`, `errors`; not `detail`), with the outcome and the search kind it
 *   is counted under.
 *
 * Same setup as the route test: a real express app on a real socket against
 * the golden iFinder stand-in, which evaluates what iHub sends it. Most tests
 * take a user of their own, so the browser's limit of 120 requests a minute
 * per user never decides an answer.
 */
import crypto from 'node:crypto';
import http from 'node:http';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const RITA = {
  id: 'user-rita',
  name: 'Rita',
  email: 'rita@example.com',
  groups: ['authenticated']
};
const h = await createHarness({ users: [ADA, RITA] });

const { startBrowserApp, post, MOUNT, CONTRACTS_FACETS, configurationOf, facetConfig, source } =
  await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn, answer, idsOfLookup } =
  await import('./golden/surfaces/ifinderStandIn.js');
const {
  contractCorpus,
  contractFixture: fixture,
  deepCorpus,
  CONTRACT_QUERY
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

const users = { ada: ADA, rita: RITA };
const app = await startBrowserApp({ router, errorHandler, users });

let userCount = 0;
/** A signed-in user with iFinder of their own: one rate budget each. */
function freshUser() {
  userCount += 1;
  const name = `qa${userCount}`;
  users[name] = {
    id: `user-${name}`,
    name,
    email: `${name}@example.com`,
    groups: ['authenticated']
  };
  return { 'x-test-user': name };
}
const idOf = headers => users[headers['x-test-user']].id;

const PROBLEM = 'application/problem+json';
const AS_ADA = { 'x-test-user': 'ada' };
const AS_RITA = { 'x-test-user': 'rita' };
const SEARCH = '/documents/_search';
const search = (body, headers) => post(app.url, SEARCH, body, headers ?? freshUser());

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
const counted = () => labelsOf('ihub.ifinder.browser.requests');
const labels = (outcome, kind = 'search') => ({
  'ihub.ifinder.operation': 'search',
  'ihub.ifinder.outcome': outcome,
  'ihub.ifinder.search_kind': kind
});

const LEVELS = ['error', 'warn'];
const records = [];
const originalLogger = {};
/** The warnings and errors about a request, not the one of the models cache this bare app never loads. */
const aboutRequests = () =>
  records.filter(({ args }) => !/Models cache not initialized/.test(String(args[0])));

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

/** The members of a problem the S6a contract fixes: not `detail`, not `details`, not `requestId`. */
function contractOf(body) {
  const { type, title, status, code, errors } = body;
  return { type, title, status, code, ...(errors ? { errors } : {}) };
}
const contractFixture = name => contractOf(fixture(`errors/${name}`));

/** The searches the stand-in answered (configuration reads left out). */
const searches = () => standIn.requests.filter(request => request.path.endsWith('/_search'));
/** The ids of each `_id:(…)` lookup the stand-in answered, in order. */
const lookups = () =>
  searches().map(request => [...(idsOfLookup(request.body?.query?.query ?? '') ?? [])]);
const cursorOf = cursor => JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
const issuesOf = body => (body.errors ?? []).map(({ pointer, code }) => [pointer, code]);
const deepIds = (from, to) =>
  Array.from(
    { length: to - from + 1 },
    (_, index) => `deep:doc-${String(from + index).padStart(4, '0')}`
  );

/** A browse cursor of `contracts` (newest first) for one user at `offset`. */
const browseCursor = (offset, userId) =>
  encodeCursor(
    offset,
    searchHash({ profileId: 'contracts', q: '', filters: [], sort: '-modificationDate', userId })
  );

let projectId;

beforeAll(async () => {
  for (const level of LEVELS) {
    originalLogger[level] = logger[level];
    logger[level] = (...args) => records.push({ level, args });
  }
  // Ada's project holds the first contract hit, added from another profile; Rita is a member.
  const page1 = fixture('search-page1.json');
  const repository = getProjectRepository();
  const project = await repository.createUser({ owner: ADA, content: { name: 'QA S3b' } });
  projectId = project.id;
  await repository.mutate(projectId, current => ({
    ...current,
    members: [{ type: 'user', id: RITA.id, role: 'user' }],
    items: [
      {
        id: 'itm_qa_s3b_member',
        kind: 'ifinder-document',
        name: page1.items[0].title,
        ref: { documentId: page1.items[0].documentId, searchProfile: 'offers' }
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

describe('S3b QA: limit, q and filter boundaries of E3', () => {
  test.each([
    [1, 1],
    [20, 20],
    [50, 50],
    [51, 50]
  ])(
    'Given limit %s, when the user searches, then %s items come, iFinder is asked for that many and the nextCursor points behind them',
    async (limit, expected) => {
      const res = await search({ q: CONTRACT_QUERY, limit, facets: false });
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(expected);
      expect(searches()[0].query.size).toBe(String(expected));
      expect(cursorOf(res.body.nextCursor)).toMatchObject({ v: 1, o: expected });
    }
  );

  test.each([
    ['0', 0, 'too_small'],
    ['-1', -1, 'too_small'],
    ['1.5', 1.5, 'invalid_type'],
    ['"20" as text', '20', 'invalid_type'],
    ['null', null, 'invalid_type']
  ])(
    'Given limit %s, when the user searches, then 400 VALIDATION_FAILED at /limit and iFinder is not searched',
    async (_label, limit, code) => {
      const res = await search({ q: CONTRACT_QUERY, limit });
      expect(res.status).toBe(400);
      const { errors: _errors, ...expected } = contractFixture('validation-failed.json');
      expect(contractOf(res.body)).toMatchObject(expected);
      // Zod 4 names a fraction `invalid_type` (it expects an integer).
      expect(issuesOf(res.body)).toEqual([['/limit', code]]);
      expect(searches()).toEqual([]);
    }
  );

  test('Given a q of exactly 1000 characters, when the user searches, then iFinder gets all of it in the body', async () => {
    const q = 'k'.repeat(1000);
    const res = await search({ q, facets: false });
    expect(res.status).toBe(200);
    expect(searches()[0].body.query.query).toBe(q);
  });

  test('Given a q of 1000 characters inside blanks, when the user searches, then it is trimmed first and passes', async () => {
    const q = 'k'.repeat(1000);
    const res = await search({ q: `  ${q}  `, facets: false });
    expect(res.status).toBe(200);
    expect(searches()[0].body.query.query).toBe(q);
  });

  test('Given a q of 1001 characters, when the user searches, then 400 too_big at /q, the query is not echoed and iFinder is not searched', async () => {
    const res = await search({ q: 'k'.repeat(1001) });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([['/q', 'too_big']]);
    expect(JSON.stringify(res.body)).not.toContain('kkkkkkkk');
    expect(searches()).toEqual([]);
  });

  const filterList = count =>
    Array.from({ length: count }, () => ({
      facet: 'sourceName.keyword',
      values: ['SharePoint Einkauf']
    }));

  test('Given 20 filters, when the user searches, then all 20 reach iFinder as filter queries', async () => {
    const res = await search({ q: CONTRACT_QUERY, filters: filterList(20), facets: false });
    expect(res.status).toBe(200);
    expect(searches()[0].body.filters).toHaveLength(20);
  });

  test('Given 21 filters, when the user searches, then 400 too_big at /filters and iFinder is not searched', async () => {
    const res = await search({ q: CONTRACT_QUERY, filters: filterList(21) });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([['/filters', 'too_big']]);
    expect(searches()).toEqual([]);
  });

  /**
   * One value filter on `creators.keyword` whose list serializes to exactly
   * `bytes` UTF-8 bytes: values of 100 umlauts (two bytes each), then one
   * ASCII value that makes up the rest.
   */
  function filtersOfBytes(bytes) {
    const filter = { facet: 'creators.keyword', values: [] };
    const size = () => Buffer.byteLength(JSON.stringify([filter]), 'utf8');
    while (bytes - size() > 400) filter.values.push('ä'.repeat(100));
    filter.values.push('x');
    filter.values[filter.values.length - 1] = 'x'.repeat(1 + bytes - size());
    if (size() !== bytes || filter.values.length > 50) throw new Error('filtersOfBytes is off');
    return [filter];
  }

  test('Given a filter list of exactly 8192 UTF-8 bytes, when the user searches, then it passes', async () => {
    const filters = filtersOfBytes(8192);
    const res = await search({ q: CONTRACT_QUERY, filters, facets: false });
    expect(res.status).toBe(200);
    expect(searches()).toHaveLength(1);
  });

  test('Given a filter list of 8193 UTF-8 bytes, when the user searches, then 400 at /filters with the byte limit and iFinder is not searched', async () => {
    const res = await search({ q: CONTRACT_QUERY, filters: filtersOfBytes(8193) });
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([['/filters', 'too_big']]);
    expect(JSON.stringify(res.body)).not.toContain('äää');
    expect(searches()).toEqual([]);
  });
});

describe('S3b QA: the cursor next to the 1,000 ceiling and between searches', () => {
  test.each([
    // offset, limit, items, nextCursor offset (null for none), truncated
    [950, 20, 20, 970, false],
    [950, 50, 50, null, true],
    [999, 50, 1, null, true]
  ])(
    'Given 1,200 hits and a cursor at %s with limit %s, when the user asks, then %s items come, the next cursor is at %s and truncated is %s',
    async (offset, limit, items, next, truncated) => {
      standIn.useResultSet(deepCorpus(1200));
      const as = freshUser();
      const res = await search({ q: '', limit, cursor: browseCursor(offset, idOf(as)) }, as);
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(items);
      expect(res.body.items[0].documentId).toBe(deepIds(offset + 1, offset + 1)[0]);
      expect(res.body.truncated).toBe(truncated);
      expect(res.body.nextCursor === null ? null : cursorOf(res.body.nextCursor).o).toBe(next);
      expect(searches()[0].query).toMatchObject({ from: String(offset), size: String(items) });
    }
  );

  test('Given a cursor of contracts, when it is sent with the same query in another profile, then 400 INVALID_CURSOR and iFinder is not searched', async () => {
    const as = freshUser();
    const page1 = await search({ q: CONTRACT_QUERY, facets: false }, as);
    standIn.reset();
    const res = await search(
      { profileId: 'intranet', q: CONTRACT_QUERY, cursor: page1.body.nextCursor },
      as
    );
    expect(res.status).toBe(400);
    expect(contractOf(res.body)).toEqual(contractFixture('invalid-cursor.json'));
    expect(searches()).toEqual([]);
  });

  test('Given page 1, when page 2 is asked with another limit, lang, project and facets, then the cursor still fits: those are no part of the search', async () => {
    const page1 = await search({ q: CONTRACT_QUERY }, AS_ADA);
    standIn.reset();
    const res = await search(
      {
        q: ` ${CONTRACT_QUERY} `,
        cursor: page1.body.nextCursor,
        limit: 7,
        lang: 'en',
        projectId,
        facets: false
      },
      AS_ADA
    );
    expect(res.status).toBe(200);
    expect(searches()[0].query).toMatchObject({ from: '20', size: '7' });
    expect(cursorOf(res.body.nextCursor).o).toBe(27);
  });

  test('Given a cursor of a search without sort, when it comes back naming the order that ran (relevance), then it fits; naming another order, it does not', async () => {
    const as = freshUser();
    const page1 = await search({ q: CONTRACT_QUERY, facets: false }, as);
    const same = await search(
      { q: CONTRACT_QUERY, sort: 'relevance', cursor: page1.body.nextCursor },
      as
    );
    const other = await search(
      { q: CONTRACT_QUERY, sort: 'modificationDate', cursor: page1.body.nextCursor },
      as
    );
    expect(same.status).toBe(200);
    expect(other.status).toBe(400);
    expect(other.body.code).toBe('INVALID_CURSOR');
  });

  /** The contract corpus whose `contracts` profile no longer offers `creators.keyword`. */
  function corpusWithoutCreators() {
    const changed = contractCorpus();
    changed.configuration = configurationOf([
      source('contracts', 'Verträge (SharePoint)', {
        isDefault: true,
        facets: facetConfig({
          ...CONTRACTS_FACETS,
          standard: CONTRACTS_FACETS.standard.filter(id => id !== 'creators.keyword')
        })
      }),
      source('offers', 'Angebote & Ausschreibungen'),
      source('intranet', 'Intranet (English)', {
        facets: facetConfig({ standard: ['sourceName.keyword'] })
      })
    ]);
    // Gone from iFinder's field list too: a field the list still holds would be one
    // "+ Add filter" offers (S14), and a filter on it would still fit.
    delete changed.fieldCatalog.creators;
    return changed;
  }

  test('Given a cursor of a search filtered on a facet, when it is replayed after the profile and iFinder dropped that field, then 400 UNKNOWN_FACET at the filter and iFinder is not searched', async () => {
    const as = freshUser();
    const body = {
      q: CONTRACT_QUERY,
      // Excluding one author leaves more than one page.
      filters: [{ facet: 'creators.keyword', values: ['Doe, John'], exclude: true }],
      facets: false
    };
    const page1 = await search(body, as);
    expect(page1.status).toBe(200);
    expect(page1.body.nextCursor).toEqual(expect.any(String));

    standIn.useResultSet(corpusWithoutCreators());
    iFinderSearchProfiles.reset();
    resetFieldCatalog();
    standIn.reset();
    const res = await search({ ...body, cursor: page1.body.nextCursor }, as);
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual([['/filters/0/facet', 'UNKNOWN_FACET']]);
    expect(searches()).toEqual([]);
  });

  test('Given a cursor of an unfiltered search, when it is replayed after the profile facets changed, then page 2 is served without facets', async () => {
    const as = freshUser();
    const page1 = await search({ q: CONTRACT_QUERY }, as);
    expect(page1.body.facets.map(facet => facet.id)).toContain('creators.keyword');

    standIn.useResultSet(corpusWithoutCreators());
    iFinderSearchProfiles.reset();
    resetFieldCatalog();
    standIn.reset();
    const res = await search({ q: CONTRACT_QUERY, cursor: page1.body.nextCursor }, as);
    expect(res.status).toBe(200);
    expect(res.body.facets).toBeNull();
    expect(searches()[0].query).toMatchObject({ from: '20' });
    expect(searches()[0].query.return_facets).toBeUndefined();
  });
});

describe('S3b QA: restore batches and order', () => {
  test.each([
    [50, [50]],
    [51, [50, 1]],
    [200, [50, 50, 50, 50]]
  ])(
    'Given %s stored ids in the reverse of the index order, when the user restores them, then the lookups hold %j ids and the answer keeps the order sent',
    async (count, batches) => {
      standIn.useResultSet(deepCorpus(250));
      const ids = deepIds(1, count).reverse();
      const res = await search({ q: '', documentIds: ids, facets: false });
      expect(res.status).toBe(200);
      expect(lookups().map(batch => batch.length)).toEqual(batches);
      expect(lookups().flat()).toEqual(ids);
      expect(res.body.items.map(item => item.documentId)).toEqual(ids);
      expect(res.body).toMatchObject({ total: count, nextCursor: null, truncated: false });
    }
  );

  test('Given found and missing ids alternating across two lookups, when the user restores them, then exactly the found ones come back in the order sent', async () => {
    standIn.useResultSet(deepCorpus(100));
    const ids = deepIds(1, 60)
      .reverse()
      .map((id, index) => (index % 2 === 0 ? id : `deep:missing-${index}`));
    const res = await search({ documentIds: ids });
    expect(res.status).toBe(200);
    const found = ids.filter(id => !id.startsWith('deep:missing-'));
    expect(res.body.items.map(item => item.documentId)).toEqual(found);
    expect(res.body.total).toBe(30);
    expect(JSON.stringify(res.body)).not.toContain('deep:missing-');
    expect(lookups().map(batch => batch.length)).toEqual([50, 10]);
  });

  test('Given an id of exactly 1024 characters, when the user restores it, then it reaches iFinder quoted as it is; one of 1025 is refused at its index', async () => {
    const longest = `fs:${'a'.repeat(1021)}`;
    expect(longest).toHaveLength(1024);
    const as = freshUser();
    const ok = await search({ documentIds: [longest] }, as);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ items: [], total: 0 });
    expect(lookups()).toEqual([[longest]]);

    standIn.reset();
    const refused = await search({ documentIds: ['fine-1', `${longest}a`] }, as);
    expect(refused.status).toBe(400);
    expect([...new Set(issuesOf(refused.body).map(([pointer]) => pointer))]).toEqual([
      '/documentIds/1'
    ]);
    expect(JSON.stringify(refused.body)).not.toContain('aaaaaaaa');
    expect(searches()).toEqual([]);
  });

  test('Given iFinder answers a lookup with a hit that was not asked for and one hit twice, when the user restores, then only the asked id comes back, once', async () => {
    // iFinder's own answer to a lookup of three documents, played to a lookup of one.
    const wider = answer(
      corpus,
      {
        method: 'POST',
        pathname: '/public-api/retrieval/api/v1/search-profiles/offers/_search',
        searchParams: new URLSearchParams([['size', '3']]),
        body: {
          query: {
            query: '_id:("offers:open-1" OR "offers:ada-only")',
            query_type: 'QueryStringQuery'
          }
        }
      },
      { subject: ADA.email }
    ).body;
    const open = wider.results.find(hit => hit.document.id[0] === 'offers:open-1');
    wider.results.push(open);
    expect(wider.results.map(hit => hit.document.id[0]).sort()).toEqual([
      'offers:ada-only',
      'offers:open-1',
      'offers:open-1'
    ]);
    standIn.inject({ status: 200, body: wider });

    const res = await search({ profileId: 'offers', documentIds: ['offers:open-1'] }, AS_ADA);
    expect(res.status).toBe(200);
    expect(res.body.items.map(item => item.documentId)).toEqual(['offers:open-1']);
    expect(res.body.total).toBe(1);
    expect(JSON.stringify(res.body)).not.toContain('ada-only');
  });

  test('Given iFinder fails the second of three lookups with 500, when the user restores, then 502 UPSTREAM_ERROR as the fixture says, no item and no third lookup', async () => {
    standIn.useResultSet(deepCorpus(150));
    standIn.inject({ delayMs: 0 });
    standIn.inject({ status: 500, body: { error: 'deep:doc-0051 broke' } });
    const res = await search({ documentIds: deepIds(1, 120) });
    expect(res.status).toBe(502);
    expect(res.headers.get('content-type')).toContain(PROBLEM);
    expect(contractOf(res.body)).toEqual(contractFixture('upstream-error.json'));
    expect(res.body.details).toEqual({ reason: 'upstream' });
    expect(res.body.items).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('deep:doc');
    expect(standIn.count('search')).toBe(2);
    expect(counted()).toEqual([labels('upstream_error', 'restore')]);
  });

  test('Given the second lookup of a restore in flight, when the client closes the connection, then that lookup is aborted, no third is sent, the outcome is aborted, no duration is recorded and nothing is logged as an error', async () => {
    standIn.useResultSet(deepCorpus(150));
    standIn.inject({ delayMs: 0 });
    standIn.inject({ hold: true });
    const payload = JSON.stringify({ documentIds: deepIds(1, 120) });
    const req = http.request(`${app.url}${MOUNT}${SEARCH}`, {
      method: 'POST',
      headers: { ...freshUser(), 'content-type': 'application/json' }
    });
    req.on('error', () => {});
    req.end(payload);
    await standIn.arrived('search', 2);
    req.destroy();
    await expect(standIn.hangUp('search')).resolves.toBe('search');
    for (let n = 0; n < 200 && counted().length === 0; n += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    // Give a third lookup the chance to show up, were it sent.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(standIn.count('search')).toBe(2);
    expect(counted()).toEqual([labels('aborted', 'restore')]);
    expect(recorded['ihub.ifinder.browser.duration']).toEqual([]);
    expect(aboutRequests()).toEqual([]);
  });

  test('Given a profile that is not the caller own, when the user restores in it, then 403 INTEGRATION_SCOPE_NOT_ALLOWED as the fixture says and no lookup', async () => {
    const res = await search({ profileId: 'archive', documentIds: ['offers:open-1'] });
    expect(res.status).toBe(403);
    expect(contractOf(res.body)).toEqual(contractFixture('integration-scope-not-allowed.json'));
    expect(res.body.details.available).toEqual(['contracts', 'offers', 'intranet']);
    expect(searches()).toEqual([]);
    expect(counted()).toEqual([labels('scope_denied', 'restore')]);
  });

  test('Given a project of Ada that Rita is no member of, when Rita restores with it, then 404 as not-found.json says, without inProject, and no lookup', async () => {
    const repository = getProjectRepository();
    const other = await repository.createUser({ owner: ADA, content: { name: 'Nur Ada' } });
    const res = await search(
      { profileId: 'offers', documentIds: ['offers:open-1'], projectId: other.id },
      AS_RITA
    );
    expect(res.status).toBe(404);
    expect(contractOf(res.body)).toEqual(contractFixture('not-found.json'));
    expect(JSON.stringify(res.body)).not.toContain('inProject');
    expect(JSON.stringify(res.body)).not.toContain(other.id);
    expect(searches()).toEqual([]);
    expect(counted()).toEqual([labels('invalid_request', 'restore')]);
  });
});

describe('S3b QA: inProject for a member of the project', () => {
  test('Given Rita is a member (role user) of Ada project, when she searches with it, then the hit of the project carries inProject.itemId', async () => {
    const res = await search({ q: CONTRACT_QUERY, projectId, facets: false }, AS_RITA);
    expect(res.status).toBe(200);
    expect(res.body.items.filter(item => item.inProject)).toEqual([
      expect.objectContaining({ inProject: { itemId: 'itm_qa_s3b_member' } })
    ]);
  });

  test('Given Rita is a member, when she restores the project document with the project, then it carries inProject.itemId', async () => {
    const documentId = fixture('search-page1.json').items[0].documentId;
    const res = await search({ documentIds: [documentId], projectId }, AS_RITA);
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({ documentId, inProject: { itemId: 'itm_qa_s3b_member' } })
    ]);
  });
});

describe('S3b QA: E3 errors against the S6a fixtures, with outcome and search kind', () => {
  const FAULTS = [
    // label, fixture, fault, extra checks, outcome
    [
      'a 500',
      'upstream-error.json',
      { status: 500, body: { error: 'boom' } },
      res => expect(res.body.details).toEqual({ reason: 'upstream' }),
      'upstream_error'
    ],
    [
      'a dropped connection',
      'upstream-error.json',
      { destroy: true },
      res => expect(res.body.details).toEqual(fixture('errors/upstream-error.json').details),
      'upstream_error'
    ],
    [
      'an unreadable 200',
      'upstream-error.json',
      { status: 200, body: 'this is no json' },
      res => expect(res.body.details).toEqual({ reason: 'unreadable' }),
      'unreadable'
    ],
    [
      'a 503 with Retry-After 7',
      'service-unavailable.json',
      { status: 503, headers: { 'retry-after': '7' } },
      res => expect(res.headers.get('retry-after')).toBe('7'),
      'upstream_error'
    ],
    [
      'a 429 with Retry-After 3',
      'rate-limited.json',
      { status: 429, headers: { 'retry-after': '3' } },
      res => expect(res.headers.get('retry-after')).toBe('3'),
      'rate_limited'
    ],
    [
      'a 401',
      'forbidden-upstream.json',
      { status: 401 },
      res => expect(res.body.details).toEqual(fixture('errors/forbidden-upstream.json').details),
      'forbidden'
    ],
    ['a 403', 'integration-scope-not-allowed.json', { status: 403 }, () => {}, 'scope_denied']
  ];

  test.each(FAULTS)(
    'Given iFinder answers the search with %s, when the user searches, then the problem is %s and it is counted with its outcome under search_kind search',
    async (_label, name, fault, extra, outcome) => {
      standIn.inject(fault);
      const res = await search({ q: CONTRACT_QUERY });
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(contractOf(res.body)).toEqual(contractFixture(name));
      extra(res);
      expect(counted()).toEqual([labels(outcome)]);
    }
  );

  test.each(FAULTS)(
    'Given iFinder answers a restore lookup with %s, when the user restores, then the problem is %s and it is counted with its outcome under search_kind restore',
    async (_label, name, fault, extra, outcome) => {
      standIn.inject(fault);
      const res = await search({ profileId: 'offers', documentIds: ['offers:open-1'] });
      expect(res.headers.get('content-type')).toContain(PROBLEM);
      expect(contractOf(res.body)).toEqual(contractFixture(name));
      extra(res);
      expect(JSON.stringify(res.body)).not.toContain('offers:open-1');
      expect(counted()).toEqual([labels(outcome, 'restore')]);
    }
  );

  test('Given values on the date facet, when the user searches, then 400 FACET_KIND_MISMATCH at /filters/0/values as validation-facet-kind-mismatch.json says', async () => {
    const res = await search({
      q: CONTRACT_QUERY,
      filters: [{ facet: 'modificationDate', values: ['2025'] }]
    });
    expect(res.status).toBe(400);
    expect(contractOf(res.body)).toEqual(contractFixture('validation-facet-kind-mismatch.json'));
    expect(searches()).toEqual([]);
  });

  test.each([
    [
      'a browse with filters',
      '/filters',
      { q: '', filters: [{ facet: 'sourceName.keyword', values: ['SharePoint Einkauf'] }] },
      'search'
    ],
    [
      'a restore',
      '/documentIds',
      { profileId: 'offers', documentIds: ['offers:open-1'] },
      'restore'
    ]
  ])(
    'Given iFinder refuses %s with 400, when the user sends it, then the problem is validation-query-syntax.json with the pointer at %s',
    async (_label, pointer, body, kind) => {
      standIn.inject({ status: 400, body: { error: 'InvalidQuerySyntax' } });
      const res = await search(body);
      const expected = contractFixture('validation-query-syntax.json');
      expect(contractOf(res.body)).toEqual({
        ...expected,
        errors: [{ ...expected.errors[0], pointer }]
      });
      expect(counted()).toEqual([labels('invalid_query', kind)]);
    }
  );

  test.each([
    ['a q', { q: CONTRACT_QUERY }],
    ['a sort', { sort: 'relevance' }],
    ['a null sort', { sort: null }],
    ['filters', { filters: [{ facet: 'sourceName.keyword', values: ['Intranet'] }] }],
    ['a cursor', { cursor: 'eyJ2IjoxfQ' }]
  ])(
    'Given documentIds with %s, when the user restores, then the problem has the type, title, status and code of validation-failed.json and is counted as invalid_request of a restore',
    async (_label, extra) => {
      const res = await search({ documentIds: ['offers:open-1'], ...extra });
      expect(res.status).toBe(400);
      const { errors: _errors, ...expected } = contractFixture('validation-failed.json');
      expect(contractOf(res.body)).toMatchObject(expected);
      expect(res.body.errors.map(error => error.code)).toContain('NOT_WITH_DOCUMENT_IDS');
      expect(searches()).toEqual([]);
      expect(counted()).toEqual([labels('invalid_request', 'restore')]);
    }
  );
});
